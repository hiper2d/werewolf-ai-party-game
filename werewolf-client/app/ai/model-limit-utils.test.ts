import {
    API_KEY_CONSTANTS,
    LLM_CONSTANTS,
    SupportedAiModels,
    MODEL_PRICING,
    MEASURED_TURN_COSTS,
    MEASURED_TURN_COSTS_MIN_CALLS,
    FREE_TIER_TURN_COST_BANDS,
    FREE_TRIAL_MODELS,
    bandTurnCost,
    getCostBand,
    modelIsCheap,
    estimateTurnCostUSD,
    getTurnCost,
    resolveModelId,
    assertAllowedAsGameMaster,
    isAllowedAsGameMaster,
    isExcludedFromGmAndRandom,
} from './ai-models';
import { USER_TIERS } from '@/app/api/game-models';
import {
    assertGameMasterForTier,
    cheapFirstDealOrder,
    getStarterModels,
    isAllowedAsGameMasterForTier,
    consumeModelUsage,
    turnCostRank,
    getCandidateModelsForTier,
    getGameMasterCandidateModelsForTier,
    getRandomPoolForTier,
    getModelPickerOptions,
    freeSeatsFor,
    hasCapacity,
    FREE_TIER_UNLIMITED,
    validateModelUsageForTier,
    type ModelPickerOption,
} from './model-limit-utils';

const modelsByApiKey = (apiKeyName: string): string[] =>
    Object.entries(SupportedAiModels)
        .filter(([, cfg]) => cfg.apiKeyName === apiKeyName)
        .map(([id]) => id);

const anOpenAiModel = modelsByApiKey(API_KEY_CONSTANTS.OPENAI)[0];
const anAnthropicModel = modelsByApiKey(API_KEY_CONSTANTS.ANTHROPIC)[0];
const aGoogleModel = modelsByApiKey(API_KEY_CONSTANTS.GOOGLE)[0];
const aGrokModel = modelsByApiKey(API_KEY_CONSTANTS.GROK)[0];

describe('validateModelUsageForTier', () => {
    it('does not enforce key gating on FREE tier (unrelated free-tier rules still apply)', () => {
        // Pick a free-tier model with unlimited per-game capacity so reusing it for GM + bot is OK.
        const unlimitedFreeModel = Object.entries(SupportedAiModels).find(
            ([, cfg]) => cfg.freeTier?.available && cfg.freeTier.maxBotsPerGame === -1
        );
        expect(unlimitedFreeModel).toBeDefined();
        const [freeModelId] = unlimitedFreeModel!;
        expect(() =>
            validateModelUsageForTier(USER_TIERS.FREE, freeModelId, [freeModelId])
        ).not.toThrow();
    });

    it('PAID tier allows any real model without any key set', () => {
        expect(() =>
            validateModelUsageForTier(USER_TIERS.PAID, anOpenAiModel, [anAnthropicModel, aGoogleModel, aGrokModel])
        ).not.toThrow();
    });
});

