'use server';

import {randomBytes} from 'crypto';
import {firestore} from 'firebase-admin';
import {auth} from '@/auth';
import {db} from '@/firebase/server';
import {logger} from '@/app/utils/logger';
import {isGuestEmail} from '@/app/utils/guest';
import {getUserTier} from '@/app/api/user-actions';
import {mayShareBill, SHARED_GAME_PAID_MESSAGE} from '@/app/utils/bill';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {clampUserText, INPUT_LIMITS} from '@/app/utils/input-limits';
import {getVoiceConfig} from '@/app/ai/voice-config';
import {replacePlaceholderName} from '@/app/utils/starter-games';
import {
    applyClaims,
    claimNameError,
    freeSlot,
    PreviewClaim,
    SharedPreviewView,
    sharedPreviewView,
} from '@/app/utils/preview-share';
import {claimFields, isDraftId, PREVIEWS_COLLECTION, publishPreview, SharedDraft, sharedDraftOf} from '@/app/api/preview-share';

/**
 * SHARED PREVIEW, the calls a browser makes (app/utils/preview-share.ts for the rules,
 * app/api/preview-share.ts for the storage). The host shares a saved preview by a link;
 * a signed-in friend who opens it takes a place in the cast and writes their own
 * character's name, story and voice; Create then makes the game with one seat per friend.
 *
 * Results are values, never thrown. Signed-in accounts only: a guest neither shares a
 * preview nor joins one. Nothing a friend writes is screened here: `createGame` screens the
 * whole cast, as it does for the host's own text.
 */

type Refused = { ok: false; error: string };

const LINK_DEAD = 'This link no longer works. Ask the host for a new one.';

async function player(): Promise<{email: string; uid: string} | null> {
    const session = await auth();
    const email = session?.user?.email;
    return email && !isGuestEmail(email) ? {email, uid: firebaseUidForEmail(email)} : null;
}

const sameAccount = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The host's link for this preview: made on the first call, read back after. `renew` makes
 * a new one (the old link stops working; players already in keep their places). */
export async function sharePreviewDraft(draftId: string, renew: boolean = false): Promise<{ ok: true; token: string } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId)) return {ok: false, error: 'Sign in to invite friends.'};
        // Playing with friends is a Paid feature (app/utils/bill.ts).
        if (!mayShareBill(await getUserTier(me.email))) return {ok: false, error: SHARED_GAME_PAID_MESSAGE};
        const ref = db.collection(PREVIEWS_COLLECTION).doc(draftId);
        const snap = await ref.get();
        const draft = sharedDraftOf(snap.data());
        if (!draft || draft.ownerEmail !== me.email) return {ok: false, error: 'Draft not found'};
        if (draft.shareToken && !renew) return {ok: true, token: draft.shareToken};
        const token = randomBytes(18).toString('base64url');
        await ref.update({shareToken: token, ...claimFields(draft.claims)});
        // The host's own view exists from now on: the form listens to it for who joined.
        await publishPreview(draftId, {...draft, shareToken: token});
        return {ok: true, token};
    } catch (error: any) {
        logger.error(`sharePreviewDraft failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not make the link. Try again.'};
    }
}

/** The link of the host's own draft, when it has one (the form asks on opening a draft). */
export async function getPreviewShare(draftId: string): Promise<string | null> {
    const me = await player();
    if (!me || !db || !isDraftId(draftId)) return null;
    const draft = sharedDraftOf((await db.collection(PREVIEWS_COLLECTION).doc(draftId).get()).data());
    return draft && draft.ownerEmail === me.email ? draft.shareToken : null;
}

/** What an invited person is shown before they join. */
export interface PreviewInviteInfo {
    theme: string;
    hostName: string;
    players: number;
    /** The place the link is for, when it names one that is still free. */
    character: string | null;
    story: string | null;
    freePlaces: number;
}

export async function readPreviewInvite(draftId: string, token: string, place: number | null): Promise<{ ok: true; invite: PreviewInviteInfo; state: 'open' | 'joined' | 'host' } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId) || typeof token !== 'string') return {ok: false, error: 'Sign in to join this game.'};
        const draft = sharedDraftOf((await db.collection(PREVIEWS_COLLECTION).doc(draftId).get()).data());
        if (!draft) return {ok: false, error: 'This game no longer exists, or it has already started.'};
        const info = (slot: number | null): PreviewInviteInfo => {
            const applied = applyClaims(draft.preview, Object.values(draft.claims));
            return {
                theme: draft.preview.theme,
                hostName: draft.preview.name,
                players: draft.preview.bots.length + 1,
                character: slot === null ? null : applied.bots[slot].name,
                story: slot === null ? null : applied.bots[slot].story,
                freePlaces: draft.preview.bots.length - Object.keys(draft.claims).length,
            };
        };
        if (sameAccount(draft.ownerEmail, me.email)) return {ok: true, state: 'host', invite: info(null)};
        if (draft.claims[me.uid]) return {ok: true, state: 'joined', invite: info(draft.claims[me.uid].slot)};
        if (!draft.shareToken || draft.shareToken !== token) return {ok: false, error: LINK_DEAD};
        if (draft.removed.includes(me.uid)) return {ok: false, error: 'The host removed you from this game.'};
        const invite = info(place !== null ? freeSlot(draft.preview.bots.length, draft.claims, place) : null);
        if (invite.freePlaces <= 0) return {ok: false, error: 'Every place at this table is taken.'};
        return {ok: true, state: 'open', invite};
    } catch (error: any) {
        logger.error(`readPreviewInvite failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not read the link. Try again.'};
    }
}

