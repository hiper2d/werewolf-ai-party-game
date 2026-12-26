/**
 * Werewolf's model configuration: the @hiper2d/ai-agents catalog plus app policy.
 *
 * The library owns the facts and tuning defaults (model API names, thinking dialects,
 * reasoning effort, output ceilings, prices). This module overlays what is werewolf's
 * business, not the library's: free-tier availability bands, the RANDOM picker entry,
 * deprecated-id migration for persisted game docs, and the audio/image pipeline models.
 */

import {IMAGE_MODEL_CONSTANTS as LIB_IMAGE_MODELS, IMAGE_MODEL_PRICING as LIB_IMAGE_PRICING} from "@hiper2d/ai-agents/images";
import {
    LLM_CONSTANTS as LIB_LLM_CONSTANTS,
    ModelConfig as LibModelConfig,
    SupportedAiModels as DEFAULT_MODEL_CATALOG,
    MODEL_PRICING,
    type ModelPricing,
    type AbstractAgent,
} from '@hiper2d/ai-agents';
import measuredTurnCosts from './measured-turn-costs.json';

// Generic catalog + pricing surface, re-exported so existing '@/app/ai/ai-models' imports
// keep working unchanged.
//
// On DEFAULT_MAX_OUTPUT_TOKENS (now a library default): werewolf's measurement basis is
// 8192 ≈ 2.5x the largest turn seen in `requestStats` over 30 days (3,337 output tokens,
// claude-haiku-4-5); p99 across all models was 3,337 and p90 was 1,376. Re-measure with
// `scripts/output-token-percentiles.ts` before campaigning to move the library default.
export {
    API_KEY_CONSTANTS,
    SupportedAiKeyNames,
    DEFAULT_MAX_OUTPUT_TOKENS,
    getModelTags,
    modelHasTag,
    modelIsFast,
    getModelDisplayName,
    getModelProviderName,
    getModelConfigByApiName,
    isInPeakWindow,
    isWeekendAt,
    isPeakBilling,
    MODEL_PRICING,
    isHybridThinkingModel,
    calculateModelCost,
    getProviderSignatureFields,
    createCatalog,
} from '@hiper2d/ai-agents';
export type {
    ModelTag,
    ReasoningEffort,
    ModelPricing,
    PeakPricing,
    CostCalculationOptions,
    LLMModel,
} from '@hiper2d/ai-agents';

// RANDOM is a picker concept, not a model — the library catalog doesn't know it.
export const LLM_CONSTANTS = {
    ...LIB_LLM_CONSTANTS,
    RANDOM: 'random',
};

/** Library ModelConfig plus werewolf's per-model free-tier policy. */
export interface ModelConfig extends LibModelConfig {
    freeTier?: {
        available: boolean;
        maxBotsPerGame: number; // -1 means unlimited bots, 0 means not available, 1 means only 1 bot (GM or player) can use this model
    };
    /**
     * Never the Game Master and never drawn for RANDOM; still selectable as a
     * bot by name. Two reasons, one flag: as GM a slow model fails the preview
     * (the story pipeline runs inside one Vercel function) and the GM does not
     * need to be the smartest model anyway; in the RANDOM pool it hands a
     * stalled bot to the player least able to tell it from a dead game.
     * See the block below `SupportedAiModels` for who and why.
     */
    excludedFromGmAndRandom?: boolean;
}

// Voice models (TTS/STT) live in @hiper2d/ai-agents: VOICE_MODEL_CONSTANTS / VOICE_MODEL_PRICING.

// Image pipeline models (platform-side, like the audio models above — never
// user-selected). AVATARS draws the avatar grids, scene pairs and mid-game
// illustrations; ILLUSTRATION_BRIEF turns the GM's night narration into
// a concrete scene description for the image model. See
// app/utils/avatar-generation.ts and app/utils/illustration-generation.ts.
export const IMAGE_MODEL_CONSTANTS = {
    AVATARS: LIB_IMAGE_MODELS.GEMINI_NANO_BANANA,
    ILLUSTRATION_BRIEF: 'gemini-3.5-flash-lite',
} as const;

