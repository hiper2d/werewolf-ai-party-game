// Probe: does Mistral 5 Nano reason less when its earlier reasoning is NOT replayed, or when
// the turn asks for brief thinking? Replays real turns of a stored game (read-only) at the
// moment before the bot answered, as the game sent them, and three variants of the same call:
//   replay        the history as sent (each earlier reply with its reasoning trace)
//   stripped      the same history with the traces removed from the earlier replies
//   replay+brief  as sent, plus one line asking for brief thinking at the end of the turn
//   stripped+brief
// Nothing is written to the game and nothing is billed to a player (the agent has no game id).
// Usage: npx tsx --env-file=.env scripts/probe-mistral-reasoning-replay.ts --game <id> --bot <name>
//        --day <n> --at <ISO time of the bot's stored reply>[,<another>] [--runs 4] [--out <file>]
import * as fs from 'fs';
import { db } from '../firebase/server';
import { AgentFactory } from '../app/ai/agent-factory';
import { BotTurnZodSchema } from '../app/ai/bot-turn';
import { convertToAIMessages } from '../app/utils/message-utils';
import { Bot, Game } from '../app/api/game-models';
import { getBotMessages, getGame } from '../app/api/game-actions';
import { buildBotSystemPrompt } from '../app/utils/bot-utils';

const argv = process.argv.slice(2);
const arg = (flag: string) => { const i = argv.indexOf(flag); return i > -1 ? argv[i + 1] : undefined; };
const RUNS = parseInt(arg('--runs') ?? '4', 10);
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
        const history = convertToAIMessages(bot.name, before);
        const traces = history.filter(m => m.role === 'assistant' && (m as any).thinking);
        const traceChars = traces.reduce((s, m) => s + String((m as any).thinking).length, 0);
        console.log(`\n== ${at}: ${before.length} messages before the reply, ${history.length} turns, last role ${history[history.length - 1]?.role}, ${traces.length} earlier replies with a trace (${traceChars} chars), system ${system.length} chars`);

        const variants: Record<string, typeof history> = {
            'replay': history,
            'stripped': history.map(m => { const { thinking, ...rest } = m as any; return rest; }),
        };
        for (const k of ['replay', 'stripped']) {
            const h = variants[k].map(m => ({ ...m }));
            h[h.length - 1] = { ...h[h.length - 1], content: h[h.length - 1].content + BRIEF };
            variants[`${k}+brief`] = h;
        }

        for (const [name, h] of Object.entries(variants)) {
            const runs = await Promise.all(Array.from({ length: RUNS }, async (_, i) => {
                const agent = AgentFactory.createAgent(bot.name, system, bot.aiType, apiKeys, bot.enableThinking);
                agent.invalidResponseRetries = 0;
                const t = Date.now();
                try {
                    const [raw, thinking, usage] = await agent.askWithZodSchema(BotTurnZodSchema, h as any);
                    return { point: at, variant: name, run: i + 1, ms: Date.now() - t, in: usage?.inputTokens, cached: usage?.cachedInputTokens ?? 0, out: usage?.outputTokens, thinkingChars: (thinking ?? '').length, comment: (raw as any)?.comment ?? '', thinking: thinking ?? '' };
                } catch (e: any) {
                    return { point: at, variant: name, run: i + 1, ms: Date.now() - t, error: String(e?.message ?? e).slice(0, 200) };
                }
            }));
            for (const r of runs) {
                out.push(r);
                console.log(`${name.padEnd(15)} run ${r.run}: ${'error' in r ? `ERROR ${r.error}` : `in=${r.in} out=${r.out} thinking=${r.thinkingChars} chars answer=${String(r.comment).length} chars`} ${(r.ms / 1000).toFixed(1)}s`);
            }
        }
    }
    const file = arg('--out');
    if (file) fs.writeFileSync(file, JSON.stringify(out, null, 1));
    process.exit(0);
})();
