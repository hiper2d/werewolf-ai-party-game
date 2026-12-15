import {createSeatInvite, joinGameSeat, readSeatInvite, removeGameSeat, setSeatPayer, takeOverAsHost} from './seat-actions';
import {payersOf} from '@/app/utils/bill';
import {seatsOfGame} from '@/app/api/game-seats';
import {db} from '@/firebase/server';
import {auth} from '@/auth';
import {getGame} from '@/app/api/game-actions';
import {publishGame} from '@/app/api/game-session-view';
import {deleteSeatView} from '@/app/api/game-live';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {Bot, Game, GAME_ROLES, GAME_STATES} from '@/app/api/game-models';

jest.mock('@/firebase/server', () => ({db: {collection: jest.fn(), runTransaction: jest.fn()}}));
jest.mock('firebase-admin', () => ({firestore: {FieldValue: {delete: () => '__DELETE__'}}}));
jest.mock('@/auth', () => ({auth: jest.fn()}));
jest.mock('@/app/api/game-actions', () => ({getGame: jest.fn()}));
jest.mock('@/app/api/game-session-view', () => ({
    publishGame: jest.fn(async () => 1),
    changedGameForSession: jest.fn(async (game: any) => game),
}));
jest.mock('@/app/api/game-live', () => ({deleteSeatView: jest.fn(), writePresenceMembers: jest.fn(), GAME_PRESENCE_COLLECTION: 'gamePresence'}));
// A shared game is a Paid feature (app/utils/bill.ts): every account here is Paid unless a
// test says otherwise with `tiers`.
const mockTiers: Record<string, string> = {};
jest.mock('@/app/api/user-actions', () => ({getUserTier: jest.fn(async (email: string) => mockTiers[email] ?? 'paid')}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()}}));

const HOST = 'host@example.com';
const FRIEND = 'friend@example.com';
const bot = (name: string, over: Partial<Bot> = {}) => ({name, role: GAME_ROLES.VILLAGER, isAlive: true, story: `${name}'s story`, ...over} as Bot);

let stored: Game;
/** The stored presence document: `s[uid] = {at: Timestamp-like, state}`. */
let presence: any;
let writes: any[];
const signIn = (email: string | null) => (auth as jest.Mock).mockResolvedValue(email ? {user: {email}} : null);

beforeEach(() => {
    jest.clearAllMocks();
    writes = [];
    stored = {
        id: 'g1', theme: 'tavern', ownerEmail: HOST, humanPlayerName: 'Ann', humanPlayerRole: GAME_ROLES.VILLAGER,
        gameState: GAME_STATES.DAY_DISCUSSION, currentDay: 1, createdAt: 5,
        bots: [bot('Bo'), bot('Cy'), bot('Dee', {isAlive: false})],
    } as Game;
    (getGame as jest.Mock).mockImplementation(async () => stored);
    presence = null;
    (db!.collection as jest.Mock).mockImplementation((name: string) => ({doc: () => ({
        id: 'g1',
        get: async () => ({data: () => (name === 'gamePresence' ? presence : stored)}),
    })}));
    // The stored doc IS the game here; an update is applied, so a second call sees the first.
    (db!.runTransaction as jest.Mock).mockImplementation(async (run: any) => run({
        get: async () => ({exists: true, data: () => stored}),
        update: (_ref: unknown, data: any) => {
            writes.push(data);
            const next: any = {...stored};
            for (const [key, value] of Object.entries(data)) {
                if (value === '__DELETE__') delete next[key]; else next[key] = value;
            }
            stored = next;
        },
    }));
});

async function invite(character = 'Bo'): Promise<string> {
    signIn(HOST);
    const made = await createSeatInvite('g1', character);
    if (!made.ok) throw new Error(made.error);
    return made.token;
}

