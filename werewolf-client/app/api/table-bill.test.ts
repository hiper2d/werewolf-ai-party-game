/** The check before the table spends: every payer of a shared game must be there and able to pay. */
const docs = new Map<string, Record<string, any> | undefined>();
const reads: string[] = [];
jest.mock('@/firebase/server', () => ({
    db: {
        collection: (name: string) => ({
            doc: (id: string) => ({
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
import {isInsufficientBalanceError} from './errors';
import {isBillBlockError, SHARED_GAME_NEEDS_BALANCE_MESSAGE} from '@/app/utils/bill';

const NOW = 1_800_000_000_000;
const shared = () => ({
    ownerEmail: 'host@example.com', humanPlayerName: 'Ann', humanPlayerIsAlive: true,
    bots: [{name: 'Bo', isAlive: true}, {name: 'Cy', isAlive: true}],
    seats: {
        u1: {email: 'host@example.com', character: 'Ann', payer: true, joinedAt: 1},
        u2: {email: 'bo@example.com', character: 'Bo', payer: true, joinedAt: 2},
    },
});

beforeEach(() => {
    docs.clear();
    reads.length = 0;
    mockGuard.mockReset();
    mockGuard.mockResolvedValue(undefined);
    resetTableBillCache();
    docs.set('users/host@example.com', {tier: 'paid', balance: 5});
    docs.set('users/bo@example.com', {tier: 'paid', balance: 5});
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

    // A shared game runs on real money only: every payer must be Paid with a balance, and
    // nobody's free allowance is checked.
    it('passes when every payer of a shared game is Paid with a balance, and asks no free-limit guard', async () => {
        docs.set('games/g1', shared());
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(mockGuard).not.toHaveBeenCalled();
        expect(reads).toEqual(expect.arrayContaining(['users/host@example.com', 'users/bo@example.com']));
    });

    it('names another payer whose balance is empty, and throws the caller\'s own refusal as it is', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'paid', balance: 0});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(isBillBlockError(blocked.message)).toBe(true);
        expect(blocked.message).toContain('Bo');
        expect(blocked.message).toContain('no balance left');
        expect(blocked.message).not.toContain('bo@example.com');

        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        docs.set('users/host@example.com', {tier: 'paid', balance: 0});
        const own = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(isBillBlockError(own.message)).toBe(false);
        expect(isInsufficientBalanceError(own.message)).toBe(true);
    });

    it('holds the game for a payer on a Free account: the host as their own refusal, another as a named line', async () => {
        docs.set('games/g1', shared());
        docs.set('users/bo@example.com', {tier: 'free'});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(isBillBlockError(blocked.message)).toBe(true);
        expect(blocked.message).toContain('Bo');

        docs.set('users/bo@example.com', {tier: 'paid', balance: 3});
        docs.set('users/host@example.com', {tier: 'free'});
        const own = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(own.message).toBe(SHARED_GAME_NEEDS_BALANCE_MESSAGE);
        expect(isInsufficientBalanceError(own.message)).toBe(true);
        // Asked by the joined player's request (the routing of their message), the host is named.
        const seen = await assertTableCanPay('g1', 'bo@example.com', NOW).catch(e => e);
        expect(isBillBlockError(seen.message)).toBe(true);
        expect(seen.message).toContain('Ann');
        expect(mockGuard).not.toHaveBeenCalled();
    });

    it('a Free friend off the bill holds nothing up', async () => {
        const game = shared();
        game.seats.u2.payer = false;
        docs.set('games/g1', game);
        docs.set('users/bo@example.com', {tier: 'free'});
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
    });

    it('holds the game for a payer who has been away, until the host takes them off the bill', async () => {
        const game = shared();
        docs.set('games/g1', game);
        docs.set('gamePresence/g1', {s: {u2: {at: {toMillis: () => NOW - 300_000}, state: 'away'}}});
        const blocked = await assertTableCanPay('g1', 'host@example.com', NOW).catch(e => e);
        expect(blocked.message).toContain('have been away');
        expect(mockGuard).not.toHaveBeenCalled();

        game.seats.u2.payer = false;
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
        expect(mockGuard).not.toHaveBeenCalled();
    });

    it('does not take anybody for away when presence cannot be read', async () => {
        docs.set('games/g1', shared());
        docs.delete('gamePresence/g1');
        await expect(assertTableCanPay('g1', 'host@example.com', NOW)).resolves.toBeUndefined();
    });
});
