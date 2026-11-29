import {randomUUID} from 'crypto';
import {db} from '@/firebase/server';
import {logger} from '@/app/utils/logger';
import {Game, GameActionResponse} from '@/app/api/game-models';
import {staleActionNoOp} from '@/app/api/action-guards';

/**
 * ONE STEP OF A GAME AT A TIME (since 2026-11-29). The steps that ask a model for a game
 * (a bot's introduction, reply, vote, night action, the end-of-day notes) are started by the
 * page, one request per step, and the page holds its own lock. That lock does not cover a
 * second page: the host's page reloaded, or open in two tabs, while a bot was answering sent
 * a second request for the same bot, and the bot was asked, billed and shown twice (found in
 * production: one bot answered twice in a row, the two requests 0.2 s apart).
 *
 * The lock is a field on the game doc, `turnLock = {id, at}`, taken and given back in
 * transactions. A second request WAITS for the first and then runs on the game as the first
 * left it, so it does the next step or, when nothing is left to do, the action's own
 * stale-call checks make it a no-op. Not a 'use server' file: these are not client calls.
 *
 * The holder can die without giving the lock back (a killed function), so a lock older than
 * TURN_LOCK_TTL_MS is taken over (longer than the 240 s a story call may take). A step that
 * honestly runs longer than that loses its protection, nothing else.
 */
export const TURN_LOCK_TTL_MS = 270_000;
/** How long a second request waits before it gives up and returns the game as it is. */
export const TURN_LOCK_WAIT_MS = 75_000;
const TURN_LOCK_POLL_MS = 1_000;

export interface TurnLock {
    id: string;
    /** The lock was held by another request first: the game the caller read before is stale. */
    waited: boolean;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function tryTake(gameId: string, id: string, now: number): Promise<boolean> {
    const ref = db!.collection('games').doc(gameId);
    return db!.runTransaction(async (transaction) => {
        const snap = await transaction.get(ref);
        if (!snap.exists) return true; // No game: the action itself reports it.
        const held = snap.data()?.turnLock;
        if (held && typeof held.at === 'number' && now - held.at < TURN_LOCK_TTL_MS) return false;
        transaction.update(ref, {turnLock: {id, at: now}});
        return true;
    });
}

/** Take the game's turn lock, waiting for another request to finish. `null`: still held after the wait. */
export async function acquireTurnLock(gameId: string, waitMs: number = TURN_LOCK_WAIT_MS, pollMs: number = TURN_LOCK_POLL_MS): Promise<TurnLock | null> {
    if (!db) throw new Error('Firestore is not initialized');
    const id = randomUUID();
    const startedAt = Date.now();
    let waited = false;
    for (;;) {
        if (await tryTake(gameId, id, Date.now())) {
            if (waited) logger.info(`TURN_LOCK: waited ${Date.now() - startedAt} ms for another request`, {gameId});
            return {id, waited};
        }
        waited = true;
        if (Date.now() - startedAt + pollMs > waitMs) return null;
        await sleep(pollMs);
    }
}

/** Give the lock back, only if it is still ours (it may have been taken over after the TTL). Never throws. */
export async function releaseTurnLock(gameId: string, lock: TurnLock): Promise<void> {
    if (!db) return;
    try {
        const ref = db.collection('games').doc(gameId);
        await db.runTransaction(async (transaction) => {
            const snap = await transaction.get(ref);
            if (snap.exists && snap.data()?.turnLock?.id === lock.id) transaction.update(ref, {turnLock: null});
        });
    } catch (error: any) {
        logger.warn(`TURN_LOCK: could not release: ${error?.message ?? error}`, {gameId});
    }
}

/**
 * Wrap a whole action that runs the table (introductions, the vote, the night, the day's
 * notes) so that two requests for one game run one after the other. The second runs the
 * action from the top, on the game as the first left it. `getGame` is passed in because the
 * actions module imports this one.
 */
export function oneStepAtATime<A extends unknown[]>(
    name: string,
    getGame: (gameId: string) => Promise<Game | null>,
    impl: (gameId: string, ...args: A) => Promise<GameActionResponse>,
): (gameId: string, ...args: A) => Promise<GameActionResponse> {
    return async (gameId: string, ...args: A) => {
        const lock = await acquireTurnLock(gameId);
        if (!lock) {
            const game = await getGame(gameId);
            if (!game) throw new Error('Game not found');
            return staleActionNoOp(name, 'another request is still running this game', game);
        }
        try {
            return await impl(gameId, ...args);
        } finally {
            await releaseTurnLock(gameId, lock);
        }
    };
}
