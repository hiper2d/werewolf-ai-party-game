import {isSharedGame} from '@/app/utils/cast';
import {createHmac, randomBytes} from 'crypto';
import {auth} from '@/auth';
import {Game, GameActionResponse, GameMessage, USER_TIERS} from '@/app/api/game-models';
import {GameViewer, viewGameAs, viewMessagesAs} from '@/app/utils/game-view';
import {writeSeatViews} from '@/app/api/game-live';
import {seatFor, seatsOfGame} from '@/app/api/game-seats';
import {db} from '@/firebase/server';
import {getFreeTierLimits} from '@/app/api/limits-actions';
import {freeSpendVerdicts} from '@/app/utils/spending-utils';
import {isGuestEmail} from '@/app/utils/guest';
import {FreeSpendWarning, spendWarningOf} from '@/app/utils/host-spend-notice';

/**
 * The game as the signed-in player's browser may see it (rules in app/utils/game-view.ts).
 * EVERY path that hands a game to a browser ends here: the game page's first render,
 * `getGameForPlayer`, the action wrapper and the few actions that return a game outside it.
 * Server code keeps working on the full game and cuts the view at the last step.
 *
 * NOT a 'use server' file: it takes a whole game from its caller, which a browser must
 * never be able to supply.
 */
export async function gameForSession(game: Game): Promise<Game> {
    const session = await auth();
    return viewGameAs(game, viewerOf(game, session?.user?.email), sealNightPosition);
}

/**
 * Every seat of a game: the Firebase uid that may listen and what that player may see.
 * A game from before owners were stored has none to publish to.
 */
function seatsOf(game: Game): Array<{uid: string; viewer: GameViewer}> {
    return seatsOfGame(game).map(seat => ({uid: seat.uid, viewer: {name: seat.character, host: seat.host}}));
}

/**
 * The game changed: writes every seat's live view (app/api/game-live.ts), each cut for
 * that seat, with the messages this change added for them. Returns the stamp, which the
 * acting page gets back on its own answer so it knows the change was its own; null when
 * nothing was written.
 */
export async function publishGame(game: Game, newMessages: GameMessage[] = [], options: {side?: boolean} = {}): Promise<number | null> {
    if (!game?.id || !Array.isArray(game.bots)) return null;
    const v = Date.now();
    const views = seatsOf(game).map(({uid, viewer}) => ({
        uid,
        game: JSON.stringify({...viewGameAs(game, viewer, sealNightPosition), pulse: v}),
        messages: JSON.stringify(viewMessagesAs(game, viewer, newMessages)),
    }));
    return await writeSeatViews(game.id, v, views, options.side === true) ? v : null;
}

/**
 * For an action that has just CHANGED the game: publishes it to every seat and returns the
 * caller's view carrying the stamp.
 */
export async function changedGameForSession(game: Game): Promise<Game> {
    const [pulse, view] = await Promise.all([publishGame(game), gameForSession(game)]);
    return pulse ? {...view, pulse} : view;
}

/**
 * The messages of a game as the session's player may read them. `game` must be the FULL
 * game (from `getGame`), never a view: the private channel is chosen by the real role.
 */
export async function messagesForSession(game: Game, messages: GameMessage[]): Promise<GameMessage[]> {
    const session = await auth();
    return viewMessagesAs(game, viewerOf(game, session?.user?.email), messages);
}

/**
 * An action's whole answer, cut for the session's player, and published to every seat
 * (an action's answer means the game may have changed). `response.game` is the full game.
 */
export async function responseForSession(response: GameActionResponse): Promise<GameActionResponse> {
    // The stub of a deleted game (or a failed action's fallback) has no cast to judge by.
    if (!response?.game || !Array.isArray(response.game.bots)) return response;
    const [pulse, session] = await Promise.all([publishGame(response.game, response.messages), auth()]);
    const viewer = viewerOf(response.game, session?.user?.email);
    const freeSpend = await freeSpendWarning(response.game, session?.user?.email);
    return {
        ...response,
        game: {...viewGameAs(response.game, viewer, sealNightPosition), ...(pulse ? {pulse} : {}), ...(freeSpend ? {freeSpend} : {})},
        messages: viewMessagesAs(response.game, viewer, response.messages),
    };
}

/**
 * Who is looking, by the seat their account holds (app/api/game-seats.ts); null without one.
 */
export function viewerOf(game: Game, email: string | null | undefined): GameViewer | null {
    const seat = seatFor(game, email);
    return seat ? {name: seat.character, host: seat.host} : null;
}

// Without a configured secret the key lives as long as the process: a token then differs
// between server instances, which costs the page one extra "what is next" call, no more.
const nightSealKey = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || randomBytes(32).toString('hex');

/** The keyed hash behind the night token (see `NightSeal`): short, and not reversible without the key. */
function sealNightPosition(position: string): string {
    return createHmac('sha256', nightSealKey).update(position).digest('hex').slice(0, 16);
}

/**
 * The asking account's free spend when it is past the warning share (the Host says it once,
 * app/utils/host-spend-notice.ts). One read of the user doc, only in a game created on the
 * Free tier (a Paid game cannot be played on a free account). Not in a shared game: there
 * the others cover a player who runs out, so "the game waits" would be wrong. A guest has its own trial
 * caps and is left out, and so is the one-time credits mode. Never fails the answer.
 */
async function freeSpendWarning(game: Game, email: string | null | undefined): Promise<FreeSpendWarning | null> {
    if (!db || !email || isGuestEmail(email) || game.createdWithTier === USER_TIERS.PAID || isSharedGame(game)) return null;
    try {
        const [userDoc, limits] = await Promise.all([db.collection('users').doc(email).get(), getFreeTierLimits()]);
        const user = userDoc.data();
        if (!user || user.tier === USER_TIERS.PAID || limits.creditsOn) return null;
        return spendWarningOf(freeSpendVerdicts(user, limits, Date.now()));
    } catch {
        return null;
    }
}
