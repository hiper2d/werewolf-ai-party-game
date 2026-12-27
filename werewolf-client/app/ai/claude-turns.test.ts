/**
 * Live test: every Claude model answers every kind of bot turn, built with the game's real
 * prompts, turn tail, history conversion and shared answer schema. It exists for two failures
 * of 2026-12-27 that no mocked test could see, because the request was valid both times:
 *   - Sonnet 5.6 copied the prose of its own earlier replies and broke the enforced schema
 *     (`schema_enforcement_failed`), about two calls in three;
 *   - Opus 5.6 refused every night action (`reasoning_extraction`): the prompt asked for
 *     "your private reasoning", which Anthropic reads as an attempt to extract its thinking.
 * No automatic re-send here: one bad answer fails the test. The first failure needs the model's
 * OWN earlier replies with their signed thinking (a written history does not show it) and is
 * random, so "conversation" plays several replies in a row, several times, storing each answer
 * the way the game does.
 *
 * Run:  npm run test:live -- claude-turns     (ANTHROPIC_K in .env; a few minutes)
 *       CLAUDE_TURNS_MODEL=claude-sonnet npm run test:live -- claude-turns     (one model)
 */
import dotenv from 'dotenv';
dotenv.config();

import { API_KEY_CONSTANTS, getProviderSignatureFields, LLM_CONSTANTS } from '@/app/ai/ai-models';
import { AgentFactory } from '@/app/ai/agent-factory';
import { askBotChoice, askBotText, replaysOwnTurnsAsJson } from '@/app/ai/bot-turn';
import {
    BOT_DAY_SUMMARY_PROMPT, BOT_DETECTIVE_ACTION_PROMPT, BOT_DOCTOR_ACTION_PROMPT, BOT_MANIAC_ACTION_PROMPT,
    BOT_VOTE_PROMPT, BOT_WEREWOLF_ACTION_PROMPT, BOT_WEREWOLF_DISCUSSION_PROMPT, STRICT_TARGET_NAME_INSTRUCTION,
} from '@/app/ai/prompts/bot-prompts';
import { GM_COMMAND_REPLY_TO_DISCUSSION } from '@/app/ai/prompts/gm-commands';
import { format } from '@/app/ai/prompts/utils';
import { DAY2_MESSAGES, DAY2_VOTE_GAME, TEST_BOT_NAME, VALID_VOTE_TARGETS } from '@/app/ai/test-fixtures/day2-vote-fixture';
import { Bot, Game, GAME_MASTER, GAME_ROLES, GAME_STATES, GameMessage, MessageType, RECIPIENT_ALL } from '@/app/api/game-models';
import { BotTurnKind, buildBotSystemPrompt, buildBotTurnTail } from '@/app/utils/bot-utils';
import { convertToAIMessages } from '@/app/utils/message-utils';

const KEY = process.env.ANTHROPIC_K;
const ALL_MODELS = [LLM_CONSTANTS.CLAUDE_HAIKU, LLM_CONSTANTS.CLAUDE_SONNET, LLM_CONSTANTS.CLAUDE_OPUS, LLM_CONSTANTS.CLAUDE_FABLE];
// CLAUDE_TURNS_MODEL=claude-opus runs one model only.
const MODELS = ALL_MODELS.filter(m => !process.env.CLAUDE_TURNS_MODEL || m === process.env.CLAUDE_TURNS_MODEL);

const names = { bot_name: TEST_BOT_NAME, human_player_name: DAY2_VOTE_GAME.humanPlayerName, day_number: '2' };
const targets = `\n\n**Available targets:** ${VALID_VOTE_TARGETS.join(', ')}${STRICT_TARGET_NAME_INSTRUCTION}`;
const votePrompt = format(BOT_VOTE_PROMPT, {
    ...names, vote_position: '6', total_voters: '8', valid_targets: VALID_VOTE_TARGETS.map(n => `- ${n}`).join('\n'), werewolf_vote_note: '',
});

interface Turn { name: string; role: string; tail: BotTurnKind; choice: boolean; command: string; state?: string }
const TURNS: Turn[] = [
    { name: 'discussion reply', role: GAME_ROLES.VILLAGER, tail: 'table', choice: false, command: format(GM_COMMAND_REPLY_TO_DISCUSSION, { ...names, messages_used: '20', messages_total: '28', vote_progress_pct: '71%' }) },
    { name: 'vote', role: GAME_ROLES.VILLAGER, tail: 'vote', choice: true, command: votePrompt },
    { name: 'pack talk', role: GAME_ROLES.WEREWOLF, tail: 'night_talk', choice: false, command: format(BOT_WEREWOLF_DISCUSSION_PROMPT, names) },
    { name: 'werewolf kill', role: GAME_ROLES.WEREWOLF, tail: 'night', choice: true, command: format(BOT_WEREWOLF_ACTION_PROMPT, names) + targets },
    { name: 'doctor', role: GAME_ROLES.DOCTOR, tail: 'night', choice: true, command: format(BOT_DOCTOR_ACTION_PROMPT, names) + targets },
    { name: 'detective', role: GAME_ROLES.DETECTIVE, tail: 'night', choice: true, command: format(BOT_DETECTIVE_ACTION_PROMPT, names) + targets },
    { name: 'maniac', role: GAME_ROLES.MANIAC, tail: 'night', choice: true, command: format(BOT_MANIAC_ACTION_PROMPT, names) + targets },
    { name: 'end-of-day notes', role: GAME_ROLES.VILLAGER, tail: 'summary', choice: false, command: format(BOT_DAY_SUMMARY_PROMPT, names) },
    { name: 'after-game chat', role: GAME_ROLES.VILLAGER, tail: 'table', choice: false, state: GAME_STATES.AFTER_GAME_DISCUSSION, command: format(GM_COMMAND_REPLY_TO_DISCUSSION, { ...names, messages_used: '3', messages_total: '28', vote_progress_pct: '11%' }) },
];

