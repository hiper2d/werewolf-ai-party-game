import {FREE_TRIAL_MODELS, LLM_CONSTANTS, SupportedAiModels, assertAllowedAsGameMaster, getCostBand, isAllowedAsGameMaster, isExcludedFromGmAndRandom, resolveModelId} from '@/app/ai/ai-models';
import {UserTier, USER_TIERS} from '@/app/api/game-models';

export const FREE_TIER_UNLIMITED = Number.POSITIVE_INFINITY;

export function getPerGameModelLimit(modelName: string, tier: UserTier): number {
    if (tier !== USER_TIERS.FREE) {
        return FREE_TIER_UNLIMITED;
    }

    if (modelName === LLM_CONSTANTS.RANDOM) {
        throw new Error('Random AI model selections must be resolved before generating or saving a game.');
    }

    const config = SupportedAiModels[resolveModelId(modelName)];
    if (!config) {
        throw new Error(`Unsupported AI model: ${modelName}.`);
    }

    if (!config.freeTier?.available || config.freeTier.maxBotsPerGame === 0) {
        return 0;
    }

    return config.freeTier.maxBotsPerGame === -1
        ? FREE_TIER_UNLIMITED
        : config.freeTier.maxBotsPerGame;
}

/** One of the expensive trial models, which share ONE seat per Free game (FREE_TRIAL_MODELS). */
export function sharesFreeSeat(modelName: string): boolean {
    return FREE_TRIAL_MODELS.includes(resolveModelId(modelName));
}

/** How much of a model's Free limit a game has used: its own bots, or for a shared seat everybody's on that seat. */
function usedOfFreeLimit(resolved: string, usageCounts: Record<string, number>): number {
    if (!sharesFreeSeat(resolved)) return usageCounts[resolved] ?? 0;
    return FREE_TRIAL_MODELS.reduce((sum, model) => sum + (usageCounts[model] ?? 0), 0);
}

/** How many bots a selection of models can seat in a Free game. RANDOM and unknown ids seat nobody. */
export function freeSeatsFor(models: string[]): number {
    let total = 0;
    let sharedCounted = false;
    for (const model of new Set(models.map(m => resolveModelId(m)))) {
        if (!SupportedAiModels[model]) continue;
        if (sharesFreeSeat(model)) {
            if (sharedCounted) continue;
            sharedCounted = true;
        }
        total += getPerGameModelLimit(model, USER_TIERS.FREE);
    }
    return total;
}

export function hasCapacity(modelName: string, tier: UserTier, usageCounts: Record<string, number>): boolean {
    if (tier !== USER_TIERS.FREE) {
        return true;
    }

    if (modelName === LLM_CONSTANTS.RANDOM) {
        return false;
    }

    const resolved = resolveModelId(modelName);
    const limit = getPerGameModelLimit(resolved, tier);
    if (limit === 0) {
        return false;
    }

    if (limit === FREE_TIER_UNLIMITED) {
        return true;
    }

    return usedOfFreeLimit(resolved, usageCounts) < limit;
}

export function consumeModelUsage(
    modelName: string,
    tier: UserTier,
    usageCounts: Record<string, number>,
    context: string
): void {
    if (tier !== USER_TIERS.FREE) {
        return;
    }

    if (modelName === LLM_CONSTANTS.RANDOM) {
        throw new Error('Random AI model selections must be resolved before generating or saving a game.');
    }

    const resolved = resolveModelId(modelName);
    const limit = getPerGameModelLimit(resolved, tier);
    if (limit === 0) {
        throw new Error(`The AI model ${resolved} is not available on the free tier ${context}.`);
    }

    if (limit !== FREE_TIER_UNLIMITED && usedOfFreeLimit(resolved, usageCounts) >= limit) {
        if (sharesFreeSeat(resolved) && !usageCounts[resolved]) {
            throw new Error(`The AI model ${resolved} cannot be added: a game on the free tier can have only one of its larger trial models.`);
        }
        const limitText = limit === 1 ? 'once' : `${limit} times`;
        throw new Error(`The AI model ${resolved} can only be used ${limitText} per game on the free tier.`);
    }

    usageCounts[resolved] = (usageCounts[resolved] ?? 0) + 1;
}

