/**
 * Unit tests for tier enforcement at the game-creation level:
 * previewGame() and createGame() in app/api/game-actions.ts.
 *
 * These tests pin CURRENT behavior (including suspicious orderings) and use
 * the established mocking approach from night-replay.test.ts /
 * game-actions.free-tier.test.ts: everything external (firestore, auth,
 * agent factory, spending, voice config) is jest-mocked; no network calls.
 */

import { previewGame, previewGameAction, createGame } from './game-actions';
import { GameCastingZodSchema } from '@/app/ai/prompts/zod-schemas';
import { db } from '@/firebase/server';
import { auth } from '@/auth';
import { AgentFactory } from '@/app/ai/agent-factory';
import { getUserTierAndApiKeys } from '@/app/utils/tier-utils';
import {
    getUserBalance,
    getVoiceProvider,
    updateUserMonthlySpending,
    deductBalance,
    assertFreeSpendWithinLimit,
} from '@/app/api/user-actions';
import { getVoiceConfig } from '@/app/ai/voice-config';
import { API_KEY_CONSTANTS, LLM_CONSTANTS, SupportedAiModels } from '@/app/ai/ai-models';
import { recordSpend } from '@/app/api/cost-tracking';
import { assertMayCreateCustomGame, markFreeCustomGameUsed } from '@/app/api/custom-game';
import { CUSTOM_GAME_USED_MESSAGE } from '@/app/utils/custom-game';
import {
    GamePreview,
    GamePreviewWithGeneratedBots,
    USER_TIERS,
} from '@/app/api/game-models';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

jest.mock('@/firebase/server', () => ({
    db: {
        collection: jest.fn(),
    },
}));

jest.mock('firebase-admin', () => ({
    firestore: {
        Timestamp: {
            fromMillis: jest.fn((ms: number) => ({ __millis: ms })),
        },
    },
}));

jest.mock('@/auth', () => ({
    auth: jest.fn(),
}));

jest.mock('@/app/utils/tier-utils', () => ({
    getUserTierAndApiKeys: jest.fn(),
    getApiKeysForUser: jest.fn(),
}));

// Spending / cost modules
jest.mock('@/app/api/user-actions', () => ({
    getUserTier: jest.fn(),
    getUserBalance: jest.fn(),
    getVoiceProvider: jest.fn(),
    updateUserMonthlySpending: jest.fn(),
    deductBalance: jest.fn(),
    assertFreeSpendWithinLimit: jest.fn(),
}));
jest.mock('@/app/api/cost-tracking', () => ({
    recordSpend: jest.fn(),
}));
jest.mock('@/app/api/limits-actions', () => ({
    getFreeTierLimits: jest.fn(async () => ({ gamesPerDay: 5, dailySpendUSD: 5, monthlySpendUSD: 20 })),
}));

jest.mock('@/app/ai/agent-factory', () => ({
    AgentFactory: {
        createAgent: jest.fn(),
    },
}));

jest.mock('@/app/ai/voice-config', () => ({
    getDefaultVoiceProvider: jest.fn(() => 'openai'),
    getVoiceConfig: jest.fn(),
}));

jest.mock('@/app/api/custom-game', () => ({
    assertMayCreateCustomGame: jest.fn().mockResolvedValue(undefined),
    markFreeCustomGameUsed: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('@/app/api/feature-events', () => ({
    recordFeatureEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/app/api/tier-guards', () => ({
    ensureUserCanAccessGame: jest.fn(),
}));

jest.mock('@/app/utils/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        agentActivity: jest.fn(),
        flush: jest.fn().mockResolvedValue(undefined),
    },
}));

// ---------------------------------------------------------------------------
// Test fixtures and helpers
// ---------------------------------------------------------------------------

const USER_EMAIL = 'tier-test@example.com';
const FIXED_NOW = 1750000000000;

const DEFAULT_TOKEN_USAGE = {
    inputTokens: 100,
    outputTokens: 200,
    totalTokens: 300,
    costUSD: 0.5,
};

