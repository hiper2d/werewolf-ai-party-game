/**
 * Live test: every model answers every kind of bot turn, built with the game's real prompts,
 * turn tail, history conversion and answer schema; holds a conversation of its own replies; and
 * is asked again at the saved moments where a model failed in a real game (app/ai/evals/cases).
 * It exists for failures no mocked test can see, because the request was valid every time:
 *   - Sonnet 5.6 copied the prose of its own earlier replies and broke the enforced schema;
 *   - Opus 5.6 refused every night action over the words "your private reasoning";
 *   - DeepSeek Flash answered with whitespace, GPT-6.1 Terra filled unused fields until the
 *     timeout, Mistral 5 Nano read its own reasoning back and wrote more and more.
 * It fails on errors, refusals, empty answers, wrong targets and runaway output. How GOOD the
 * replies are is for a reader: the report in logs/ has them side by side.
 *
 * Run:  BOT_TURNS_MODEL=kimi-flash npm run test:live -- bot-turns       (one model, or a,b,c)
 *       BOT_TURNS_MODEL=all BOT_TURNS_BUDGET=10 npm run test:live -- bot-turns
 *       BOT_TURNS_RUNS=5   conversations and tries of each saved case per model (default 3 for a
 *                          model under 1¢ a turn, 1 above). A failure of 1 in 5 needs about 10.
 *       BOT_TURNS_BUDGET=2 dollars after which no new request is started (default 2). What was
 *                          not run is a failure, so a cut-short run never looks green.
 */
import dotenv from 'dotenv';
dotenv.config();

import { getTurnCost, LLM_CONSTANTS, SupportedAiModels } from '@/app/ai/ai-models';
import { buildLiveApiKeys } from '@/app/ai/evals/live-api-keys';
import { CHECKS, EvalResult, runBotTurnEvals } from '@/app/ai/evals/run-bot-turns';

const apiKeys = buildLiveApiKeys();
const asked = (process.env.BOT_TURNS_MODEL ?? '').split(',').map(s => s.trim()).filter(Boolean);
const known = Object.values(LLM_CONSTANTS).filter(m => SupportedAiModels[m]);
const models = known.filter(m => (asked.includes('all') || asked.includes(m)) && apiKeys[SupportedAiModels[m].apiKeyName]);
const runs = (model: string) => Number(process.env.BOT_TURNS_RUNS) || ((getTurnCost(model)?.usd ?? 1) <= 0.01 ? 3 : 1);

(asked.length ? describe : describe.skip)('models answer every kind of bot turn', () => {
    let result: EvalResult;
    beforeAll(async () => {
        const unknown = asked.filter(m => m !== 'all' && !known.includes(m as typeof known[number]));
        if (unknown.length) throw new Error(`Unknown model: ${unknown.join(', ')}. Known: ${known.join(', ')}`);
        result = await runBotTurnEvals({ models, apiKeys, runs, budgetUSD: Number(process.env.BOT_TURNS_BUDGET) || 2 });
        process.stdout.write(`\n${result.rows.length} requests, $${result.spentUSD.toFixed(2)}, report: ${result.reportPath}\n`);
    }, 3_600_000);

    for (const model of models) {
        it.each(CHECKS)(`${model}: %s`, check => {
            const mine = result.rows.filter(r => r.model === model && r.check === check);
            expect(mine.filter(r => r.problem).map(r => `#${r.run}: ${r.problem}`)).toEqual([]);
            expect(result.notRun.filter(n => n.startsWith(`${model} ${check} `))).toEqual([]);
            expect(mine.length).toBeGreaterThan(0);
        });
    }
});
