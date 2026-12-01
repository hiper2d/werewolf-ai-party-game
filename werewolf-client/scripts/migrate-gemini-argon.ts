/**
 * Gemini 4 Argon was removed on 2026-12-01 (lib 0.42.0): Google retires it on 2026-12-15 and
 * redirects its requests to Gemini 4 Carbon, which is too slow for a turn. Gemini 3.1 Pro
 * was removed the same day (lib 0.43.0, by decision). This rewrites the `gemini-argon` and
 * `gemini-pro` seats of stored games: a game created on the PAID tier gets Gemini 4 Neon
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
const OLD = new Set(['gemini-argon', 'gemini-pro']);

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
        if (OLD.has(data.gameMasterAiType)) { update.gameMasterAiType = target; changed++; }
        if (Array.isArray(data.bots) && data.bots.some((bot: any) => OLD.has(bot?.aiType))) {
            update.bots = data.bots.map((bot: any) => OLD.has(bot?.aiType) ? (changed++, { ...bot, aiType: target }) : bot);
        }
        if (OLD.has(data.modelOverride?.model)) { update['modelOverride.model'] = target; changed++; }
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
