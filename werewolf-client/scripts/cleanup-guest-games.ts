/**
 * Deletes guest games idle for 3 days, the same sweep as the daily cron
 * (app/api/cron/guest-games). Dry run by default.
 *
 *   npx tsx --env-file=.env scripts/cleanup-guest-games.ts            # list only
 *   npx tsx --env-file=.env scripts/cleanup-guest-games.ts --apply [--limit 200]
 */
import {cleanupGuestGames} from '../app/api/guest-game-cleanup';

async function main() {
    const apply = process.argv.includes('--apply');
    const limitArg = process.argv.indexOf('--limit');
    const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : undefined;
    const result = await cleanupGuestGames({dryRun: !apply, limit});
    console.log(`guest games scanned: ${result.scanned}, stale (idle >= 3 days): ${result.stale.length}`);
    if (!apply) {
        result.stale.forEach(id => console.log('  would delete', id));
        console.log('dry run: nothing deleted (pass --apply)');
        return;
    }
    console.log(`deleted ${result.deleted.length}, failed ${result.failed.length}, left for the next run ${result.remaining}`);
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
