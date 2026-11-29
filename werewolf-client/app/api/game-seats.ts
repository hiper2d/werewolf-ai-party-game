import type {Game, GameSeat} from '@/app/api/game-models';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {hostEmailOf} from '@/app/utils/cast';

/**
 * Who sits at a game's table (docs/plan-multiplayer.md, "B. Seats"). A SEAT is a human's
 * place: an account and the character it plays. The ONE place that answers "may this
 * account touch this game" and "whom do we publish to"; nothing else compares emails.
 *
 * Seats are STORED only on a shared game (`game.seats`, keyed by the account's Firebase
 * uid). A game without them has exactly one, derived on every read: the owner playing the
 * human character. So a solo game, a game from before seats, and a guest's game that moved
 * to an account (`claimGuest` rewrites `ownerEmail`) need no migration and cannot drift.
 *
 * The HOST is the seat that runs the table: the owner's, unless another seat took the
 * table over while the owner was away (`hostEmail`, read through `hostEmailOf`). The owner
 * stays the owner: the list, deleting the game and its tier follow `ownerEmail`.
 *
 * NOT a 'use server' file, and server only (the uid is a keyed-by-email hash).
 */
type Seated = Pick<Game, 'ownerEmail' | 'humanPlayerName' | 'seats' | 'createdAt'> & Pick<Partial<Game>, 'hostEmail'>;

export interface SeatOfGame extends GameSeat {
    uid: string;
    host: boolean;
}

const sameAccount = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Every seat of the game. Empty only for a game from before owners were stored. */
export function seatsOfGame(game: Seated): SeatOfGame[] {
    const stored = game.seats && Object.keys(game.seats).length > 0 ? game.seats : null;
    if (stored) {
        const hostEmail = hostEmailOf(game);
        return Object.entries(stored).map(([uid, seat]) => ({
            ...seat, uid, host: !!hostEmail && sameAccount(seat.email, hostEmail),
        }));
    }
    if (!game.ownerEmail) return [];
    return [{
        uid: firebaseUidForEmail(game.ownerEmail),
        email: game.ownerEmail,
        character: game.humanPlayerName,
        payer: true,
        joinedAt: game.createdAt || 0,
        host: true,
    }];
}

/**
 * The seat an account holds, or null. A game from before owners were stored belongs to
 * whoever can open it, as it always has: they get the host's seat.
 */
export function seatFor(game: Seated, email: string | null | undefined): SeatOfGame | null {
    if (!email || !game) return null;
    const seats = seatsOfGame(game);
    if (seats.length === 0) {
        return {uid: firebaseUidForEmail(email), email, character: game.humanPlayerName, payer: true, joinedAt: game.createdAt || 0, host: true};
    }
    return seats.find(seat => sameAccount(seat.email, email)) ?? null;
}

/**
 * The seat an action is taken from. Every action a PERSON takes (a message, a vote, a
 * night action) is taken as the caller's own character, never as "the human player":
 * with several people at the table that is whoever asked.
 */
export function actingSeat(game: Seated, email: string | null | undefined): SeatOfGame {
    const seat = seatFor(game, email);
    if (!seat) throw new Error('You do not have access to this game');
    return seat;
}
