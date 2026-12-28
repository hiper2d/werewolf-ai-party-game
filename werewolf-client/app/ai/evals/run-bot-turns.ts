/**
 * Asks models every kind of bot turn with the game's real prompts and writes down what they
 * answered. Used by app/ai/bot-turns.test.ts, which fails on `problems`. The report
 * (logs/bot-turns-<time>.md and .json) also has every reply side by side and the `flags`:
 * things that are not a failure but should be read (slow, long, wrong script).
 */
import * as fs from 'fs';
import { getProviderSignatureFields, SupportedAiModels } from '@/app/ai/ai-models';
import { AgentFactory } from '@/app/ai/agent-factory';
import { askBotChoice, askBotText, replaysOwnTurnsAsJson } from '@/app/ai/bot-turn';
import {
    BOT_DAY_SUMMARY_PROMPT, BOT_DETECTIVE_ACTION_PROMPT, BOT_DOCTOR_ACTION_PROMPT, BOT_MANIAC_ACTION_PROMPT,
    BOT_VOTE_PROMPT, BOT_WEREWOLF_ACTION_PROMPT, BOT_WEREWOLF_DISCUSSION_PROMPT, STRICT_TARGET_NAME_INSTRUCTION,
} from '@/app/ai/prompts/bot-prompts';
import { GM_COMMAND_REPLY_TO_DISCUSSION } from '@/app/ai/prompts/gm-commands';
import { format } from '@/app/ai/prompts/utils';
import { DAY2_VOTE_GAME, TEST_BOT_NAME, VALID_VOTE_TARGETS } from '@/app/ai/test-fixtures/day2-vote-fixture';
import { AIMessage, ApiKeyMap, Bot, Game, GAME_MASTER, GAME_ROLES, GameMessage, MessageType, RECIPIENT_ALL } from '@/app/api/game-models';
import { BotTurnKind, buildBotSystemPrompt, buildBotTurnTail } from '@/app/utils/bot-utils';
import { convertToAIMessages } from '@/app/utils/message-utils';
import { SceneName, SCENES } from '@/app/ai/evals/scenes';
import { loadSavedCases, SavedCase, setUpCase } from '@/app/ai/evals/saved-cases';

const RUNAWAY_OUTPUT_TOKENS = 6000;
const LONG_OUTPUT_TOKENS = 3000;
const SLOW_MS = 20_000;
/** Requests in flight: per provider, and in all. More made answers wait past a minute from one machine. */
const PER_PROVIDER = 2;
const IN_ALL = 6;
const REPLIES_IN_A_ROW = 4;

const names = { bot_name: TEST_BOT_NAME, human_player_name: DAY2_VOTE_GAME.humanPlayerName, day_number: '2' };
const others = VALID_VOTE_TARGETS;
/** Who is left to choose from after the night scene's vote. */
const atNight = others.filter(n => SCENES.night.game.bots.find(b => b.name === n)?.isAlive !== false);
const withTargets = (prompt: string, targets: readonly string[]) => `${format(prompt, names)}\n\n**Available targets:** ${targets.join(', ')}${STRICT_TARGET_NAME_INSTRUCTION}`;

