import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { LLM_CONSTANTS } from '@hiper2d/ai-agents';
import * as botPrompts from '@/app/ai/prompts/bot-prompts';
import { askBotChoice, askBotText, botAnswerFormatLine, BotTurnZodSchema, replaysOwnTurnsAsJson, resolveBotAction, usesSharedSchema } from './bot-turn';
import { BotResponseError } from '@/app/api/game-models';

const agent = (schemaAnswer: unknown, text = '') => ({
    askWithZodSchema: jest.fn().mockResolvedValue([schemaAnswer, 'thought', undefined, 'sig']),
    askText: jest.fn().mockResolvedValue([text, 'thought', undefined, undefined]),
}) as any;

describe('shared bot answer schema', () => {
    it('is the same four plain string fields for every turn, never nullable', () => {
        expect(Object.keys(BotTurnZodSchema.shape)).toEqual(['comment', 'target', 'action', 'story']);
        expect(BotTurnZodSchema.parse({ comment: 'Hi.', target: '', action: '', story: '' }))
            .toEqual({ comment: 'Hi.', target: '', action: '', story: '' });
        // GPT-6.1 Terra wrote junk into nullable fields and hung (2026-11-14): keep them strings
        for (const field of Object.values(BotTurnZodSchema.shape)) {
            expect(field.isNullable()).toBe(false);
            expect(field.isOptional()).toBe(false);
        }
    });

    it('covers the providers that enforce schemas and leaves the rest on text', () => {
        for (const id of [LLM_CONSTANTS.GPT, LLM_CONSTANTS.CLAUDE_HAIKU, LLM_CONSTANTS.GEMINI_FLASH, LLM_CONSTANTS.MISTRAL_NANO, LLM_CONSTANTS.QWEN_FLASH, LLM_CONSTANTS.KIMI]) {
            expect(usesSharedSchema(id)).toBe(true);
        }
        for (const id of [LLM_CONSTANTS.DEEPSEEK_FLASH, LLM_CONSTANTS.MINIMAX, LLM_CONSTANTS.GROK, LLM_CONSTANTS.GLM, LLM_CONSTANTS.MUSE_SPARK]) {
            expect(usesSharedSchema(id)).toBe(false);
        }
    });

    it('replays own turns as JSON on Claude only', () => {
        for (const id of [LLM_CONSTANTS.CLAUDE_SONNET, LLM_CONSTANTS.CLAUDE_HAIKU, LLM_CONSTANTS.CLAUDE_OPUS]) {
            expect(replaysOwnTurnsAsJson(id)).toBe(true);
        }
        for (const id of [LLM_CONSTANTS.GPT, LLM_CONSTANTS.GEMINI_FLASH, LLM_CONSTANTS.MISTRAL_NANO, LLM_CONSTANTS.DEEPSEEK_FLASH]) {
            expect(replaysOwnTurnsAsJson(id)).toBe(false);
        }
    });

    it('asks a text turn through the schema on an enforcing provider and ignores stray fields', async () => {
        const a = agent({ comment: '  Hello there.  ', target: 'Cedric', action: 'respond', story: '' });
        const [reply, thinking, , signature] = await askBotText(a, [], LLM_CONSTANTS.MISTRAL_NANO);
        expect(a.askWithZodSchema).toHaveBeenCalledWith(BotTurnZodSchema, [], expect.any(Function));
        expect(a.askText).not.toHaveBeenCalled();
        expect(reply).toBe('Hello there.');
        expect(thinking).toBe('thought');
        expect(signature).toBe('sig');
    });

    it('asks a text turn as plain text elsewhere, unwrapping a one-field JSON reply', async () => {
        const a = agent(null, '{"reply": "Fine by me."}');
        const [reply] = await askBotText(a, [], LLM_CONSTANTS.DEEPSEEK_FLASH);
        expect(a.askText).toHaveBeenCalled();
        expect(a.askWithZodSchema).not.toHaveBeenCalled();
        expect(reply).toBe('Fine by me.');
    });

    it('reads "", "null" and "none" in unused fields as null', async () => {
        const [answer] = await askBotChoice(agent({ comment: 'He lied twice.', target: ' Oren ', action: 'null', story: 'None' }), []);
        expect(answer).toEqual({ comment: 'He lied twice.', target: 'Oren', action: null, story: null });
        const [empty] = await askBotText(agent({ comment: '', target: null, action: null, story: null }), [], LLM_CONSTANTS.GPT);
        expect(empty).toBeNull();
    });

    it('a text turn rejects an empty comment, so the library re-sends it; a choice turn has no such check', async () => {
        const a = agent({ comment: 'Hi.', target: '', action: '', story: '' });
        await askBotText(a, [], LLM_CONSTANTS.MISTRAL_NANO);
        const reject = a.askWithZodSchema.mock.calls[0][2];
        expect(reject({ comment: '', target: '', action: '', story: '' })).toContain('`comment` field is empty');
        expect(reject({ comment: '  ', target: 'Oren', action: '', story: '' })).toContain('empty');
        expect(reject({ comment: 'null', target: '', action: '', story: '' })).toContain('empty');
        expect(reject(null)).toContain('empty');
        expect(reject({ comment: 'Hi.', target: '', action: '', story: '' })).toBeNull();

        const choice = agent({ comment: '', target: 'Oren', action: '', story: '' });
        await askBotChoice(choice, []);
        expect(choice.askWithZodSchema).toHaveBeenCalledWith(BotTurnZodSchema, []);
    });

    it('validates the action in code: default when missing, exact match, rejected otherwise', () => {
        const base = { comment: null, target: 'Oren', story: null };
        const allowed = ['protect', 'kill'] as const;
        expect(resolveBotAction({ ...base, action: null }, allowed, 'protect', 'Ron')).toBe('protect');
        expect(resolveBotAction({ ...base, action: ' Kill. ' }, allowed, 'protect', 'Ron')).toBe('kill');
        expect(resolveBotAction({ ...base, action: 'kill Oren' }, allowed, 'protect', 'Ron')).toBe('kill');
        expect(() => resolveBotAction({ ...base, action: 'protect or kill' }, allowed, 'protect', 'Ron')).toThrow(BotResponseError);
        expect(() => resolveBotAction({ ...base, action: 'skill' }, allowed, 'protect', 'Ron')).toThrow(BotResponseError);
        let error: any;
        try { resolveBotAction({ ...base, action: 'heal' }, allowed, 'protect', 'Ron'); } catch (e) { error = e; }
        expect(error).toBeInstanceOf(BotResponseError);
        expect(error.explanation).toContain('EXACTLY ONE of: protect, kill');
    });

    it('tells each turn which fields to fill, and plain prose where there is no schema', () => {
        expect(botAnswerFormatLine(LLM_CONSTANTS.GPT, 'reply')).toContain('Put your reply in `comment`');
        expect(botAnswerFormatLine(LLM_CONSTANTS.GPT, 'notes')).toContain('Put your notes in `comment`');
        expect(botAnswerFormatLine(LLM_CONSTANTS.DEEPSEEK_FLASH, 'reply')).toContain('plain prose only');
        expect(botAnswerFormatLine(LLM_CONSTANTS.DEEPSEEK_FLASH, 'notes')).toBe('');
        // A choice is the shared schema on every provider
        for (const id of [LLM_CONSTANTS.GPT, LLM_CONSTANTS.DEEPSEEK_FLASH]) {
            expect(botAnswerFormatLine(id, 'vote')).toContain('ONE name you vote for in `target`');
            expect(botAnswerFormatLine(id, 'night')).toContain('`action`: one of the actions the command lists');
        }
    });
});