describe('inviting a friend into a bot\'s place', () => {
    it('gives the host one link per character', async () => {
        const token = await invite();
        expect(stored.seatInvites).toEqual({[token]: {character: 'Bo', createdAt: expect.any(Number)}});
        expect(await invite()).toBe(token);
        expect(await invite('Cy')).not.toBe(token);
    });

    it('is the host\'s alone, and not a guest\'s', async () => {
        signIn(FRIEND);
        expect(await createSeatInvite('g1', 'Bo')).toEqual({ok: false, error: 'Only the host can invite players.'});
        signIn('guest-11111111-1111-4111-8111-111111111111@guest.aiwerewolf.net');
        expect((await createSeatInvite('g1', 'Bo')).ok).toBe(false);
        expect(writes).toEqual([]);
    });

    it('offers only a living bot, and not during the introductions or after the game', async () => {
        signIn(HOST);
        expect((await createSeatInvite('g1', 'Dee')).ok).toBe(false);
        expect((await createSeatInvite('g1', 'Ann')).ok).toBe(false);
        expect((await createSeatInvite('g1', 'Nobody')).ok).toBe(false);
        stored = {...stored, gameState: GAME_STATES.WELCOME};
        expect((await createSeatInvite('g1', 'Bo')).ok).toBe(false);
        stored = {...stored, gameState: GAME_STATES.GAME_OVER};
        expect((await createSeatInvite('g1', 'Bo')).ok).toBe(false);
    });
});

describe('taking the place', () => {
    it('seats the friend, stores the host\'s seat with it, uses the link up and tells every screen', async () => {
        const token = await invite();
        signIn(FRIEND);
        expect(await readSeatInvite('g1', token)).toMatchObject({ok: true, alreadySeated: false, invite: {character: 'Bo', story: 'Bo\'s story', players: 4}});

        expect(await joinGameSeat('g1', token)).toEqual({ok: true});

        expect(stored.seats).toEqual({
            [firebaseUidForEmail(HOST)]: {email: HOST, character: 'Ann', payer: true, joinedAt: 5},
            [firebaseUidForEmail(FRIEND)]: {email: FRIEND, character: 'Bo', payer: true, joinedAt: expect.any(Number)},
        });
        expect((stored as any).seatEmails).toEqual([HOST, FRIEND]);
        expect(stored.seatInvites).toEqual({});
        expect(publishGame).toHaveBeenCalledTimes(1);
    });

    it('works once: the second person is told the link no longer works', async () => {
        const token = await invite();
        signIn(FRIEND);
        await joinGameSeat('g1', token);
        signIn('late@example.com');
        expect(await joinGameSeat('g1', token)).toEqual({ok: false, error: expect.stringContaining('no longer works')});
        expect(Object.keys(stored.seats!)).toHaveLength(2);
    });

    it('does not seat one account twice, a guest, or anybody with a wrong link', async () => {
        const token = await invite();
        const second = await invite('Cy');
        signIn(FRIEND);
        await joinGameSeat('g1', token);
        expect(await joinGameSeat('g1', second)).toEqual({ok: true});
        expect(Object.values(stored.seats!).map(seat => seat.character)).toEqual(['Ann', 'Bo']);
        signIn('guest-11111111-1111-4111-8111-111111111111@guest.aiwerewolf.net');
        expect((await joinGameSeat('g1', second)).ok).toBe(false);
        signIn('late@example.com');
        expect((await joinGameSeat('g1', 'made-up')).ok).toBe(false);
        signIn(null);
        expect((await joinGameSeat('g1', second)).ok).toBe(false);
    });

    it('refuses a place whose bot died while the link was out', async () => {
        const token = await invite();
        stored = {...stored, bots: stored.bots.map(b => b.name === 'Bo' ? {...b, isAlive: false} : b)};
        signIn(FRIEND);
        expect((await joinGameSeat('g1', token)).ok).toBe(false);
        expect((await readSeatInvite('g1', token)).ok).toBe(false);
    });
});

