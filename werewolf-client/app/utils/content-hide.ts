import {Game, GameMessage, MessageType, ProviderBlock, RECIPIENT_ALL, SystemErrorMessage} from '@/app/api/game-models';
import {isModelRefusalError} from '@/app/api/errors';
import {isProviderBlockedError, providerKeyOf} from '@/app/api/provider-blocks';

/**
 * Hiding a message after a model refused to answer (rules; the action is
 * app/api/content-hide-actions.ts).
 *
 * A provider that refuses a turn does not say which text it refused, and until 2026-12-05 the
 * only way on was another model, which got the same text. One bad line could walk a game
 * through every provider, and a starter or shared game (no rewinds) had no way to take the
 * line back at all. Hiding is that way: the message stays in the chat as a collapsed "removed"
 * line and every model reads `[message removed]` in its place.
 *
 * HOW: the stored message is REWRITTEN (`hiddenBody`), the original kept beside it in
 * `hiddenOriginal`, which no reader maps. So every prompt builder, the router, the end-of-day
 * summary, the speech path and the browser get the placeholder without knowing about hiding.
 *
 * WHO: the host hides any message of the day said to the table; a player hides their own.
 * WHEN: only while the game is stopped on a refusal, so it is not a tool for editing what the
 * bots heard.
 * THE PROVIDER: the refusal put it on the game's block list. A hide changes the prompt, so it
 * gives that provider ONE more attempt in this game (`mayRetryAfterHide`); a second refusal
 * is final and the turn needs another model.
 *
 * Pure: no session, no database.
 */

/** What every model reads in place of a hidden message. English in every game: it is a marker, not prose. */
export const HIDDEN_MESSAGE_TEXT = '[message removed]';

/** Who hid it: shown in the chat ("removed by the host" / "removed by its author"). */
export type HiddenBy = 'host' | 'author';

/** Screen verdicts that make a human message a likely cause (app/api/jev-screen.ts). */
const SUSPECT_VERDICTS: ReadonlySet<string> = new Set(['grey', 'would_block']);

export const isSuspectVerdict = (verdict: string | null | undefined): boolean => !!verdict && SUSPECT_VERDICTS.has(verdict);

/** A table message with words in it. A vote keeps its target, only the reason is hidden. */
const HIDEABLE_TYPES: ReadonlySet<string> = new Set([
    MessageType.HUMAN_PLAYER_MESSAGE, MessageType.BOT_ANSWER, MessageType.BOT_WELCOME, MessageType.VOTE_MESSAGE,
]);

/** How many messages one request may hide. */
export const MAX_HIDE_BATCH = 20;

/** Is the game stopped because a provider's content filter refused (now, or earlier in this game)? */
export function isRefusalStop(errorState: SystemErrorMessage | null | undefined): boolean {
    if (!errorState) return false;
    return errorState.code === 'MODEL_REFUSAL' || errorState.code === 'PROVIDER_BLOCKED'
        || isModelRefusalError(errorState.error) || isModelRefusalError(errorState.details)
        || isProviderBlockedError(errorState.error) || isProviderBlockedError(errorState.details);
}

/** Can this message be hidden at all: said to the table today, has words, not hidden yet. */
export function isHideableMessage(message: Pick<GameMessage, 'messageType' | 'recipientName' | 'day' | 'hidden'>, currentDay: number): boolean {
    return HIDEABLE_TYPES.has(message.messageType)
        && message.recipientName === RECIPIENT_ALL
        && message.day === currentDay
        && !message.hidden;
}

/** May this seat hide it; null when not. The host's own message is the host's to hide as host. */
export function hiddenByFor(seat: {character: string; host: boolean}, message: Pick<GameMessage, 'authorName'>): HiddenBy | null {
    if (seat.host) return 'host';
    return message.authorName === seat.character ? 'author' : null;
}

/**
 * The stored body of a hidden message: the same shape its type always has, so every reader
 * works unchanged. A bot's thinking and the provider's signature over it go too (the thinking
 * can repeat the words, and a signature without its thinking is of no use).
 */
export function hiddenBody(message: Pick<GameMessage, 'messageType' | 'msg'>): unknown {
    switch (message.messageType) {
        case MessageType.BOT_ANSWER:
        case MessageType.BOT_WELCOME:
            return {reply: HIDDEN_MESSAGE_TEXT};
        case MessageType.VOTE_MESSAGE:
            return {who: (message.msg as {who?: string})?.who ?? '', why: HIDDEN_MESSAGE_TEXT};
        default:
            return HIDDEN_MESSAGE_TEXT;
    }
}

/** The provider whose refusal stopped the game, by its api-key name; undefined when unknown. */
export function refusingProviderKey(errorState: SystemErrorMessage | null | undefined): string | undefined {
    return providerKeyOf(errorState?.context?.model as string | undefined);
}

/**
 * Does hiding a message let the SAME model try again? Yes once per provider per game: the
 * first refusal blocked it, a hide lifts that block, and a refusal after that is final.
 */
export function mayRetryAfterHide(game: Pick<Game, 'errorState' | 'providerBlocks' | 'providerSecondChances'>): boolean {
    if (!isRefusalStop(game.errorState)) return false;
    const key = refusingProviderKey(game.errorState);
    // Nothing on the block list to lift (the provider is unknown, or the block was not written).
    if (!key) return true;
    return !game.providerSecondChances?.[key] && !game.providerBlocks?.[key]?.final;
}

/** The block a refusal writes: final when this provider already had its second attempt. */
export function isFinalBlock(game: Pick<Game, 'providerSecondChances'> | null | undefined, providerKey: string): boolean {
    return !!game?.providerSecondChances?.[providerKey];
}

/** A message our own screen disliked when it was sent: a likely cause, never a finding. */
export interface SuspectMessage {
    id: string;
    author: string;
}

/**
 * What a seat may know about a refusal (view only, `Game.refusalHelp`): which messages are
 * marked for it and whether hiding one sends the turn to the same model again. The host sees
 * every marked message; another player only their own, so nobody reads the screen's opinion
 * of somebody else's line.
 */
export interface RefusalHelp {
    suspects: string[];
    retryOnHide: boolean;
}

export function refusalHelpFor(game: Pick<Game, 'errorState' | 'providerBlocks' | 'providerSecondChances'>, viewer: {name: string; host: boolean} | null): RefusalHelp | undefined {
    if (!viewer || !isRefusalStop(game.errorState)) return undefined;
    const marked = ((game.errorState?.context?.suspects ?? []) as SuspectMessage[])
        .filter(s => s && typeof s.id === 'string');
    return {
        suspects: marked.filter(s => viewer.host || s.author === viewer.name).map(s => s.id),
        retryOnHide: mayRetryAfterHide(game),
    };
}

/** The provider block as it is kept once a hide has lifted it. */
export type SecondChance = ProviderBlock & {liftedAt: number};