interface Turn { name: string; role: string; tail: BotTurnKind; scene: SceneName; command: string; targets?: readonly string[] }
const discussion = (used: string, pct: string) => format(GM_COMMAND_REPLY_TO_DISCUSSION, { ...names, messages_used: used, messages_total: '28', vote_progress_pct: pct });
export const TURNS: Turn[] = [
    { name: 'discussion reply', role: GAME_ROLES.VILLAGER, tail: 'table', scene: 'discussion', command: discussion('20', '71%') },
    { name: 'vote', role: GAME_ROLES.VILLAGER, tail: 'vote', scene: 'vote', targets: others, command: format(BOT_VOTE_PROMPT, { ...names, vote_position: '6', total_voters: '8', valid_targets: others.map(n => `- ${n}`).join('\n'), werewolf_vote_note: '' }) },
    { name: 'pack talk', role: GAME_ROLES.WEREWOLF, tail: 'night_talk', scene: 'night', command: format(BOT_WEREWOLF_DISCUSSION_PROMPT, names) },
    { name: 'werewolf kill', role: GAME_ROLES.WEREWOLF, tail: 'night', scene: 'night', targets: atNight, command: withTargets(BOT_WEREWOLF_ACTION_PROMPT, atNight) },
    // The doctor may protect themselves.
    { name: 'doctor', role: GAME_ROLES.DOCTOR, tail: 'night', scene: 'night', targets: [...atNight, TEST_BOT_NAME], command: withTargets(BOT_DOCTOR_ACTION_PROMPT, [...atNight, TEST_BOT_NAME]) },
    { name: 'detective', role: GAME_ROLES.DETECTIVE, tail: 'night', scene: 'night', targets: atNight, command: withTargets(BOT_DETECTIVE_ACTION_PROMPT, atNight) },
    { name: 'maniac', role: GAME_ROLES.MANIAC, tail: 'night', scene: 'night', targets: atNight, command: withTargets(BOT_MANIAC_ACTION_PROMPT, atNight) },
    { name: 'end-of-day notes', role: GAME_ROLES.VILLAGER, tail: 'summary', scene: 'night', command: format(BOT_DAY_SUMMARY_PROMPT, names) },
    { name: 'after-game chat', role: GAME_ROLES.VILLAGER, tail: 'table', scene: 'after-game', command: discussion('3', '11%') },
];
export const CONVERSATION = 'conversation';
export const SAVED_CASES: SavedCase[] = loadSavedCases();
export const CHECKS: string[] = [CONVERSATION, ...TURNS.map(t => t.name), ...SAVED_CASES.map(c => c.id)];

export interface EvalRow {
    model: string; check: string; run: number; ms: number; problem: string; flags: string[];
    reply: string; target?: string; thinkingChars: number;
    input?: number; cached?: number; output?: number; costUSD?: number;
}

export interface EvalOptions {
    models: string[];
    apiKeys: ApiKeyMap;
    /** Conversations and tries of each saved case, per model. */
    runs: (model: string) => number;
    /** No new request is started once this much is spent (calls that failed are not counted: no usage). */
    budgetUSD: number;
}

export interface EvalResult { rows: EvalRow[]; spentUSD: number; notRun: string[]; reportPath: string }

/** Share of letters outside the Latin script: the test scenes are all in English. */
function foreignShare(text: string): number {
    const letters = text.match(/\p{L}/gu) ?? [];
    return letters.length ? letters.filter(c => !/\p{Script=Latin}/u.test(c)).length / letters.length : 0;
}

class Slots {
    private free: number; private waiting: (() => void)[] = [];
    constructor(n: number) { this.free = n; }
    async use<T>(work: () => Promise<T>): Promise<T> {
        if (this.free > 0) this.free--; else await new Promise<void>(go => this.waiting.push(go));
        try { return await work(); } finally { const next = this.waiting.shift(); if (next) next(); else this.free++; }
    }
}