describe('getModelPickerOptions (single source of truth for every picker)', () => {
    const byModel = (opts: ModelPickerOption[]) =>
        new Map(opts.map(o => [o.model, o]));

    // Pin concrete models with distinct free-tier policies, and self-validate the
    // cost-derived policy so this test fails loudly (rather than silently drifting)
    // if a band ever changes. Bands come from the measured cost per turn in
    // app/ai/measured-turn-costs.json (2026-12-27 measurement).
    // Since 2026-12-15 the Free tier is the cheapest band only: the two bands above it (once
    // "3 bots" and "1 bot" per free game) are Paid. The band is still computed (`getCostBand`),
    // because Random deals cheap seats first on every tier.
    const UNLIMITED = LLM_CONSTANTS.DEEPSEEK_FLASH;   // 0.06¢ per turn <= 0.3¢ → the cheapest band, Free
    const LIMITED_3 = LLM_CONSTANTS.DEEPSEEK_PRO;     // 0.47¢ <= 1¢ → the second band, Paid
    const SINGLE_1 = LLM_CONSTANTS.MUSE_SPARK;         // 1.35¢ <= 2¢ → the third band, Paid
    const UNAVAILABLE = LLM_CONSTANTS.CLAUDE_OPUS;     // too few turns measured; estimated 5.2¢ > 2¢ → the most expensive band

    it('pins the assumed free-tier policies (guards against measurement drift)', () => {
        expect(SupportedAiModels[UNLIMITED].freeTier).toMatchObject({ available: true, maxBotsPerGame: -1 });
        expect(SupportedAiModels[LIMITED_3].freeTier).toMatchObject({ available: false, maxBotsPerGame: 0 });
        expect(SupportedAiModels[SINGLE_1].freeTier).toMatchObject({ available: false, maxBotsPerGame: 0 });
        expect(SupportedAiModels[UNAVAILABLE].freeTier).toMatchObject({ available: false, maxBotsPerGame: 0 });
        expect(getCostBand(UNLIMITED).maxBotsPerGame).toBe(-1);
        expect(getCostBand(LIMITED_3).maxBotsPerGame).toBe(3);
        expect(getCostBand(SINGLE_1).maxBotsPerGame).toBe(1);
        expect(getCostBand(UNAVAILABLE).maxBotsPerGame).toBe(0);
        expect([UNLIMITED, LIMITED_3, SINGLE_1, UNAVAILABLE].map(modelIsCheap)).toEqual([true, false, false, false]);
    });

    it('the Free tier is the cheapest band with no per-game cap, plus the trial models at one bot', () => {
        for (const [id, config] of Object.entries(SupportedAiModels)) {
            const cheapest = getCostBand(id).available && getCostBand(id).maxBotsPerGame === -1;
            expect({ id, freeTier: config.freeTier }).toEqual({
                id,
                freeTier: FREE_TRIAL_MODELS.includes(id) ? { available: true, maxBotsPerGame: 1 }
                    : cheapest ? { available: true, maxBotsPerGame: -1 } : { available: false, maxBotsPerGame: 0 },
            });
        }
        // One cheap model from each of nine providers (Kimi K3.2 Flash since 2027-01-01), two from
        // Mistral (5 Nano and 5 Flash), and the trial models: Neon, Kimi Highspeed, Fugu Max and Sol.
        expect(getCandidateModelsForTier(USER_TIERS.FREE).sort()).toEqual([
            LLM_CONSTANTS.CLAUDE_HAIKU, LLM_CONSTANTS.DEEPSEEK_FLASH, LLM_CONSTANTS.GEMINI_LITE, LLM_CONSTANTS.GLM_FLASH,
            LLM_CONSTANTS.GPT_MINI, LLM_CONSTANTS.MINIMAX, LLM_CONSTANTS.MISTRAL_FLASH, LLM_CONSTANTS.MISTRAL_NANO, LLM_CONSTANTS.QWEN_FLASH, LLM_CONSTANTS.KIMI_FLASH,
            LLM_CONSTANTS.GEMINI_NEON, LLM_CONSTANTS.KIMI_HIGHSPEED, LLM_CONSTANTS.FUGU_MAX, LLM_CONSTANTS.GPT_SOL,
        ].sort());
    });

    it('bands on measured cost per turn, not the sticker output price', () => {
        // Grok 4.6 lists $6 output (the old "3 bots" band) but averages 2,200 output tokens a
        // turn, 94% hidden reasoning: 3.5¢ per turn, the most expensive model in the app.
        // (Gemini 3.1 Pro, 2.8¢ and paid-only for the same reason, was removed 2026-12-01.)
        // (Grok fell under 100 turns in the 30-day window once paid-only; its estimate is paid too.)
        expect(SupportedAiModels[LLM_CONSTANTS.GROK].freeTier).toMatchObject({ available: false, maxBotsPerGame: 0 });
        // GLM-5.3 Flash writes ~230 tokens a turn: 0.10¢, unlimited. GLM-5.4: 0.93¢ measured on 312
        // turns (2026-12-27), against 1.56¢ on the estimate it was banded on before.
        expect(SupportedAiModels[LLM_CONSTANTS.GLM_FLASH].freeTier?.maxBotsPerGame).toBe(-1);
        expect(getCostBand(LLM_CONSTANTS.GLM).maxBotsPerGame).toBe(3);
        // Cheap models that write little are unlimited whatever their sticker says.
        expect(SupportedAiModels[LLM_CONSTANTS.MINIMAX].freeTier?.maxBotsPerGame).toBe(-1);
        // MiniMax M4: 0.40¢ measured on 355 turns.
        expect(getCostBand(LLM_CONSTANTS.MINIMAX_FLAGSHIP).maxBotsPerGame).toBe(3);
        expect(SupportedAiModels[LLM_CONSTANTS.MINIMAX_FLAGSHIP].excludedFromGmAndRandom).toBeFalsy();
    });

    it('keeps the explicit overrides above the banding loop', () => {
        // Sonnet: the most expensive band; by decision since 5.5, by measurement (3.5¢) since 5.6.
        expect(getCostBand(LLM_CONSTANTS.CLAUDE_SONNET)).toEqual({ available: false, maxBotsPerGame: 0 });
        // GPT-6.1 Terra: the second band by decision, and by measurement since 2026-12-27 (0.49¢).
        expect(getCostBand(LLM_CONSTANTS.GPT)).toEqual({ available: true, maxBotsPerGame: 3 });
        // Terra is Paid since the Free tier became the cheapest band only; Sonnet keeps its band
        // and was on Free as a trial model on 2026-12-26/27 only.
        expect(SupportedAiModels[LLM_CONSTANTS.CLAUDE_SONNET].freeTier).toEqual({ available: false, maxBotsPerGame: 0 });
        expect(SupportedAiModels[LLM_CONSTANTS.GPT].freeTier).toEqual({ available: false, maxBotsPerGame: 0 });
    });

    it('falls back to the sticker-price estimate for a model with too few measured turns', () => {
        const measured = MEASURED_TURN_COSTS.models[LLM_CONSTANTS.CLAUDE_OPUS];
        expect((measured?.calls ?? 0) < MEASURED_TURN_COSTS_MIN_CALLS).toBe(true);
        const cost = getTurnCost(LLM_CONSTANTS.CLAUDE_OPUS)!;
        expect(cost.source).toBe('estimated');
        expect(cost.usd).toBeCloseTo(estimateTurnCostUSD(MODEL_PRICING[SupportedAiModels[LLM_CONSTANTS.CLAUDE_OPUS].modelApiName]), 6);
        expect(getTurnCost('not-a-model')).toBeNull();
    });

    it('maps a cost per turn to the band edges inclusively', () => {
        expect(bandTurnCost(FREE_TIER_TURN_COST_BANDS.UNLIMITED_MAX)).toEqual({ available: true, maxBotsPerGame: -1 });
        expect(bandTurnCost(FREE_TIER_TURN_COST_BANDS.UNLIMITED_MAX + 0.0001)).toEqual({ available: true, maxBotsPerGame: 3 });
        expect(bandTurnCost(FREE_TIER_TURN_COST_BANDS.LIMITED_MAX)).toEqual({ available: true, maxBotsPerGame: 3 });
        expect(bandTurnCost(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX)).toEqual({ available: true, maxBotsPerGame: 1 });
        expect(bandTurnCost(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX + 0.0001)).toEqual({ available: false, maxBotsPerGame: 0 });
    });

    it('never returns the RANDOM pseudo-model on any tier', () => {
        for (const tier of [USER_TIERS.FREE, USER_TIERS.PAID] as const) {
            const opts = getModelPickerOptions(tier, {
                showUnavailableDisabled: true,
            });
            expect(opts.find(o => o.model === LLM_CONSTANTS.RANDOM)).toBeUndefined();
        }
        // RANDOM as currentModel is ignored, not added as an escape hatch.
        const opts = getModelPickerOptions(USER_TIERS.FREE, { currentModel: LLM_CONSTANTS.RANDOM });
        expect(opts.find(o => o.model === LLM_CONSTANTS.RANDOM)).toBeUndefined();
    });

    describe('FREE tier — static capacity mode (no usageCounts)', () => {
        it('with showUnavailableDisabled: lists ALL models, premium present but disabled', () => {
            const opts = getModelPickerOptions(USER_TIERS.FREE, { showUnavailableDisabled: true });
            const m = byModel(opts);
            // Every catalog model is present.
            for (const id of Object.keys(SupportedAiModels)) {
                expect(m.has(id)).toBe(true);
            }
            expect(m.get(UNAVAILABLE)).toEqual({ model: UNAVAILABLE, disabled: true, suffix: '(Paid)' });
            expect(m.get(UNLIMITED)).toEqual({ model: UNLIMITED, disabled: false, suffix: '(unlimited)' });
            expect(m.get(LIMITED_3)).toEqual({ model: LIMITED_3, disabled: true, suffix: '(Paid)' });
            expect(m.get(SINGLE_1)).toEqual({ model: SINGLE_1, disabled: true, suffix: '(Paid)' });
        });

        it('without showUnavailableDisabled: premium/unavailable models are hidden', () => {
            const opts = getModelPickerOptions(USER_TIERS.FREE);
            const m = byModel(opts);
            expect(m.has(UNAVAILABLE)).toBe(false);
            expect(m.has(LLM_CONSTANTS.GPT_ASTRA)).toBe(false);
            expect(m.has(UNLIMITED)).toBe(true);
            expect(m.has(LIMITED_3)).toBe(false);
            expect(m.has(SINGLE_1)).toBe(false);
        });
    });

    describe('FREE tier — usage mode', () => {
        it('leaves out every model above the cheapest band', () => {
            const m = byModel(getModelPickerOptions(USER_TIERS.FREE, { usageCounts: { [LIMITED_3]: 1, [SINGLE_1]: 1 } }));
            expect(m.has(LIMITED_3)).toBe(false);
            expect(m.has(SINGLE_1)).toBe(false);
        });

        it('shows a model the game still holds from before the change, marked Paid and not selectable', () => {
            const held = getModelPickerOptions(USER_TIERS.FREE, { usageCounts: { [LIMITED_3]: 1 }, currentModel: LIMITED_3 });
            expect(byModel(held).get(LIMITED_3)).toEqual({ model: LIMITED_3, disabled: true, suffix: '(Paid)' });
        });

        it('unlimited models are never disabled regardless of usage', () => {
            const opts = getModelPickerOptions(USER_TIERS.FREE, {
                usageCounts: { [UNLIMITED]: 99 },
            });
            expect(byModel(opts).get(UNLIMITED)).toEqual({ model: UNLIMITED, disabled: false, suffix: '(unlimited)' });
        });
    });

    describe('currentModel escape hatch', () => {
        it('FREE: a now-disallowed current model is present but disabled', () => {
            const opts = getModelPickerOptions(USER_TIERS.FREE, {
                usageCounts: {},
                currentModel: UNAVAILABLE,
            });
            const entry = byModel(opts).get(UNAVAILABLE);
            expect(entry).toBeDefined();
            expect(entry!.disabled).toBe(true);
        });

        it('includes an unknown/legacy current model id as an enabled entry', () => {
            const opts = getModelPickerOptions(USER_TIERS.FREE, {
                usageCounts: {},
                currentModel: 'legacy-model-no-longer-in-catalog',
            });
            expect(byModel(opts).get('legacy-model-no-longer-in-catalog'))
                .toEqual({ model: 'legacy-model-no-longer-in-catalog', disabled: false });
        });
    });

    describe('PAID tier', () => {
        it('lists the full catalog with no key set involved, all enabled, no suffixes', () => {
            const opts = getModelPickerOptions(USER_TIERS.PAID);
            expect(opts.map(o => o.model).sort()).toEqual(Object.keys(SupportedAiModels).sort());
            for (const o of opts) {
                expect(o.disabled).toBe(false);
                expect(o.suffix).toBeUndefined();
            }
        });

        it('includes a legacy current model as an enabled escape hatch', () => {
            const opts = getModelPickerOptions(USER_TIERS.PAID, {
                currentModel: 'legacy-model-no-longer-in-catalog',
            });
            expect(byModel(opts).get('legacy-model-no-longer-in-catalog'))
                .toEqual({ model: 'legacy-model-no-longer-in-catalog', disabled: false });
        });
    });
});

