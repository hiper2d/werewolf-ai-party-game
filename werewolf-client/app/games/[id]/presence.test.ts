import {awayCharacters, PRESENCE_STALE_MS, PresenceDoc, awayFor, hostAwayLongEnough, HOST_TAKEOVER_AFTER_MS} from './presence';

const NOW = 1_800_000_000_000;
const doc = (s: PresenceDoc['s']): PresenceDoc => ({members: {me: 'Host', a: 'Alice', b: 'Bob'}, s});

describe('who is away from the table', () => {
    test('a player who says here, recently, is at the table', () => {
        expect(awayCharacters(doc({a: {at: NOW - 1000, state: 'here'}, b: {at: NOW - 59_000, state: 'here'}}), 'me', NOW)).toEqual([]);
    });

    test('a hidden tab is away at once', () => {
        expect(awayCharacters(doc({a: {at: NOW - 1000, state: 'away'}, b: {at: NOW, state: 'here'}}), 'me', NOW)).toEqual(['Alice']);
    });

    test('a page that stopped reporting is away though its last word was here', () => {
        expect(awayCharacters(doc({a: {at: NOW - PRESENCE_STALE_MS - 1, state: 'here'}, b: {at: NOW, state: 'here'}}), 'me', NOW)).toEqual(['Alice']);
    });

    test('a member who never opened the game is away', () => {
        expect(awayCharacters(doc({b: {at: NOW, state: 'here'}}), 'me', NOW)).toEqual(['Alice']);
    });

    test('the viewer is never listed, and a write still on its way counts as here', () => {
        expect(awayCharacters(doc({me: {at: NOW - 999_999, state: 'away'}, a: {at: null, state: 'here'}, b: {at: NOW, state: 'here'}}), 'me', NOW)).toEqual([]);
    });

    test('no document, nobody marked', () => {
        expect(awayCharacters(null, 'me', NOW)).toEqual([]);
    });
});

describe('how long the host has been away (host takeover)', () => {
    const now = 1_000_000_000;
    const doc = (entry?: {at: number | null; state: 'here' | 'away'}): PresenceDoc => ({
        members: {h: 'Ann', f: 'Bo'},
        s: entry ? {h: entry} : {},
    });
    it('is zero for a host who is here, and while their write is on its way', () => {
        expect(awayFor(doc({at: now - 30_000, state: 'here'}), 'Ann', now)).toBe(0);
        expect(awayFor(doc({at: null, state: 'away'}), 'Ann', now)).toBe(0);
        expect(awayFor(null, 'Ann', now)).toBe(0);
        expect(awayFor(doc(), 'Nobody', now)).toBe(0);
    });
    it('counts from the last report of a host who said away or stopped reporting', () => {
        expect(awayFor(doc({at: now - 50_000, state: 'away'}), 'Ann', now)).toBe(50_000);
        expect(awayFor(doc({at: now - 200_000, state: 'here'}), 'Ann', now)).toBe(200_000);
        expect(awayFor(doc(), 'Ann', now)).toBe(Infinity);
    });
    it('allows a takeover only after the full wait', () => {
        expect(hostAwayLongEnough(doc({at: now - HOST_TAKEOVER_AFTER_MS + 1, state: 'away'}), 'Ann', now)).toBe(false);
        expect(hostAwayLongEnough(doc({at: now - HOST_TAKEOVER_AFTER_MS, state: 'away'}), 'Ann', now)).toBe(true);
        expect(hostAwayLongEnough(doc(), 'Ann', now)).toBe(true);
    });
});
