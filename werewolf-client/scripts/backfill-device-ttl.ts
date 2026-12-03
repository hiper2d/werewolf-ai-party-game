/**
 * Gives the device records from before 2026-12-03 their `expireAt` (app/utils/device-utils.ts,
 * DEVICE_RECORD_TTL_MS): 180 days after each record was last seen. New writes set it
 * themselves; without this the older `devices`, `ips` and `fingerprints` docs would never
 * expire, and the privacy page says they do.
 *
 *   npx tsx --env-file=.env scripts/backfill-device-ttl.ts            what it would write
 *   npx tsx --env-file=.env scripts/backfill-device-ttl.ts --write    writes
 *
 * Adds one field and changes nothing else. Nothing is deleted until the TTL policies exist
 * (run once per collection, AFTER this script):
 *
 *   gcloud firestore fields ttls update expireAt --collection-group=devices --enable-ttl --project=werewolf-ai-party-game
 *   gcloud firestore fields ttls update expireAt --collection-group=ips --enable-ttl --project=werewolf-ai-party-game
 *   gcloud firestore fields ttls update expireAt --collection-group=fingerprints --enable-ttl --project=werewolf-ai-party-game
 */
import {db} from '../firebase/server';
import {deviceRecordExpiry} from '../app/utils/device-utils';

function millis(value: any): number {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    return typeof value.toMillis === 'function' ? value.toMillis() : 0;
}

async function backfill(collection: string, write: boolean) {
    const snapshot = await db!.collection(collection).get();
    const now = Date.now();
    let missing = 0;
    let alreadyDue = 0;
    let batch = db!.batch();
    let inBatch = 0;
    for (const doc of snapshot.docs) {
        const data = doc.data();
        if (data.expireAt) continue;
        missing++;
        // A record with no date at all counts as seen now: it gets the full 180 days.
        const lastSeen = millis(data.lastSeenAt) || millis(data.createdAt) || now;
        const expireAt = deviceRecordExpiry(lastSeen);
        if (expireAt.getTime() <= now) alreadyDue++;
        if (write) {
            batch.update(doc.ref, {expireAt});
            if (++inBatch === 400) {
                await batch.commit();
                batch = db!.batch();
                inBatch = 0;
            }
        }
    }
    if (write && inBatch > 0) await batch.commit();
    console.log(`${collection}: ${snapshot.size} docs, ${missing} without expireAt${write ? ' (written)' : ''}, ${alreadyDue} of them already past 180 days (deleted once the TTL policy is on)`);
}

async function main() {
    if (!db) throw new Error('Firestore is not initialized');
    const write = process.argv.includes('--write');
    for (const collection of ['devices', 'ips', 'fingerprints']) {
        await backfill(collection, write);
    }
    if (!write) console.log('\nDry run. Add --write to write.');
}

main().then(() => process.exit(0)).catch(error => {
    console.error(error);
    process.exit(1);
});