// Games persist a model ID per bot and per GM, so retired IDs survive in old docs until the
// Firestore migration runs. Tier validation re-checks EVERY bot in a game, so a single stale ID
// used to throw "Unsupported AI model" and make the model picker unusable for that whole game —
// including the attempt to switch the stale bot onto a current model.
describe('deprecated model IDs in persisted games', () => {
    const LEGACY_TO_CURRENT: Array<[string, string]> = [
        ['kimi-thinking', LLM_CONSTANTS.KIMI],
        ['grok-thinking', LLM_CONSTANTS.GROK],
        ['grok-fast', LLM_CONSTANTS.GROK],
        ['gpt-5.4', LLM_CONSTANTS.GPT],
        ['deepseek-chat', LLM_CONSTANTS.DEEPSEEK_FLASH],
        ['deepseek-reasoner', LLM_CONSTANTS.DEEPSEEK_FLASH],
        // '-thinking' picker ids retired 2026-08-05 when the catalog went thinking-only.
        ['claude-opus-thinking', LLM_CONSTANTS.CLAUDE_OPUS],
        ['claude-sonnet-thinking', LLM_CONSTANTS.CLAUDE_SONNET],
        ['claude-haiku-thinking', LLM_CONSTANTS.CLAUDE_HAIKU],
        ['deepseek-flash-thinking', LLM_CONSTANTS.DEEPSEEK_FLASH],
        ['deepseek-pro-thinking', LLM_CONSTANTS.DEEPSEEK_PRO],
        ['glm-thinking', LLM_CONSTANTS.GLM],
    ];

    it.each(LEGACY_TO_CURRENT)('resolves %s to a supported model', (legacy, current) => {
        expect(resolveModelId(legacy)).toBe(current);
        expect(SupportedAiModels[resolveModelId(legacy)]).toBeDefined();
    });

    it('passes unknown IDs through untouched', () => {
        expect(resolveModelId('totally-made-up')).toBe('totally-made-up');
    });

    it.each(LEGACY_TO_CURRENT)('does not throw on a paid-tier game holding %s', (legacy) => {
        expect(() =>
            validateModelUsageForTier(USER_TIERS.PAID, LLM_CONSTANTS.GPT_MINI, [legacy])
        ).not.toThrow();
    });

    it('lets a paid-tier user switch models in a game whose OTHER bot is still on a legacy ID', () => {
        expect(() =>
            validateModelUsageForTier(
                USER_TIERS.PAID,
                LLM_CONSTANTS.GPT_MINI,
                [LLM_CONSTANTS.GPT_MINI, 'kimi-thinking']
            )
        ).not.toThrow();
    });

    it('counts a legacy ID under its replacement, not in a separate bucket', () => {
        const usage: Record<string, number> = {};
        consumeModelUsage('deepseek-flash-thinking', USER_TIERS.FREE, usage, 'for bots');
        consumeModelUsage(LLM_CONSTANTS.DEEPSEEK_FLASH, USER_TIERS.FREE, usage, 'for bots');
        expect(resolveModelId('deepseek-flash-thinking')).toBe(LLM_CONSTANTS.DEEPSEEK_FLASH);
        expect(usage).toEqual({ [LLM_CONSTANTS.DEEPSEEK_FLASH]: 2 });
        // The legacy id of a model above the cheapest band is refused like the model itself.
        expect(() => consumeModelUsage('deepseek-pro-thinking', USER_TIERS.FREE, usage, 'for bots')).toThrow(
            /not available on the free tier/
        );
    });

    describe('a free game keeps the models it held before the Free tier was cut to the cheapest band', () => {
        const CHEAP = LLM_CONSTANTS.DEEPSEEK_FLASH;
        const OLD = LLM_CONSTANTS.DEEPSEEK_PRO;
        const held = [CHEAP, OLD, OLD, CHEAP];

        it('accepts a change that leaves the held models where they are', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, OLD, LLM_CONSTANTS.GPT_MINI], held)).not.toThrow();
        });

        it('accepts a change that removes one', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, CHEAP, CHEAP], held)).not.toThrow();
        });

        it('refuses a change that adds one more of it', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, OLD, OLD], held)).toThrow(/not available on the free tier/);
        });

        it('refuses another model above the cheapest band', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, OLD, LLM_CONSTANTS.GLM], held)).toThrow(/not available on the free tier/);
        });

        it('a new game holds nothing, so the same table is refused', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, OLD, CHEAP])).toThrow(/not available on the free tier/);
        });

        it('counts a held model under its legacy id too', () => {
            expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [OLD, CHEAP], [CHEAP, 'deepseek-pro-thinking', CHEAP])).not.toThrow();
        });
    });

    it('refuses a legacy ID whose replacement is paid-only on the free tier', () => {
        const usage: Record<string, number> = {};
        expect(() => consumeModelUsage('grok-fast', USER_TIERS.FREE, usage, 'for bots')).toThrow(
            /not available on the free tier/
        );
    });

    it('still rejects a genuinely unsupported model', () => {
        expect(() =>
            validateModelUsageForTier(USER_TIERS.PAID, LLM_CONSTANTS.GPT_MINI, ['not-a-model'])
        ).toThrow(/Unsupported AI model/);
    });
});