/**
 * Nano Banana 2.1 thinks before it draws and bills the thought as text output. On the
 * same 9-cell sheet `minimal` matched `medium` (the API default) in quality while
 * drawing in 18s instead of 35s for $0.057 instead of $0.076 (live, 2026-10-20), so
 * every pipeline draws at `minimal`. Raise per call if a pipeline ever needs it.
 * Nano Banana 3 (lib 0.46.0, 2026-12-08, same prices) takes `minimal` too: a 9-cell
 * sheet in 17s for $0.060, grid lines detected.
 */
export const IMAGE_THINKING_LEVEL = 'minimal' as const;

/**
 * Story generation emits a whole game setup in one response — a character object per bot
 * (name, story, play style, voice, gender) for up to a dozen bots — so it needs far more
 * room than a turn. It bills directly rather than through `recordGameMasterTokenUsage`, so
 * it produces no `requestStats` rows and is absent from the measurements above; this keeps
 * the 16k it has always run with rather than guessing a smaller number from no data.
 */
export const STORY_MAX_OUTPUT_TOKENS = 16384;

/**
 * Story calls write up to 16k tokens and routinely run past the library's 60s per-call
 * timeout (lib 0.19.0): Claude Haiku's character-sheet batches timed out at 60s in the live
 * suite on 2026-10-06. 240s stays under Vercel's default 300s function limit.
 */
export const STORY_REQUEST_TIMEOUT_MS = 240_000;

/**
 * End-of-day bot summaries rewrite a bot's whole diary from the day's full history, so they are
 * the longest bot calls in a game: Kimi K3.1 Pro ran 79-89s on them in prod (2026-10-25) against
 * the library's 60s default. 150s gives ~1.7x headroom over that; each summary is its own server
 * action (one bot per call), so it stays well under Vercel's 300s function limit.
 */
export const SUMMARY_REQUEST_TIMEOUT_MS = 150_000;

/**
 * Applies the story-generation profile to a freshly created GM agent (used by the story path
 * and mirrored by the live story test). Only the output ceiling and the per-call timeout differ
 * from a turn: reasoning stays at each model's catalog default (DeepSeek `low`, Qwen budget
 * 1024, …). A deeper
 * story profile (effort `high` + budget 8192) was measured 2026-08-30 and rejected — it
 * roughly doubled setup time on every model and made DeepSeek Flash volatile (60s to a
 * 240s timeout) with no observed quality gain. The per-instance `reasoningEffort` /
 * `thinkingBudgetTokens` fields on AbstractAgent remain available if that ever changes.
 */

export function configureStoryAgent(agent: AbstractAgent): void {
    agent.maxOutputTokens = STORY_MAX_OUTPUT_TOKENS;
    agent.requestTimeoutMs = STORY_REQUEST_TIMEOUT_MS;
}

// The image model's price is a library fact (see its image-catalog); the brief model is
// a text model priced here because it is not in the LLM catalog.
export const IMAGE_MODEL_PRICING = {
    [IMAGE_MODEL_CONSTANTS.AVATARS]: LIB_IMAGE_PRICING[LIB_IMAGE_MODELS.GEMINI_NANO_BANANA],
    [IMAGE_MODEL_CONSTANTS.ILLUSTRATION_BRIEF]: {
        inputPricePerM: 0.30,
        outputPricePerM: 2.50,
    },
} as const;

/**
 * Werewolf's model catalog: the library defaults, copied so the app can annotate entries
 * with free-tier policy without mutating the library's objects.
 */
export const SupportedAiModels: Record<string, ModelConfig> = Object.fromEntries(
    Object.entries(DEFAULT_MODEL_CATALOG).map(([id, config]) => [id, { ...config }])
);