const CONVERSATIONS = 3;
const REPLIES_IN_A_ROW = 4;

/** Sets up `turn` for the test bot on `model`: the game, its command and a fresh agent. */
function setUp(model: string, turn: Turn) {
    const base = DAY2_VOTE_GAME.bots.find(b => b.name === TEST_BOT_NAME)!;
    const bot: Bot = { ...base, role: turn.role, aiType: model };
    const game: Game = { ...DAY2_VOTE_GAME, ...(turn.state ? { gameState: turn.state } : {}), bots: DAY2_VOTE_GAME.bots.map(b => b.name === bot.name ? bot : b) };
    const command: GameMessage = {
        id: null, recipientName: bot.name, authorName: GAME_MASTER, msg: turn.command, messageType: MessageType.GM_COMMAND,
        day: game.currentDay, timestamp: Date.now(), turnTail: buildBotTurnTail(bot, game, turn.tail),
    };
    const agent = AgentFactory.createAgent(bot.name, buildBotSystemPrompt(bot, game), model, { [API_KEY_CONSTANTS.ANTHROPIC]: KEY! }, true);
    agent.invalidResponseRetries = 0;
    return { bot, command, agent };
}

/** One bot after a few replies of its own, each stored as the game stores it. Returns the problems. */
async function converse(model: string): Promise<string[]> {
    const messages = DAY2_MESSAGES.filter(m => m.messageType !== MessageType.VOTE_MESSAGE && m.authorName !== TEST_BOT_NAME);
    const problems: string[] = [];
    for (let i = 0; i < REPLIES_IN_A_ROW; i++) {
        const { bot, command, agent } = setUp(model, TURNS[0]);
        const history = convertToAIMessages(bot.name, [...messages, command], replaysOwnTurnsAsJson(model));
        try {
            const [reply, thinking, , signature] = await askBotText(agent, history, model);
            messages.push(command, {
                id: null, recipientName: RECIPIENT_ALL, authorName: bot.name, messageType: MessageType.BOT_ANSWER, day: command.day, timestamp: Date.now(),
                msg: { reply, thinking, ...getProviderSignatureFields(model, signature) },
            }, {
                id: null, recipientName: RECIPIENT_ALL, authorName: 'Akira', messageType: MessageType.BOT_ANSWER, day: command.day, timestamp: Date.now(),
                msg: { reply: ['That is still not an answer, Kenji. Who do you suspect, and why only now?', 'Emiko, he keeps naming you. Say something for yourself.', 'Then explain your vote on Hiroshi once more, slowly.', 'We are running out of time.'][i] },
            });
        } catch (e: any) {
            problems.push(`reply ${i + 1}: ${e?.message ?? e}`);
        }
    }
    return problems;
}

async function askTurn(model: string, turn: Turn): Promise<string> {
    const { bot, command, agent } = setUp(model, turn);
    const history = convertToAIMessages(bot.name, [...DAY2_MESSAGES, command], replaysOwnTurnsAsJson(model));
    if (!turn.choice) {
        const [text] = await askBotText(agent, history, model);
        return text ? '' : 'no text';
    }
    const [answer] = await askBotChoice(agent, history);
    return !answer?.comment ? 'no reason in comment' : !VALID_VOTE_TARGETS.includes(answer.target ?? '') ? `bad target ${answer.target}` : '';
}

(KEY ? describe : describe.skip)('Claude models answer every kind of bot turn', () => {
    // Asked up front, three at a time per model: many more made the API hold answers back past a minute.
    const failures: Record<string, string[]> = {};
    beforeAll(async () => {
        await Promise.all(MODELS.map(async model => {
            failures[`${model} conversation`] = (await Promise.all(Array.from({ length: CONVERSATIONS }, () => converse(model)))).flat();
            const turns = [...TURNS];
            await Promise.all(Array.from({ length: 3 }, async () => {
                for (let turn = turns.shift(); turn; turn = turns.shift()) {
                    const problem = await askTurn(model, turn).catch(e => String(e?.message ?? e));
                    (failures[`${model} ${turn.name}`] ??= []).push(...(problem ? [problem] : []));
                }
            }));
        }));
    }, 300000);

    for (const model of MODELS) {
        it.each(['conversation', ...TURNS.map(t => t.name)])(`${model}: %s`, name => {
            expect(failures[`${model} ${name}`]).toEqual([]);
        });
    }
});