const fakeVoiceConfig = {
    getPromptDescription: () => 'fake voice list',
    getVoiceById: (id: string) =>
        ['m-voice', 'f-voice', 'gm-voice'].includes(id) ? { id } : undefined,
    getVoicesByGender: (gender: string) =>
        gender === 'male' ? [{ id: 'm-voice' }] : [{ id: 'f-voice' }],
};

function makeGameSetup(botCount: number) {
    return {
        scene: 'A deterministic test scene',
        gameMasterVoice: 'gm-voice',
        gameMasterVoiceStyle: 'calmly',
        players: Array.from({ length: botCount }, (_, i) => ({
            name: `Bot${i + 1}`,
            gender: i % 2 === 0 ? 'male' : 'female',
            story: `Backstory for bot ${i + 1}`,
            playStyle: 'normal',
            voice: i % 2 === 0 ? 'm-voice' : 'f-voice',
            voiceStyle: 'softly',
            visualDescription: `Look of bot ${i + 1}`,
        })),
    };
}

/**
 * The pipeline makes a casting call (scene + cast list) and then character-sheet
 * batch calls; answer each with the matching slice of the single fake setup. A batch
 * call gets every sheet — the pipeline picks out the names it asked for. Only the
 * casting call reports usage, so the summed preview usage equals `tokenUsage`.
 */
function stubAgentReturning(botCount: number, tokenUsage: any = DEFAULT_TOKEN_USAGE) {
    const setup = makeGameSetup(botCount);
    const agent = {
        userId: '',
        askWithZodSchema: jest.fn().mockImplementation(async (schema: unknown) => {
            if (schema === GameCastingZodSchema) {
                const { players, ...casting } = setup;
                return [{ ...casting, cast: players.map(p => ({ name: p.name, gender: p.gender })) }, 'raw-response', tokenUsage];
            }
            return [{ players: setup.players }, 'raw-response', undefined];
        }),
    };
    (AgentFactory.createAgent as jest.Mock).mockReturnValue(agent);
    return agent;
}

function makePreview(overrides: Partial<GamePreview> = {}): GamePreview {
    return {
        name: 'Human',
        theme: 'Test Theme',
        description: 'A test game',
        playerCount: 4, // 3 bots
        werewolfCount: 2,
        specialRoles: [],
        gameMasterAiType: LLM_CONSTANTS.DEEPSEEK_FLASH,
        playersAiType: [LLM_CONSTANTS.DEEPSEEK_FLASH],
        ...overrides,
    };
}

function makeGeneratedPreview(
    overrides: Partial<GamePreviewWithGeneratedBots> = {}
): GamePreviewWithGeneratedBots {
    const bot = (name: string, model: string, gender: 'male' | 'female' = 'male') => ({
        name,
        story: 'story',
        playerAiType: model,
        gender,
        voice: gender === 'male' ? 'm-voice' : 'f-voice',
        playStyle: 'normal',
    });
    return {
        ...makePreview(),
        scene: 'A generated scene',
        voiceProvider: 'openai' as any,
        gameMasterVoice: 'gm-voice',
        gameMasterVoiceStyle: 'calmly',
        bots: [
            bot('Bot1', LLM_CONSTANTS.DEEPSEEK_FLASH),
            bot('Bot2', LLM_CONSTANTS.DEEPSEEK_FLASH, 'female'),
            bot('Bot3', LLM_CONSTANTS.DEEPSEEK_FLASH),
        ],
        tokenUsage: { ...DEFAULT_TOKEN_USAGE },
        ...overrides,
    };
}

function mockTier(tier: string, apiKeys: Record<string, string> = {}) {
    (getUserTierAndApiKeys as jest.Mock).mockResolvedValue({ tier, apiKeys });
}

/** Firestore mock for previewGame's free-tier daily-limit query. */
function setupDbForPreview(todaysGameCount = 0) {
    const get = jest.fn().mockResolvedValue({ size: todaysGameCount });
    const where2 = jest.fn().mockReturnValue({ get });
    const where1 = jest.fn().mockReturnValue({ where: where2 });
    (db!.collection as jest.Mock).mockReturnValue({ where: where1 });
}