/**
 * Free-tier availability and the per-game bot cap are DERIVED FROM WHAT A TURN COSTS — not
 * hand-tuned per model — so the two stay consistent. The metric is the average cost of one bot
 * turn in US dollars: input context plus the visible reply plus whatever hidden reasoning the
 * model emits, all billed. Bands:
 *   <= 0.3¢ per turn → unlimited bots
 *   <= 1¢            → up to 3 bots
 *   <= 2¢            → 1 bot
 *   > 2¢             → not available on the free tier
 *
 * The cost per turn is MEASURED from `requestStats` (scripts/measure-turn-costs.ts writes
 * `measured-turn-costs.json`). The previous metric, the sticker output price with a flat ×2.5
 * for hybrid thinking models, missed the thing that actually drives cost: how many tokens a
 * model emits per turn. Over 30 days Grok 4.6 ($6 output, banded as "3 bots") averaged 2,200
 * output tokens a turn, 94% of it reasoning, and was the most expensive model in the app at
 * 3.5¢ a turn; GLM-5.3 ($4.40 sticker, ×2.5 → "1 bot") emitted 270 and cost 0.75¢. A model
 * without enough measured turns (MEASURED_TURN_COSTS_MIN_CALLS) is banded on an estimate from
 * its sticker prices instead, see estimateTurnCostUSD.
 */
export const FREE_TIER_TURN_COST_BANDS = {
    UNLIMITED_MAX: 0.003,   // <= $0.003 per turn → unlimited bots
    LIMITED_MAX: 0.01,      // <= $0.01 → up to LIMITED_MAX_BOTS bots
    SINGLE_MAX: 0.02,       // <= $0.02 → 1 bot; above → not available on free tier
} as const;
export const FREE_TIER_LIMITED_MAX_BOTS = 3;

/** One model's measured average over the window, as written by scripts/measure-turn-costs.ts. */
export interface MeasuredTurnCost {
    usdPerTurn: number;
    calls: number;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    /** Hidden reasoning tokens where the provider reports them separately (0 where it folds them into outputTokens). */
    reasoningTokens: number;
}
export interface MeasuredTurnCosts {
    measuredAt: string;
    windowDays: number;
    models: Record<string, MeasuredTurnCost>;
}
export const MEASURED_TURN_COSTS: MeasuredTurnCosts = measuredTurnCosts;
/** Fewer measured turns than this and the sticker-price estimate decides the band instead. */
export const MEASURED_TURN_COSTS_MIN_CALLS = 100;

/**
 * The turn-cost assumptions for a model nobody has played enough yet: a werewolf turn carries
 * about 8k tokens of context (measured 5-12k across models, mostly cache misses) and every
 * catalog model reasons, so budget 1k output tokens for the hidden thinking plus the reply.
 * Deliberately a little pessimistic on output: the estimate only has to hold until the model
 * has MEASURED_TURN_COSTS_MIN_CALLS turns on record.
 */
export const ESTIMATED_TURN_INPUT_TOKENS = 8_000;
export const ESTIMATED_TURN_OUTPUT_TOKENS = 1_000;

export function estimateTurnCostUSD(pricing: Pick<ModelPricing, 'inputPrice' | 'outputPrice'>): number {
    return (ESTIMATED_TURN_INPUT_TOKENS * pricing.inputPrice + ESTIMATED_TURN_OUTPUT_TOKENS * pricing.outputPrice) / 1_000_000;
}

export interface TurnCost {
    usd: number;
    /** `measured` = averaged from real turns in requestStats; `estimated` = from sticker prices. */
    source: 'measured' | 'estimated';
    /** Measured turns behind the number (0 when estimated). */
    calls: number;
}

/** What one turn of this model costs, measured when there is enough data, else estimated. Null without pricing. */
export function getTurnCost(modelId: string): TurnCost | null {
    const config = SupportedAiModels[modelId];
    const pricing = config ? MODEL_PRICING[config.modelApiName] : undefined;
    if (!pricing) {
        return null;
    }
    const measured = MEASURED_TURN_COSTS.models[modelId];
    if (measured && measured.calls >= MEASURED_TURN_COSTS_MIN_CALLS) {
        return { usd: measured.usdPerTurn, source: 'measured', calls: measured.calls };
    }
    return { usd: estimateTurnCostUSD(pricing), source: 'estimated', calls: 0 };
}

