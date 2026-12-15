'use server';

import {randomBytes} from 'crypto';
import {auth} from '@/auth';
import {db} from '@/firebase/server';
import {firestore} from 'firebase-admin';
import {Game, GAME_STATES, GameSeat} from '@/app/api/game-models';
import {getGame} from '@/app/api/game-actions';
import {seatFor, seatsOfGame} from '@/app/api/game-seats';
import {changedGameForSession, publishGame} from '@/app/api/game-session-view';
import {deleteSeatView, GAME_PRESENCE_COLLECTION, writePresenceMembers} from '@/app/api/game-live';
import {hostAwayLongEnough, PresenceDoc, presenceFromStored} from '@/app/games/[id]/presence';
import {getUserTier} from '@/app/api/user-actions';
import {canOpenGameOnTier} from '@/app/utils/tier-access';
import {hostCharacterOf, humanCastNames} from '@/app/utils/cast';
import {isGuestEmail} from '@/app/utils/guest';
import {freePayerMessage, HOST_TAKEOVER_PAID_MESSAGE, mayShareBill, SHARED_GAME_PAID_MESSAGE} from '@/app/utils/bill';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {logger} from '@/app/utils/logger';

/**
 * Joining a game that is already running (docs/plan-multiplayer.md, "D"). The host makes a
 * link for ONE bot's place; a signed-in friend who opens it takes that character over:
 * its role, its alive state, the chat so far. Nothing is generated and no model is called.
 *
 * Results are values, never thrown (a thrown server-action error loses its message in
 * production). Signed-in accounts only: a guest (app/utils/guest.ts) neither hosts a
 * shared game nor joins one.
 */

type Refused = { ok: false; error: string };

const isOver = (state: string) => state === GAME_STATES.GAME_OVER || state === GAME_STATES.AFTER_GAME_DISCUSSION;

async function signedInEmail(): Promise<string | null> {
    const session = await auth();
    return session?.user?.email ?? null;
}

/** A bot's place that a person may take: in the cast, alive, not already somebody's. */
function freePlace(game: Game, character: string): boolean {
    // During the introductions every bot is still to speak in its own voice.
    if (game.gameState === GAME_STATES.WELCOME) return false;
    const bot = game.bots.find(b => b.name === character);
    return !!bot && bot.isAlive && !humanCastNames(game).has(character);
}

/**
 * The host makes (or reads back) the link for one bot's place. One link per character;
 * it works once.
 */
export async function createSeatInvite(gameId: string, character: string): Promise<{ ok: true; token: string; game: Game } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || !db || typeof gameId !== 'string' || typeof character !== 'string') return {ok: false, error: 'Not authenticated'};
        if (isGuestEmail(email)) return {ok: false, error: 'Sign in to invite a friend into your game.'};
        // Playing with friends is a Paid feature: the host's account carries the table.
        if (!mayShareBill(await getUserTier(email))) return {ok: false, error: SHARED_GAME_PAID_MESSAGE};
        const gameRef = db.collection('games').doc(gameId);
        const outcome = await db.runTransaction(async tx => {
            const snap = await tx.get(gameRef);
            const game = snap.exists ? await getGame(gameId) : null;
            if (!game) return {error: 'Game not found'};
            if (!seatFor(game, email)?.host) return {error: 'Only the host can invite players.'};
            if (isOver(game.gameState)) return {error: 'This game is over.'};
            if (!freePlace(game, character)) return {error: `${character} cannot be taken over.`};
            const invites: NonNullable<Game['seatInvites']> = snap.data()?.seatInvites || {};
            const existing = Object.entries(invites).find(([, invite]) => invite.character === character);
            if (existing) return {token: existing[0]};
            const token = randomBytes(18).toString('base64url');
            tx.update(gameRef, {seatInvites: {...invites, [token]: {character, createdAt: Date.now()}}});
            return {token};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error!};
        return {ok: true, token: outcome.token!, game: await changedGameForSession(await getGame(gameId) as Game)};
    } catch (error: any) {
        logger.error(`createSeatInvite failed: ${error?.message}`, {gameId, character});
        return {ok: false, error: 'Could not make the link. Try again.'};
    }
}