/**
 * Takes a place: the one the link names, or a free one at random. A transaction: of two
 * people after one place the first gets it; with a general link the second gets another.
 */
export async function joinPreviewDraft(draftId: string, token: string, place: number | null): Promise<{ ok: true } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId) || typeof token !== 'string') return {ok: false, error: 'Sign in to join this game.'};
        const ref = db.collection(PREVIEWS_COLLECTION).doc(draftId);
        const outcome = await db.runTransaction(async (tx): Promise<{error: string} | {draft: SharedDraft | null}> => {
            const draft = sharedDraftOf((await tx.get(ref)).data());
            if (!draft) return {error: 'This game no longer exists, or it has already started.'};
            if (sameAccount(draft.ownerEmail, me.email) || draft.claims[me.uid]) return {draft: null};
            if (!draft.shareToken || draft.shareToken !== token) return {error: LINK_DEAD};
            if (draft.removed.includes(me.uid)) return {error: 'The host removed you from this game.'};
            // The named place first; when somebody was quicker, any free one.
            const slot = (place !== null ? freeSlot(draft.preview.bots.length, draft.claims, place) : null)
                ?? freeSlot(draft.preview.bots.length, draft.claims, null);
            if (slot === null) return {error: 'Every place at this table is taken.'};
            // The character as it is now becomes the player's: the host's edits and a
            // regenerated cast no longer change it.
            const character = draft.preview.bots[slot];
            const claims: Record<string, PreviewClaim> = {
                ...draft.claims,
                [me.uid]: {
                    email: me.email, slot, joinedAt: Date.now(),
                    name: character.name, story: character.story, voice: character.voice,
                    ...(character.voiceStyle !== undefined ? {voiceStyle: character.voiceStyle} : {}),
                },
            };
            tx.update(ref, claimFields(claims));
            return {draft: {...draft, claims}};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error};
        if (outcome.draft) {
            logger.info(`Preview place taken in ${draftId}`, {draftId});
            await publishPreview(draftId, outcome.draft);
        }
        return {ok: true};
    } catch (error: any) {
        logger.error(`joinPreviewDraft failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not join the game. Try again.'};
    }
}

/** The preview as the caller sees it: a joined player's page renders from this. */
export async function getSharedPreview(draftId: string): Promise<{ ok: true; view: SharedPreviewView } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId)) return {ok: false, error: 'Sign in to open this game.'};
        const draft = sharedDraftOf((await db.collection(PREVIEWS_COLLECTION).doc(draftId).get()).data());
        if (!draft) return {ok: false, error: 'This game no longer exists, or it has already started.'};
        const host = sameAccount(draft.ownerEmail, me.email);
        if (!host && !draft.claims[me.uid]) return {ok: false, error: 'You are not in this game.'};
        return {ok: true, view: sharedPreviewView(draftId, draft.preview, draft.claims, me.uid, host)};
    } catch (error: any) {
        logger.error(`getSharedPreview failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not open the game. Try again.'};
    }
}

