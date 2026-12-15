import {db} from '@/firebase/server';
import {USER_TIERS, type UserTier} from '@/app/api/game-models';
import {CUSTOM_GAME_USED_MESSAGE, mayCreateCustomGame, type FreeCustomGameMark} from '@/app/utils/custom-game';
import {logger} from '@/app/utils/logger';

/**
 * The one free custom game of a Free account (rules in app/utils/custom-game.ts). Server only,
 * NOT a 'use server' file: the browser learns the state from /api/user-tier.
 */

export async function readFreeCustomGame(email: string): Promise<FreeCustomGameMark | null> {
    if (!db) throw new Error('Firestore is not initialized');
    const mark = (await db.collection('users').doc(email).get()).data()?.freeCustomGame;
    return mark?.gameId ? {gameId: String(mark.gameId), at: Number(mark.at) || 0} : null;
}

/** Throws CUSTOM_GAME_USED_MESSAGE for a Free account whose one game is made. Reads nothing for Paid. */
export async function assertMayCreateCustomGame(email: string, tier: UserTier): Promise<void> {
    if (tier === USER_TIERS.PAID) return;
    if (!mayCreateCustomGame(tier, await readFreeCustomGame(email))) {
        throw new Error(CUSTOM_GAME_USED_MESSAGE);
    }
}

/** Called once the game exists. A failed write is logged, never thrown: the game is made. */
export async function markFreeCustomGameUsed(email: string, gameId: string): Promise<void> {
    if (!db) return;
    try {
        await db.collection('users').doc(email).set({freeCustomGame: {gameId, at: Date.now()}}, {merge: true});
    } catch (error: any) {
        logger.warn(`Could not mark the free custom game of ${gameId}'s owner as used`, {error: error?.message});
    }
}