/** What an invited person is shown before they join. Nothing secret: the place and the table. */
export interface SeatInviteInfo {
    theme: string;
    character: string;
    story: string;
    day: number;
    players: number;
}

export async function readSeatInvite(gameId: string, token: string): Promise<{ ok: true; invite: SeatInviteInfo; alreadySeated: boolean } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || typeof gameId !== 'string' || typeof token !== 'string') return {ok: false, error: 'Sign in to join this game.'};
        const game = await getGame(gameId);
        if (!game) return {ok: false, error: 'This game no longer exists.'};
        if (seatFor(game, email) && game.ownerEmail) return {ok: true, alreadySeated: true, invite: inviteInfo(game, seatFor(game, email)!.character)};
        const invite = game.seatInvites?.[token];
        if (!invite || !freePlace(game, invite.character) || isOver(game.gameState)) {
            return {ok: false, error: 'This link no longer works. Ask the host for a new one.'};
        }
        return {ok: true, alreadySeated: false, invite: inviteInfo(game, invite.character)};
    } catch (error: any) {
        logger.error(`readSeatInvite failed: ${error?.message}`, {gameId});
        return {ok: false, error: 'Could not read the link. Try again.'};
    }
}

function inviteInfo(game: Game, character: string): SeatInviteInfo {
    return {
        theme: game.theme,
        character,
        story: game.bots.find(b => b.name === character)?.story || '',
        day: game.currentDay,
        players: game.bots.length + 1,
    };
}

/**
 * Takes the place the link is for. A transaction: of two people who open one link, the
 * first sits down and the second is told the link no longer works.
 */
export async function joinGameSeat(gameId: string, token: string): Promise<{ ok: true } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || !db || typeof gameId !== 'string' || typeof token !== 'string') return {ok: false, error: 'Sign in to join this game.'};
        if (isGuestEmail(email)) return {ok: false, error: 'Sign in to join this game.'};
        // A Paid friend shares the bill from the start; a Free friend plays without paying.
        const payer = mayShareBill(await getUserTier(email));
        const gameRef = db.collection('games').doc(gameId);
        const outcome = await db.runTransaction(async tx => {
            const snap = await tx.get(gameRef);
            const game = snap.exists ? await getGame(gameId) : null;
            if (!game || !game.ownerEmail) return {error: 'This game no longer exists.'};
            if (seatFor(game, email)) return {seated: true};
            const invites: NonNullable<Game['seatInvites']> = {...(snap.data()?.seatInvites || {})};
            const invite = invites[token];
            if (!invite || !freePlace(game, invite.character) || isOver(game.gameState)) {
                return {error: 'This link no longer works. Ask the host for a new one.'};
            }
            // The stored list always holds every seat, the host's included: a game with
            // stored seats is read from them alone (app/api/game-seats.ts).
            const seats: Record<string, GameSeat> = {};
            for (const {uid, host, ...seat} of seatsOfGame(game)) { void host; seats[uid] = seat; }
            seats[firebaseUidForEmail(email)] = {email, character: invite.character, payer, joinedAt: Date.now()};
            delete invites[token];
            tx.update(gameRef, {seats, seatEmails: Object.values(seats).map(seat => seat.email), seatInvites: invites});
            return {seated: true, joined: invite.character};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error!};
        if (outcome.joined) {
            logger.info(`Seat taken: ${outcome.joined} in ${gameId}`, {gameId, character: outcome.joined});
            // Every screen at the table learns that a person now plays this character.
            const game = await getGame(gameId);
            if (game) {
                await syncPresence(game);
                await publishGame(game);
            }
        }
        return {ok: true};
    } catch (error: any) {
        logger.error(`joinGameSeat failed: ${error?.message}`, {gameId});
        return {ok: false, error: 'Could not join the game. Try again.'};
    }
}

/** Who may read and write the table's presence document: the seats as they now are. */
async function syncPresence(game: Game): Promise<void> {
    const members: Record<string, string> = {};
    if (game.seats) for (const seat of seatsOfGame(game)) members[seat.uid] = seat.character;
    await writePresenceMembers(game.id, game.seats ? members : null);
}

