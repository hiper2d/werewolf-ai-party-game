import {db} from "@/firebase/server";
import {deleteGameData} from "@/app/api/game-deletion";
import {isStaleGuestGame} from "@/app/utils/guest-game-cleanup";
import {logger} from "@/app/utils/logger";

/**
 * The sweep behind the daily cron (app/api/cron/guest-games/route.ts) and
 * scripts/cleanup-guest-games.ts. Rules in app/utils/guest-game-cleanup.ts. Server only and
 * NOT a 'use server' file: an export here must never be callable from a browser.
 */
export interface GuestCleanupResult {
    scanned: number;
    stale: string[];
    deleted: string[];
    failed: string[];
    /** Stale games left for the next run because of `limit`. */
    remaining: number;
}

const facts = (data: any) => ({
    ownerEmail: data?.ownerEmail,
    createdAt: data?.createdAt,
    expireAtMs: data?.expireAt?.toMillis?.(),
});

export async function cleanupGuestGames(options: {dryRun?: boolean; limit?: number; now?: number} = {}): Promise<GuestCleanupResult> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const now = options.now ?? Date.now();
    const limit = options.limit ?? 40;

    // Guest emails all start with `guest-`; the rule re-checks the exact shape.
    const snapshot = await db.collection('games')
        .where('ownerEmail', '>=', 'guest-')
        .where('ownerEmail', '<', 'guest.')
        .get();
    const stale = snapshot.docs.filter((doc: any) => isStaleGuestGame(facts(doc.data()), now)).map((doc: any) => doc.id as string);
    const result: GuestCleanupResult = {scanned: snapshot.size, stale, deleted: [], failed: [], remaining: 0};
    if (options.dryRun) {
        return result;
    }

    const batch = stale.slice(0, limit);
    result.remaining = stale.length - batch.length;
    for (const id of batch) {
        try {
            // Read again just before deleting: a sign-in may have moved the game to an
            // account, or the guest may have come back, since the query.
            const fresh = await db.collection('games').doc(id).get();
            if (!fresh.exists || !isStaleGuestGame(facts(fresh.data()), Date.now())) continue;
            await deleteGameData(id);
            result.deleted.push(id);
        } catch (error: any) {
            result.failed.push(id);
            logger.warn('Guest game cleanup: delete failed', {gameId: id, error: error?.message});
        }
    }
    logger.info(`Guest game cleanup: deleted ${result.deleted.length} of ${stale.length} stale guest games`, {
        activity: 'guest_cleanup',
        scanned: result.scanned,
        deleted: result.deleted.length,
        failed: result.failed.length,
        remaining: result.remaining,
    });
    await logger.flush();
    return result;
}