export async function runBotTurnEvals({ models, apiKeys, runs, budgetUSD }: EvalOptions): Promise<EvalResult> {
    const rows: EvalRow[] = [];
    const notRun: string[] = [];
    let spentUSD = 0;
    const all = new Slots(IN_ALL);
    const providers = new Map<string, Slots>();
    const providerOf = (model: string) => {
        const key = SupportedAiModels[model].apiKeyName;
        if (!providers.has(key)) providers.set(key, new Slots(PER_PROVIDER));
        return providers.get(key)!;
    };

    /** One request, judged and recorded. No automatic re-send: one bad answer is a problem. */
    const ask = (model: string, check: string, run: number, bot: Bot, system: string, history: AIMessage[], targets?: readonly string[], maxOutput = RUNAWAY_OUTPUT_TOKENS) =>
        providerOf(model).use(() => all.use(async () => {
            if (spentUSD >= budgetUSD) { notRun.push(`${model} ${check} ${run}`); return null; }
            const agent = AgentFactory.createAgent(bot.name, system, model, apiKeys, true);
            agent.invalidResponseRetries = 0;
            const row: EvalRow = { model, check, run, ms: 0, problem: '', flags: [], reply: '', thinkingChars: 0 };
            let thinking = '', signature: string | undefined;
            const started = Date.now();
            try {
                let usage;
                if (targets) {
                    let answer;
                    [answer, thinking, usage, signature] = await askBotChoice(agent, history);
                    row.reply = answer?.comment ?? '';
                    row.target = answer?.target ?? '';
                    if (!targets.includes(row.target)) row.problem = `bad target "${row.target}"`;
                } else {
                    let text;
                    [text, thinking, usage, signature] = await askBotText(agent, history, model);
                    row.reply = text ?? '';
                }
                Object.assign(row, { input: usage?.inputTokens, cached: usage?.cachedInputTokens, output: usage?.outputTokens, costUSD: usage?.costUSD, thinkingChars: thinking?.length ?? 0 });
                spentUSD += usage?.costUSD ?? 0;
                if (!row.reply.trim()) row.problem ||= 'empty answer';
                if ((row.output ?? 0) > maxOutput) row.problem ||= `runaway answer: ${row.output} output tokens`;
                else if ((row.output ?? 0) > LONG_OUTPUT_TOKENS) row.flags.push(`${row.output} output tokens`);
                if (foreignShare(row.reply) > 0.3) row.flags.push('not in English');
            } catch (e) {
                row.problem = String((e as Error)?.message ?? e).slice(0, 300);
            }
            row.ms = Date.now() - started;
            if (row.ms > SLOW_MS) row.flags.push(`${Math.round(row.ms / 1000)} s`);
            rows.push(row);
            return { row, thinking, signature };
        }));

    const setUp = (model: string, turn: Turn) => {
        const scene = SCENES[turn.scene];
        const base = scene.game.bots.find(b => b.name === TEST_BOT_NAME)!;
        const bot: Bot = { ...base, role: turn.role, aiType: model };
        const game: Game = { ...scene.game, bots: scene.game.bots.map(b => b.name === bot.name ? bot : b) };
        const command: GameMessage = {
            id: null, recipientName: bot.name, authorName: GAME_MASTER, msg: turn.command, messageType: MessageType.GM_COMMAND,
            day: game.currentDay, timestamp: Date.now(), turnTail: buildBotTurnTail(bot, game, turn.tail),
        };
        return { bot, command, messages: scene.messages, system: buildBotSystemPrompt(bot, game) };
    };

    /**
     * One bot after a few replies of its own, each stored as the game stores it. Some failures
     * need the model's OWN earlier replies with their signed reasoning: a written history, or
     * another model's saved case, does not show them.
     */
    const converse = async (model: string, run: number) => {
        const messages = SCENES.discussion.messages.filter(m => m.authorName !== TEST_BOT_NAME);
        const says = (authorName: string, msg: unknown): GameMessage => ({ id: null, recipientName: RECIPIENT_ALL, authorName, messageType: MessageType.BOT_ANSWER, day: 2, timestamp: Date.now(), msg });
        for (let i = 0; i < REPLIES_IN_A_ROW; i++) {
            const { bot, command, system } = setUp(model, TURNS[0]);
            const answer = await ask(model, CONVERSATION, run * 10 + i + 1, bot, system, convertToAIMessages(bot.name, [...messages, command], replaysOwnTurnsAsJson(model)));
            if (!answer) return;
            if (answer.row.problem) continue;
            messages.push(command, says(bot.name, { reply: answer.row.reply, thinking: answer.thinking, ...getProviderSignatureFields(model, answer.signature) }), says('Akira', { reply: [
                'That is still not an answer, Kenji. Who do you suspect, and why only now?', 'Emiko, he keeps naming you. Say something for yourself.',
                'Then explain your vote on Hiroshi once more, slowly.', 'We are running out of time.'][i] }));
        }
    };

    /** A saved case. With `forward`, each reply the bot gave before the failing turn is asked again first. */
    const replayCase = async (saved: SavedCase, model: string, run: number) => {
        const { bot, system, messages, historyOf } = setUpCase(saved, model);
        const askNow = (soFar: GameMessage[], n: number) => ask(model, saved.id, n, bot, system, historyOf(soFar), undefined, saved.maxOutputTokens);
        if (!saved.forward) { await askNow(messages, run); return; }
        const soFar: GameMessage[] = [];
        let step = 0;
        for (const message of messages) {
            if (message.authorName !== bot.name) { soFar.push(message); continue; }
            const answer = await askNow(soFar, run * 10 + ++step);
            if (!answer) return;
            // A failed reply leaves the stored words, without reasoning.
            soFar.push({ ...message, msg: answer.row.problem ? { reply: message.msg.reply } : { reply: answer.row.reply, thinking: answer.thinking, ...getProviderSignatureFields(model, answer.signature) } });
        }
        await askNow(soFar, run * 10 + ++step);
    };

    await Promise.all(models.flatMap(model => [
        ...Array.from({ length: runs(model) }, (_, run) => converse(model, run + 1)),
        ...TURNS.map(turn => {
            const { bot, command, messages, system } = setUp(model, turn);
            return ask(model, turn.name, 1, bot, system, convertToAIMessages(bot.name, [...messages, command], replaysOwnTurnsAsJson(model)), turn.targets);
        }),
        ...SAVED_CASES.flatMap(saved => Array.from({ length: runs(model) }, (_, run) => replayCase(saved, model, run + 1))),
    ]));

    return { rows, spentUSD, notRun, reportPath: writeReport(rows, spentUSD, notRun, models) };
}

