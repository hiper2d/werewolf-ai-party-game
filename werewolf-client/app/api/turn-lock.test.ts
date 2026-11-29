/**
 * The game's turn lock (turn-lock.ts) against a small in-memory game doc: one holder at a
 * time, a second request waits, a dead holder's lock is taken over, and a release only
 * gives back one's own lock.
 */
let stored: Record<string, any> | null;

jest.mock('@/firebase/server', () => {
    const ref = {};
    return {
        db: {
            collection: () => ({doc: () => ref}),
            runTransaction: async (run: any) => run({
                get: async () => ({exists: stored !== null, data: () => stored}),
                update: (_ref: unknown, data: Record<string, any>) => { stored = {...stored, ...data}; },
            }),
        },
    };
});
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn()}}));

import {acquireTurnLock, oneStepAtATime, releaseTurnLock, TURN_LOCK_TTL_MS} from './turn-lock';

beforeEach(() => { stored = {gameState: 'DAY_DISCUSSION'}; });

describe('turn lock', () => {
    it('is taken by the first request and given back', async () => {
        const lock = await acquireTurnLock('g');
        expect(lock).toMatchObject({waited: false});
        expect(stored!.turnLock.id).toBe(lock!.id);
        await releaseTurnLock('g', lock!);
        expect(stored!.turnLock).toBeNull();
    });

    it('makes a second request wait until the first gives it back', async () => {
        const first = await acquireTurnLock('g');
        const second = acquireTurnLock('g', 1000, 10);
        setTimeout(() => void releaseTurnLock('g', first!), 40);
        const lock = await second;
        expect(lock).toMatchObject({waited: true});
        expect(stored!.turnLock.id).toBe(lock!.id);
    });

    it('gives up after the wait when the lock is still held', async () => {
        await acquireTurnLock('g');
        expect(await acquireTurnLock('g', 50, 10)).toBeNull();
    });

    it('takes over a lock whose holder died', async () => {
        stored!.turnLock = {id: 'dead', at: Date.now() - TURN_LOCK_TTL_MS - 1};
        const lock = await acquireTurnLock('g', 50, 10);
        expect(lock).toMatchObject({waited: false});
    });

    it('does not give back a lock that was taken over', async () => {
        const mine = await acquireTurnLock('g');
        stored!.turnLock = {id: 'someone-else', at: Date.now()};
        await releaseTurnLock('g', mine!);
        expect(stored!.turnLock.id).toBe('someone-else');
    });

    it('runs two requests for one game one after the other', async () => {
        const order: string[] = [];
        const step = oneStepAtATime('step', async () => null, async (_gameId: string, name: string) => {
            order.push(`${name} starts`);
            await new Promise(resolve => setTimeout(resolve, 30));
            order.push(`${name} ends`);
            return {game: {} as any, messages: []};
        });
        await Promise.all([step('g', 'first'), new Promise(resolve => setTimeout(resolve, 5)).then(() => step('g', 'second'))]);
        expect(order).toEqual(['first starts', 'first ends', 'second starts', 'second ends']);
        expect(stored!.turnLock).toBeNull();
    });

    it('gives the lock back when the step throws', async () => {
        const step = oneStepAtATime('step', async () => null, async () => { throw new Error('model failed'); });
        await expect(step('g')).rejects.toThrow('model failed');
        expect(stored!.turnLock).toBeNull();
    });
});