describe('leaving and being removed', () => {
    async function seated() {
        const token = await invite();
        signIn(FRIEND);
        await joinGameSeat('g1', token);
    }

    it('the host removes a player: the game is solo again and their view is deleted', async () => {
        await seated();
        signIn(HOST);
        expect((await removeGameSeat('g1', 'Bo')).ok).toBe(true);
        expect(stored.seats).toBeUndefined();
        expect((stored as any).seatEmails).toBeUndefined();
        expect(deleteSeatView).toHaveBeenCalledWith('g1', firebaseUidForEmail(FRIEND));
    });

    it('a player leaves on their own and gets no game back', async () => {
        await seated();
        signIn(FRIEND);
        expect(await removeGameSeat('g1', 'Bo')).toEqual({ok: true, game: null});
        expect(stored.seats).toBeUndefined();
    });

    it('keeps the other players when one of three leaves', async () => {
        await seated();
        const second = await invite('Cy');
        signIn('third@example.com');
        await joinGameSeat('g1', second);
        signIn(HOST);
        await removeGameSeat('g1', 'Bo');
        expect(Object.values(stored.seats!).map(seat => seat.character)).toEqual(['Ann', 'Cy']);
        expect((stored as any).seatEmails).toEqual([HOST, 'third@example.com']);
    });

    it('nobody removes the host, and a player removes only themselves', async () => {
        await seated();
        const second = await invite('Cy');
        signIn('third@example.com');
        await joinGameSeat('g1', second);
        expect((await removeGameSeat('g1', 'Bo')).ok).toBe(false);
        expect((await removeGameSeat('g1', 'Ann')).ok).toBe(false);
        signIn(HOST);
        expect((await removeGameSeat('g1', 'Ann')).ok).toBe(false);
        expect(Object.keys(stored.seats!)).toHaveLength(3);
    });
});

describe('who shares the bill', () => {
    async function seated() {
        const token = await invite();
        signIn(FRIEND);
        await joinGameSeat('g1', token);
    }

    afterEach(() => { for (const email of Object.keys(mockTiers)) delete mockTiers[email]; });

    it('a Free friend joins off the bill, and the host cannot put them on it', async () => {
        mockTiers[FRIEND] = 'free';
        await seated();
        expect(Object.values(stored.seats!).map(seat => [seat.character, seat.payer])).toEqual([['Ann', true], ['Bo', false]]);
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann']);
        signIn(HOST);
        expect(await setSeatPayer('g1', 'Bo', true)).toEqual({ok: false, error: 'Bo plays on a Free account. Only Paid accounts share the bill.'});
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann']);
        // Once they have added money the host can.
        mockTiers[FRIEND] = 'paid';
        expect((await setSeatPayer('g1', 'Bo', true)).ok).toBe(true);
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann', 'Bo']);
    });

    it('a Free account cannot invite: playing with friends is part of Paid', async () => {
        mockTiers[HOST] = 'free';
        signIn(HOST);
        expect(await createSeatInvite('g1', 'Bo')).toEqual({ok: false, error: 'Playing with friends is part of Paid. Add a balance on your profile page to invite players.'});
        expect(stored.seatInvites ?? {}).toEqual({});
    });

    it('a Paid friend is on the bill on joining; the host takes a player off and puts them back', async () => {
        await seated();
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann', 'Bo']);
        signIn(HOST);
        expect((await setSeatPayer('g1', 'Bo', false)).ok).toBe(true);
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann']);
        expect(Object.values(stored.seats!).map(seat => seat.character)).toEqual(['Ann', 'Bo']);
        expect((await setSeatPayer('g1', 'Bo', true)).ok).toBe(true);
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann', 'Bo']);
    });

    it('only the host decides, and never about themselves', async () => {
        await seated();
        signIn(FRIEND);
        expect(await setSeatPayer('g1', 'Bo', false)).toEqual({ok: false, error: 'Only the host decides who shares the bill.'});
        signIn(HOST);
        expect(await setSeatPayer('g1', 'Ann', false)).toEqual({ok: false, error: 'The host always shares the bill.'});
        expect(await setSeatPayer('g1', 'Cy', false)).toEqual({ok: false, error: 'No such player in this game.'});
        expect(payersOf(stored).map(p => p.character)).toEqual(['Ann', 'Bo']);
    });
});