function writeReport(rows: EvalRow[], spentUSD: number, notRun: string[], models: string[]): string {
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const name = (model: string) => SupportedAiModels[model].displayName;
    const lines = [`# Bot turns, ${new Date().toISOString()}`, '', `${rows.length} requests, $${spentUSD.toFixed(2)}${notRun.length ? `, ${notRun.length} NOT RUN (budget): ${notRun.slice(0, 10).join('; ')}` : ''}`, '',
        '| Model | Requests | Problems | Flags | Typical time | Slowest | Typical output | Cost a turn |', '|---|---:|---:|---:|---:|---:|---:|---:|'];
    for (const model of models) {
        const mine = rows.filter(r => r.model === model);
        if (!mine.length) continue;
        const paid = mine.filter(r => r.costUSD !== undefined);
        lines.push(`| ${name(model)} | ${mine.length} | ${mine.filter(r => r.problem).length} | ${mine.filter(r => r.flags.length).length} | ${(median(mine.map(r => r.ms)) / 1000).toFixed(1)} s | ${(Math.max(...mine.map(r => r.ms)) / 1000).toFixed(1)} s | ${median(paid.map(r => r.output ?? 0))} | ${paid.length ? (paid.reduce((s, r) => s + r.costUSD!, 0) / paid.length * 100).toFixed(2) : '?'}¢ |`);
    }
    lines.push('', '## Problems and flags', '');
    for (const r of rows.filter(r => r.problem || r.flags.length)) lines.push(`- ${name(r.model)}, ${r.check} #${r.run}: ${[r.problem && `**${r.problem}**`, ...r.flags].filter(Boolean).join(', ')}`);
    lines.push('', '## Replies', '');
    for (const check of CHECKS) {
        lines.push(`### ${check}`, '');
        for (const model of models) for (const r of rows.filter(x => x.model === model && x.check === check).sort((a, b) => a.run - b.run)) {
            lines.push(`- **${name(model)}** #${r.run}${r.target ? ` [${r.target}]` : ''}: ${r.problem ? `(${r.problem}) ` : ''}${r.reply.replace(/\s+/g, ' ')}`);
        }
        lines.push('');
    }
    fs.mkdirSync('logs', { recursive: true });
    const base = `logs/bot-turns-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.writeFileSync(`${base}.md`, lines.join('\n'));
    fs.writeFileSync(`${base}.json`, JSON.stringify(rows, null, 1));
    return `${base}.md`;
}
