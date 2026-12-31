import {LLM_CONSTANTS} from '@/app/ai/ai-models';
import {
    getCandidateModelsForTier,
    validateModelUsageForTier
} from '@/app/ai/model-limit-utils';

describe('free tier model limits', () => {
    it('allows unlimited models to be reused by bots', () => {
        expect(() =>
            validateModelUsageForTier('free', LLM_CONSTANTS.DEEPSEEK_FLASH, [LLM_CONSTANTS.DEEPSEEK_FLASH, LLM_CONSTANTS.DEEPSEEK_FLASH])
        ).not.toThrow();
    });

    // Since 2026-12-15 the Free tier is the cheapest band only (plus the trial models): GLM-5.4
    // (once one bot per free game) and DeepSeek Pro (once three) are Paid.
    it('refuses the models that used to be capped per game, even once', () => {
        expect(() => validateModelUsageForTier('free', LLM_CONSTANTS.GLM, [])).toThrow('not available on the free tier');
        expect(() => validateModelUsageForTier('free', LLM_CONSTANTS.DEEPSEEK_FLASH, [LLM_CONSTANTS.DEEPSEEK_PRO])).toThrow('not available on the free tier');
        expect(() => validateModelUsageForTier('free', LLM_CONSTANTS.DEEPSEEK_FLASH, [LLM_CONSTANTS.GPT])).toThrow('not available on the free tier');
    });

    it('lets a whole table sit on one cheap model', () => {
        expect(() => validateModelUsageForTier('free', LLM_CONSTANTS.GPT_MINI, Array(15).fill(LLM_CONSTANTS.GPT_MINI))).not.toThrow();
    });

    it('rejects models that are unavailable on the free tier', () => {
        expect(() =>
            validateModelUsageForTier('free', LLM_CONSTANTS.CLAUDE_OPUS, [])
        ).toThrow('not available on the free tier');

        // Kimi K3.1 Pro Highspeed is paid-only on its estimate.
        expect(() =>
            validateModelUsageForTier('free', LLM_CONSTANTS.KIMI_HIGHSPEED, [])
        ).toThrow('not available on the free tier');
    });

    it.each([LLM_CONSTANTS.CLAUDE_SONNET, LLM_CONSTANTS.MUSE_WONDER, LLM_CONSTANTS.GEMINI_FLASH])('%s is Paid only again after its trial; a Free game that holds one keeps it', model => {
        const cheap = LLM_CONSTANTS.DEEPSEEK_FLASH;
        expect(() => validateModelUsageForTier('free', cheap, [model])).toThrow();
        expect(() => validateModelUsageForTier('free', cheap, [model, cheap], [model, LLM_CONSTANTS.GPT_MINI])).not.toThrow();
        expect(() => validateModelUsageForTier('free', cheap, [model, model], [model, cheap])).toThrow();
        expect(() => validateModelUsageForTier('paid', model, [model])).not.toThrow();
    });

    it('allows paid tier users to reuse any models without per-game caps', () => {
        expect(() =>
            validateModelUsageForTier('paid', LLM_CONSTANTS.CLAUDE_OPUS, Array(3).fill(LLM_CONSTANTS.CLAUDE_OPUS))
        ).not.toThrow();
    });

    it('lists only free-tier-accessible models for random selection', () => {
        const candidates = getCandidateModelsForTier('free');
        expect(candidates).toContain(LLM_CONSTANTS.CLAUDE_HAIKU);
        expect(candidates).not.toContain(LLM_CONSTANTS.DEEPSEEK_PRO);
        expect(candidates).toHaveLength(13);
        expect(candidates).toContain(LLM_CONSTANTS.GEMINI_NEON);
        expect(candidates).not.toContain(LLM_CONSTANTS.GEMINI_FLASH);
        expect(candidates).not.toContain(LLM_CONSTANTS.CLAUDE_OPUS);
    });
});