/**
 * May this model be the Game Master on this tier: not `excludedFromGmAndRandom`, and on Free not
 * one with a per-game bot cap (FREE_TRIAL_MODELS). A Game Master writes the whole story, every
 * night and the summaries, many times what one bot costs.
 */
export function isAllowedAsGameMasterForTier(modelName: string, tier: UserTier): boolean {
    if (!isAllowedAsGameMaster(modelName)) return false;
    const cap = SupportedAiModels[resolveModelId(modelName)]?.freeTier?.maxBotsPerGame ?? 0;
    return tier !== USER_TIERS.FREE || cap <= 0;
}

/** Throws when a NEW Game Master choice breaks the rule above. Free-tier availability itself is validateModelUsageForTier's. */
export function assertGameMasterForTier(modelName: string, tier: UserTier): void {
    assertAllowedAsGameMaster(modelName);
    if (modelName !== LLM_CONSTANTS.RANDOM && !isAllowedAsGameMasterForTier(modelName, tier)) {
        throw new Error(`The AI model ${resolveModelId(modelName)} can only play as a bot on the free tier, not as the game master.`);
    }
}

/** Models the tier can use that may also be its Game Master. */
export function getGameMasterCandidateModelsForTier(tier: UserTier): string[] {
    return getCandidateModelsForTier(tier).filter(model => isAllowedAsGameMasterForTier(model, tier));
}

/**
 * What RANDOM stands for: the tier's candidates minus the `excludedFromGmAndRandom` models. A player who
 * picks a slow model by name gets it; a player who picks Random gets only models that answer.
 */
export function getRandomPoolForTier(tier: UserTier): string[] {
    return getCandidateModelsForTier(tier).filter(model => !isExcludedFromGmAndRandom(model));
}

export function getCandidateModelsForTier(tier: UserTier): string[] {
    if (tier !== USER_TIERS.FREE) {
        return Object.keys(SupportedAiModels);
    }

    return Object.entries(SupportedAiModels)
        .filter(([, config]) => config.freeTier?.available && config.freeTier.maxBotsPerGame !== 0)
        .map(([modelName]) => modelName);
}

/** What a Free account's picker says next to a model it cannot use. */
export const PAID_ONLY_SUFFIX = '(Paid)';

/** What a Free account's picker says next to the models that share one seat. */
export const SHARED_SEAT_SUFFIX = '(one of these per game)';

/** Display-ready entry for a model picker. `suffix` is an optional label decoration
 *  (e.g. "(unlimited)", "(3 left)", "(Paid)"); pickers that don't show a
 *  suffix simply ignore it. */
export interface ModelPickerOption {
    model: string;
    disabled: boolean;
    suffix?: string;
}

export interface ModelPickerOptionsOpts {
    /**
     * Per-game usage counts (free tier only). When provided, free-tier entries get
     * remaining-capacity suffixes ("(N left)" / "(unlimited)") and are disabled at 0
     * remaining. The currently-selected model does not count against itself
     * (Math.max(0, used - 1)). When omitted, free-tier entries get static capacity
     * suffixes ("(Nx per game)" / "(unlimited)" / "(not available)").
     */
    usageCounts?: Record<string, number>;
    /**
     * The currently-selected model. Always included in the result even if no longer
     * allowed (the "see what you're switching from" escape hatch), marked disabled
     * when it is not actually selectable.
     */
    currentModel?: string;
    /**
     * Free tier only: include premium/unavailable models in the list, disabled and
     * suffixed "(Paid)", instead of hiding them. GM-style pickers leave this
     * off (hide unavailable); the bot multi-select turns it on.
     */
    showUnavailableDisabled?: boolean;
}