// Kimi K3.1 Pro had a temporary 1-bot opt-in (2026-10-23) to collect measured turns; it passed
// 100 on 2026-11-02 and is banded on its measured cost like every other model.
describe('Kimi K3.1 Pro free-tier policy', () => {
    it('is banded on its measured cost (the third band), which is Paid since 2026-12-15', () => {
        const cost = getTurnCost(LLM_CONSTANTS.KIMI)!;
        expect(cost.source).toBe('measured');
        expect(getCostBand(LLM_CONSTANTS.KIMI)).toEqual(bandTurnCost(cost.usd));
        expect(SupportedAiModels[LLM_CONSTANTS.KIMI].freeTier).toEqual({ available: false, maxBotsPerGame: 0 });
    });

    it('remains selectable on paid tier', () => {
        expect(getCandidateModelsForTier(USER_TIERS.PAID)).toContain(LLM_CONSTANTS.KIMI);
    });

    it('keeps Kimi K3.1 Pro Highspeed ($4/$20) in the Expensive band; on Free it is a trial model since 2026-12-31 (paid only before, by decision)', () => {
        expect(getTurnCost(LLM_CONSTANTS.KIMI_HIGHSPEED)?.source).toBe('estimated');
        expect(getCostBand(LLM_CONSTANTS.KIMI_HIGHSPEED).available).toBe(false);
        expect(SupportedAiModels[LLM_CONSTANTS.KIMI_HIGHSPEED].freeTier).toEqual({ available: true, maxBotsPerGame: 1 });
        expect(getCandidateModelsForTier(USER_TIERS.PAID)).toContain(LLM_CONSTANTS.KIMI_HIGHSPEED);
    });
});

