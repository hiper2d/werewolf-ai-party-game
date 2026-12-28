/**
 * Saved cases: the moment of a real game at which a model failed, kept so every model can be
 * asked the same thing again (app/ai/bot-turns.test.ts). One JSON file per case in ./cases,
 * written by scripts/capture-bot-case.ts.
 *
 * A case holds the game state and the messages the bot could see, NOT the finished prompt: the
 * system prompt and every turn tail are rebuilt with today's code, so a case says whether the
 * prompts of today still cause the failure.
 *
 * REPLAYED FORWARD (`forward`): when the failure needs the model's own earlier replies with their
 * sealed reasoning, those cannot be stored. Claude binds the seal to the exact text before it: one
 * renamed player or one edited prompt line and the API drops the reasoning
 * (`prefix_binding_mismatch`), and the failure is gone with it (2026-12-28: the untouched game
 * failed 8 of 15 times, a renamed copy 0 of 11). So the other players' lines stay as they were
 * and the model writes each of its own replies again, live; every one of them is judged.
 *
 * THE REPOSITORY IS PUBLIC. What a person typed in the game is never stored: the capture
 * script puts a rewritten line in its place and renames the person's character.
 *
 * EVERY CASE HERE WAS SEEN TO FAIL with the old behaviour put back (2026-12-28): Sonnet with prose
 * history 3 of 15 and 2 of 9 replies, DeepSeek in JSON mode 4 of 10 blank, Mistral Nano with its
 * reasoning sent back 3,951-11,303 output tokens against 406-687 without. With today's code: none.
 * Do that check before keeping a new one.
 *
 * Add a case only when a failure shows something the others do not. 5 to 10 is the right size.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AIMessage } from '@hiper2d/ai-agents';
import { replaysOwnTurnsAsJson } from '@/app/ai/bot-turn';
import { BOT_WEREWOLF_DISCUSSION_PROMPT } from '@/app/ai/prompts/bot-prompts';
import { format } from '@/app/ai/prompts/utils';
import { DAY2_MESSAGES, DAY2_VOTE_GAME, TEST_BOT_NAME } from '@/app/ai/test-fixtures/day2-vote-fixture';
import { Bot, Game, GAME_MASTER, GAME_ROLES, GameMessage, MessageType, RECIPIENT_WEREWOLVES } from '@/app/api/game-models';
import { BotTurnKind, buildBotSystemPrompt, buildBotTurnTail } from '@/app/utils/bot-utils';
import { convertToAIMessages } from '@/app/utils/message-utils';

/** Marks a line of a person that has not been rewritten yet; such a case does not load. */
export const REWRITE_MARKER = '[[REWRITE';

export interface SavedCase {
    id: string;
    /** What failed, on which model, when, and how often it failed when replayed. */
    failure: string;
    /** `captured` from a real game, or `rebuilt` by hand because the game is gone. */
    source: 'captured' | 'rebuilt';
    botName: string;
    /** The kind of the turn asked. Text turns only so far. */
    kind: Extract<BotTurnKind, 'table' | 'night_talk'>;
    /** The bot's own earlier replies are asked again, in order, instead of taken from the file. */
    forward?: boolean;
    /** More output than this is a runaway answer. */
    maxOutputTokens: number;
    /** The game at that moment, with only the fields the prompts read. */
    game: Partial<Game> & Pick<Game, 'bots' | 'currentDay'>;
    /** The day's messages as the bot saw them; the last one is the command it failed on. */
    messages: GameMessage[];
}

export interface CaseSetup {
    bot: Bot;
    system: string;
    /** The case's messages with today's turn tails. */
    messages: GameMessage[];
    /** What the model is sent for these messages (all of them = the turn that failed). */
    historyOf: (messages: GameMessage[]) => AIMessage[];
}

/** The case on `model`, as the game builds it today. */
export function setUpCase(saved: SavedCase, model: string): CaseSetup {
    const game = { ...saved.game, bots: saved.game.bots.map(b => b.name === saved.botName ? { ...b, aiType: model } : b) } as Game;
    const bot = game.bots.find(b => b.name === saved.botName)!;
    const messages = saved.messages.map((m, i) => m.messageType === MessageType.GM_COMMAND
        // Every command carries its tail, as stored commands do. A night turn follows day turns.
        ? { ...m, turnTail: buildBotTurnTail(bot, game, i === saved.messages.length - 1 ? saved.kind : 'table') }
        : m);
    return { bot, system: buildBotSystemPrompt(bot, game), messages, historyOf: ms => convertToAIMessages(bot.name, ms, replaysOwnTurnsAsJson(model)) };
}

/**
 * DeepSeek Flash, 2026-11-01: in the second round of the wolves' night talk, right after its own
 * prose reply, it answered with 250-650 characters of whitespace (13 of 20 replays) because the
 * request forced JSON. Fixed in library 0.31.1. The two games are gone, so this is the same
 * shape on the day-2 test scene.
 */
function deepseekBlankPackTalk(): SavedCase {
    const command = (): GameMessage => ({
        id: null, recipientName: TEST_BOT_NAME, authorName: GAME_MASTER, messageType: MessageType.GM_COMMAND, day: 2, timestamp: 0,
        msg: format(BOT_WEREWOLF_DISCUSSION_PROMPT, { bot_name: TEST_BOT_NAME }),
    });
    const packSays = (authorName: string, reply: string): GameMessage => ({
        id: null, recipientName: RECIPIENT_WEREWOLVES, authorName, messageType: MessageType.BOT_ANSWER, day: 2, timestamp: 0, msg: { reply },
    });
    return {
        id: 'deepseek-blank-pack-talk',
        failure: 'DeepSeek Flash, 2026-11-01: only whitespace in round 2 of the wolves\' night talk, 13 of 20 replays',
        source: 'rebuilt', botName: TEST_BOT_NAME, kind: 'night_talk', maxOutputTokens: 6000,
        game: { ...DAY2_VOTE_GAME, bots: DAY2_VOTE_GAME.bots.map(b => [TEST_BOT_NAME, 'Emiko'].includes(b.name) ? { ...b, role: GAME_ROLES.WEREWOLF } : b) },
        messages: [
            ...DAY2_MESSAGES,
            packSays('Emiko', 'Akira is the one they follow. If he is gone by morning, nobody holds that vote together. I say Akira tonight.'),
            command(),
            packSays(TEST_BOT_NAME, 'Agreed, Akira. He pushed hardest on me today, so expect eyes on me tomorrow; keep your distance and let me take it.'),
            packSays('Emiko', 'Then it is settled. Akira tonight, and tomorrow I stay cold to you in front of the others.'),
            command(),
        ],
    };
}

export function loadSavedCases(): SavedCase[] {
    const dir = path.join(process.cwd(), 'app/ai/evals/cases');
    const captured = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => {
        const text = fs.readFileSync(path.join(dir, f), 'utf8');
        if (text.includes(REWRITE_MARKER)) throw new Error(`${f}: a line a person typed is not rewritten yet (scripts/capture-bot-case.ts --rewrites)`);
        return JSON.parse(text) as SavedCase;
    });
    return [...captured, deepseekBlankPackTalk()];
}
