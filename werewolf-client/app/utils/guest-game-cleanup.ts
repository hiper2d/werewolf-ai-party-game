/**
 * Guest games are short-lived (since 2026-12-08): a game still owned by a guest is deleted,
 * with everything under it, after GUEST_GAME_IDLE_MS without a message. Measured that day on
 * 107 stored guest games: 105 had their last message within an hour of creation, the other
 * two within a day, none later; the latest sign-in that took a guest game over came 19 hours
 * after it started. A game stays for 30 days otherwise, and its TTL removes only the game
 * doc: the ~14 MB of copied portraits and recorded speech under it stayed behind.
 *
 * A guest who signs in moves the game to the account (`claimGuest`), so it is no longer a
 * guest game and is never touched here. Pure: the sweep is in app/api/guest-game-cleanup.ts.
 */
import {isGuestEmail} from '@/app/utils/guest';

export const GUEST_GAME_IDLE_MS = 3 * 24 * 60 * 60 * 1000;

/** Every message moves a game's `expireAt` to 30 days after it (addMessageToChatAndSaveToDb). */
export const GAME_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface GuestGameFacts {
    ownerEmail?: string;
    createdAt?: number;
    expireAtMs?: number;
}

/** When the game last changed: the sliding TTL minus its window, else its creation. */
export function lastActivityMs(game: GuestGameFacts): number {
    const fromTtl = typeof game.expireAtMs === 'number' ? game.expireAtMs - GAME_TTL_MS : 0;
    return Math.max(fromTtl, game.createdAt ?? 0);
}

export function isStaleGuestGame(game: GuestGameFacts, now: number): boolean {
    if (!isGuestEmail(game.ownerEmail)) return false;
    const last = lastActivityMs(game);
    return last > 0 && now - last >= GUEST_GAME_IDLE_MS;
}