/**
 * The single tested source of truth for what every model picker shows. Returns
 * display-ready entries; each picker maps the result to its own display shape and
 * never re-implements tier/usage rules. Never returns RANDOM (a UI-only pseudo-model
 * that pickers offering it must add themselves).
 */
export function getModelPickerOptions(
    tier: UserTier,
    opts: ModelPickerOptionsOpts = {}
): ModelPickerOption[] {
    const { usageCounts, currentModel, showUnavailableDisabled } = opts;
    const hasCurrent = !!currentModel
        && currentModel !== ''
        && currentModel !== LLM_CONSTANTS.RANDOM;

    if (tier !== USER_TIERS.FREE) {
        // PAID: no per-game limits. Full catalog + current escape hatch.
        const models = getCandidateModelsForTier(tier);
        const result = models.map(model => ({ model, disabled: false }));
        if (hasCurrent && !models.includes(currentModel!)) {
            result.push({ model: currentModel!, disabled: false });
        }
        return result;
    }

    // FREE tier.
    const options: ModelPickerOption[] = [];
    for (const [model, config] of Object.entries(SupportedAiModels)) {
        const available = !!config.freeTier?.available && config.freeTier.maxBotsPerGame !== 0;
        const isCurrent = model === currentModel;
        if (!(showUnavailableDisabled || available || isCurrent)) {
            continue;
        }

        if (usageCounts) {
            const limit = getPerGameModelLimit(model, USER_TIERS.FREE);
            if (limit === FREE_TIER_UNLIMITED) {
                options.push({ model, disabled: false, suffix: '(unlimited)' });
                continue;
            }
            if (limit === 0) {
                options.push({ model, disabled: true, suffix: PAID_ONLY_SUFFIX });
                continue;
            }
            const used = usedOfFreeLimit(model, usageCounts);
            // Swapping one shared-seat model for another frees the seat, so the current one is not counted.
            const freesSeat = isCurrent || (hasCurrent && sharesFreeSeat(model) && sharesFreeSeat(currentModel!));
            const adjustedUsed = freesSeat ? Math.max(0, used - 1) : used;
            const remaining = Math.max(0, limit - adjustedUsed);
            options.push({ model, disabled: remaining === 0, suffix: `(${remaining} left)` });
            continue;
        }

        if (!available) {
            options.push({ model, disabled: true, suffix: PAID_ONLY_SUFFIX });
            continue;
        }
        const limit = config.freeTier!.maxBotsPerGame;
        options.push(limit === -1
            ? { model, disabled: false, suffix: '(unlimited)' }
            : { model, disabled: false, suffix: sharesFreeSeat(model) ? SHARED_SEAT_SUFFIX : `(${limit}x per game)` });
    }

    // Current model not in the catalog (legacy/unknown id): include as an enabled
    // escape hatch so the user can still see what they're switching from.
    if (hasCurrent && !SupportedAiModels[currentModel!]) {
        options.push({ model: currentModel!, disabled: false });
    }
    return options;
}