/** Firestore mock for createGame (game doc set + message subcollection). */
function setupDbForCreate() {
    const setGame = jest.fn().mockResolvedValue(undefined);
    const setMessage = jest.fn().mockResolvedValue(undefined);
    const update = jest.fn().mockResolvedValue(undefined);
    const messageDoc = jest.fn().mockReturnValue({ set: setMessage });
    const gameDocRef = {
        set: setGame,
        update,
        get: jest.fn().mockResolvedValue({
            exists: true,
            data: () => ({ messageCounter: 0 }),
        }),
        collection: jest.fn().mockReturnValue({ doc: messageDoc }),
    };
    const doc = jest.fn().mockReturnValue(gameDocRef);
    (db!.collection as jest.Mock).mockReturnValue({ doc });
    return { setGame, setMessage, doc };
}

beforeEach(() => {
    jest.clearAllMocks();

    (auth as jest.Mock).mockResolvedValue({ user: { email: USER_EMAIL } });
    (getVoiceProvider as jest.Mock).mockResolvedValue('openai');
    (getVoiceConfig as jest.Mock).mockReturnValue(fakeVoiceConfig);
    (getUserBalance as jest.Mock).mockResolvedValue(10);
    (deductBalance as jest.Mock).mockResolvedValue(true);
    (updateUserMonthlySpending as jest.Mock).mockResolvedValue(undefined);

    // Deterministic randomness via a seeded LCG. (A constant value would
    // break the source-map library's randomized quicksort used by ts-jest
    // stack trace mapping, so a varying-but-deterministic sequence is used.)
    let seed = 42;
    jest.spyOn(Math, 'random').mockImplementation(() => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    });
});