describe('retired model ids', () => {
    it('Gemini 4 Argon (removed 2026-12-01) resolves to Gemini 4 Neon', () => {
        expect(resolveModelId('gemini-argon')).toBe(LLM_CONSTANTS.GEMINI_NEON);
        expect(SupportedAiModels['gemini-argon']).toBeUndefined();
    });

    it('Gemini 3.1 Pro (removed 2026-12-01) resolves to Gemini 4 Neon', () => {
        expect(resolveModelId('gemini-pro')).toBe(LLM_CONSTANTS.GEMINI_NEON);
        expect(SupportedAiModels['gemini-pro']).toBeUndefined();
    });
});

describe('excludedFromGmAndRandom models (Game Master speed rule + RANDOM pool)', () => {
    const excludedFromGmAndRandom = () => Object.entries(SupportedAiModels).filter(([, c]) => c.excludedFromGmAndRandom).map(([id]) => id).sort();

    it('pins the set: story pipeline over 150s (2026-10-07), Muse Spark night narration past 60s (2026-10-12), DeepSeek V4 Pro and Argon bot-turn timeouts (2026-10-21), Kimi K3.1 Pro summary/vote timeouts (2026-10-25); MiniMax out since the M3.1 Flash repoint (35s pipeline, 2026-10-27), Mistral Large 4 in from 2026-11-03 until Mistral 5 Flash took its place (2026-12-17); Argon left with its removal (2026-12-01)', () => {
        expect(excludedFromGmAndRandom()).toEqual([
            LLM_CONSTANTS.GROK, LLM_CONSTANTS.QWEN_FLASH, LLM_CONSTANTS.QWEN_MAX, LLM_CONSTANTS.MUSE_SPARK,
            LLM_CONSTANTS.DEEPSEEK_PRO, LLM_CONSTANTS.KIMI,
        ].sort());
        expect(isExcludedFromGmAndRandom(LLM_CONSTANTS.DEEPSEEK_PRO)).toBe(true);
        expect(isExcludedFromGmAndRandom(LLM_CONSTANTS.DEEPSEEK_FLASH)).toBe(false);
    });

    it('the RANDOM pool is the tier candidates minus the excludedFromGmAndRandom models, and is never empty', () => {
        for (const tier of [USER_TIERS.FREE, USER_TIERS.PAID]) {
            const pool = getRandomPoolForTier(tier);
            expect(pool.length).toBeGreaterThan(0);
            expect(pool).toEqual(getCandidateModelsForTier(tier).filter(m => !isExcludedFromGmAndRandom(m)));
            for (const id of excludedFromGmAndRandom()) expect(pool).not.toContain(id);
        }
        // Still selectable by name: the candidate list the pickers use keeps them.
        expect(getCandidateModelsForTier(USER_TIERS.PAID)).toContain(LLM_CONSTANTS.DEEPSEEK_PRO);
        expect(getCandidateModelsForTier(USER_TIERS.FREE)).not.toContain(LLM_CONSTANTS.DEEPSEEK_PRO);
        expect(getCandidateModelsForTier(USER_TIERS.FREE)).toContain(LLM_CONSTANTS.QWEN_FLASH);
    });

    it('every excluded model is tagged slow in the library catalog, so the pickers say why', () => {
        for (const id of excludedFromGmAndRandom()) {
            const tags = SupportedAiModels[id].tags ?? [];
            expect({ id, tags }).toEqual(expect.objectContaining({
                tags: expect.arrayContaining([expect.stringMatching(/^(slow|very-slow|extremely-slow)$/)]),
            }));
        }
    });

    it('resolves retired ids before checking', () => {
        expect(resolveModelId('grok-thinking')).toBe(LLM_CONSTANTS.GROK);
        expect(isAllowedAsGameMaster('grok-thinking')).toBe(false);
        expect(isAllowedAsGameMaster(LLM_CONSTANTS.DEEPSEEK_FLASH)).toBe(true);
        // Medium 3.5 was blocked as GM; its games now run on Mistral 5 Nano, which is allowed.
        expect(resolveModelId('mistral-medium')).toBe(LLM_CONSTANTS.MISTRAL_NANO);
        // Small 4 and Large 4 were replaced by Mistral 5 on 2026-12-17.
        expect(resolveModelId('mistral-small')).toBe(LLM_CONSTANTS.MISTRAL_NANO);
        expect(resolveModelId('mistral-large')).toBe(LLM_CONSTANTS.MISTRAL_FLASH);
        expect(isAllowedAsGameMaster('mistral-large')).toBe(true);
        expect(isAllowedAsGameMaster('mistral-medium')).toBe(true);
    });

    it('GM candidates are the tier candidates minus the blocked set, and on Free minus the trial models', () => {
        for (const tier of [USER_TIERS.FREE, USER_TIERS.PAID]) {
            const gm = getGameMasterCandidateModelsForTier(tier);
            expect(gm.length).toBeGreaterThan(0);
            expect(gm).toEqual(getCandidateModelsForTier(tier).filter(m => !isExcludedFromGmAndRandom(m)
                && !(tier === USER_TIERS.FREE && FREE_TRIAL_MODELS.includes(m))));
        }
    });

    it('assertAllowedAsGameMaster names the model and lets RANDOM through for later resolution', () => {
        expect(() => assertAllowedAsGameMaster(LLM_CONSTANTS.QWEN_FLASH)).toThrow('Qwen3.8 Flash is too slow to be the Game Master.');
        expect(() => assertAllowedAsGameMaster(LLM_CONSTANTS.RANDOM)).not.toThrow();
        expect(() => assertAllowedAsGameMaster(LLM_CONSTANTS.CLAUDE_HAIKU)).not.toThrow();
    });
});