/** Maps a cost per turn to the free-tier policy ({ available, maxBotsPerGame }). */
export function bandTurnCost(usdPerTurn: number): { available: boolean; maxBotsPerGame: number } {
    if (usdPerTurn <= FREE_TIER_TURN_COST_BANDS.UNLIMITED_MAX) {
        return { available: true, maxBotsPerGame: -1 };
    }
    if (usdPerTurn <= FREE_TIER_TURN_COST_BANDS.LIMITED_MAX) {
        return { available: true, maxBotsPerGame: FREE_TIER_LIMITED_MAX_BOTS };
    }
    if (usdPerTurn <= FREE_TIER_TURN_COST_BANDS.SINGLE_MAX) {
        return { available: true, maxBotsPerGame: 1 };
    }
    return { available: false, maxBotsPerGame: 0 };
}

/**
 * Derives a model's COST BAND ({ available, maxBotsPerGame }) from its cost per turn. Until
 * 2026-12-15 this was the free-tier policy itself; the Free tier now takes only the cheapest
 * band (`freeTierFromBand`). Returns the most expensive band when there's no pricing.
 */
export function getFreeTierPolicy(modelId: string): { available: boolean; maxBotsPerGame: number } {
    const turnCost = getTurnCost(modelId);
    if (!turnCost) {
        return { available: false, maxBotsPerGame: 0 };
    }
    return bandTurnCost(turnCost.usd);
}

type CostBand = { available: boolean; maxBotsPerGame: number };
const COST_BAND_OVERRIDES: Record<string, CostBand> = {};

/**
 * A model's cost band in the old free-tier shape: -1 the cheapest band, 3 and 1 the two bands
 * above it, 0 the most expensive. An override wins over the measured or estimated turn cost.
 */
export function getCostBand(modelId: string): CostBand {
    return COST_BAND_OVERRIDES[modelId] ?? getFreeTierPolicy(modelId);
}

/** In the Cheap band: the Models page's "Cheap" group. Stricter than the library's `cheap` tag. */
export function modelIsCheap(modelId: string): boolean {
    const band = getCostBand(modelId);
    return band.available && band.maxBotsPerGame === -1;
}

/** What the Free tier gets from a cost band: the cheapest band without a cap, nothing else. */
export function freeTierFromBand(band: CostBand): CostBand {
    return band.available && band.maxBotsPerGame === -1
        ? { available: true, maxBotsPerGame: -1 }
        : { available: false, maxBotsPerGame: 0 };
}

