import {GAME_TTL_MS, GUEST_GAME_IDLE_MS, isStaleGuestGame, lastActivityMs} from './guest-game-cleanup';

const GUEST = 'guest-0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d@guest.aiwerewolf.net';
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

describe('guest game cleanup rule', () => {
    it('reads the last activity from the sliding TTL', () => {
        expect(lastActivityMs({createdAt: NOW - 10 * DAY, expireAtMs: NOW - 2 * DAY + GAME_TTL_MS})).toBe(NOW - 2 * DAY);
        expect(lastActivityMs({createdAt: NOW - DAY})).toBe(NOW - DAY);
    });

    it('deletes a guest game idle for the window, keeps a recent one', () => {
        expect(isStaleGuestGame({ownerEmail: GUEST, createdAt: NOW - 5 * DAY, expireAtMs: NOW - GUEST_GAME_IDLE_MS + GAME_TTL_MS}, NOW)).toBe(true);
        expect(isStaleGuestGame({ownerEmail: GUEST, createdAt: NOW - 5 * DAY, expireAtMs: NOW - DAY + GAME_TTL_MS}, NOW)).toBe(false);
    });

    it('never touches an account game or an odd owner', () => {
        const old = {createdAt: NOW - 20 * DAY, expireAtMs: NOW - 20 * DAY + GAME_TTL_MS};
        expect(isStaleGuestGame({...old, ownerEmail: 'someone@gmail.com'}, NOW)).toBe(false);
        expect(isStaleGuestGame({...old, ownerEmail: 'guest-x@guest.aiwerewolf.net'}, NOW)).toBe(false);
        expect(isStaleGuestGame({...old, ownerEmail: undefined}, NOW)).toBe(false);
    });

    it('keeps a game with no dates', () => {
        expect(isStaleGuestGame({ownerEmail: GUEST}, NOW)).toBe(false);
    });
});
