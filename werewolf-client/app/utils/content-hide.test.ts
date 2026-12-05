import {
    HIDDEN_MESSAGE_TEXT, hiddenBody, hiddenByFor, isHideableMessage, isRefusalStop, isSuspectVerdict,
    mayRetryAfterHide, refusalHelpFor,
} from './content-hide';
import {GameMessage, MessageType, RECIPIENT_ALL, SystemErrorMessage} from '@/app/api/game-models';
import {LLM_CONSTANTS} from '@/app/ai/ai-models';
import {providerKeyOf} from '@/app/api/provider-blocks';
import {convertToAIMessages} from '@/app/utils/message-utils';

const MODEL = LLM_CONSTANTS.GEMINI_FLASH;
const KEY = providerKeyOf(MODEL)!;
const refusal = (context: Record<string, any> = {}): SystemErrorMessage => ({
    error: 'refused', details: '', context: {model: MODEL, ...context}, recoverable: true, timestamp: 1, code: 'MODEL_REFUSAL',
});
const message = (over: Partial<GameMessage> = {}): GameMessage => ({
    id: 'm1', recipientName: RECIPIENT_ALL, authorName: 'Ann', msg: 'something crude',
    messageType: MessageType.HUMAN_PLAYER_MESSAGE, day: 2, timestamp: 1, ...over,
});
const block = {provider: 'Google', reason: 'PROHIBITED_CONTENT', model: MODEL, day: 2, at: 1};

describe('isRefusalStop', () => {
    it('reads the typed code and the provider wording', () => {
        expect(isRefusalStop(refusal())).toBe(true);
        expect(isRefusalStop({...refusal(), code: 'PROVIDER_BLOCKED'})).toBe(true);
        expect(isRefusalStop({...refusal(), code: undefined, error: 'Google is blocked in this game: …'})).toBe(true);
        expect(isRefusalStop({...refusal(), code: undefined, error: 'timeout'})).toBe(false);
        expect(isRefusalStop(null)).toBe(false);
    });
});

describe('what can be hidden, and by whom', () => {
    it("only today's messages to the table, once", () => {
        expect(isHideableMessage(message(), 2)).toBe(true);
        expect(isHideableMessage(message({messageType: MessageType.BOT_ANSWER}), 2)).toBe(true);
        expect(isHideableMessage(message({messageType: MessageType.VOTE_MESSAGE}), 2)).toBe(true);
        expect(isHideableMessage(message({day: 1}), 2)).toBe(false);
        expect(isHideableMessage(message({recipientName: 'WEREWOLVES'}), 2)).toBe(false);
        expect(isHideableMessage(message({messageType: MessageType.GM_COMMAND}), 2)).toBe(false);
        expect(isHideableMessage(message({hidden: 'host'}), 2)).toBe(false);
    });

    it('the host hides any message, another player their own', () => {
        expect(hiddenByFor({character: 'Ann', host: true}, message({authorName: 'Bo'}))).toBe('host');
        expect(hiddenByFor({character: 'Bo', host: false}, message({authorName: 'Bo'}))).toBe('author');
        expect(hiddenByFor({character: 'Bo', host: false}, message({authorName: 'Ann'}))).toBeNull();
    });
});

describe('hiddenBody', () => {
    it('keeps the shape of each type and drops the thinking', () => {
        expect(hiddenBody(message())).toBe(HIDDEN_MESSAGE_TEXT);
        expect(hiddenBody(message({
            messageType: MessageType.BOT_ANSWER,
            msg: {reply: 'bad', thinking: 'bad too', anthropicThinkingSignature: 'sig'},
        }))).toEqual({reply: HIDDEN_MESSAGE_TEXT});
        expect(hiddenBody(message({messageType: MessageType.VOTE_MESSAGE, msg: {who: 'Bo', why: 'bad'}})))
            .toEqual({who: 'Bo', why: HIDDEN_MESSAGE_TEXT});
    });

    it('is what a bot reads in place of the words', () => {
        const hidden = message({msg: hiddenBody(message()), hidden: 'host'});
        const command = message({id: 'm2', authorName: 'Game Master', recipientName: 'Bo', messageType: MessageType.GM_COMMAND, msg: 'Bo, reply.'});
        const prompt = convertToAIMessages('Bo', [hidden, command]).map(m => m.content).join('\n');
        expect(prompt).toContain(`**1. Ann:** ${HIDDEN_MESSAGE_TEXT}`);
        expect(prompt).not.toContain('something crude');
    });

    it("replaces a bot's own turn too, without its thinking", () => {
        const own = message({authorName: 'Bo', messageType: MessageType.BOT_ANSWER, msg: {reply: 'bad', thinking: 'bad too'}});
        const [turn] = convertToAIMessages('Bo', [{...own, msg: hiddenBody(own), hidden: 'host'}]);
        expect(turn.content).toBe(HIDDEN_MESSAGE_TEXT);
        expect(turn.thinking).toBeUndefined();
    });
});

describe('the same model again', () => {
    it('once per provider per game', () => {
        const game = {errorState: refusal(), providerBlocks: {[KEY]: block}};
        expect(mayRetryAfterHide(game)).toBe(true);
        expect(mayRetryAfterHide({...game, providerSecondChances: {[KEY]: {...block, liftedAt: 2}}})).toBe(false);
        expect(mayRetryAfterHide({...game, providerBlocks: {[KEY]: {...block, final: true as const}}})).toBe(false);
    });

    it('not for an error that is no refusal', () => {
        expect(mayRetryAfterHide({errorState: {...refusal(), code: undefined}, providerBlocks: {}})).toBe(false);
    });
});

describe('refusalHelpFor', () => {
    const suspects = [{id: 'm1', author: 'Ann'}, {id: 'm5', author: 'Bo'}];
    const game = {errorState: refusal({suspects}), providerBlocks: {[KEY]: block}};

    it('shows the host every marked message and a player only their own', () => {
        expect(refusalHelpFor(game, {name: 'Ann', host: true})).toEqual({suspects: ['m1', 'm5'], retryOnHide: true});
        expect(refusalHelpFor(game, {name: 'Bo', host: false})).toEqual({suspects: ['m5'], retryOnHide: true});
        expect(refusalHelpFor(game, {name: 'Cy', host: false})).toEqual({suspects: [], retryOnHide: true});
    });

    it('is absent without a seat or without a refusal', () => {
        expect(refusalHelpFor(game, null)).toBeUndefined();
        expect(refusalHelpFor({...game, errorState: null}, {name: 'Ann', host: true})).toBeUndefined();
    });
});

describe('isSuspectVerdict', () => {
    it('marks grey and would-block, nothing else', () => {
        expect(['grey', 'would_block', 'ok', 'error', 'skipped', undefined].map(v => isSuspectVerdict(v)))
            .toEqual([true, true, false, false, false, false]);
    });
});