// COST BANDS, and what the Free tier may use (since 2026-12-15, Alex's decision of 2026-12-13):
// a Free account plays on the CHEAPEST band only, the models that were "unlimited bots" before
// (<= 0.3¢ a turn, the same group a starter game is dealt from). The bands above it, which used
// to allow 3 bots or 1 bot per free game, are Paid now: roughly two thirds of the model cost in
// stored free games came from them. The band itself is still computed for every model
// (`getCostBand`), because Random deals cheap seats first on every tier (`turnCostRank`), and a
// model's `freeTier` is derived from it below: available with no per-game cap, or not available.
// A game created before the change keeps the models it holds (`validateModelUsageForTier`,
// `held`). An entry in COST_BAND_OVERRIDES replaces the measured band for a model.
// Exception since 2026-12-26: FREE_TRIAL_MODELS below, one bot each per Free game.
//
// Claude Sonnet 5.5 (2026-11-02): paid tier only, by decision. Its measured turn (1.97¢ over
// 937 turns) sits just under the 2¢ ceiling of the 1-bot band, but it was ~93% of the
// platform's Claude spend in the week to 2026-11-02 ($11.35 of $12.22, almost all free games).
// Gemini 4 Argon and Kimi K3.1 Pro, which got the same temporary 1-bot opt-in to collect
// measured turns (2026-10-13 / 10-23), passed 100 turns and are banded like everyone else.
COST_BAND_OVERRIDES[LLM_CONSTANTS.CLAUDE_SONNET] = { available: false, maxBotsPerGame: 0 };
// GPT-6.1 Terra (2026-11-07): up to 3 bots, by decision. Its measured turn (1.06¢ over 1,170
// turns, 2026-11-02 read) is a hair over the 1¢ ceiling of the 3-bot band, which would hold it
// to 1 bot a game.
COST_BAND_OVERRIDES[LLM_CONSTANTS.GPT] = { available: true, maxBotsPerGame: FREE_TIER_LIMITED_MAX_BOTS };
// Gemini 4 Hydrogen (2026-11-12, lib 0.35.0): the `gemini-flash` slot doubled in price
// ($0.75/$3.75 → $1.50/$7.50), so the 1,404 turns measured on 3.8 Flash (0.94¢, the 3-bot band)
// were dropped from measured-turn-costs.json, as with Terra and Haiku 5.5. The sticker estimate
// (1.95¢) puts it in the 1-bot band; the 3.8 Flash token profile at the new prices is ~1.9¢, so
// expect it to stay there. NOTE: until 2026-12-12 a 30-day run of scripts/measure-turn-costs.ts
// still averages in 3.8 Flash turns under the same picker id — do not write a `gemini-flash`
// row from a window that starts before 2026-11-12.
// Gemini Helium (2026-12-18, lib 0.51.0): the slot moved on from Hydrogen at the SAME price,
// still pinned low. There was no measured `gemini-flash` row to drop (Hydrogen never reached
// one), so the band is the same 1.95¢ estimate. Helium at low often does not think at all
// (probe: 0.38-0.54¢ on a vote Hydrogen answered for 0.49-0.68¢), so a measured row may land
// lower; do not write one from a window that starts before 2026-12-18.
// GLM-5.4 (2026-12-02, lib 0.44.0): the `glm` slot moved from GLM-5.3 to GLM-5.4 at the same
// price ($1.40/$4.40, hits $0.26), and the 1,336 turns measured on 5.3 (0.94¢, the 3-bot band)
// were dropped from measured-turn-costs.json, as with Hydrogen and Qwen4 Max: a turn's cost is
// mostly how much the model writes, and that is the new model's own. The sticker estimate
// (1.56¢) holds it to 1 bot until it has 100 measured turns; with 5.3's token profile it would
// be back in the 3-bot band. Until 2027-01-01 a 30-day run still averages in 5.3 turns under
// this id — do not write a `glm` row from a window that starts before 2026-12-02.
// MiniMax M4 (2026-12-03, lib 0.45.0): a NEW slot, `minimax-flagship`, next to M3.1 Flash, which
// keeps the bare `minimax` id, its measured turns and its unlimited band. M4 ($0.80/$3.10, hits
// $0.05) has no measured turns yet: the sticker estimate (0.95¢) puts it in the 3-bot band.
// Qwen4 Max (2026-11-16, lib 0.39.0): the `qwen-max` slot moved from Qwen3.8 Max ($2/$6, hits
// $0.25) to Qwen4 Max ($1.50/$4.50, hits $0.075), so the 866 turns measured on 3.8 Max (1.08¢,
// the 1-bot band) were dropped from measured-turn-costs.json, as with Hydrogen. The sticker
// estimate (1.65¢) keeps it at 1 bot; 3.8 Max's token profile at the new prices is ~0.7¢, so
// expect the 3-bot band once it has 100 measured turns. Same NOTE as Hydrogen: until 2026-12-16
// a 30-day run still averages in 3.8 Max turns under this id — do not write a `qwen-max` row
// from a window that starts before 2026-11-16.

/**
 * Models above the Cheap band that a Free game may seat as ONE bot each, to collect measured
 * turns (2026-12-26, Alex's decision). The cost band is untouched: they stay in their group on
 * the Models page, Random still deals them after the cheap ones, and a starter game never gets
 * them. Never the Game Master of a Free game (`isAllowedAsGameMasterForTier`). Expected cost per
 * bot in an average Free game (~11 turns): Helium ~15¢, Sonnet ~21¢, Wonder ~48¢ (estimate).
 * Once a model has MEASURED_TURN_COSTS_MIN_CALLS turns, decide again and take it off this list.
 */