afterEach(() => {
    jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// previewGame
// ---------------------------------------------------------------------------

// The Free tier is the cheapest model band only since 2026-12-15, so no catalog model carries a
// per-game cap any more. The cap machinery is still there (the policy is data): these tests give
// a model a cap for one test to keep it covered.
const restorePolicies: Array<() => void> = [];
function capOnFreeTier(model: string, maxBotsPerGame: number): void {
    const config = SupportedAiModels[model];
    const saved = config.freeTier;
    config.freeTier = { available: true, maxBotsPerGame };
    restorePolicies.push(() => { config.freeTier = saved; });
}
afterEach(() => {
    while (restorePolicies.length) restorePolicies.pop()!();
});

describe('previewGame tier enforcement', () => {
    describe('free tier model restrictions', () => {
        it('rejects a premium GM model before calling the story agent', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);

            await expect(
                previewGame(makePreview({ gameMasterAiType: LLM_CONSTANTS.CLAUDE_OPUS }))
            ).rejects.toThrow(
                `The AI model ${LLM_CONSTANTS.CLAUDE_OPUS} is not available on the free tier as the game master.`
            );

            // GM model is validated up-front, so no story-generation call is made.
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
            expect(deductBalance).not.toHaveBeenCalled();
        });

        it('rejects a premium bot model selection BEFORE the story agent runs (no charge)', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            const agent = stubAgentReturning(3);

            await expect(
                previewGame(makePreview({ playersAiType: [LLM_CONSTANTS.CLAUDE_OPUS] }))
            ).rejects.toThrow(
                `The AI model ${LLM_CONSTANTS.CLAUDE_OPUS} is not available on the free tier for bots. Please update your bot AI selection.`
            );

            // Validation now runs up front, so the LLM is never called and nothing is billed.
            expect(agent.askWithZodSchema).not.toHaveBeenCalled();
            expect(updateUserMonthlySpending).not.toHaveBeenCalled();
        });

        it('rejects when a single-use model is consumed by the GM and requested for a bot', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(1);
            // Every 1-bot model today is also too slow to be the Game Master, so make a
            // GM-capable model single-use for this test only.
            const terra = SupportedAiModels[LLM_CONSTANTS.GPT];
            const saved = terra.freeTier;
            terra.freeTier = { available: true, maxBotsPerGame: 1 };
            try {
                await expect(
                    previewGame(
                        makePreview({
                            playerCount: 2, // 1 bot
                            gameMasterAiType: LLM_CONSTANTS.GPT,
                            playersAiType: [LLM_CONSTANTS.GPT],
                        })
                    )
                ).rejects.toThrow(
                    'No AI models are available for additional bots on the free tier with the current selection.'
                );
            } finally {
                terra.freeTier = saved;
            }
        });

        it('rejects when a capped model (GPT-6.1 Terra, max 3) is exhausted across GM + bots', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);
            capOnFreeTier(LLM_CONSTANTS.GPT, 3);

            await expect(
                previewGame(
                    makePreview({
                        playerCount: 4, // 3 bots; GM + 3 bots = 4 > cap of 3
                        gameMasterAiType: LLM_CONSTANTS.GPT,
                        playersAiType: [LLM_CONSTANTS.GPT],
                    })
                )
            ).rejects.toThrow(
                'No AI models are available for additional bots on the free tier with the current selection.'
            );
        });

        it('allows a capped model exactly up to its per-game limit (GM + 2 bots = 3 Terra uses)', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(2);
            capOnFreeTier(LLM_CONSTANTS.GPT, 3);

            const result = await previewGame(
                makePreview({
                    playerCount: 3, // 2 bots
                    gameMasterAiType: LLM_CONSTANTS.GPT,
                    playersAiType: [LLM_CONSTANTS.GPT],
                })
            );

            expect(result.gameMasterAiType).toBe(LLM_CONSTANTS.GPT);
            expect(result.bots).toHaveLength(2);
            expect(result.bots.map(b => b.playerAiType)).toEqual([
                LLM_CONSTANTS.GPT,
                LLM_CONSTANTS.GPT,
            ]);
        });

        it('enforces the daily game-creation limit for free tier', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(5); // FREE_TIER_LIMITS.GAMES_PER_CALENDAR_DAY
            stubAgentReturning(3);

            await expect(previewGame(makePreview())).rejects.toThrow(
                'Free tier limit reached: you can create up to 5 games per day.'
            );
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
        });
    });

    describe('paid tier charging', () => {
        it('bills the preview through recordSpend (kind: preview, no game yet) with the raw cost', async () => {
            mockTier(USER_TIERS.PAID);
            stubAgentReturning(3, { ...DEFAULT_TOKEN_USAGE, costUSD: 0.5 });

            const result = await previewGame(makePreview());

            // The markup is applied inside recordSpend off the user's CURRENT tier; the
            // caller hands over the raw model cost and the model for the stats row.
            expect(recordSpend).toHaveBeenCalledTimes(1);
            expect(recordSpend).toHaveBeenCalledWith(expect.objectContaining({
                userEmail: USER_EMAIL,
                costUSD: 0.5,
                kind: 'preview',
                modelId: LLM_CONSTANTS.DEEPSEEK_FLASH,
            }));
            expect(deductBalance).not.toHaveBeenCalled();
            expect(updateUserMonthlySpending).not.toHaveBeenCalled();
            expect(result.tokenUsage.costUSD).toBe(0.5);
        });

        it('fails when the balance cannot cover the charge', async () => {
            mockTier(USER_TIERS.PAID);
            stubAgentReturning(3);
            (recordSpend as jest.Mock).mockRejectedValueOnce(new Error('Insufficient balance. Please add funds on your profile page to continue playing.'));

            await expect(previewGame(makePreview())).rejects.toThrow('Insufficient balance');
        });

        it('blocks paid-tier users with zero balance before any story generation', async () => {
            mockTier(USER_TIERS.PAID);
            stubAgentReturning(3);
            (getUserBalance as jest.Mock).mockResolvedValue(0);

            await expect(previewGame(makePreview())).rejects.toThrow(
                /Insufficient balance.*switch to the Free tier/
            );
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
            expect(recordSpend).not.toHaveBeenCalled();
        });

        it('free-tier previews are recorded through the same chokepoint, after the spend guard', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);

            await previewGame(makePreview());

            expect(assertFreeSpendWithinLimit).toHaveBeenCalledWith(USER_EMAIL);
            expect(recordSpend).toHaveBeenCalledWith(expect.objectContaining({
                userEmail: USER_EMAIL,
                costUSD: DEFAULT_TOKEN_USAGE.costUSD,
                kind: 'preview',
            }));
        });

        it('a free user at the spend cap is refused before the story agent runs', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);
            (assertFreeSpendWithinLimit as jest.Mock).mockRejectedValueOnce(new Error("You've used today's free $5 of AI. Come back after midnight UTC, or add funds on your profile page to keep playing now."));

            await expect(previewGame(makePreview())).rejects.toThrow(/today's free \$5 of AI/);
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
            expect(recordSpend).not.toHaveBeenCalled();
        });
    });

    describe('Game Master speed rule (GAME_MASTER_BLOCKED_MODELS)', () => {
        it('rejects a slow GM model on the paid tier before the story agent runs', async () => {
            mockTier(USER_TIERS.PAID);
            setupDbForPreview(0);
            stubAgentReturning(3);

            await expect(
                previewGame(makePreview({ gameMasterAiType: LLM_CONSTANTS.GROK }))
            ).rejects.toThrow('Grok 4.7 is too slow to be the Game Master.');
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
            expect(recordSpend).not.toHaveBeenCalled();
        });

        it('resolves a RANDOM GM only among models allowed as Game Master', async () => {
            mockTier(USER_TIERS.PAID);
            setupDbForPreview(0);
            stubAgentReturning(3);

            const result = await previewGame(makePreview({
                gameMasterAiType: LLM_CONSTANTS.RANDOM,
                playersAiType: [LLM_CONSTANTS.GROK, LLM_CONSTANTS.QWEN_MAX, LLM_CONSTANTS.DEEPSEEK_FLASH],
            }));
            expect(result.gameMasterAiType).toBe(LLM_CONSTANTS.DEEPSEEK_FLASH);
        });

        it('rejects a RANDOM GM when every selected model is too slow to be the Game Master', async () => {
            mockTier(USER_TIERS.PAID);
            setupDbForPreview(0);
            stubAgentReturning(3);

            await expect(previewGame(makePreview({
                gameMasterAiType: LLM_CONSTANTS.RANDOM,
                playersAiType: [LLM_CONSTANTS.GROK, LLM_CONSTANTS.QWEN_MAX],
            }))).rejects.toThrow('No AI models are available for the game master');
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
        });
    });

    describe('RANDOM game master resolution', () => {
        it('resolves RANDOM GM from the selected player models, respecting tier capacity', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);

            const result = await previewGame(
                makePreview({
                    gameMasterAiType: LLM_CONSTANTS.RANDOM,
                    playersAiType: [LLM_CONSTANTS.DEEPSEEK_FLASH],
                })
            );

            expect(result.gameMasterAiType).toBe(LLM_CONSTANTS.DEEPSEEK_FLASH);
        });

        it('rejects RANDOM GM when none of the selected models has free-tier capacity', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            stubAgentReturning(3);

            await expect(
                previewGame(
                    makePreview({
                        gameMasterAiType: LLM_CONSTANTS.RANDOM,
                        playersAiType: [LLM_CONSTANTS.CLAUDE_OPUS],
                    })
                )
            ).rejects.toThrow(
                'No AI models are available for the game master on your current tier.'
            );
            expect(AgentFactory.createAgent).not.toHaveBeenCalled();
        });
    });
});