describe('host takeover', () => {
    const THIRD = 'third@example.com';
    const at = (msAgo: number) => ({toMillis: () => Date.now() - msAgo});
    /** Ann (the owner) hosts, the friend plays Bo, a third player Cy. */
    async function table(hostEntry?: {msAgo: number; state: 'here' | 'away'}) {
        const first = await invite();
        signIn(FRIEND);
        await joinGameSeat('g1', first);
        const second = await invite('Cy');
        signIn(THIRD);
        await joinGameSeat('g1', second);
        presence = {
            members: {[firebaseUidForEmail(HOST)]: 'Ann', [firebaseUidForEmail(FRIEND)]: 'Bo', [firebaseUidForEmail(THIRD)]: 'Cy'},
            s: hostEntry ? {[firebaseUidForEmail(HOST)]: {at: at(hostEntry.msAgo), state: hostEntry.state}} : {},
        };
    }

    it('is refused while the host is at the table, or has only just left', async () => {
        await table({msAgo: 10_000, state: 'here'});
        signIn(FRIEND);
        expect(await takeOverAsHost('g1')).toEqual({ok: false, error: 'The host is at the table.'});
        presence.s[firebaseUidForEmail(HOST)] = {at: at(60_000), state: 'away'};
        expect((await takeOverAsHost('g1')).ok).toBe(false);
        expect(stored.hostEmail).toBeUndefined();
    });

    it('goes to the first player who asks once the host has been away two minutes', async () => {
        await table({msAgo: 130_000, state: 'away'});
        signIn(FRIEND);
        expect((await takeOverAsHost('g1')).ok).toBe(true);
        expect(stored.hostEmail).toBe(FRIEND);
        expect(stored.ownerEmail).toBe(HOST);
        expect(seatsOfGame(stored).filter(seat => seat.host).map(seat => seat.character)).toEqual(['Bo']);
        // The second to press is too late: the new host is not away.
        presence.s[firebaseUidForEmail(FRIEND)] = {at: at(1_000), state: 'here'};
        signIn(THIRD);
        expect((await takeOverAsHost('g1')).ok).toBe(false);
        expect(stored.hostEmail).toBe(FRIEND);
    });

    it('counts a host whose page stopped reporting, and one who never opened the game', async () => {
        await table({msAgo: 200_000, state: 'here'});
        signIn(FRIEND);
        expect((await takeOverAsHost('g1')).ok).toBe(true);
        delete (stored as any).hostEmail;
        presence.s = {};
        expect((await takeOverAsHost('g1')).ok).toBe(true);
    });

    it('the owner takes the table back the same way, and gets it back when the new host leaves', async () => {
        await table({msAgo: 130_000, state: 'away'});
        signIn(FRIEND);
        await takeOverAsHost('g1');
        presence.s[firebaseUidForEmail(FRIEND)] = {at: at(1_000), state: 'here'};
        signIn(HOST);
        expect((await takeOverAsHost('g1')).ok).toBe(false);
        // The new host leaves the game: the owner hosts again.
        signIn(FRIEND);
        expect((await removeGameSeat('g1', 'Bo')).ok).toBe(true);
        expect(stored.hostEmail).toBeUndefined();
        expect(seatsOfGame(stored).filter(seat => seat.host).map(seat => seat.character)).toEqual(['Ann']);
    });

    it('the new host can remove a player but never the owner; a guest or a stranger cannot take over', async () => {
        await table({msAgo: 130_000, state: 'away'});
        signIn(FRIEND);
        await takeOverAsHost('g1');
        expect((await removeGameSeat('g1', 'Ann')).ok).toBe(false);
        expect((await removeGameSeat('g1', 'Cy')).ok).toBe(true);
        signIn('stranger@example.com');
        expect((await takeOverAsHost('g1')).ok).toBe(false);
        signIn('guest-1@guest.aiwerewolf.net');
        expect((await takeOverAsHost('g1')).ok).toBe(false);
    });

    it('is refused to a Free account: only a Paid account runs a game with friends', async () => {
        await table({msAgo: 130_000, state: 'away'});
        mockTiers[FRIEND] = 'free';
        try {
            signIn(FRIEND);
            expect(await takeOverAsHost('g1')).toEqual({ok: false, error: 'Only a Paid account can run a game with friends. Add a balance on your profile page to take it over.'});
            expect(stored.hostEmail).toBeUndefined();
        } finally {
            delete mockTiers[FRIEND];
        }
    });
});