/**
 * WHO SHARES THE BILL (app/utils/bill.ts): the host checks or unchecks a player. A Paid
 * friend is checked on joining, a Free friend is not and cannot be; an unchecked player plays
 * free and the rest cover their share. The host always pays, so their own seat cannot be
 * unchecked.
 */
export async function setSeatPayer(gameId: string, character: string, payer: boolean): Promise<{ ok: true; game: Game } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || !db || typeof gameId !== 'string' || typeof character !== 'string') return {ok: false, error: 'Not authenticated'};
        const gameRef = db.collection('games').doc(gameId);
        // Only a Paid account goes ON the bill; taking anybody off needs no check.
        if (payer === true) {
            const before = await getGame(gameId);
            const target = before ? seatsOfGame(before).find(candidate => candidate.character === character) : undefined;
            if (before && seatFor(before, email)?.host && target && !target.host && !mayShareBill(await getUserTier(target.email))) {
                return {ok: false, error: freePayerMessage(character)};
            }
        }
        const outcome = await db.runTransaction(async tx => {
            const snap = await tx.get(gameRef);
            const game = snap.exists ? await getGame(gameId) : null;
            if (!game) return {error: 'Game not found'};
            const caller = seatFor(game, email);
            const seat = seatsOfGame(game).find(candidate => candidate.character === character);
            if (!caller?.host) return {error: 'Only the host decides who shares the bill.'};
            if (!seat || !game.seats?.[seat.uid]) return {error: 'No such player in this game.'};
            if (seat.host) return {error: 'The host always shares the bill.'};
            tx.update(gameRef, {seats: {...game.seats, [seat.uid]: {...game.seats[seat.uid], payer: payer === true}}});
            return {};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error!};
        logger.info(`Bill: ${character} ${payer ? 'shares' : 'is off'} in ${gameId}`, {gameId, character, payer});
        return {ok: true, game: await changedGameForSession(await getGame(gameId) as Game)};
    } catch (error: any) {
        logger.error(`setSeatPayer failed: ${error?.message}`, {gameId, character});
        return {ok: false, error: 'Could not change who shares the bill. Try again.'};
    }
}

/**
 * A person leaves the table and their character goes on as a bot: the host removes a
 * player, or a player leaves on their own. The host's own seat cannot be given up here.
 */
export async function removeGameSeat(gameId: string, character: string): Promise<{ ok: true; game: Game | null } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || !db || typeof gameId !== 'string' || typeof character !== 'string') return {ok: false, error: 'Not authenticated'};
        const gameRef = db.collection('games').doc(gameId);
        const outcome = await db.runTransaction(async tx => {
            const snap = await tx.get(gameRef);
            const game = snap.exists ? await getGame(gameId) : null;
            if (!game) return {error: 'Game not found'};
            const caller = seatFor(game, email);
            const leaving = seatsOfGame(game).find(seat => seat.character === character);
            if (!caller || !leaving) return {error: 'No such player in this game.'};
            // The owner's character is the game's first human: it has no model to go on as a bot.
            if (leaving.email.trim().toLowerCase() === game.ownerEmail.trim().toLowerCase()) {
                return {error: caller.uid === leaving.uid ? 'You created this game and cannot leave it.' : 'The player who created the game cannot be removed.'};
            }
            if (!caller.host && caller.uid !== leaving.uid) return {error: 'Only the host can remove a player.'};
            const seats: Record<string, GameSeat> = {};
            for (const {uid, host, ...seat} of seatsOfGame(game)) { void host; if (uid !== leaving.uid) seats[uid] = seat; }
            // Alone again: the game is a solo game, stored as one.
            const solo = Object.keys(seats).length <= 1;
            // A host who took the table over and now leaves gives it back to the owner.
            const hostLeaves = leaving.host ? {hostEmail: firestore.FieldValue.delete()} : {};
            tx.update(gameRef, solo
                ? {seats: firestore.FieldValue.delete(), seatEmails: firestore.FieldValue.delete(), hostEmail: firestore.FieldValue.delete()}
                : {seats, seatEmails: Object.values(seats).map(seat => seat.email), ...hostLeaves});
            return {uid: leaving.uid, self: caller.uid === leaving.uid};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error!};
        // What the leaver last saw is not theirs to keep listening to.
        await deleteSeatView(gameId, outcome.uid!);
        logger.info(`Seat given up: ${character} in ${gameId}`, {gameId, character, self: outcome.self});
        const game = await getGame(gameId) as Game;
        await syncPresence(game);
        if (outcome.self) {
            await publishGame(game);
            return {ok: true, game: null};
        }
        return {ok: true, game: await changedGameForSession(game)};
    } catch (error: any) {
        logger.error(`removeGameSeat failed: ${error?.message}`, {gameId, character});
        return {ok: false, error: 'Could not remove the player. Try again.'};
    }
}