// ---------------------------------------------------------------------------
// createGame
// ---------------------------------------------------------------------------

describe('createGame tier enforcement', () => {
    beforeEach(() => {
        jest.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    });

    it('rejects a premium GM model on the free tier without persisting anything', async () => {
        mockTier(USER_TIERS.FREE);
        const { setGame } = setupDbForCreate();

        await expect(
            createGame(
                makeGeneratedPreview({ gameMasterAiType: LLM_CONSTANTS.CLAUDE_OPUS })
            )
        ).rejects.toThrow(
            `Failed to create game: The AI model ${LLM_CONSTANTS.CLAUDE_OPUS} is not available on the free tier as the game master.`
        );
        expect(setGame).not.toHaveBeenCalled();
    });

    it('rejects a GM model that is too slow to be the Game Master, on any tier', async () => {
        mockTier(USER_TIERS.PAID);
        const { setGame } = setupDbForCreate();

        await expect(
            createGame(makeGeneratedPreview({ gameMasterAiType: LLM_CONSTANTS.GROK }))
        ).rejects.toThrow('Grok 4.7 is too slow to be the Game Master.');
        expect(setGame).not.toHaveBeenCalled();
    });

    it('rejects free-tier games where a single-use model appears for both GM and a bot', async () => {
        mockTier(USER_TIERS.FREE);
        const { setGame } = setupDbForCreate();
        capOnFreeTier(LLM_CONSTANTS.GEMINI_FLASH, 1);

        const preview = makeGeneratedPreview({
            gameMasterAiType: LLM_CONSTANTS.GEMINI_FLASH,
        });
        preview.bots[0].playerAiType = LLM_CONSTANTS.GEMINI_FLASH;

        await expect(createGame(preview)).rejects.toThrow(
            `Failed to create game: The AI model ${LLM_CONSTANTS.GEMINI_FLASH} can only be used once per game on the free tier.`
        );
        expect(setGame).not.toHaveBeenCalled();
    });

    it('rejects free-tier games exceeding a capped model limit across bots (DeepSeek Pro x4)', async () => {
        mockTier(USER_TIERS.FREE);
        const { setGame } = setupDbForCreate();
        capOnFreeTier(LLM_CONSTANTS.DEEPSEEK_PRO, 3);

        const preview = makeGeneratedPreview({
            gameMasterAiType: LLM_CONSTANTS.DEEPSEEK_PRO,
        });
        preview.bots.forEach(bot => {
            bot.playerAiType = LLM_CONSTANTS.DEEPSEEK_PRO; // GM + 3 bots = 4 > 3
        });

        await expect(createGame(preview)).rejects.toThrow(
            `Failed to create game: The AI model ${LLM_CONSTANTS.DEEPSEEK_PRO} can only be used 3 times per game on the free tier.`
        );
        expect(setGame).not.toHaveBeenCalled();
    });

    it('rejects unresolved RANDOM GM model on the free tier', async () => {
        mockTier(USER_TIERS.FREE);
        setupDbForCreate();

        await expect(
            createGame(makeGeneratedPreview({ gameMasterAiType: LLM_CONSTANTS.RANDOM }))
        ).rejects.toThrow(
            'Failed to create game: Random AI model selections must be resolved before generating or saving a game.'
        );
    });

    it('paid tier rejects an unresolved RANDOM GM model instead of saving it (#5)', async () => {
        // validateModelUsageForTier now rejects the RANDOM placeholder (and unknown
        // model ids) on the paid tier too, so it can never be persisted.
        mockTier(USER_TIERS.PAID);
        const { setGame } = setupDbForCreate();

        await expect(
            createGame(makeGeneratedPreview({ gameMasterAiType: LLM_CONSTANTS.RANDOM }))
        ).rejects.toThrow(
            'Failed to create game: Random AI model selections must be resolved before generating or saving a game.'
        );

        expect(setGame).not.toHaveBeenCalled();
    });

    it('creates a valid free-tier game and never touches the balance', async () => {
        mockTier(USER_TIERS.FREE);
        const { setGame } = setupDbForCreate();

        const gameId = await createGame(makeGeneratedPreview());

        expect(gameId).toBe(`test-theme-${FIXED_NOW}`);
        expect(setGame).toHaveBeenCalledWith(
            expect.objectContaining({
                createdWithTier: USER_TIERS.FREE,
                gameMasterAiType: LLM_CONSTANTS.DEEPSEEK_FLASH,
                totalGameCost: DEFAULT_TOKEN_USAGE.costUSD,
            })
        );
        expect(deductBalance).not.toHaveBeenCalled();
        expect(updateUserMonthlySpending).not.toHaveBeenCalled();
    });

    describe('the one free custom game (app/utils/custom-game.ts)', () => {
        afterEach(() => {
            (assertMayCreateCustomGame as jest.Mock).mockReset().mockResolvedValue(undefined);
            (markFreeCustomGameUsed as jest.Mock).mockClear();
        });

        it('marks a Free account when its game is created', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForCreate();

            const gameId = await createGame(makeGeneratedPreview());

            expect(assertMayCreateCustomGame).toHaveBeenCalledWith(expect.any(String), USER_TIERS.FREE);
            expect(markFreeCustomGameUsed).toHaveBeenCalledWith(expect.any(String), gameId);
        });

        it('does not mark a Paid account', async () => {
            mockTier(USER_TIERS.PAID);
            setupDbForCreate();

            await createGame(makeGeneratedPreview());

            expect(markFreeCustomGameUsed).not.toHaveBeenCalled();
        });

        it('refuses a second game to a Free account, and writes nothing', async () => {
            mockTier(USER_TIERS.FREE);
            const { setGame } = setupDbForCreate();
            (assertMayCreateCustomGame as jest.Mock).mockRejectedValue(new Error(CUSTOM_GAME_USED_MESSAGE));

            await expect(createGame(makeGeneratedPreview())).rejects.toThrow(CUSTOM_GAME_USED_MESSAGE);
            expect(setGame).not.toHaveBeenCalled();
            expect(markFreeCustomGameUsed).not.toHaveBeenCalled();
        });

        it('refuses the preview too, before the story agent runs', async () => {
            mockTier(USER_TIERS.FREE);
            setupDbForPreview(0);
            const agent = stubAgentReturning(2);
            (assertMayCreateCustomGame as jest.Mock).mockRejectedValue(new Error(CUSTOM_GAME_USED_MESSAGE));

            const result = await previewGameAction(makePreview({ playerCount: 3 }));

            expect(result).toEqual({ ok: false, error: CUSTOM_GAME_USED_MESSAGE });
            expect(agent.askWithZodSchema).not.toHaveBeenCalled();
        });
    });

    it('does not charge the paid tier a second time at createGame (preview already paid)', async () => {
        mockTier(USER_TIERS.PAID);
        const { setGame } = setupDbForCreate();

        const gameId = await createGame(makeGeneratedPreview());

        expect(gameId).toBe(`test-theme-${FIXED_NOW}`);
        expect(setGame).toHaveBeenCalledWith(
            expect.objectContaining({ createdWithTier: USER_TIERS.PAID })
        );
        expect(deductBalance).not.toHaveBeenCalled();
        expect(updateUserMonthlySpending).not.toHaveBeenCalled();
    });
});

