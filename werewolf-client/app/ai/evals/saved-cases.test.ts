import { LLM_CONSTANTS } from '@/app/ai/ai-models';
import { setUpCase, loadSavedCases, REWRITE_MARKER } from '@/app/ai/evals/saved-cases';
import { GAME_MASTER, MessageType } from '@/app/api/game-models';

// The live run of these cases is app/ai/bot-turns.test.ts. Here: they still load and still build.
describe('saved cases of real failures', () => {
    const cases = loadSavedCases();

    it('are few, with an id of their own', () => {
        expect(new Set(cases.map(c => c.id)).size).toBe(cases.length);
        expect(cases.length).toBeGreaterThanOrEqual(4);
        expect(cases.length).toBeLessThanOrEqual(10);
    });

    it.each(cases.map(c => [c.id, c] as const))('%s: ends on the command the bot failed on', (_id, saved) => {
        const last = saved.messages[saved.messages.length - 1];
        expect([last.authorName, last.recipientName, last.messageType]).toEqual([GAME_MASTER, saved.botName, MessageType.GM_COMMAND]);
        for (const model of [LLM_CONSTANTS.CLAUDE_SONNET, LLM_CONSTANTS.DEEPSEEK_FLASH]) {
            const { bot, system, messages, historyOf } = setUpCase(saved, model);
            const history = historyOf(messages);
            expect(bot.isAlive).toBe(true);
            expect(system).toContain(saved.botName);
            expect(history[history.length - 1].role).toBe('user');
            expect(history[history.length - 1].content).toContain(`${saved.botName} (you)`);
            // A sealed reasoning in a file is dead weight: the seal breaks on any change (see `forward`).
            expect(JSON.stringify(saved)).not.toMatch(/ThinkingSignature|encryptedReasoning/i);
            // The bot's own earlier turn is there: that is what the failures had in common.
            expect(history.some(m => m.role === 'assistant')).toBe(true);
        }
    });

    it.each(cases.map(c => [c.id, c] as const))('%s: carries nothing of the account or the unscrubbed game', (_id, saved) => {
        // The rebuilt case stands on the test scene, which has an invented owner.
        if (saved.source !== 'captured') return;
        const text = JSON.stringify(saved);
        expect(text).not.toContain(REWRITE_MARKER);
        expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
        for (const field of ['ownerEmail', 'seats', 'seatEmails', 'theme', 'description', 'contentVerdict', 'hiddenOriginal']) {
            expect(text).not.toContain(`"${field}"`);
        }
    });
});