export const FREE_TRIAL_MODELS: readonly string[] = [
    LLM_CONSTANTS.CLAUDE_SONNET,
    LLM_CONSTANTS.GEMINI_FLASH,
    LLM_CONSTANTS.MUSE_WONDER,
];
for (const modelId of FREE_TRIAL_MODELS) {
    SupportedAiModels[modelId].freeTier = { available: true, maxBotsPerGame: 1 };
}
for (const [modelId, config] of Object.entries(SupportedAiModels)) {
    config.freeTier = config.freeTier ?? freeTierFromBand(getCostBand(modelId));
}

/**
 * Model IDs that games may still hold in Firestore but that no longer exist in LLM_CONSTANTS,
 * mapped to their current equivalent. Games persist a model ID per bot and per GM, so a retired
 * ID lives on in old docs until `scripts/migrate-model-ids.ts` rewrites them — and even after,
 * for any doc written before the migration ran.
 *
 * Every path that resolves a persisted model ID must go through `resolveModelId`, not just agent
 * creation: tier validation re-checks *every* bot in a game, so one stale ID would otherwise make
 * the model picker unusable for that whole game.
 */
const DEPRECATED_MODEL_MAP: Record<string, string> = {
    'gpt-5.4': LLM_CONSTANTS.GPT,
    'deepseek-chat': LLM_CONSTANTS.DEEPSEEK_FLASH,
    'deepseek-reasoner': LLM_CONSTANTS.DEEPSEEK_FLASH,
    'grok-fast': LLM_CONSTANTS.GROK,
    'grok-thinking': LLM_CONSTANTS.GROK,
    // Kimi collapsed to a single always-reasoning K3 entry.
    'kimi-thinking': LLM_CONSTANTS.KIMI,
    // Catalog went thinking-only 2026-08-05: the non-thinking variants were retired and the
    // thinking entries took over the plain ids. A persisted plain id ('claude-opus', 'glm', …)
    // is therefore still live — it now just always runs with reasoning enabled — while the old
    // '-thinking' ids resolve back to those plain ids here.
    'claude-opus-thinking': LLM_CONSTANTS.CLAUDE_OPUS,
    'claude-sonnet-thinking': LLM_CONSTANTS.CLAUDE_SONNET,
    'claude-haiku-thinking': LLM_CONSTANTS.CLAUDE_HAIKU,
    'deepseek-flash-thinking': LLM_CONSTANTS.DEEPSEEK_FLASH,
    'deepseek-pro-thinking': LLM_CONSTANTS.DEEPSEEK_PRO,
    'glm-thinking': LLM_CONSTANTS.GLM,
    // Base `fugu` retired 2026-08-04 and Fugu Ultra removed 2026-10-07 (lib 0.19.1: 65-78s
    // turns, past the 60s request timeout, and too slow for story generation). Both resolve to
    // Fugu Max, the remaining Fugu.
    'fugu': LLM_CONSTANTS.FUGU_MAX,
    'fugu-ultra': LLM_CONSTANTS.FUGU_MAX,
    // Qwen3.7 Plus retired 2026-08-30 alongside the 3.7→3.8 Flash swap; the Flash entry is the
    // cheap Qwen tier that replaces it.
    'qwen-plus': LLM_CONSTANTS.QWEN_FLASH,
    // Magistral Medium 1.2 dropped 2026-09-18 (lib 0.6.0), Mistral Medium 3.5 on 2026-10-10
    // (lib 0.21.0: p50 16s, ~6% failed calls, $0.036 a turn at the only reasoning level it
    // takes). `mistral-large` is NOT here: Large 3 seats were migrated to Small in September
    // (scripts/migrate-model-ids.ts), and since 2026-10-30 the id is live again as Mistral
    // Large 4 (lib 0.31.0).
    'mistral-magistral': LLM_CONSTANTS.MISTRAL_NANO,
    'mistral-medium': LLM_CONSTANTS.MISTRAL_NANO,
    // Mistral 5 replaced Small 4 and Large 4 on 2026-12-17 (lib 0.50.0, Alex's decision): a
    // Small seat plays on Mistral 5 Nano and a Large seat on Mistral 5 Flash from its next
    // turn. Both are in the cheapest band, so no tier question arises for either.
    'mistral-small': LLM_CONSTANTS.MISTRAL_NANO,
    'mistral-large': LLM_CONSTANTS.MISTRAL_FLASH,
    // Gemini 4 Argon removed 2026-12-01 (lib 0.42.0): Google retires it on 2026-12-15 and
    // redirects its requests to Gemini 4 Carbon, which is too slow for a turn (probed
    // 2026-11-10). Neon is the successor Google names. Neon is paid-only, so the Argon seats
    // of FREE games are rewritten to `gemini-flash` (Hydrogen) by
    // scripts/migrate-gemini-argon.ts; this line covers paid games and anything written later.
    'gemini-argon': LLM_CONSTANTS.GEMINI_NEON,
    // Gemini 3.1 Pro Preview removed the same day (lib 0.43.0, Alex's decision: of the big
    // Gemini models only Neon stays). It was paid-only; the same script rewrites its seats.
    'gemini-pro': LLM_CONSTANTS.GEMINI_NEON,
};

