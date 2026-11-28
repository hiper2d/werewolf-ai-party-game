import {awayCharacters, PRESENCE_STALE_MS, PresenceDoc} from './presence';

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