/** The presence document as the pure rules read it (app/games/[id]/presence.ts): times in ms. */
async function readPresence(gameId: string): Promise<PresenceDoc | null> {
    const snap = await db!.collection(GAME_PRESENCE_COLLECTION).doc(gameId).get();
    return presenceFromStored(snap.data());
}

/**
 * HOST TAKEOVER (docs/plan-multiplayer.md, "E"): only the host's screen runs the table, so
 * a host who walked away leaves everybody waiting. A player takes the table over once the
 * host has been away for HOST_TAKEOVER_AFTER_MS (their presence entry says away, or has
 * gone stale). The first to press wins (a transaction). From then on the new host's screen
 * runs the game, and each AI call the table makes is paid by the new host's account, as it
 * was by the old host's. The OWNER does not change: the game stays in the creator's list,
 * only they can delete it, and they take the table back the same way if the new host leaves
 * the screen. Not a guest, and only an account whose tier may run this game.
 */
export async function takeOverAsHost(gameId: string): Promise<{ ok: true; game: Game } | Refused> {
    try {
        const email = await signedInEmail();
        if (!email || !db || typeof gameId !== 'string') return {ok: false, error: 'Not authenticated'};
        if (isGuestEmail(email)) return {ok: false, error: 'Sign in to run a game.'};
        const before = await getGame(gameId);
        if (!before) return {ok: false, error: 'Game not found'};
        const tier = await getUserTier(email);
        // The host's account carries the table, and a shared game runs on real money only.
        if (!mayShareBill(tier)) return {ok: false, error: HOST_TAKEOVER_PAID_MESSAGE};
        if (!canOpenGameOnTier(before.createdWithTier, tier)) {
            return {ok: false, error: 'This game runs on the Paid tier. Your account cannot run it.'};
        }
        const presence = await readPresence(gameId);
        const gameRef = db.collection('games').doc(gameId);
        const outcome = await db.runTransaction(async tx => {
            const snap = await tx.get(gameRef);
            const game = snap.exists ? await getGame(gameId) : null;
            if (!game) return {error: 'Game not found'};
            const caller = seatFor(game, email);
            if (!caller || !game.seats) return {error: 'You are not a player of this game.'};
            if (caller.host) return {error: 'You already run this game.'};
            // Decided on the host as they are NOW: somebody else may have taken over since the read.
            if (!hostAwayLongEnough(presence, hostCharacterOf(game), Date.now())) {
                return {error: 'The host is at the table.'};
            }
            tx.update(gameRef, {hostEmail: email});
            return {character: caller.character};
        });
        if ('error' in outcome) return {ok: false, error: outcome.error!};
        logger.info(`Host takeover: ${outcome.character} now runs ${gameId}`, {gameId, character: outcome.character});
        const game = await getGame(gameId) as Game;
        // Every screen learns who runs the table: the old host's stops, the new one starts.
        return {ok: true, game: await changedGameForSession(game)};
    } catch (error: any) {
        logger.error(`takeOverAsHost failed: ${error?.message}`, {gameId});
        return {ok: false, error: 'Could not take the game over. Try again.'};
    }
}