export interface ClaimEdit {
    name: string;
    story: string;
    voice: string;
    voiceStyle?: string;
}

/**
 * A joined player writes their own character. A new name replaces the old one in the other
 * players' stories in the same write (the host's stories follow through `applyClaims`).
 */
export async function updatePreviewClaim(draftId: string, edit: ClaimEdit): Promise<{ ok: true } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId) || !edit || typeof edit !== 'object') return {ok: false, error: 'Sign in to edit your character.'};
        const name = clampUserText(String(edit.name ?? ''), INPUT_LIMITS.playerName);
        const story = clampUserText(String(edit.story ?? ''), INPUT_LIMITS.botStory);
        const voiceStyle = edit.voiceStyle === undefined ? undefined : clampUserText(String(edit.voiceStyle), INPUT_LIMITS.voiceStyle);
        const ref = db.collection(PREVIEWS_COLLECTION).doc(draftId);
        const outcome = await db.runTransaction(async (tx): Promise<{error: string} | {draft: SharedDraft}> => {
            const draft = sharedDraftOf((await tx.get(ref)).data());
            const mine = draft?.claims[me.uid];
            if (!draft || !mine) return {error: 'You are not in this game.'};
            const applied = applyClaims(draft.preview, Object.values(draft.claims));
            const nameError = claimNameError(name, mine.slot, draft.preview.name, applied.bots.map(bot => bot.name));
            if (nameError) return {error: nameError};
            const voices = getVoiceConfig(draft.preview.voiceProvider).getVoices().map(voice => voice.id);
            const voice = voices.includes(edit.voice) ? edit.voice : mine.voice;
            const claims: Record<string, PreviewClaim> = {};
            for (const [uid, claim] of Object.entries(draft.claims)) {
                claims[uid] = uid === me.uid
                    ? {...claim, name, story, voice, ...(voiceStyle !== undefined && claim.voiceStyle !== undefined ? {voiceStyle} : {})}
                    : {...claim, story: replacePlaceholderName(claim.story, mine.name, name)};
            }
            tx.update(ref, claimFields(claims));
            return {draft: {...draft, claims}};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error};
        await publishPreview(draftId, outcome.draft);
        return {ok: true};
    } catch (error: any) {
        logger.error(`updatePreviewClaim failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not save your character. Try again.'};
    }
}

/**
 * A player gives their place up (`slot` null), or the host removes the player at `slot`.
 * The character stays as the player left it and is a bot's again; a removed player's link
 * stops working for them.
 */
export async function leavePreviewDraft(draftId: string, slot: number | null = null): Promise<{ ok: true } | Refused> {
    try {
        const me = await player();
        if (!me || !db || !isDraftId(draftId)) return {ok: false, error: 'Not signed in'};
        const ref = db.collection(PREVIEWS_COLLECTION).doc(draftId);
        const outcome = await db.runTransaction(async (tx): Promise<{error: string} | {draft: SharedDraft; gone: string}> => {
            const snap = await tx.get(ref);
            const draft = sharedDraftOf(snap.data());
            if (!draft) return {error: 'This game no longer exists.'};
            const host = sameAccount(draft.ownerEmail, me.email);
            const gone = slot === null
                ? (draft.claims[me.uid] ? me.uid : null)
                : (host ? Object.keys(draft.claims).find(uid => draft.claims[uid].slot === slot) ?? null : null);
            if (!gone) return {error: slot === null ? 'You are not in this game.' : 'No player holds this place.'};
            // What the player wrote stays in the host's preview: the character is not rolled back.
            const left = draft.claims[gone];
            const payload = JSON.parse(snap.data()!.data);
            payload.preview = applyClaims(payload.preview, [left]);
            const claims = {...draft.claims};
            delete claims[gone];
            tx.update(ref, {
                ...claimFields(claims),
                data: JSON.stringify(payload),
                ...(gone !== me.uid ? {removed: firestore.FieldValue.arrayUnion(gone)} : {}),
            });
            return {draft: {...draft, preview: payload.preview, claims}, gone};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error};
        await publishPreview(draftId, outcome.draft, {gone: [outcome.gone]});
        return {ok: true};
    } catch (error: any) {
        logger.error(`leavePreviewDraft failed: ${error?.message}`, {draftId});
        return {ok: false, error: 'Could not do that. Try again.'};
    }
}