describe('trial models on Free (2026-12-26), all on one shared seat (2026-12-31)', () => {
    const CHEAP = LLM_CONSTANTS.DEEPSEEK_FLASH;

    it.each([...FREE_TRIAL_MODELS])('%s: one bot, never two, never the Game Master, not in a starter game', model => {
        expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [model, CHEAP])).not.toThrow();
        expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [model, model])).toThrow(/only be used once per game/);
        expect(isAllowedAsGameMasterForTier(model, USER_TIERS.FREE)).toBe(false);
        expect(() => assertGameMasterForTier(model, USER_TIERS.FREE)).toThrow(/only play as a bot on the free tier/);
        expect(() => assertGameMasterForTier(model, USER_TIERS.PAID)).not.toThrow();
        expect(getStarterModels()).not.toContain(model);
    });

    const [A, B, C] = FREE_TRIAL_MODELS;
    const FLASH = LLM_CONSTANTS.KIMI_FLASH;
    const free = (bots: string[], held?: string[]) => () => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, bots, held);

    it('Kimi Flash has graduated: Cheap by its measured cost, any number of bots, Game Master and starter games included', () => {
        expect(getTurnCost(FLASH)).toMatchObject({source: 'measured'});
        expect(modelIsCheap(FLASH)).toBe(true);
        expect(free([FLASH, FLASH, FLASH])).not.toThrow();
        expect(getGameMasterCandidateModelsForTier(USER_TIERS.FREE)).toContain(FLASH);
        expect(getStarterModels()).toContain(FLASH);
    });

    it('a game holds ONE of the expensive ones, whichever it is, and Kimi Flash beside it', () => {
        for (const x of FREE_TRIAL_MODELS) for (const y of FREE_TRIAL_MODELS) {
            expect(free([x, CHEAP, y])).toThrow(x === y ? /only be used once per game/ : /only one of its larger trial models/);
        }
        expect(free([A, FLASH, CHEAP])).not.toThrow();
        expect(() => validateModelUsageForTier(USER_TIERS.PAID, CHEAP, [A, B, C])).not.toThrow();
    });

    it('a game that already held several keeps them, may swap down, and never adds one, in any order', () => {
        const held = [CHEAP, A, B, CHEAP];
        expect(free([A, B, LLM_CONSTANTS.GPT_MINI], held)).not.toThrow();
        expect(free([A, CHEAP, CHEAP], held)).not.toThrow();
        expect(free([A, B, C], held)).toThrow(/only one of its larger trial models/);
        expect(free([C, B, CHEAP], held)).toThrow(/only one of its larger trial models/);
        // The new model listed BEFORE the held one is still the one that is refused.
        expect(free([B, A], [CHEAP, CHEAP, A])).toThrow(/only one of its larger trial models/);
        // One for another is a swap.
        expect(free([B, CHEAP], [CHEAP, A, CHEAP])).not.toThrow();
    });

    it('capacity, pickers and the form count the seat once', () => {
        expect(hasCapacity(B, USER_TIERS.FREE, {})).toBe(true);
        expect(hasCapacity(B, USER_TIERS.FREE, {[A]: 1})).toBe(false);
        expect(hasCapacity(FLASH, USER_TIERS.FREE, {[A]: 1})).toBe(true);
        expect(freeSeatsFor([...FREE_TRIAL_MODELS])).toBe(1);
        expect(freeSeatsFor([A, CHEAP])).toBe(FREE_TIER_UNLIMITED);
        const option = (model: string, currentModel: string) =>
            getModelPickerOptions(USER_TIERS.FREE, {usageCounts: {[A]: 1, [CHEAP]: 5}, currentModel}).find(o => o.model === model);
        expect(option(B, CHEAP)).toMatchObject({disabled: true});
        expect(option(B, A)).toMatchObject({disabled: false});
        expect(option(A, A)).toMatchObject({disabled: false});
    });

    it('a game that already held two keeps both, and cannot add a third or swap one in on top of a held one', () => {
        const [model] = FREE_TRIAL_MODELS;
        const held = [CHEAP, model, model, CHEAP];
        expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [model, model, LLM_CONSTANTS.GPT_MINI], held)).not.toThrow();
        expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [model, model, model], held)).toThrow(/only be used once per game/);
        expect(() => validateModelUsageForTier(USER_TIERS.FREE, CHEAP, [model, model], [CHEAP, model, CHEAP])).toThrow(/only be used once per game/);
    });

    it('every other model may be the Free Game Master when it is on Free and fast enough', () => {
        expect(() => assertGameMasterForTier(CHEAP, USER_TIERS.FREE)).not.toThrow();
        expect(() => assertGameMasterForTier(LLM_CONSTANTS.RANDOM, USER_TIERS.FREE)).not.toThrow();
        expect(() => assertGameMasterForTier(LLM_CONSTANTS.QWEN_FLASH, USER_TIERS.FREE)).toThrow(/too slow/);
    });
});

