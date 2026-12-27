/**
 * ONE answer schema for every bot turn.
 *
 * Why: on the providers that enforce a JSON schema, the prompt cache is keyed on the output
 * format. A plain-text discussion reply followed by a schema vote (and four different night
 * schemas) threw the cached day away at every switch — measured 2026-11-12: 0% of the
 * vote's input read from cache on OpenAI, Mistral and Gemini, 77-90% with one schema on both
 * calls (scripts/probe-unified-schema.ts). So every turn sends the SAME four string
 * fields with generic descriptions, the turn tail says which ones this turn needs
 * (botAnswerFormatLine), and code validates them. Never add a per-turn or per-role schema,
 * a per-turn enum, or a turn-specific description here: any difference is a cache miss.
 *
 * Scope: providers that enforce schemas (enforcesSchema in the library) use it for every
 * turn. The others (DeepSeek, MiniMax, Grok, GLM, Fugu, Meta) keep plain text for text
 * turns — they do not lose the cache on a format switch, and without enforcement a long
 * reply inside JSON is the malformed-answer risk we left behind — and get the same schema,
 * described in the prompt by their agents, for turns that need a choice.
 */
import { z } from 'zod';
import { AbstractAgent, AIMessage, API_KEY_CONSTANTS, enforcesSchema, SupportedAiModels, TokenUsage } from '@hiper2d/ai-agents';
import { resolveModelId } from '@/app/ai/ai-models';
import { BotResponseError } from '@/app/api/game-models';
import { invalidActionExplanation } from '@/app/api/retry-hint';
import { unwrapJsonReply } from '@/app/utils/text-format';

// Plain strings, "" when a turn does not use a field — NOT nullable. With nullable fields
// GPT-6.1 Terra could not settle on null: it wrote "action", "comment", "." or prose into the
// unused fields (9 of 10 discussion replies) and about one call in five never finished (15
// production timeouts in 77 calls on 2026-11-13/14, none in the 170 before; 0 of 20 with
// plain strings). The same family as the 2026-09-05 whitespace runaway: an OpenAI model
// given a field it has nothing to put in. Do not make these nullable or optional again.
export const BotTurnZodSchema = z.object({
    comment: z.string().describe('Your text reply, when the command asks for one. Otherwise an empty string.'),
    target: z.string().describe('One exact player name, when the command asks you to choose a player. Otherwise an empty string.'),
    action: z.string().describe('The action to apply to the target, when the command asks you to pick an action. Otherwise an empty string.'),
    story: z.string().describe('One short in-world sentence of mood and imagery, when the command invites one. Otherwise an empty string.'),
});

export interface BotTurnAnswer {
    comment: string | null;
    target: string | null;
    action: string | null;
    story: string | null;
}

type AskResult<T> = [T, string, TokenUsage | undefined, string | undefined];

/** Whether this model answers EVERY turn through the shared schema (see the file comment). */
export function usesSharedSchema(aiType: string): boolean {
    return enforcesSchema(resolveModelId(aiType));
}

/**
 * Whether the bot's own earlier turns go back to this model as the JSON it wrote, not as prose.
 * Claude only. Sonnet 5.6 copies the shape of its earlier turns: with prose in the history it
 * starts its answer as prose, the enforced schema forbids that, and the call ends with
 * `schema_enforcement_failed` and no text. Two stored turns of a production game replayed
 * 2026-12-27: 13 of 20 finished calls failed with prose, 0 of 17 with JSON.
 */
export function replaysOwnTurnsAsJson(aiType: string): boolean {
    return SupportedAiModels[resolveModelId(aiType)]?.apiKeyName === API_KEY_CONSTANTS.ANTHROPIC;
}

/** Unused fields arrive as "" (asked for), sometimes "null" or "none"; all read as null. */
function cleanField(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return !trimmed || /^(null|none|n\/a)$/i.test(trimmed) ? null : trimmed;
}

function cleanAnswer(raw: any): BotTurnAnswer {
    return {
        comment: cleanField(raw?.comment),
        target: cleanField(raw?.target),
        action: cleanField(raw?.action),
        story: cleanField(raw?.story),
    };
}

/**
 * A turn whose answer is text only (intro, discussion, post-game chat, the werewolves'
 * night chat, end-of-day notes). Returns the text, or null when the model gave none.
 * Fields the turn did not ask for are ignored: Mistral fills `target`/`action` on
 * discussion turns even when told to leave them empty.
 */
/**
 * A bot turn's whole request is replayed by the bot's next call (the turn tail is stored on
 * its GM command), so Claude's message cache breakpoint goes on the LAST message, like every
 * other provider's cache sees it; the library default (one message back) is for an unsaved
 * tail. The end-of-day notes call is the one request that is not replayed: the day is
 * compacted right after it, and it reads the day's cache like any other turn.
 */
