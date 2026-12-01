/**
 * Gemini 4 Argon was removed on 2026-12-01 (lib 0.42.0): Google retires it on 2026-12-15 and
 * redirects its requests to Gemini 4 Carbon, which is too slow for a turn. This rewrites the
 * `gemini-argon` seats of stored games: a game created on the PAID tier gets Gemini 4 Neon
 * (`gemini-neon`, the successor Google names), a FREE game gets Gemini 4 Hydrogen
 * (`gemini-flash`), because Neon is paid-only. Covers gameMasterAiType, bots[].aiType and a
 * pending retry override. Both target ids exist in every deployed version, so it is safe to
 * run before or after the deploy; `resolveModelId` covers anything written in between.
 *
 * Preview:  npx tsx --env-file=.env scripts/migrate-gemini-argon.ts
 * Run:      npx tsx --env-file=.env scripts/migrate-gemini-argon.ts --write
 */
import { db } from '../firebase/server';

const WRITE = process.argv.includes('--write');
const OLD = 'gemini-argon';

(async () => {
    if (!db) throw new Error('Firestore is not initialized');
    const snapshot = await db.collection('games').get();
    let games = 0, seats = 0;
    const byTier: Record<string, number> = {};
    const byState: Record<string, number> = {};
    for (const doc of snapshot.docs) {
        const data = doc.data();
        const target = data.createdWithTier === 'paid' ? 'gemini-neon' : 'gemini-flash';
        const update: Record<string, unknown> = {};
        let changed = 0;
        if (data.gameMasterAiType === OLD) { update.gameMasterAiType = target; changed++; }
        if (Array.isArray(data.bots) && data.bots.some((bot: any) => bot?.aiType === OLD)) {
            update.bots = data.bots.map((bot: any) => bot?.aiType === OLD ? (changed++, { ...bot, aiType: target }) : bot);
        }
        if (data.modelOverride?.model === OLD) { update['modelOverride.model'] = target; changed++; }
        if (changed === 0) continue;
        games++; seats += changed;
        byTier[data.createdWithTier ?? 'unknown'] = (byTier[data.createdWithTier ?? 'unknown'] ?? 0) + 1;
        byState[data.gameState ?? 'unknown'] = (byState[data.gameState ?? 'unknown'] ?? 0) + 1;
        console.log(`${WRITE ? 'rewriting' : 'would rewrite'} ${doc.id}: ${changed} seat(s) -> ${target} (${data.gameState})`);
        if (WRITE) await doc.ref.update(update);
    }
    console.log(`\n${games} games, ${seats} seats${WRITE ? ' rewritten' : ' (dry run, pass --write)'}; by tier ${JSON.stringify(byTier)}; by state ${JSON.stringify(byState)}; scanned ${snapshot.size}`);
    process.exit(0);
})();
