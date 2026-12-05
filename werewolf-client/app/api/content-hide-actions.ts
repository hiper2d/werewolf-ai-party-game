'use server';

import {auth} from '@/auth';
import {db} from '@/firebase/server';
import {firestore} from 'firebase-admin';
import {Game, GameMessage} from '@/app/api/game-models';
import {getGame} from '@/app/api/game-actions';
import {ensureUserCanAccessGame} from '@/app/api/tier-guards';
import {seatFor} from '@/app/api/game-seats';
import {gameForSession, messagesForSession, publishGame} from '@/app/api/game-session-view';
import {
    hiddenBody, hiddenByFor, HiddenBy, isHideableMessage, isRefusalStop, MAX_HIDE_BATCH, mayRetryAfterHide,
    refusingProviderKey, SuspectMessage,
} from '@/app/utils/content-hide';
import {providerDisplayName} from '@/app/api/provider-blocks';
import {logger} from '@/app/utils/logger';

/**
 * "Hide and retry": the way on after a model refused to answer, beside changing the model
 * (rules in app/utils/content-hide.ts). Hides the given messages for every model and every
 * screen, and when the refusing provider has not had its second attempt yet, lifts its block
 * and clears the error, so the page that runs the table asks the same model again.
 *
 * The host hides any message of the day; a player hides their own. Results as values: a
 * thrown server-action error reaches the browser as a digest only.
 */
export type HideResult =
    | {ok: true; game: Game; messages: GameMessage[]; retried: boolean}
    | {ok: false; error: string};

export async function hideMessagesAfterRefusal(gameId: string, messageIds: string[]): Promise<HideResult> {
    const session = await auth();
    const email = session?.user?.email;
    if (!email) return {ok: false, error: 'Sign in to do that.'};
    if (!db) return {ok: false, error: 'The game is not available right now. Try again.'};
    const ids = [...new Set((Array.isArray(messageIds) ? messageIds : []).filter(id => typeof id === 'string' && id))];
    if (ids.length === 0 || ids.length > MAX_HIDE_BATCH) return {ok: false, error: 'Choose a message to hide.'};

    try {
        await ensureUserCanAccessGame(gameId, email);
        const game = await getGame(gameId);
        const seat = game ? seatFor(game, email) : null;
        if (!game || !seat) return {ok: false, error: 'You do not have access to this game.'};

        // Stale (another screen already dealt with it): nothing to do, show the game as it is.
        if (!isRefusalStop(game.errorState)) {
            logger.warn('STALE_ACTION hideMessagesAfterRefusal: the game is not stopped on a refusal', {gameId});
            return {ok: true, game: await gameForSession(game), messages: [], retried: false};
        }

        const messagesRef = db.collection('games').doc(gameId).collection('messages');
        const docs = await Promise.all(ids.map(id => messagesRef.doc(id).get()));
        const toHide: Array<{ref: FirebaseFirestore.DocumentReference; message: GameMessage; by: HiddenBy}> = [];
        for (const doc of docs) {
            const data = doc.exists ? doc.data() : null;
            if (!data) return {ok: false, error: 'That message is no longer in the game.'};
            const message = {
                id: doc.id, recipientName: data.recipientName, authorName: data.authorName, msg: data.msg,
                messageType: data.messageType, day: data.day, timestamp: data.timestamp,
                ...(data.hidden ? {hidden: data.hidden} : {}),
            } as GameMessage;
            // Hidden by somebody else in the meantime: nothing to do for this one.
            if (message.hidden) continue;
            if (!isHideableMessage(message, game.currentDay)) {
                return {ok: false, error: "Only today's messages to the table can be hidden."};
            }
            const by = hiddenByFor(seat, message);
            if (!by) return {ok: false, error: 'You can hide only your own messages. The host can hide any.'};
            toHide.push({ref: doc.ref, message, by});
        }

        const now = Date.now();
        const batch = db.batch();
        const hidden: GameMessage[] = toHide.map(({ref, message, by}) => {
            const body = hiddenBody(message);
            // The original stays on the document for the record; no reader maps this field.
            batch.update(ref, {msg: body, hidden: by, hiddenAt: now, hiddenOriginal: message.msg});
            return {...message, msg: body, hidden: by};
        });
        if (hidden.length > 0) await batch.commit();

        // The same model again? Once per provider per game; after that the banner stays and
        // asks for another model.
        const retried = hidden.length > 0 && mayRetryAfterHide(game);
        const key = refusingProviderKey(game.errorState);
        const block = key ? game.providerBlocks?.[key] : undefined;
        const hiddenIds = new Set(hidden.map(m => m.id));
        const suspects = ((game.errorState?.context?.suspects ?? []) as SuspectMessage[]).filter(s => !hiddenIds.has(s.id));

        const update: Record<string, unknown> = {};
        let next: Game = game;
        if (retried) {
            update.errorState = null;
            update.retryHint = null;
            let chances = game.providerSecondChances;
            let blocks = game.providerBlocks ?? {};
            if (key) {
                // Recorded even when the block itself was never written, so the second
                // attempt is the only one.
                const chance = {
                    ...(block ?? {
                        provider: providerDisplayName(key),
                        reason: (game.errorState?.context?.refusalReason as string | undefined) ?? 'refusal',
                        model: (game.errorState?.context?.model as string | undefined) ?? '',
                        day: game.currentDay,
                        at: now,
                    }),
                    liftedAt: now,
                };
                update[`providerBlocks.${key}`] = firestore.FieldValue.delete();
                update[`providerSecondChances.${key}`] = chance;
                chances = {...chances, [key]: chance};
                blocks = Object.fromEntries(Object.entries(blocks).filter(([k]) => k !== key));
            }
            next = {...game, errorState: null, retryHint: null, providerBlocks: blocks, providerSecondChances: chances};
        } else if (hidden.length > 0 && game.errorState) {
            const errorState = {...game.errorState, context: {...game.errorState.context, suspects}};
            update.errorState = errorState;
            next = {...game, errorState};
        }
        if (Object.keys(update).length > 0) await db.collection('games').doc(gameId).update(update);

        // Never the words: the count, who did it and whether the model is asked again.
        logger.info('Messages hidden after a refusal', {
            gameId, activity: 'content_hide', count: hidden.length, by: seat.host ? 'host' : 'author',
            retried, providerKey: key, day: game.currentDay,
        });

        // Every screen replaces the messages by id and takes the game as it now stands.
        const pulse = await publishGame(next, hidden);
        const view = await gameForSession(next);
        return {
            ok: true,
            game: pulse ? {...view, pulse} : view,
            messages: await messagesForSession(next, hidden),
            retried,
        };
    } catch (error: any) {
        logger.error('Could not hide messages after a refusal', {gameId, error: error?.message});
        await logger.flush?.();
        return {ok: false, error: 'Could not hide the message. Try again.'};
    }
}
