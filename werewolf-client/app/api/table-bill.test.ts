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
jest.mock('@/app/api/user-actions', () => ({assertFreeSpendWithinLimit: (email: string) => mockGuard(email)}));
jest.mock('@/app/api/game-live', () => ({GAME_PRESENCE_COLLECTION: 'gamePresence'}));

import {assertTableCanPay, resetTableBillCache} from './table-bill';
import {FreeSpendLimitError} from './errors';
import {isBillBlockError} from '@/app/utils/bill';

const NOW = 1_800_000_000_000;
const shared = () => ({
    ownerEmail: 'host@example.com', humanPlayerName: 'Ann', humanPlayerIsAlive: true,
    bots: [{name: 'Bo', isAlive: true}, {name: 'Cy', isAlive: true}],
    seats: {
        u1: {email: 'host@example.com', character: 'Ann', payer: true, joinedAt: 1},
        u2: {email: 'bo@example.com', character: 'Bo', payer: true, joinedAt: 2},
    },
});
const refusal = () => new FreeSpendLimitError({allowed: false, window: 'day', limitUSD: 2, spentUSD: 2, remainingUSD: 0, resetsAt: NOW} as any, 'account');

beforeEach(() => {
    docs.clear();
    reads.length = 0;
    updates.length = 0;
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
        expect(mockGuard.mock.calls.map(c => c[0])).toEqual(['host@example.com', 'bo@example.com']);
    });

    it('names another payer who cannot pay, and throws the caller\'s own refusal as it is', async () => {
        docs.set('games/g1', shared());
        mockGuard.mockImplementation(async (email: string) => { if (email === 'bo@example.com') throw refusal(); });
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(isBillBlockError(blocked.message)).toBe(true);
        expect(blocked.message).toContain('Bo');
        expect(blocked.message).not.toContain('bo@example.com');

        mockGuard.mockImplementation(async (email: string) => { if (email === 'host@example.com') throw refusal(); });
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).rejects.toBeInstanceOf(FreeSpendLimitError);
    });

    it('holds the game for a Paid payer with an empty balance', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'paid', balance: 0});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(blocked.message).toContain('no free play or balance left');
        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(mockGuard).not.toHaveBeenCalledWith('bo@example.com');
    });

    it('lets a Paid player cover the table: nobody on Free is checked, and the seat learns the tier', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(mockGuard).not.toHaveBeenCalled();
        expect(updates).toEqual([{'seats.u2.paid': true}]);
    });

    it('takes a seat back to Free when its account is no longer Paid', async () => {
        const game: any = shared();
        game.seats.u2.paid = true;
        docs.set('games/g1', game);
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(updates).toEqual([{'seats.u2.paid': false}]);
        expect(mockGuard.mock.calls.map(c => c[0])).toEqual(['host@example.com', 'bo@example.com']);
    });

    it('waits for a lone Paid payer who is away, also when the host is on Free', async () => {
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
        expect(mockGuard).not.toHaveBeenCalled();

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
