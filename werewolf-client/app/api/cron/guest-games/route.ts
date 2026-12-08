import {cleanupGuestGames} from '@/app/api/guest-game-cleanup';
import {logger} from '@/app/utils/logger';

/**
 * Daily (vercel.json: Hobby allows one run a day, somewhere in the scheduled hour). Vercel
 * sends `Authorization: Bearer $CRON_SECRET` when the project has CRON_SECRET set; without
 * it the route refuses everything.
 */
export const maxDuration = 60;

export async function GET(request: Request) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return new Response('Unauthorized', {status: 401});
    }
    try {
        const result = await cleanupGuestGames();
        return Response.json({
            scanned: result.scanned,
            stale: result.stale.length,
            deleted: result.deleted.length,
            failed: result.failed.length,
            remaining: result.remaining,
        });
    } catch (error: any) {
        logger.error('Guest game cleanup failed', {activity: 'guest_cleanup', error: error?.message});
        await logger.flush();
        return Response.json({error: 'cleanup failed'}, {status: 500});
    }
}