// Two production failures of 2026-12-27, kept from coming back. What the models really do with
// these prompts is checked by the live suite: npm run test:live -- claude-turns
describe('what a bot is sent', () => {
    it('never asks for the model\'s reasoning or thinking: Anthropic refuses such a request', () => {
        const forbidden = /((private|hidden|inner|internal|your) (reasoning|thinking|chain of thought)|private notes)\b(?! consistently)/i;
        const prompts = Object.entries(botPrompts).filter((e): e is [string, string] => typeof e[1] === 'string');
        expect(prompts.length).toBeGreaterThan(5);
        for (const [name, text] of prompts) {
            expect([name, forbidden.exec(text)?.[0]]).toEqual([name, undefined]);
        }
        for (const kind of ['reply', 'notes', 'vote', 'night'] as const) {
            expect(botAnswerFormatLine(LLM_CONSTANTS.CLAUDE_OPUS, kind)).not.toMatch(forbidden);
        }
        expect('your private reasoning in "comment"').toMatch(forbidden);
    });

    it('builds every bot history with replaysOwnTurnsAsJson', () => {
        const api = join(process.cwd(), 'app/api');
        const calls = readdirSync(api, { recursive: true }).map(String)
            .filter(f => f.endsWith('.ts') && !f.includes('.test.'))
            .flatMap(f => readFileSync(join(api, f), 'utf8').split('\n').filter(line => /convertToAIMessages\(\w+\.name/.test(line)));
        expect(calls.length).toBeGreaterThanOrEqual(8);
        expect(calls.filter(line => !line.includes('replaysOwnTurnsAsJson('))).toEqual([]);
    });
});