// previewGameAction: the page-facing wrapper. A production build strips the message off
// a thrown server-action error, so the failure must travel as a value and the logger
// must be flushed before the function is frozen.
describe('previewGameAction', () => {
    it('returns the failure message as a value instead of throwing', async () => {
        mockTier(USER_TIERS.PAID);
        stubAgentReturning(3);
        (recordSpend as jest.Mock).mockRejectedValueOnce(new Error('Insufficient balance. Please add funds on your profile page to continue playing.'));

        const result = await previewGameAction(makePreview());

        expect(result).toEqual({ ok: false, error: expect.stringContaining('Insufficient balance') });
        // A player-side wall is the gate working, so it is a warn, not an error alert.
        const { logger } = jest.requireMock('@/app/utils/logger');
        expect(logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('Insufficient balance'),
            expect.objectContaining({ function: 'previewGameAction' })
        );
        expect(logger.error).not.toHaveBeenCalledWith(
            expect.stringContaining('Insufficient balance'),
            expect.anything()
        );
        expect(logger.flush).toHaveBeenCalled();
    });

    it('still logs a model failure at error level', async () => {
        mockTier(USER_TIERS.PAID);
        stubAgentReturning(3);
        (recordSpend as jest.Mock).mockRejectedValueOnce(new Error('Failed to get response from DeepSeek API: Empty or undefined response'));

        const result = await previewGameAction(makePreview());

        expect(result).toEqual({ ok: false, error: expect.stringContaining('DeepSeek') });
        const { logger } = jest.requireMock('@/app/utils/logger');
        expect(logger.error).toHaveBeenCalledWith(
            expect.stringContaining('DeepSeek'),
            expect.objectContaining({ function: 'previewGameAction' })
        );
    });

    it('wraps a successful preview and still flushes the logger', async () => {
        mockTier(USER_TIERS.PAID);
        stubAgentReturning(3);

        const result = await previewGameAction(makePreview());

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.preview.bots).toHaveLength(3);
        }
        const { logger } = jest.requireMock('@/app/utils/logger');
        expect(logger.flush).toHaveBeenCalled();
    });
});