export function validateModelUsageForTier(
    tier: UserTier,
    gameMasterModel: string,
    botModels: string[],
    /**
     * The models the game held BEFORE this change (Game Master and bots). A free game created
     * when a model was still on the Free tier (or had a higher cap) keeps it: a model that is no
     * longer available, or capped, is accepted as long as the change does not add to how many
     * times the game holds it. Omit for a new game.
     */
    held: string[] = []
): void {
    if (tier !== USER_TIERS.FREE) {
        // Paid tier runs on platform keys, so any *real* model is allowed — but a
        // RANDOM placeholder or unknown model id must never slip through to a
        // persisted game (it would break agent creation later).
        for (const model of [gameMasterModel, ...botModels]) {
            if (model === LLM_CONSTANTS.RANDOM) {
                throw new Error('Random AI model selections must be resolved before generating or saving a game.');
            }
            if (!SupportedAiModels[resolveModelId(model)]) {
                throw new Error(`Unsupported AI model: ${model}.`);
            }
        }
        return;
    }

    const heldLeft: Record<string, number> = {};
    for (const model of held) {
        if (model === LLM_CONSTANTS.RANDOM) continue;
        const resolved = resolveModelId(model);
        heldLeft[resolved] = (heldLeft[resolved] ?? 0) + 1;
    }
    const usage: Record<string, number> = {};
    // Held seats first, whatever their order in the lists: they fill the caps, and only then are
    // the models this change brings in measured against what is left.
    const added: [string, string][] = [];
    const takeHeld = (model: string, context: string) => {
        const resolved = model === LLM_CONSTANTS.RANDOM ? model : resolveModelId(model);
        if (heldLeft[resolved] > 0 && SupportedAiModels[resolved] && getPerGameModelLimit(resolved, tier) !== FREE_TIER_UNLIMITED) {
            heldLeft[resolved] -= 1;
            // A held seat still fills the cap, so nothing can be added on top of it.
            usage[resolved] = (usage[resolved] ?? 0) + 1;
            return;
        }
        added.push([model, context]);
    };
    takeHeld(gameMasterModel, 'as the game master');
    for (const botModel of botModels) {
        takeHeld(botModel, 'for bots');
    }
    for (const [model, context] of added) {
        consumeModelUsage(model, tier, usage, context);
    }
}

/**
 * Cost rank of a model for seat dealing: its free-tier policy (the measured-cost band, or an
 * explicit override such as Sonnet's paid-only pin) — 0 unlimited, 1 a few bots, 2 one bot,
 * 3 paid only. The band, not the raw cent figure, so models of about the same price still take
 * turns at the cheap seats. Used on every tier: a paid player's Random fills cheap-first too.
 */
export function turnCostRank(model: string): number {
    const resolved = resolveModelId(model);
    const policy = SupportedAiModels[resolved] ? getCostBand(resolved) : undefined;
    if (!policy?.available || policy.maxBotsPerGame === 0) return 3;
    if (policy.maxBotsPerGame === -1) return 0;
    return policy.maxBotsPerGame > 1 ? 1 : 2;
}

/**
 * The order one round of bot seats is dealt in (2026-11-02): cheap models first, so a game with
 * fewer bots than models fills its seats from the cheapest bands and a big game's repeats go to
 * the cheapest too. `pinned` models (picked by name next to Random) come before everything —
 * the player asked for them. Order within a band is shuffled, so the cheap seats still vary.
 */
export function cheapFirstDealOrder(models: string[], pinned: ReadonlySet<string> = new Set(), rng: () => number = Math.random): string[] {
    const keyed = models.map(model => ({ model, rank: pinned.has(model) ? -1 : turnCostRank(model), tiebreak: rng() }));
    keyed.sort((a, b) => a.rank - b.rank || a.tiebreak - b.tiebreak);
    return keyed.map(k => k.model);
}

/**
 * The models a STARTER game (a pre-built first game, app/utils/starter-games.ts) may use:
 * the cheapest cost group only, which is the free tier's "unlimited bots" band. A starter
 * game is the free sample, so nothing in it may cost more than the table it was built for —
 * on every tier, and for the model pickers inside the game too.
 */
export function getStarterModels(): string[] {
    return Object.keys(SupportedAiModels).filter(isStarterModel);
}

export function isStarterModel(model: string): boolean {
    if (model === LLM_CONSTANTS.RANDOM || !SupportedAiModels[model]) return false;
    return turnCostRank(model) === 0;
}

/** Starter models that may also be the Game Master. */
export function getStarterGameMasterModels(): string[] {
    return getStarterModels().filter(isAllowedAsGameMaster);
}
