/** The check before the table spends: every payer of a shared game must be there and able to pay. */
const docs = new Map<string, Record<string, any> | undefined>();
const reads: string[] = [];
const updates: Record<string, any>[] = [];
jest.mock('@/firebase/server', () => ({
    db: {
        collection: (name: string) => ({
            doc: (id: string) => ({
                update: async (data: Record<string, any>) => { updates.push(data); },
                get: async () => {
                    reads.push(`${name}/${id}`);
                    return {exists: docs.has(`${name}/${id}`), data: () => docs.get(`${name}/${id}`)};
                },
            }),
        }),
    },
}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()}}));
const mockGuard = jest.fn(async (_email: string) => undefined as void);
const quietly: string[] = [];
jest.mock('@/app/api/user-actions', () => ({assertFreeSpendWithinLimit: (email: string, _now?: number, options?: {quiet?: boolean}) => {
    if (options?.quiet) quietly.push(email);
    return mockGuard(email);
}}));
jest.mock('@/app/api/game-live', () => ({GAME_PRESENCE_COLLECTION: 'gamePresence'}));

import {assertTableCanPay, resetTableBillCache} from './table-bill';
import {FreeSpendLimitError} from './errors';
import {billBlockCharacter, isBillBlockError, TABLE_OUT_MESSAGE} from '@/app/utils/bill';

const NOW = 1_800_000_000_000;
const shared = () => ({
    ownerEmail: 'host@example.com', humanPlayerName: 'Ann', humanPlayerIsAlive: true,
    bots: [{name: 'Bo', isAlive: true}, {name: 'Cy', isAlive: true}],
    seats: {
        u1: {email: 'host@example.com', character: 'Ann', payer: true, joinedAt: 1},
        u2: {email: 'bo@example.com', character: 'Bo', payer: true, joinedAt: 2},
    },
});
const refusal = (scope: 'account' | 'global' = 'account') => new FreeSpendLimitError({allowed: false, window: 'day', limitUSD: 2, spentUSD: 2, remainingUSD: 0, resetsAt: NOW} as any, scope);
const refuse = (...emails: string[]) => mockGuard.mockImplementation(async (email: string) => { if (emails.includes(email)) throw refusal(); });

beforeEach(() => {
    docs.clear();
    reads.length = 0;
    updates.length = 0;
    quietly.length = 0;
    mockGuard.mockReset();
    mockGuard.mockResolvedValue(undefined);
    resetTableBillCache();
    docs.set('users/host@example.com', {tier: 'free'});
    docs.set('users/bo@example.com', {tier: 'free'});
    docs.set('gamePresence/g1', {s: {u2: {at: {toMillis: () => NOW - 1000}, state: 'here'}}});
});

describe('assertTableCanPay', () => {
    it('is the one account\'s own guard without a game and in a solo game, which is then not read again for a while', async () => {
        await assertTableCanPay(undefined, 'host@example.com', NOW);
        docs.set('games/solo', {ownerEmail: 'host@example.com', humanPlayerName: 'Ann', bots: []});
        await assertTableCanPay('solo', 'host@example.com', NOW);
        await assertTableCanPay('solo', 'host@example.com', NOW + 1000);
        expect(mockGuard.mock.calls).toEqual([['host@example.com'], ['host@example.com'], ['host@example.com']]);
        expect(reads.filter(r => r === 'games/solo')).toHaveLength(1);
    });

    it('checks every payer of a shared game', async () => {
        docs.set('games/g1', shared());
        await assertTableCanPay('g1', 'host@example.com', NOW);
        expect(new Set(mockGuard.mock.calls.map(c => c[0]))).toEqual(new Set(['host@example.com', 'bo@example.com']));
    });

    it('lets the others pay for whoever has run out, and takes them back after the reset', async () => {
        for (const [email, uid] of [['host@example.com', 'u1'], ['bo@example.com', 'u2']]) {
            const game: any = shared();
            docs.set('games/g1', game);
            updates.length = 0;
            refuse(email);
            await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
            expect(updates).toEqual([{[`seats.${uid}.spent`]: true}]);
            // The next turn writes nothing new; after the reset they pay again.
            game.seats[uid].spent = true;
            updates.length = 0;
            await assertTableCanPay('g1', 'host@example.com', NOW);
            expect(updates).toEqual([]);
            refuse();
            await assertTableCanPay('g1', 'host@example.com', NOW);
            expect(updates).toEqual([{[`seats.${uid}.spent`]: false}]);
        }
        // Asked quietly: nobody was turned away, so no refusal is counted.
        expect(quietly).toHaveLength(mockGuard.mock.calls.length);
    });

    it('does the same for a Paid player with an empty balance, and splits with one who has money', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'paid', balance: 0});
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(updates).toEqual([{'seats.u2.spent': true}]);
        updates.length = 0;
        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(updates).toEqual([]);
        expect(mockGuard).not.toHaveBeenCalledWith('bo@example.com');
        expect(mockGuard).toHaveBeenCalledWith('host@example.com');
    });

    it('stops when nobody on the bill has anything left, in words every seat may read', async () => {
        const game: any = shared();
        docs.set('games/g1', game);
        refuse('host@example.com', 'bo@example.com');
        const out = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(out.message).toBe(TABLE_OUT_MESSAGE);
        expect(isBillBlockError(out.message)).toBe(true);
        expect(billBlockCharacter(out.message)).toBeNull();
        // A dead friend is not on the bill, so a host with nothing left is the last one.
        game.bots[0].isAlive = false;
        refuse('host@example.com');
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).rejects.toThrow(TABLE_OUT_MESSAGE);
    });

    it('keeps the platform\'s own words when the shared daily pool is empty', async () => {
        docs.set('games/g1', shared());
        mockGuard.mockImplementation(async () => { throw refusal('global'); });
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).rejects.toMatchObject({scope: 'global'});
    });

    it('does not wait for an away player who has nothing left to pay with', async () => {
        docs.set('games/g1', shared());
        docs.set('gamePresence/g1', {s: {u2: {at: {toMillis: () => NOW - 700_000}, state: 'away'}}});
        refuse('bo@example.com');
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
    });

    it('waits for a Paid payer who is away, but for nobody once the game is over', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        docs.set('gamePresence/g1', {s: {u2: {at: {toMillis: () => NOW - 700_000}, state: 'away'}}});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(blocked.message).toContain('have been away');
        // Once the game is over nobody is waited for.
        for (const gameState of ['GAME_OVER', 'AFTER_GAME_DISCUSSION']) {
            docs.set('games/g1', {...shared(), gameState});
            await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        }
    });

    it('holds the game for a payer who has been away, until the host takes them off the bill', async () => {
        const game = shared();
        docs.set('games/g1', game);
        docs.set('gamePresence/g1', {s: {u2: {at: {toMillis: () => NOW - 700_000}, state: 'away'}}});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(blocked.message).toContain('have been away');

        mockGuard.mockClear();
        game.seats.u2.payer = false;
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(mockGuard.mock.calls.map(c => c[0])).toEqual(['host@example.com']);
    });

    it('does not take anybody for away when presence cannot be read', async () => {
        docs.set('games/g1', shared());
        docs.delete('gamePresence/g1');
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
    });
});