function anchorCacheOnLastMessage(agent: AbstractAgent): void {
    agent.cacheAnchor = 'last';
}

/**
 * A text turn whose `comment` is empty is an invalid answer, not a reply: the four empty
 * strings pass the schema, so the library is told here, and it re-sends once like any other
 * empty or malformed answer (first seen 2026-11-16: Mistral Small planned a reply in its
 * thinking, then returned all four fields empty; the player got the "did not respond" banner).
 */
function rejectEmptyComment(raw: unknown): string | null {
    return cleanField((raw as { comment?: unknown } | null)?.comment) === null ? 'the `comment` field is empty on a turn that asks for text' : null;
}

export async function askBotText(agent: AbstractAgent, history: AIMessage[], aiType: string): Promise<AskResult<string | null>> {
    anchorCacheOnLastMessage(agent);
    if (usesSharedSchema(aiType)) {
        const [raw, thinking, usage, signature] = await agent.askWithZodSchema(BotTurnZodSchema, history, rejectEmptyComment);
        return [cleanAnswer(raw).comment, thinking, usage, signature];
    }
    const [text, thinking, usage, signature] = await agent.askText(history);
    return [text ? unwrapJsonReply(text) : null, thinking, usage, signature];
}

/** A turn that needs a choice (vote, night action): the shared schema on every provider. */
export async function askBotChoice(agent: AbstractAgent, history: AIMessage[]): Promise<AskResult<BotTurnAnswer | null>> {
    anchorCacheOnLastMessage(agent);
    const [raw, thinking, usage, signature] = await agent.askWithZodSchema(BotTurnZodSchema, history);
    return [raw ? cleanAnswer(raw) : null, thinking, usage, signature];
}

/**
 * The `action` of a night answer, checked against what the command offered. Missing means
 * the role's normal action. An answer that names exactly one allowed action is read as it
 * ("Kill.", "kill Oren"); naming none or several is a rejected answer (surfaced like a
 * wrong target: the user's Retry carries the explanation back to the model).
 */
export function resolveBotAction<T extends string>(answer: BotTurnAnswer, allowed: readonly T[], fallback: T, botName: string): T {
    if (answer.action === null) return fallback;
    const words = answer.action.toLowerCase().split(/[^a-z_]+/);
    const named = allowed.filter(a => words.includes(a));
    if (named.length === 1) return named[0];
    throw new BotResponseError(
        `Invalid action: ${answer.action}`,
        `${botName} answered with the action "${answer.action}". Allowed: ${allowed.join(', ')}`,
        { botName, selectedAction: answer.action, allowedActions: [...allowed] },
        true,
        invalidActionExplanation(answer.action, [...allowed])
    );
}

/** What a turn asks the bot to put in the shared fields. */
export type BotAnswerKind = 'reply' | 'notes' | 'vote' | 'night';

const JSON_HEAD = '**ANSWER FORMAT:** a JSON object with exactly four fields: `comment`, `target`, `action`, `story`. ';
// Ask for a short explanation, never for the model's "reasoning", "thinking" or "private notes":
// Anthropic reads that as extracting its hidden thinking and refuses the request
// (`reasoning_extraction`; Opus 5.6 refused all four night roles until 2026-12-27).
const JSON_FIELDS: Record<BotAnswerKind, string> = {
    reply: 'Put your reply in `comment` as plain prose (no quotation marks around it, no JSON inside it). Set `target`, `action` and `story` to "" (an empty string).',
    notes: 'Put your notes in `comment` as plain prose. Set `target`, `action` and `story` to "" (an empty string).',
    vote: 'Put the ONE name you vote for in `target`, copied exactly from the candidate list, and your brief reason in `comment`. Set `action` and `story` to "" (an empty string).',
    night: 'Put the ONE name you choose in `target`, copied exactly from the list of targets, and one or two sentences on why you chose them in `comment`. `action`: one of the actions the command lists, or "" (an empty string) when it lists none or you take the default. `story`: the optional one-sentence hint the command describes, or "".',
};

/**
 * The last line of a turn tail: how to answer THIS turn. It lives in the tail, not in the GM
 * command's text, because it differs by provider (schema or plain text) and a game can switch
 * a bot's model mid-day; the tail a call carried is stored with its command and replayed, so
 * the line that counts is the one closing the latest block.
 */
export function botAnswerFormatLine(aiType: string, kind: BotAnswerKind): string {
    if (kind === 'vote' || kind === 'night' || usesSharedSchema(aiType)) {
        return JSON_HEAD + JSON_FIELDS[kind];
    }
    return kind === 'notes'
        ? ''
        : '**ANSWER FORMAT:** plain prose only: your words, NOT wrapped in quotation marks, no JSON.';
}
