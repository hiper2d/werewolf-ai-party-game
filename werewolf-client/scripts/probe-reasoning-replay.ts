// Probe: what does sending a bot its own earlier reasoning back change (reply, reasoning length,
// input, cache)? Written for Mistral 5 Nano (2026-12-20), used for Muse Spark the same day.
// Replays real turns of a stored game (read-only) at the moment before the bot answered, as the
// game sent them, and variants of the same call:
//   replay        the history as sent (each earlier reply with its reasoning: the plain trace,
//                 or the provider's sealed item)
//   stripped      the same history with all reasoning removed from the earlier replies
//   replay+brief, stripped+brief (only with --brief): plus one line asking for brief thinking
// An agent that no longer sends reasoning back (Mistral since lib 0.52.0, Meta since 0.53.0)
// makes `replay` equal to `stripped`: run the probe on the library version before the change.
// --sequential runs a variant's calls one after another, so the cached share of the 2nd and 3rd
// call says whether the provider's cache still matches (parallel calls all miss it).
// Nothing is written to the game and nothing is billed to a player (the agent has no game id).
// Usage: npx tsx --env-file=.env scripts/probe-mistral-reasoning-replay.ts --game <id> --bot <name>
//        --day <n> --at <ISO time of the bot's stored reply>[,<another>] [--runs 4] [--brief] [--sequential] [--out <file>]
import * as fs from 'fs';
import { db } from '../firebase/server';
import { AgentFactory } from '../app/ai/agent-factory';
import { askBotText, replaysOwnTurnsAsJson } from '../app/ai/bot-turn';
import { convertToAIMessages } from '../app/utils/message-utils';
import { Bot, Game } from '../app/api/game-models';
import { getBotMessages, getGame } from '../app/api/game-actions';
import { buildBotSystemPrompt } from '../app/utils/bot-utils';

const argv = process.argv.slice(2);
const arg = (flag: string) => { const i = argv.indexOf(flag); return i > -1 ? argv[i + 1] : undefined; };
const RUNS = parseInt(arg('--runs') ?? '4', 10);
const REASONING_FIELDS = ['thinking', 'anthropicThinkingSignature', 'googleThoughtSignature', 'grokEncryptedReasoning', 'metaEncryptedReasoning', 'openaiEncryptedReasoning'];
const BRIEF = '\n\nThink briefly: settle your read in a few lines, write the reply once, then answer.';

(async () => {
    const gameId = arg('--game')!;
    const day = parseInt(arg('--day')!, 10);
    const stored = await getGame(gameId) as Game;
    // The system prompt holds one entry per COMPLETED day, so the day is all it needs to be rewound.
    const game = { ...stored, currentDay: day, gameState: 'DAY_DISCUSSION' } as Game;
    const bot = game.bots.find(b => b.name === arg('--bot')) as Bot;
    const system = buildBotSystemPrompt(bot, game);
    const all = await getBotMessages(gameId, bot.name, day);
    const apiKeys = (await db!.collection('config').doc('freeTierApiKeys').get()).data()?.keys as any;
    const out: any[] = [];

    for (const at of arg('--at')!.split(',')) {
        const cut = Date.parse(at);
        const before = all.filter(m => (m.timestamp ?? 0) < cut - 50);
        const history = convertToAIMessages(bot.name, before, replaysOwnTurnsAsJson(bot.aiType));
        const reasoningOf = (m: any) => REASONING_FIELDS.map(f => m[f]).filter(Boolean).join('');
        const traces = history.filter(m => m.role === 'assistant' && reasoningOf(m));
        const traceChars = traces.reduce((s, m) => s + reasoningOf(m).length, 0);
        console.log(`\n== ${at}: ${before.length} messages before the reply, ${history.length} turns, last role ${history[history.length - 1]?.role}, ${traces.length} earlier replies with a trace (${traceChars} chars), system ${system.length} chars`);

        const variants: Record<string, typeof history> = {
            'replay': history,
            'stripped': history.map(m => { const rest = { ...m } as any; for (const f of REASONING_FIELDS) delete rest[f]; return rest; }),
        };
        for (const k of argv.includes('--brief') ? ['replay', 'stripped'] : []) {
            const h = variants[k].map(m => ({ ...m }));
            h[h.length - 1] = { ...h[h.length - 1], content: h[h.length - 1].content + BRIEF };
            variants[`${k}+brief`] = h;
        }

        for (const [name, h] of Object.entries(variants)) {
            const one = async (i: number) => {
                const agent = AgentFactory.createAgent(bot.name, system, bot.aiType, apiKeys, bot.enableThinking);
                agent.invalidResponseRetries = 0;
                const t = Date.now();
                try {
                    // The game's own text-turn path: the shared schema or plain text, by provider.
                    const [comment, thinking, usage] = await askBotText(agent, h as any, bot.aiType);
                    return { point: at, variant: name, run: i + 1, ms: Date.now() - t, in: usage?.inputTokens, cached: usage?.cachedInputTokens ?? 0, out: usage?.outputTokens, reasoning: (usage as any)?.reasoningTokens ?? 0, thinkingChars: (thinking ?? '').length, comment: comment ?? '', thinking: thinking ?? '' };
                } catch (e: any) {
                    return { point: at, variant: name, run: i + 1, ms: Date.now() - t, error: String(e?.message ?? e).slice(0, 200) };
                }
            };
            const runs: any[] = [];
            if (argv.includes('--sequential')) { for (let i = 0; i < RUNS; i++) runs.push(await one(i)); }
            else runs.push(...await Promise.all(Array.from({ length: RUNS }, (_, i) => one(i))));
            for (const r of runs) {
                out.push(r);
                console.log(`${name.padEnd(15)} run ${r.run}: ${'error' in r ? `ERROR ${r.error}` : `in=${r.in} cached=${r.cached} out=${r.out} reasoning=${r.reasoning} thinking=${r.thinkingChars} chars answer=${String(r.comment).length} chars`} ${(r.ms / 1000).toFixed(1)}s`);
            }
        }
    }
    const file = arg('--out');
    if (file) fs.writeFileSync(file, JSON.stringify(out, null, 1));
    process.exit(0);
})();