/** Maps a possibly-retired model ID to its current equivalent; unknown IDs pass through. */
export function resolveModelId(modelId: string): string {
    return DEPRECATED_MODEL_MAP[modelId] ?? modelId;
}

/**
 * `excludedFromGmAndRandom` models: they may play, but only when a player picks them by name — never the
 * Game Master, never drawn for RANDOM (see ModelConfig.excludedFromGmAndRandom). Every model
 * here also carries a `slow` or `very-slow` tag in the library catalog, so the pickers say so.
 *
 * GAME MASTER: the GM writes the story at creation (a casting call plus parallel character-sheet
 * batches, 240s per call, all inside Vercel's 300s function) and narrates every night and day
 * while the player waits, so it has to be fast — and it does not have to be the smartest model
 * in the game. Rule (2026-10-07): the 15-character story pipeline took
 * over 150s in the live suite — Mistral Medium 3.5 277s (since removed), Grok 4.7 213s (medium
 * effort), Qwen3.8 Max 198s, MiniMax M3 169s, Qwen3.8 Flash 160s. Kimi K3 (146s) is the closest
 * one still allowed. Re-measure with the live story suite (app/ai/all-models.test.ts) when a
 * model changes — MiniMax left the list 2026-10-27 that way: the `minimax` slot moved from M3 to
 * M3.1 Flash (lib 0.29.0) and the same suite ran the pipeline in 35s (casting 7.7s, four
 * character-sheet batches finishing 7-27s), the day-2 vote in 4.3s and the welcome in 2.5s. (The `qwen-max` slot is Qwen4 Max since 2026-11-16 and stays excluded until its story pipeline is re-measured.) Both Qwen models are slow at story time only because Qwen runs our parallel
 * requests one at a time (Flash 2026-10-07: casting 14.5s, then 4 batches of ~20s work each
 * finishing 20s apart, reasoning already at its minimum 1,024-token budget); a single GM turn
 * is ~15-20s. Muse Spark 1.3 (catalog tag `slow`, effort pinned medium) is fine as a bot
 * (prod 2026-10-12: p50 10s, p90 16s) but its GM turns ran p90 109s: the dawn narrative took
 * 115s and 135s against the 60s request timeout, failing the night twice in a row. Added 2026-10-12.
 *
 * RANDOM (2026-10-21): bot turns hit the 60s timeout in a 16-player game at days
 * 8-9, and the timeouts belonged to four models only — DeepSeek V4 Pro 7 of 79 calls (30-day
 * p90 31s), MiniMax M3 5 of 55 (p90 22s, max 105s), Muse Spark 4 of 73 (p90 26s), Gemini 4 Argon
 * 3 of 50 (p90 34s, max 207s) — while ~1,500 calls on the rest of the catalog had none (p90 7-15s).
 * DeepSeek V4 Pro and Argon were added for that; the five story-slow models were already here.
 * The MiniMax timeouts were M3's (two more on 2026-10-25 and 10-27); M3.1 Flash is back in RANDOM
 * on the 2026-10-27 measurements above — watch its p90 in requestStats over the first week.
 * Kimi K3.1 Pro added 2026-10-25: 7 of 40 prod calls ran 55-89s overnight (end-of-day summaries
 * and late votes past the 60s timeout), and a replay of those summaries at effort high took 24-84s
 * (2 of 9 over 60s). Effort `low` was tried and was worse (median 93s), so it stays at high.
 * Mistral Large 4 added 2026-11-03: it came back 2026-10-30 allowed as GM and in RANDOM (story
 * pipeline 118s), but 4 bot turns hit the 60s timeout in its first ~300 prod calls (p50 17s,
 * p90 28s, p95 34s, max 54s on the calls that finished; output p50 ~2,200 tokens).
 * Gemini 4 Neon (lib 0.41.0, effort low) is NOT on the list, on the 2026-11-18 measurements: the
 * story pipeline took 96-101s (casting 11s, then the four batches finish ~22s apart — Google ran
 * them one after another, like Qwen), the day-2 vote 6.8s, and a day-3 prompt took 9-13s per
 * table/vote/night turn and 36s for the end-of-day notes. Watch its p90 in requestStats over the
 * first week; Argon is excluded for exactly that reason.
 * MiniMax M4 (lib 0.45.0, effort medium) is NOT on the list either, on the 2026-12-03 run of the
 * same suite: story pipeline 92.5s (casting 8.4s, then the four batches finish 21s, 53s, 68s and
 * 84s in: MiniMax ran them one after another), day-2 vote 2.0s; a 4k-token game prompt took
 * 1.3-3.2s per turn at low, medium and high. Watch its p90 in requestStats over the first week.
 *
 * Checked on every NEW Game Master choice (create, preview, model change, retry override,
 * provider reassignment), not inside validateModelUsageForTier: that one also re-validates the
 * existing GM on every bot model change, which would lock games that already have one of these.
 */
