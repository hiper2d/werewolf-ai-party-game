import {assertMayCreateCustomGame, markFreeCustomGameUsed, readFreeCustomGame} from './custom-game';
import {CUSTOM_GAME_USED_MESSAGE} from '@/app/utils/custom-game';
import {db} from '@/firebase/server';

jest.mock('@/firebase/server', () => ({db: {collection: jest.fn()}}));
jest.mock('@/app/utils/logger', () => ({logger: {warn: jest.fn(), info: jest.fn(), error: jest.fn()}}));

function userDoc(data: Record<string, unknown> | undefined) {
    const set = jest.fn().mockResolvedValue(undefined);
    const get = jest.fn().mockResolvedValue({data: () => data});
    (db!.collection as jest.Mock).mockReturnValue({doc: jest.fn().mockReturnValue({get, set})});
    return {get, set};
}

describe('the one free custom game on the account', () => {
    it('reads no mark from an account that never made one, also one from before the change', async () => {
        userDoc({tier: 'free', madeOwnGame: true});
        expect(await readFreeCustomGame('a@x')).toBeNull();
        await expect(assertMayCreateCustomGame('a@x', 'free')).resolves.toBeUndefined();
    });

    it('refuses a Free account that has the mark', async () => {
        userDoc({freeCustomGame: {gameId: 'g1', at: 5}});
        expect(await readFreeCustomGame('a@x')).toEqual({gameId: 'g1', at: 5});
        await expect(assertMayCreateCustomGame('a@x', 'free')).rejects.toThrow(CUSTOM_GAME_USED_MESSAGE);
    });

    it('does not read the account of a Paid player', async () => {
        const {get} = userDoc({freeCustomGame: {gameId: 'g1', at: 5}});
        await expect(assertMayCreateCustomGame('a@x', 'paid')).resolves.toBeUndefined();
        expect(get).not.toHaveBeenCalled();
    });

    it('writes the mark with the game', async () => {
        const {set} = userDoc({});
        await markFreeCustomGameUsed('a@x', 'g7');
        expect(set).toHaveBeenCalledWith({freeCustomGame: {gameId: 'g7', at: expect.any(Number)}}, {merge: true});
    });

    it('a failed write does not throw: the game exists', async () => {
        const {set} = userDoc({});
        set.mockRejectedValue(new Error('down'));
        await expect(markFreeCustomGameUsed('a@x', 'g7')).resolves.toBeUndefined();
    });
});