describe('cheap-first seat dealing (2026-11-02)', () => {
    const pool = () => getRandomPoolForTier(USER_TIERS.FREE);

    it('orders one round by cost band, unlimited models first', () => {
        const order = cheapFirstDealOrder(pool());
        const ranks = order.map(turnCostRank);
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
        expect(new Set(order)).toEqual(new Set(pool()));
        expect(turnCostRank(order[0])).toBe(0);
    });

    it('seats a game smaller than the pool from the cheapest band', () => {
        const unlimited = pool().filter(m => turnCostRank(m) === 0);
        expect(unlimited.length).toBeGreaterThan(1);
        for (let i = 0; i < 20; i++) {
            const seats = cheapFirstDealOrder(pool()).slice(0, unlimited.length);
            expect(new Set(seats)).toEqual(new Set(unlimited));
        }
    });

    it('shuffles within a band, so the cheap seats still vary', () => {
        const firsts = new Set(Array.from({ length: 50 }, () => cheapFirstDealOrder(pool())[0]));
        expect(firsts.size).toBeGreaterThan(1);
    });

    it('deals models picked by name before the Random pool, however expensive', () => {
        const pinned = new Set([LLM_CONSTANTS.GPT]);
        const order = cheapFirstDealOrder([...getRandomPoolForTier(USER_TIERS.PAID)], pinned);
        expect(order[0]).toBe(LLM_CONSTANTS.GPT);
    });

    it('ranks paid-only models last', () => {
        expect(turnCostRank(LLM_CONSTANTS.CLAUDE_SONNET)).toBe(3);
        expect(turnCostRank(LLM_CONSTANTS.CLAUDE_HAIKU)).toBe(0);
    });
});