for (const modelId of [
    LLM_CONSTANTS.GROK,
    LLM_CONSTANTS.QWEN_MAX,
    LLM_CONSTANTS.QWEN_FLASH,
    LLM_CONSTANTS.MUSE_SPARK,
    LLM_CONSTANTS.DEEPSEEK_PRO,
    LLM_CONSTANTS.KIMI,
]) {
    SupportedAiModels[modelId].excludedFromGmAndRandom = true;
}

/** True when the model may only play as a bot a player picked by name (ModelConfig.excludedFromGmAndRandom). */
export function isExcludedFromGmAndRandom(modelId: string): boolean {
    return SupportedAiModels[resolveModelId(modelId)]?.excludedFromGmAndRandom === true;
}

export function isAllowedAsGameMaster(modelId: string): boolean {
    return !isExcludedFromGmAndRandom(modelId);
}

/** Throws a player-readable error when `modelId` cannot be the Game Master. RANDOM passes (resolved later). */
export function assertAllowedAsGameMaster(modelId: string): void {
    if (modelId === LLM_CONSTANTS.RANDOM || isAllowedAsGameMaster(modelId)) return;
    const name = SupportedAiModels[resolveModelId(modelId)]?.displayName ?? modelId;
    throw new Error(`${name} is too slow to be the Game Master. It can still play as a bot — pick a faster model for the Game Master.`);
}

/**
 * Returns all models available for free tier users
 */
export function getFreeTierModels(): Array<{ modelName: string; config: ModelConfig }> {
    return Object.entries(SupportedAiModels)
        .filter(([_, config]) => config.freeTier?.available)
        .map(([modelName, config]) => ({ modelName, config }));
}

/**
 * Checks if a model is available for free tier users
 */
export function isModelAvailableForFreeTier(modelName: string): boolean {
    return SupportedAiModels[modelName]?.freeTier?.available || false;
}

/**
 * Gets the bot limit for a specific model in free tier
 * Returns null if model is not available in free tier
 * @returns -1 for unlimited, 0 for not available, 1 for only 1 bot per game, null if model not in free tier
 */
export function getFreeTierModelLimit(modelName: string): number | null {
    const model = SupportedAiModels[modelName];
    if (!model?.freeTier?.available) {
        return null;
    }
    return model.freeTier.maxBotsPerGame;
}
