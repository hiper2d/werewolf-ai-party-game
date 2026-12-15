'use server'

import {db} from "@/firebase/server";
import {seatFor} from "@/app/api/game-seats";
import {applyClaims} from "@/app/utils/preview-share";
import {claimsForCreate, closeSharedPreview} from "@/app/api/preview-share";
import {writePresenceMembers} from "@/app/api/game-live";
import {firebaseUidForEmail} from "@/app/utils/firebase-uid";
import {assertNotGuest} from "@/app/utils/guest";
import {assertMayCreateCustomGame, markFreeCustomGameUsed} from "@/app/api/custom-game";
import {isCustomGameUsedError} from "@/app/utils/custom-game";
import {mayShareBill, SHARED_GAME_PAID_MESSAGE} from "@/app/utils/bill";
import {insufficientBalanceMessage, isFreeSpendLimitError, isInsufficientBalanceError} from "@/app/api/errors";
import {firestore} from "firebase-admin";
import {
    Bot,
    BotPreview,
    FREE_TIER_LIMITS,
    Game,
    GAME_MASTER,
    GAME_ROLES,
    GAME_STATES,
    GameMessage,
    GamePreview,
    GamePreviewWithGeneratedBots,
    RANDOM_ROLE,
    getRandomVoiceForGender,
    MessageType,
    PLAY_STYLE_CONFIGS,
    PLAY_STYLES,
    RECIPIENT_ALL,
    RECIPIENT_DETECTIVE,
    RECIPIENT_DOCTOR,
    RECIPIENT_MANIAC,
    RECIPIENT_WEREWOLVES,
    ROLE_CONFIGS,
    GameActionResponse,
    SystemErrorMessage,
    User,
    USER_TIERS,
    DEFAULT_GAME_MODE,
    GAME_MODES,
    ProviderBlock,
    maxWerewolvesFor,
    MIN_WEREWOLVES,
} from "@/app/api/game-models";
import {auth} from "@/auth";
import {AgentFactory} from "@/app/ai/agent-factory";
import {generateGamePreview, PreviewProgress} from "@/app/ai/preview-generation";
import {DEFAULT_GAME_LANGUAGE, normalizeGameLanguage} from "@/app/ai/game-language";
import {gameText, roleName} from "@/app/ai/game-text";
import {deletePreviewProgress, isValidProgressId, previewProgressWriter, readPreviewProgress} from "@/app/utils/preview-progress";
import {getUserTierAndApiKeys} from "@/app/utils/tier-utils";
import {duplicateNameErrors, sanitizePlayerName} from "@/app/utils/name-utils";
import {sanitizeArtStyle} from "@/app/utils/art-style";
import {clampUserText, INPUT_LIMITS} from "@/app/utils/input-limits";
import {getUserTier, getUserBalance, getVoiceProvider, updateVoiceProvider, assertFreeSpendWithinLimit} from "@/app/api/user-actions";
import { ART_STYLE_SET_ASIDE_MESSAGE, screenArtStyle, screenCast, screenHumanInput } from "@/app/api/jev-screen";
import {recordSpend} from "@/app/api/cost-tracking";
import {getFreeTierLimits} from "@/app/api/limits-actions";
import {getVoiceConfig, isVoiceOfProvider, LEGACY_VOICE_PROVIDER, SUPPORTED_VOICE_PROVIDERS, VoiceProvider} from "@/app/ai/voice-config";
import {recordFeatureEvent} from "@/app/api/feature-events";
import {normalizeSpendings} from "@/app/utils/spending-utils";
import {messageDocId, serializeMessageForFirestore} from "@/app/api/message-serialization";
import {assertStarterModels} from "@/app/utils/starter-limits";
import {LLM_CONSTANTS, assertAllowedAsGameMaster, configureStoryAgent, isAllowedAsGameMaster, SupportedAiModels} from "@/app/ai/ai-models";
import {
    cheapFirstDealOrder,
    consumeModelUsage,
    getCandidateModelsForTier,
    getRandomPoolForTier,
    getPerGameModelLimit,
    hasCapacity,
    validateModelUsageForTier
} from "@/app/ai/model-limit-utils";
import {AbstractAgent} from '@hiper2d/ai-agents';
import {ensureUserCanAccessGame} from "@/app/api/tier-guards";
import {changedGameForSession, gameForSession, publishGame, responseForSession} from "@/app/api/game-session-view";
import {deleteGameData} from "@/app/api/game-deletion";
import type {GameSeat, LlmRetryNotice} from "@/app/api/game-models";
import { assertProviderNotBlocked, providerDisplayName, providerKeyOf } from '@/app/api/provider-blocks';
import { isFinalBlock } from '@/app/utils/content-hide';
import { retryModelPatch } from '@/app/api/retry-model';
import {logger} from "@/app/utils/logger";
import {after} from "next/server";
import {portraitKeysFor, runAvatarGeneration} from "@/app/utils/avatar-generation";
import {adoptDraftWhenReady, copyDraftIntoGame, deleteDraft, findAdoptableDraft} from "@/app/utils/avatar-drafts";

/**
 * Counts how many games the user has created since 00:00 UTC today — mirrors the free-tier
 * daily-limit check used at game creation, exposed for the profile "Games today" tile.
 */
export async function getGamesCreatedTodayCount(): Promise<number> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const startOfTodayUTC = new Date();
    startOfTodayUTC.setUTCHours(0, 0, 0, 0);

    const todaysGamesSnapshot = await db.collection('games')
        .where('ownerEmail', '==', session.user.email)
        .where('createdAt', '>=', startOfTodayUTC.getTime())
        .get();

    return todaysGamesSnapshot.size;
}

export async function getAllGames(ownerEmail?: string): Promise<Game[]> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    let collectionRef: FirebaseFirestore.Query<FirebaseFirestore.DocumentData> = db.collection('games');
    
    if (ownerEmail) {
        collectionRef = collectionRef.where('ownerEmail', '==', ownerEmail);
    }
    
    const snapshot = await collectionRef.get();
    const games: Game[] = snapshot.docs.map((doc: any) => gameFromFirestore(doc.id, doc.data()));
    if (!ownerEmail) return games;

    // Games somebody else hosts in which this account has a seat (`seatEmails` is
    // written with `seats`, app/api/seat-actions.ts).
    const joined = await db.collection('games').where('seatEmails', 'array-contains', ownerEmail).get();
    const own = new Set(games.map(game => game.id));
    joined.docs.forEach((doc: any) => { if (!own.has(doc.id)) games.push(gameFromFirestore(doc.id, doc.data())); });
    return games;
}

export async function removeGameById(id: string, ownerEmail: string) {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // The owner is the session's, never the caller's word for it: this action is called
    // from the browser, and an email passed as an argument proves nothing.
    const session = await auth();
    if (!session?.user?.email || session.user.email !== ownerEmail) {
        throw new Error('You do not own this game');
    }

    // Verify ownership before deleting
    const gameRef = db.collection('games').doc(id);
    const gameSnap = await gameRef.get();
    if (!gameSnap.exists) {
        throw new Error('Game not found');
    }
    const gameData = gameSnap.data();
    if (gameData?.ownerEmail && gameData.ownerEmail !== ownerEmail) {
        throw new Error('You do not own this game');
    }

    await deleteGameData(id);

    return "ok";
}

export async function getGame(gameId: string): Promise<Game | null> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const gameRef = db.collection('games').doc(gameId);
    const gameSnap = await gameRef.get();

    if (gameSnap.exists) {
        return gameFromFirestore(gameSnap.id, gameSnap.data());
    } else {
        return null;
    }
}

/**
 * The game as the signed-in player's browser may read it: null unless the session owns it.
 * This is the ONLY game reader a client component may call. `getGame` above checks nothing
 * (server code calls it from places with no session, and each action that uses it has made
 * its own ownership check first), so it must not be imported by browser code: a server
 * action a client imports can be called by anyone with any game id, and the document
 * carries the owner's email and every role. It is also the seam where a seat's view of a
 * shared game will be cut (docs/plan-multiplayer.md, decision 7).
 */
export async function getGameForPlayer(gameId: string): Promise<Game | null> {
    const session = await auth();
    const email = session?.user?.email;
    if (!email || typeof gameId !== 'string' || !gameId) {
        return null;
    }
    const game = await getGame(gameId);
    if (!game || !seatFor(game, email)) {
        return null;
    }
    return gameForSession(game);
}

// A notice older than this cannot belong to a running ask (the longest calls time out at
// 240s); one left behind by a function that died mid-ask is ignored rather than shown.
const LLM_RETRY_NOTICE_MAX_AGE_MS = 5 * 60_000;

/**
 * The re-send notice on a game, if a model is being asked again right now (see
 * LlmRetryNotice). Polled by the page while an action is in flight, so it reads only the
 * fields it needs rather than the whole game. Null when nothing is being retried, when the
 * notice is stale, or when the caller does not own the game.
 */
export async function getLlmRetryNotice(gameId: string): Promise<LlmRetryNotice | null> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const snapshot = await db.collection('games')
        .where(firestore.FieldPath.documentId(), '==', gameId)
        .select('llmRetry', 'ownerEmail', 'humanPlayerName', 'seats', 'hostEmail')
        .limit(1)
        .get();
    const data = snapshot.docs[0]?.data();
    if (!data || !seatFor({ownerEmail: data.ownerEmail || '', humanPlayerName: data.humanPlayerName, seats: data.seats, hostEmail: data.hostEmail}, session.user.email)) {
        return null;
    }
    const notice = data.llmRetry as LlmRetryNotice | undefined;
    if (!notice || typeof notice.startedAt !== 'number' || Date.now() - notice.startedAt > LLM_RETRY_NOTICE_MAX_AGE_MS) {
        return null;
    }
    return notice;
}

export async function getGameMessages(gameId: string): Promise<GameMessage[]> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const messagesSnapshot = await db.collection('games')
        .doc(gameId)
        .collection('messages')
        .orderBy('timestamp', 'asc')
        .get();

    return messagesSnapshot.docs.map((doc: any) => ({
        id: doc.id,
        recipientName: doc.data().recipientName,
        authorName: doc.data().authorName,
        msg: doc.data().msg,
        messageType: doc.data().messageType,
        day: doc.data().day,
        timestamp: doc.data().timestamp
    }));
}

/**
 * Public GM_ILLUSTRATION messages posted in the last `windowMs` (default 10 minutes). Illustrations are drawn
 * by background jobs after a response has already been sent, and the chat only learns
 * about new messages from action responses — so every game action appends these to its
 * own response (see withErrorHandling) and the picture appears on the next request
 * instead of on the next page reload. The client de-duplicates by message id.
 */
export async function getRecentIllustrationMessages(gameId: string, windowMs: number = 10 * 60 * 1000): Promise<GameMessage[]> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    // Same (recipientName, timestamp) index the day-messages route uses.
    const snapshot = await db.collection('games')
        .doc(gameId)
        .collection('messages')
        .where('recipientName', '==', RECIPIENT_ALL)
        .where('timestamp', '>=', Date.now() - windowMs)
        .orderBy('timestamp', 'asc')
        .get();

    return snapshot.docs
        .filter((doc: any) => doc.data().messageType === MessageType.GM_ILLUSTRATION)
        .map((doc: any) => ({
            id: doc.id,
            recipientName: doc.data().recipientName,
            authorName: doc.data().authorName,
            msg: doc.data().msg,
            messageType: doc.data().messageType,
            day: doc.data().day,
            timestamp: doc.data().timestamp,
            cost: doc.data().cost
        }));
}

/**
 * Reads the progress of a running previewGame call. `progressId` is the token the client
 * passed to previewGame; only the run's owner can read it, and it disappears when the run
 * ends (null then means "finished or never started" — the caller stops polling on the
 * previewGame result itself, not on this).
 */
export async function getPreviewProgress(progressId: string): Promise<PreviewProgress | null> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!isValidProgressId(progressId)) {
        return null;
    }
    return readPreviewProgress(progressId, session.user.email);
}

/**
 * Generates the game preview. `progressId` (optional, client-generated) enables the progress
 * indicator: the pipeline's stage transitions are written under that id while this runs.
 */
export type PreviewGameResult =
    | { ok: true; preview: GamePreviewWithGeneratedBots }
    | { ok: false; error: string };

/**
 * The server action the new-game page calls. It returns the failure as a value
 * instead of throwing, because a production build strips the message off every
 * error thrown from a server action: the player would only see React's generic
 * "An error occurred in the Server Components render" text and none of the page's
 * error mapping (spend caps, malformed model output, the failing pipeline stage)
 * could match (seen 2026-09-16 with a DeepSeek Flash preview). previewGame itself
 * keeps throwing for callers that want the exception.
 *
 * The logger is flushed before returning on both paths: Vercel freezes the function
 * the moment the action settles, so the 100ms debounced flush never fires for the
 * last lines — exactly the ones that say which stage and model failed.
 */
export async function previewGameAction(gamePreview: GamePreview, progressId?: string): Promise<PreviewGameResult> {
    try {
        const preview = await previewGame(gamePreview, progressId);
        return { ok: true, preview };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A player-side wall (empty prepaid balance, free-tier cap) is the gate doing its
        // job, not a failure: it logs at warn so the error alerts stay for real faults.
        const playerWall = isInsufficientBalanceError(message) || isFreeSpendLimitError(message) || isCustomGameUsedError(message);
        logger[playerWall ? 'warn' : 'error'](`Preview generation ${playerWall ? 'refused' : 'failed'}: ${message}`, {
            function: 'previewGameAction',
            gameMasterAiType: gamePreview.gameMasterAiType,
            theme: gamePreview.theme,
            error: message,
            details: error instanceof Error ? error.stack : undefined,
        });
        return { ok: false, error: message };
    } finally {
        try {
            await logger.flush();
        } catch { /* logging must never fail the preview */ }
    }
}

export async function previewGame(gamePreview: GamePreview, progressId?: string): Promise<GamePreviewWithGeneratedBots> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    assertNotGuest(session.user.email);

    // The form caps these too, but the client is untrusted and all three go
    // straight into the story prompt. Clamp before a single token is spent.
    gamePreview = {
        ...gamePreview,
        name: clampUserText(gamePreview.name, INPUT_LIMITS.playerName),
        theme: clampUserText(gamePreview.theme, INPUT_LIMITS.gameTitle),
        description: clampUserText(gamePreview.description, INPUT_LIMITS.gmInstructions),
    };

    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const {tier, apiKeys} = await getUserTierAndApiKeys(session.user.email);

    // Enforce minimum balance for paid-tier users
    if (tier === USER_TIERS.PAID) {
        const balance = await getUserBalance(session.user.email);
        if (balance <= 0) {
            throw new Error(insufficientBalanceMessage('a new game'));
        }
    }

    // Free-tier caps: the games-per-day count (a cheap burst brake) and the daily /
    // monthly spend caps (the real meter). Both refuse before anything is spent.
    if (tier === USER_TIERS.FREE) {
        // The form is Paid with one free game per account: no preview once that game is made.
        await assertMayCreateCustomGame(session.user.email, tier);
        const limits = await getFreeTierLimits();
        const startOfTodayUTC = new Date();
        startOfTodayUTC.setUTCHours(0, 0, 0, 0);
        const todayTimestamp = startOfTodayUTC.getTime();

        const todaysGamesSnapshot = await db.collection('games')
            .where('ownerEmail', '==', session.user.email)
            .where('createdAt', '>=', todayTimestamp)
            .get();

        if (todaysGamesSnapshot.size >= limits.gamesPerDay) {
            throw new Error(
                `Free tier limit reached: you can create up to ${limits.gamesPerDay} games per day. Please try again tomorrow or add funds on your profile page.`
            );
        }
        await assertFreeSpendWithinLimit(session.user.email);
    }

    // Content screen (Jev) on everything the player typed, before a single story token is
    // spent. Monitor mode only records; enforce mode refuses the preview with the reason,
    // which previewGameAction hands to the form as a plain message. The art style gets its
    // own image question: past the bar it is set aside (the preview comes back without it and
    // the form says why) instead of riding into every image prompt until Gemini refuses it.
    const requestedArtStyle = sanitizeArtStyle(gamePreview.artStyle);
    const screen = await screenHumanInput({
        source: 'preview',
        text: `Player name: ${gamePreview.name}\nTheme: ${gamePreview.theme}\nInstructions for the Game Master: ${gamePreview.description}\nArt style: ${requestedArtStyle ?? ''}`,
        userEmail: session.user.email,
        apiKeys,
    });
    if (screen.blocked) {
        throw new Error(screen.message);
    }
    const artStyleSetAside = !!requestedArtStyle && screen.imageUnsafe;

    // The language the whole game is played in: refused outright when it is not one we list.
    const language = normalizeGameLanguage(gamePreview.language);

    const usageCounts: Record<string, number> = {};

    // The voice set the cast is drawn from: picked on the form, else the
    // user's stored preference. A pick is remembered as the new preference.
    const requestedProvider = gamePreview.voiceProvider;
    if (requestedProvider !== undefined && !SUPPORTED_VOICE_PROVIDERS.includes(requestedProvider)) {
        throw new Error(`Unknown voice provider: ${requestedProvider}`);
    }
    const voiceProvider = requestedProvider ?? await getVoiceProvider(session.user.email);
    const voiceConfig = getVoiceConfig(voiceProvider);
    if (requestedProvider !== undefined) {
        updateVoiceProvider(session.user.email, requestedProvider).catch(err =>
            logger.warn(`Could not remember voice provider preference: ${err instanceof Error ? err.message : String(err)}`));
    }

    const botCount = gamePreview.playerCount - 1; // exclude human player

    // Resolve Game Master AI type with tier-aware restrictions
    let resolvedGmAiType = gamePreview.gameMasterAiType;
    if (resolvedGmAiType === LLM_CONSTANTS.RANDOM) {
        // Prefer selected player models when available, fall back to all tier candidates
        const selectedModels = Array.isArray(gamePreview.playersAiType) && gamePreview.playersAiType.length > 0
            ? gamePreview.playersAiType.filter(m => m !== LLM_CONSTANTS.RANDOM)
            : [];
        // Only models fast enough to be the Game Master (not `excludedFromGmAndRandom`).
        const pool = selectedModels.length > 0
            ? selectedModels.filter(model => isAllowedAsGameMaster(model) && hasCapacity(model, tier, usageCounts))
            : getCandidateModelsForTier(tier).filter(model => isAllowedAsGameMaster(model) && hasCapacity(model, tier, usageCounts));
        if (pool.length === 0) {
            throw new Error('No AI models are available for the game master on your current tier. Please adjust your selection or upgrade your plan.');
        }
        resolvedGmAiType = pool[Math.floor(Math.random() * pool.length)];
    }
    // Before any story token is spent: a slow Game Master fails or stalls story generation.
    assertAllowedAsGameMaster(resolvedGmAiType);

    consumeModelUsage(resolvedGmAiType, tier, usageCounts, 'as the game master');

    // Validate ALL model selections up front — BEFORE the LLM call and any charge —
    // so an invalid selection never incurs preview cost (#6). The per-bot model
    // distribution below only ever picks from these selected candidates, so this is
    // the authoritative check; the post-distribution validateModelUsageForTier call
    // remains as a backstop. For free tier this checks model availability; for paid,
    // that the model id is real.
    const selectedBotModels: string[] = Array.isArray(gamePreview.playersAiType)
        ? (gamePreview.playersAiType.length > 0 ? gamePreview.playersAiType : [LLM_CONSTANTS.RANDOM])
        : [gamePreview.playersAiType];
    for (const model of selectedBotModels) {
        if (model === LLM_CONSTANTS.RANDOM) {
            continue; // resolved per-bot later from tier candidates
        }
        if (tier === USER_TIERS.FREE) {
            if (getPerGameModelLimit(model, tier) === 0) {
                throw new Error(`The AI model ${model} is not available on the free tier for bots. Please update your bot AI selection.`);
            }
        } else if (!SupportedAiModels[model]) {
            throw new Error(`Unsupported AI model: ${model}.`);
        }
    }

    // Gather role configurations for the story generation
    const gameRoleConfigs = [];
    
    // Always include werewolves
    if (gamePreview.werewolfCount > 0) {
        gameRoleConfigs.push(ROLE_CONFIGS[GAME_ROLES.WEREWOLF]);
    }
    
    // Add special roles if included
    if (gamePreview.specialRoles.includes(GAME_ROLES.DOCTOR)) {
        gameRoleConfigs.push(ROLE_CONFIGS[GAME_ROLES.DOCTOR]);
    }
    if (gamePreview.specialRoles.includes(GAME_ROLES.DETECTIVE)) {
        gameRoleConfigs.push(ROLE_CONFIGS[GAME_ROLES.DETECTIVE]);
    }
    if (gamePreview.specialRoles.includes(GAME_ROLES.MANIAC)) {
        gameRoleConfigs.push(ROLE_CONFIGS[GAME_ROLES.MANIAC]);
    }
    
    // Format role configurations for the prompt
    const gameRolesText = gameRoleConfigs.map(role => 
        `- **${role.name}** (${role.alignment}): ${role.description}`
    ).join('\n');

    // Format playstyle configurations for the prompt
    const playStylesText = Object.entries(PLAY_STYLE_CONFIGS).map(([key, config]) =>
        `* ${key}: ${config.name} - ${config.uiDescription}`
    ).join('\n');

    // Two-stage generation (casting, then character sheets in parallel batches) — see
    // generateGamePreview. Each stage gets its own GM agent with the story output profile.
    const trackProgress = isValidProgressId(progressId);
    const onProgress = trackProgress ? previewProgressWriter(progressId, session.user.email) : undefined;
    const createStoryAgent = (systemPrompt: string) => {
        const agent: AbstractAgent = AgentFactory.createAgent(GAME_MASTER, systemPrompt, resolvedGmAiType, apiKeys, false);
        agent.userId = session.user!.email!;
        configureStoryAgent(agent);
        return agent;
    };
    let aiResponse;
    try {
        // The fixed Game Master lines of a non-English game come from the static locale
        // (app/ai/game-text), not from a model: nothing to generate here.
        aiResponse = await generateGamePreview(createStoryAgent, {
                theme: gamePreview.theme,
                description: gamePreview.description,
                excludedName: gamePreview.name,
                botCount,
                werewolfCount: gamePreview.werewolfCount,
                gameRolesText,
                playStylesText,
                voiceConfig,
                language,
            }, onProgress);
    } finally {
        if (trackProgress) {
            // The doc only exists to be polled during the run; nothing should outlive it.
            // Awaited: Vercel freezes the function as soon as the action settles, and a
            // fire-and-forget delete left one stale doc per run (20 found 2026-09-16).
            try {
                await deletePreviewProgress(progressId);
            } catch (err) {
                logger.warn(`Preview progress cleanup failed for ${progressId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
    }
    const tokenUsage = aiResponse.tokenUsage;

    logger.info(`Preview token usage: ${JSON.stringify(tokenUsage)}, tier: ${tier}`, { language });
    if (tokenUsage) {
        // No game exists yet, so the preview's cost belongs to the user alone. recordSpend
        // charges the current tier (paid: cost + markup off the balance, throwing on an
        // insufficient balance) and writes the stats row the old ad-hoc path never did.
        await recordSpend({
            userEmail: session.user.email,
            costUSD: tokenUsage.costUSD,
            kind: 'preview',
            modelId: resolvedGmAiType,
            usage: tokenUsage,
        });
    }
    // RANDOM never draws a `excludedFromGmAndRandom` model; a model picked by name is taken as is.
    const defaultPlayerCandidates = getRandomPoolForTier(tier);

    // Initial setup for model distribution
    let modelDeck: string[] = [];
    let baseCandidates: string[] = [];
    // Models picked by name next to Random: dealt before the Random pool, cheap or not.
    let pinnedModels = new Set<string>();

    // Resolve base candidates
    if (Array.isArray(gamePreview.playersAiType)) {
        const selectedModels = gamePreview.playersAiType.length > 0
            ? gamePreview.playersAiType
            : [LLM_CONSTANTS.RANDOM];

        // Selected bot models were already validated up front (before the LLM call).

        baseCandidates = selectedModels.flatMap(model => {
            if (model === LLM_CONSTANTS.RANDOM) {
                return defaultPlayerCandidates;
            }
            return [model];
        });

        // Remove duplicates to ensure fair distribution basis
        baseCandidates = [...new Set(baseCandidates)];
        pinnedModels = new Set(selectedModels.filter(model => model !== LLM_CONSTANTS.RANDOM));

    } else {
        // Legacy support
        const aiType = gamePreview.playersAiType;
        if (aiType === LLM_CONSTANTS.RANDOM) {
            baseCandidates = defaultPlayerCandidates;
        } else {
            baseCandidates = [aiType];
        }
    }

    // Deal the seats in rounds: every candidate once before any repeats, cheapest band first
    // (cheapFirstDealOrder), so a game with fewer bots than models seats the cheap ones and a
    // big game's repeats go to the cheapest too.
    const dealtModels: string[] = aiResponse.players.map(() => {
        // Filter currently available candidates based on capacity
        const currentValidCandidates = baseCandidates.filter(model => hasCapacity(model, tier, usageCounts));

        if (currentValidCandidates.length === 0) {
            if (tier === USER_TIERS.FREE) {
                throw new Error('No AI models are available for additional bots on the free tier with the current selection. Please adjust your bot AI model choices.');
            } else {
                throw new Error('No AI models are available for additional bots.');
            }
        }

        // Clean deck of invalid candidates (those that reached capacity)
        modelDeck = modelDeck.filter(m => currentValidCandidates.includes(m));

        if (modelDeck.length === 0) {
            modelDeck = cheapFirstDealOrder(currentValidCandidates, pinnedModels);
        }

        const aiType = modelDeck.shift()!;
        consumeModelUsage(aiType, tier, usageCounts, 'for bots');
        return aiType;
    });

    // The deal order says WHICH models sit at the table, not who plays whom: shuffle so the
    // cheap models are not always the first characters the story lists.
    for (let i = dealtModels.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [dealtModels[i], dealtModels[j]] = [dealtModels[j], dealtModels[i]];
    }

    const bots: BotPreview[] = aiResponse.players.map((bot, index) => {
        const aiType = dealtModels[index];

        return {
            // Names act as identifiers throughout the game (vote targets, GM bot
            // selection, message routing). Sanitize the GM-generated name to the
            // canonical [a-zA-Z0-9] form so a stray space or non-ASCII character
            // can't poison every later exact-name match. Fall back to the raw
            // name if sanitization leaves nothing — the user can still edit it in
            // the preview, and createGame enforces non-empty before persisting.
            name: sanitizePlayerName(bot.name) || bot.name,
            story: bot.story,
            playerAiType: aiType,
            gender: bot.gender,
            voice: bot.voice,
            voiceStyle: bot.voiceStyle,
            playStyle: bot.playStyle,
            visualDescription: bot.visualDescription,
        };
    });

    validateModelUsageForTier(tier, resolvedGmAiType, bots.map(bot => bot.playerAiType));

    return {
        ...gamePreview,
        ...(artStyleSetAside ? { artStyle: '', artStyleNotice: ART_STYLE_SET_ASIDE_MESSAGE } : {}),
        language,
        gameMasterAiType: resolvedGmAiType,
        voiceProvider: voiceProvider,
        gameMasterVoice: aiResponse.gameMasterVoice,
        gameMasterVoiceStyle: aiResponse.gameMasterVoiceStyle,
        scene: aiResponse.scene,
        bots: bots,
        tokenUsage: tokenUsage
    };
}

/**
 * `sharedDraftId`: the saved preview the game is made from, when the host shared it
 * (app/utils/preview-share.ts). Friends who took a place there wrote their own characters:
 * those are read from the draft, never from the host's browser, and each friend gets a seat.
 */
export async function createGame(gamePreview: GamePreviewWithGeneratedBots, sharedDraftId?: string): Promise<string|undefined> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    assertNotGuest(session.user.email);
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const claims = await claimsForCreate(sharedDraftId, session.user.email);
    const claimList = Object.values(claims).filter(claim => claim.slot < gamePreview.bots.length);
    if (claimList.length > 0) {
        gamePreview = applyClaims(gamePreview, claimList);
    }
    // Every field below is editable on the preview page before "Create", so the
    // clamp previewGame applied cannot be trusted to still hold. The bot stories
    // and the opening story are the expensive ones: they sit in the prompt of
    // every bot for the whole game.
    gamePreview = {
        ...gamePreview,
        name: clampUserText(gamePreview.name, INPUT_LIMITS.playerName),
        theme: clampUserText(gamePreview.theme, INPUT_LIMITS.gameTitle),
        description: clampUserText(gamePreview.description, INPUT_LIMITS.gmInstructions),
        scene: clampUserText(gamePreview.scene, INPUT_LIMITS.openingStory),
        gameMasterVoiceStyle: gamePreview.gameMasterVoiceStyle === undefined
            ? undefined
            : clampUserText(gamePreview.gameMasterVoiceStyle, INPUT_LIMITS.voiceStyle),
        bots: gamePreview.bots.map(bot => ({
            ...bot,
            name: clampUserText(bot.name, INPUT_LIMITS.playerName),
            story: clampUserText(bot.story, INPUT_LIMITS.botStory),
            visualDescription: bot.visualDescription === undefined
                ? undefined
                : clampUserText(bot.visualDescription, INPUT_LIMITS.visualDescription),
            voiceStyle: bot.voiceStyle === undefined
                ? undefined
                : clampUserText(bot.voiceStyle, INPUT_LIMITS.voiceStyle),
        })),
    };

    try {
        const { tier, apiKeys } = await getUserTierAndApiKeys(session.user.email);
        // A saved preview can outlive the one free game: the check is here too.
        await assertMayCreateCustomGame(session.user.email, tier);
        // Friends at the preview make this a shared game, which only a Paid account hosts.
        if (claimList.length > 0 && !mayShareBill(tier)) throw new Error(SHARED_GAME_PAID_MESSAGE);
        // Who among them shares the bill: the Paid accounts (app/utils/bill.ts).
        const claimerTiers = new Map<string, string>();
        for (const claim of claimList) claimerTiers.set(claim.email, await getUserTier(claim.email).catch(() => USER_TIERS.FREE));
        validateModelUsageForTier(tier, gamePreview.gameMasterAiType, gamePreview.bots.map(bot => bot.playerAiType));
        assertAllowedAsGameMaster(gamePreview.gameMasterAiType);
        // The preview was guarded too, but the avatar draw that follows creation is
        // image spend of its own; refuse here rather than draw past the cap.
        if (tier === USER_TIERS.FREE) {
            await assertFreeSpendWithinLimit(session.user.email);
        }

        const totalPlayers = gamePreview.playerCount;
        const werewolfCount = gamePreview.werewolfCount;
        const specialRoleCount = gamePreview.specialRoles.length;

        // The role slots must fit the table: `Array(negative)` below would otherwise throw
        // the meaningless "Invalid array length". The form clamps this too; this is the
        // guard for stale or hand-crafted previews.
        if (!Number.isInteger(totalPlayers) || totalPlayers < 2 || !Number.isInteger(werewolfCount) || werewolfCount < MIN_WEREWOLVES) {
            throw new Error(`Invalid setup: ${totalPlayers} players and ${werewolfCount} werewolves (at least ${MIN_WEREWOLVES} werewolves)`);
        }
        if (werewolfCount + specialRoleCount > totalPlayers) {
            throw new Error(`Roles don't fit: ${totalPlayers} players cannot hold ${werewolfCount} werewolves and ${specialRoleCount} special roles. Lower one of them.`);
        }
        const maxWerewolves = maxWerewolvesFor(totalPlayers, specialRoleCount);
        if (werewolfCount > maxWerewolves) {
            throw new Error(`Too many werewolves: ${totalPlayers} players with ${specialRoleCount} special roles allow at most ${maxWerewolves} werewolves (under half the table), got ${werewolfCount}.`);
        }

        // Create role distribution array
        const roleDistribution: string[] = [];
        if (gamePreview.specialRoles.includes(GAME_ROLES.DOCTOR)) {
            roleDistribution.push(GAME_ROLES.DOCTOR);
        }
        if (gamePreview.specialRoles.includes(GAME_ROLES.DETECTIVE)) {
            roleDistribution.push(GAME_ROLES.DETECTIVE);
        }
        if (gamePreview.specialRoles.includes(GAME_ROLES.MANIAC)) {
            roleDistribution.push(GAME_ROLES.MANIAC);
        }
        roleDistribution.push(...Array(werewolfCount).fill(GAME_ROLES.WEREWOLF));    
        const villagersNeeded = totalPlayers - roleDistribution.length;
        roleDistribution.push(...Array(villagersNeeded).fill(GAME_ROLES.VILLAGER));

        // Shuffle the roles
        for (let i = roleDistribution.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [roleDistribution[i], roleDistribution[j]] = [roleDistribution[j], roleDistribution[i]];
        }

        // Honor the human player's role choice (slot 0 belongs to the human). When a
        // specific role is requested and present in the distribution, swap it into slot 0;
        // otherwise the human keeps the random role from the shuffle above.
        const desiredHumanRole = gamePreview.humanPlayerRole;
        if (desiredHumanRole && desiredHumanRole !== RANDOM_ROLE && roleDistribution[0] !== desiredHumanRole) {
            const swapIdx = roleDistribution.indexOf(desiredHumanRole);
            if (swapIdx > 0) {
                [roleDistribution[0], roleDistribution[swapIdx]] = [roleDistribution[swapIdx], roleDistribution[0]];
            }
        }

        // Get all player names (bots + human)
        const allPlayerNames = [gamePreview.name, ...gamePreview.bots.map(bot => bot.name)];

        // Persist gate: names are identifiers, so enforce the canonical
        // [a-zA-Z0-9] form here regardless of what the (untrusted) client sent.
        // A name that sanitizes to empty has no valid id and must be rejected.
        const humanPlayerName = sanitizePlayerName(gamePreview.name);
        if (!humanPlayerName) {
            throw new Error('Your name must contain at least one letter or number.');
        }

        // Convert BotPreviews to Bots with roles
        const bots: Bot[] = gamePreview.bots.map((bot, index) => {
            const name = sanitizePlayerName(bot.name);
            if (!name) {
                throw new Error(`Bot name "${bot.name}" must contain at least one letter or number.`);
            }
            return {
                name,
                story: bot.story,
                role: roleDistribution[index + 1],
                isAlive: true,
                aiType: bot.playerAiType,
                gender: bot.gender,
                voice: bot.voice,
                voiceStyle: bot.voiceStyle,
                playStyle: bot.playStyle,
                ...(bot.visualDescription?.trim() ? {visualDescription: bot.visualDescription.trim()} : {}),
            };
        });

        // Names must be unique across the whole table, human included: every
        // vote target, GM pick and message route is a name lookup. The cast list
        // is editable after the preview, so this is the gate that matters.
        const duplicates = Object.values(duplicateNameErrors(humanPlayerName, bots.map(b => b.name)));
        if (duplicates.length > 0) {
            throw new Error(`Player names must be unique: ${duplicates[0]}.`);
        }

        // Create the game object
        const timestamp = Date.now();
        const expireAt = firestore.Timestamp.fromMillis(timestamp + 30 * 24 * 60 * 60 * 1000); // 30 days TTL
        const previewCost = gamePreview.tokenUsage?.costUSD || 0;
        
        // Optional player-supplied art direction for image generation; omitted
        // entirely when blank (Firestore rejects undefined field values). Screened
        // again here: the field is editable after the preview judged it, and this
        // is the last stop before it reaches every image prompt of the game.
        let artStyle = sanitizeArtStyle(gamePreview.artStyle);
        if (artStyle) {
            const styleScreen = await screenArtStyle({ theme: gamePreview.theme, artStyle, userEmail: session.user.email, apiKeys });
            if (styleScreen.unsafe) {
                logger.warn(`Art style set aside at game creation`, { userId: session.user.email, theme: gamePreview.theme });
                artStyle = undefined;
            }
        }

        // The cast as submitted: the opening story, the voice directions and every character's
        // name, backstory and appearance were all editable after the preview judged the setup,
        // and the appearances are pasted into the portrait prompts. One screen over the whole
        // cast; enforce mode refuses a would-block, and past the image bar the appearances are
        // set aside (the portraits then follow the backstories) — the art style's rule.
        const castScreen = await screenCast({
            scene: gamePreview.scene,
            gameMasterVoiceStyle: gamePreview.gameMasterVoiceStyle,
            bots: gamePreview.bots,
            userEmail: session.user.email,
            apiKeys,
        });
        if (castScreen.blocked) {
            throw new Error(castScreen.message);
        }
        if (castScreen.imageUnsafe) {
            logger.warn(`Character appearances set aside at game creation`, { userId: session.user.email, theme: gamePreview.theme });
            for (const bot of bots) {
                delete bot.visualDescription;
            }
        }

        // Generate custom game ID: theme-timestamp
        const sanitizedTheme = sanitizeForId(gamePreview.theme);
        const customGameId = `${sanitizedTheme}-${timestamp}`;
        const gameRef = db.collection('games').doc(customGameId);
        const ownerEmail = session.user.email;

        // Paid tier: a set drawn on the preview page becomes this game's
        // illustrations instead of drawing (and billing) a new one. A ready
        // draft is copied before the game doc is written, so the player lands
        // on a game whose art is already there; a draft still being drawn
        // makes the game 'generating' and is copied when it lands. Any
        // mismatch or copy failure falls back to the ordinary 'pending' flow.
        const gameKeys = portraitKeysFor({theme: gamePreview.theme, description: gamePreview.description, humanPlayerName, bots});
        const draftAdoption = tier === USER_TIERS.PAID
            ? await findAdoptableDraft(ownerEmail, gamePreview.avatarDraftVersion, gameKeys, artStyle).catch(error => {
                logger.warn(`Illustration draft lookup failed for ${customGameId}`, {error: error.message});
                return null;
            })
            : null;
        let adoptedAvatars: Partial<Game> & {imagesCostUSD?: number} = {};
        let awaitDraft = false;
        if (draftAdoption?.mode === 'ready') {
            try {
                adoptedAvatars = await copyDraftIntoGame(draftAdoption.ref, gameRef);
            } catch (error: any) {
                logger.error(`Illustration draft copy failed for ${customGameId}; drawing a new set`, {error: error.message});
                adoptedAvatars = {};
            }
        } else if (draftAdoption?.mode === 'in-progress') {
            awaitDraft = true;
        }
        const {imagesCostUSD: adoptedImagesCost = 0, ...adoptedAvatarFields} = adoptedAvatars;
        const avatarsStatus = adoptedAvatarFields.avatarsStatus ?? (awaitDraft ? 'generating' : 'pending');

        // One seat per friend who took a place at the shared preview, and the host's own:
        // a game with stored seats is read from them alone (app/api/game-seats.ts).
        const claimedSlots = new Set(claimList.map(claim => claim.slot));
        const seats: Record<string, GameSeat> | null = claimList.length > 0 ? {
            [firebaseUidForEmail(ownerEmail)]: {email: ownerEmail, character: humanPlayerName, payer: true, joinedAt: timestamp},
            ...Object.fromEntries(Object.entries(claims)
                .filter(([, claim]) => claimedSlots.has(claim.slot))
                .map(([uid, claim]) => [uid, {email: claim.email, character: bots[claim.slot].name, payer: mayShareBill(claimerTiers.get(claim.email)), joinedAt: timestamp}])),
        } : null;

        const game = {
            description: gamePreview.description,
            theme: gamePreview.theme,
            ...(artStyle ? {artStyle} : {}),
            werewolfCount: gamePreview.werewolfCount,
            specialRoles: gamePreview.specialRoles,
            longReplies: gamePreview.longReplies ?? false,
            gameMode: gamePreview.gameMode ?? DEFAULT_GAME_MODE,
            language: normalizeGameLanguage(gamePreview.language),
            gameMasterAiType: gamePreview.gameMasterAiType,
            voiceProvider: gamePreview.voiceProvider, // TTS provider (locked at creation)
            gameMasterVoice: gamePreview.gameMasterVoice,
            gameMasterVoiceStyle: gamePreview.gameMasterVoiceStyle,
            story: gamePreview.scene,
            bots: bots,
            humanPlayerName: humanPlayerName,
            humanPlayerRole: roleDistribution[0],
            humanPlayerIsAlive: true,
            currentDay: 1,
            gameState: GAME_STATES.WELCOME,
            // A friend's character does not introduce itself through a model: the person does,
            // in the chat, like the host.
            gameStateParamQueue: bots.filter((_, index) => !claimedSlots.has(index)).map(bot => bot.name),
            ...(seats ? {seats, seatEmails: Object.values(seats).map(seat => seat.email)} : {}),
            gameStateProcessQueue: [],
            messageCounter: 0, // Initialize message counter for new games
            ownerEmail: session.user.email, // Store the owner's email for per-user isolation
            createdAt: timestamp, // Store creation timestamp
            expireAt: expireAt, // Firestore TTL: auto-delete after 30 days
            createdWithTier: tier,
            // Themed avatars: 'pending' draws at creation (below); 'generating'
            // waits on a preview draft; 'ready' when one was copied in above.
            ...adoptedAvatarFields,
            avatarsStatus,
            totalGameCost: previewCost + adoptedImagesCost, // preview generation + any adopted illustrations
            ...(adoptedImagesCost > 0 ? {totalImagesCost: adoptedImagesCost} : {}),
            gameMasterTokenUsage: gamePreview.tokenUsage ? {
                inputTokens: gamePreview.tokenUsage.inputTokens || 0,
                outputTokens: gamePreview.tokenUsage.outputTokens || 0,
                totalTokens: gamePreview.tokenUsage.totalTokens || 0,
                costUSD: previewCost,
                // Present only when the preview ran on a reasoning model; never write undefined.
                ...(gamePreview.tokenUsage.reasoningTokens
                    ? { reasoningTokens: gamePreview.tokenUsage.reasoningTokens }
                    : {})
            } : {
                inputTokens: 0,
                outputTokens: 0,
                totalTokens: 0,
                costUSD: 0
            }
        };

        await gameRef.set(game);

        const gameStoryMessage: GameMessage = {
            id: null,
            recipientName: RECIPIENT_ALL,
            authorName: GAME_MASTER, 
            msg: { story: game.story },  
            messageType: MessageType.GAME_STORY,
            day: game.currentDay,
            timestamp: null,
            cost: previewCost
        };

        await addMessageToChatAndSaveToDb(gameStoryMessage, customGameId);
        if (seats && sharedDraftId) {
            // Who may read the table's presence document, then every page at the preview is
            // sent to the game.
            await writePresenceMembers(customGameId, Object.fromEntries(Object.entries(seats).map(([uid, seat]) => [uid, seat.character])));
            await closeSharedPreview(sharedDraftId, ownerEmail, customGameId);
        }
        logger.info(`Game created: ${customGameId}`, { theme: gamePreview.theme, owner: session.user.email, language: gamePreview.language ?? DEFAULT_GAME_LANGUAGE });
        // The account is past the ready-made stories: the lobby stops offering them
        // (app/games/page.tsx). On the user doc because games expire after 30 days.
        await db.collection('users').doc(session.user.email).set({madeOwnGame: true}, {merge: true})
            .catch(error => logger.warn(`Could not mark ${customGameId}'s owner as past the starter stories`, {error: error?.message}));
        // A Free account's one game with the form is made (app/utils/custom-game.ts).
        if (tier === USER_TIERS.FREE) await markFreeCustomGameUsed(session.user.email, customGameId);
        // The choices made on the form, as one feature-use row: the game doc
        // holds them too, but it expires in 30 days and this survives 180.
        await recordFeatureEvent({
            userId: session.user.email,
            feature: 'game_created',
            gameId: customGameId,
            detail: {
                tier,
                players: gamePreview.playerCount,
                voiceProvider: gamePreview.voiceProvider,
                gameMode: gamePreview.gameMode ?? DEFAULT_GAME_MODE,
                longReplies: gamePreview.longReplies ?? false,
                language: gamePreview.language ?? DEFAULT_GAME_LANGUAGE,
                artStyle: !!artStyle,
                gameMaster: gamePreview.gameMasterAiType,
                // Counted by the form against the preview it got back; absent on an
                // old client. Zeros mean the generated cast was kept as written.
                ...(gamePreview.edits ?? {}),
            },
        });

        // Kick off themed avatar generation right at creation, after the response
        // is sent so navigation isn't delayed. The transaction inside makes it
        // exactly-once; the game page's 'pending' check is only a safety net in
        // case this background work dies before claiming the game. A game that
        // adopted (or is waiting on) a preview draft doesn't draw its own set.
        try {
            if (avatarsStatus === 'pending') {
                after(() => runAvatarGeneration(customGameId, ownerEmail).catch(error =>
                    logger.error(`Avatar generation kickoff failed for ${customGameId}`, { error: error.message })
                ));
            } else if (awaitDraft) {
                after(() => adoptDraftWhenReady(customGameId, ownerEmail, gameKeys, artStyle).catch(error =>
                    logger.error(`Illustration draft follow-up failed for ${customGameId}`, { error: error.message })
                ));
            } else if (draftAdoption) {
                const draftRef = draftAdoption.ref;
                after(() => deleteDraft(draftRef).catch(error =>
                    logger.warn(`Illustration draft cleanup failed for ${customGameId}`, { error: error.message })
                ));
            }
        } catch {
            // Outside a request scope (unit tests, scripts): skip the kickoff —
            // the game page's 'pending' safety net starts generation instead.
        }

        return customGameId;
    } catch (error: any) {
        logger.error("Error adding document: ", { error: error.message, stack: error.stack });
        throw new Error(`Failed to create game: ${error.message}`);
    }
}

export async function addMessageToChatAndSaveToDb(gameMessage: GameMessage, gameId: string): Promise<GameMessage> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameDoc = await gameRef.get();

        if (!gameDoc.exists) {
            throw new Error('Game not found');
        }

        const gameData = gameDoc.data();
        const currentCounter = gameData?.messageCounter || 0;
        const newCounter = currentCounter + 1;

        const customId = messageDocId(newCounter, gameMessage.authorName, gameMessage.recipientName);

        const timestamp = Date.now();
        // Sliding TTL: every message refreshes the game's 30-day expiry window, so an
        // ACTIVE game never ages out mid-story (a fixed creation-time TTL deleted a live
        // 30-day-old game on 2026-07-23). Stale = 30 days of silence, not 30 days of age.
        const expireAt = firestore.Timestamp.fromMillis(timestamp + 30 * 24 * 60 * 60 * 1000);

        // Update game counter + slide the game's TTL in the same write
        await gameRef.update({ messageCounter: newCounter, expireAt });

        // Older messages carry earlier expireAt stamps and would TTL out mid-game once the
        // game outlives its first 30 days. When the window has moved by more than a day,
        // batch-refresh all existing messages to the new horizon (bounded: at most one
        // batch per active day, and only for games that live long enough to need it).
        const prevExpireMs = gameData?.expireAt?.toMillis?.() ?? 0;
        if (prevExpireMs && expireAt.toMillis() - prevExpireMs > 24 * 60 * 60 * 1000) {
            const messagesSnapshot = await db.collection('games').doc(gameId).collection('messages').get();
            const docs = messagesSnapshot.docs;
            for (let i = 0; i < docs.length; i += 400) { // Firestore batch limit is 500 ops
                const batch = db.batch();
                docs.slice(i, i + 400).forEach((doc: any) => batch.update(doc.ref, { expireAt }));
                await batch.commit();
            }
            logger.info(`⏳ TTL: refreshed expireAt on ${docs.length} messages`, { gameId });
        }

        // Add message with custom ID
        const messageRef = db.collection('games').doc(gameId).collection('messages').doc(customId);
        const messageData = {
            ...serializeMessageForFirestore(gameMessage),
            timestamp,
            expireAt
        };
        await messageRef.set(messageData);

        // The stored turn tail is the bot's private state (role findings); callers hand the
        // returned message to the browser, so it stays behind.
        // So does the content screen's verdict on a human's words.
        const { turnTail: _turnTail, contentVerdict: _contentVerdict, ...publicMessage } = gameMessage;
        const saved = { ...publicMessage, id: customId, timestamp };

        // A picture is drawn after the action's response has gone out, so no response
        // carries it: the live view is what brings it to the open pages.
        if (gameMessage.messageType === MessageType.GM_ILLUSTRATION) {
            await publishGame(gameFromFirestore(gameId, { ...gameData, messageCounter: newCounter }), [saved], { side: true });
        }
        return saved;
    } catch (error: any) {
        logger.error("Error adding message to chat: ", { error: error.message, gameId, author: gameMessage.authorName });
        throw new Error(`Failed to add message: ${error.message}`);
    }
}

/**
 * Sanitize the theme for use in the game id (part of the URL — ASCII only).
 * Converts to lowercase, replaces spaces and special chars with hyphens
 */
function sanitizeForId(name: string): string {
    return name.toLowerCase()
        .replace(/\s+/g, '-')           // Replace spaces with hyphens
        .replace(/[^a-z0-9-]/g, '')     // Remove non-alphanumeric chars except hyphens
        .replace(/-+/g, '-')            // Replace multiple hyphens with single hyphen
        .replace(/^-|-$/g, '');         // Remove leading/trailing hyphens
}

export async function updateBotModel(gameId: string, botName: string, newAiType: string): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    
    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();
        
        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }
        
        const gameData = gameSnap.data();
        const {gameTier} = await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });
        const gameMasterAiType = gameData?.gameMasterAiType;
        if (typeof gameMasterAiType !== 'string' || !gameMasterAiType) {
            throw new Error('Game is missing a valid Game Master AI configuration.');
        }

        const bots = (gameData?.bots || []) as Bot[];

        // Find and update the bot
        const updatedBots = bots.map((bot: Bot) => {
            if (bot.name === botName) {
                return { ...bot, aiType: newAiType };
            }
            return bot;
        });

        assertProviderNotBlocked({ providerBlocks: gameData?.providerBlocks }, newAiType);
        const { apiKeys: currentApiKeys } = await getUserTierAndApiKeys(session.user.email);
        validateModelUsageForTier(gameTier, gameMasterAiType, updatedBots.map((bot: Bot) => bot.aiType), [gameMasterAiType, ...bots.map((bot: Bot) => bot.aiType)]);
        assertStarterModels(gameData, [newAiType]);
        
        // Update the game in Firestore
        await gameRef.update({ bots: updatedBots });
        
        // Return the updated game
        return changedGameForSession(gameFromFirestore(gameId, { ...gameData, bots: updatedBots }));
    } catch (error: any) {
        console.error("Error updating bot model: ", error);
        throw new Error(`Failed to update bot model: ${error.message}`);
    }
}

export interface CharacterVoicePatch {
    voice: string;
    voiceStyle?: string;
}

/**
 * Owner changes a character's voice from its card mid-game: the voice (within
 * the game's voice set — the set itself is decided at preview time and fixed)
 * and the style direction. `name` is a bot or GAME_MASTER.
 */
export async function updateCharacterVoice(gameId: string, name: string, patch: CharacterVoicePatch): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    // A guest plays the story as recorded: a new voice or direction means live speech
    // calls in place of the pre-recorded lines (2026-11-26).
    assertNotGuest(session.user.email, 'Sign in to change voices.');
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const voiceStyle = clampUserText(patch.voiceStyle, INPUT_LIMITS.voiceStyle);

    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();
        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }
        const gameData = gameSnap.data();
        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free') });
        // The host directs every voice; any other player only their own character's.
        const voiceSeat = seatFor({ ownerEmail: gameData?.ownerEmail || '', humanPlayerName: gameData?.humanPlayerName, seats: gameData?.seats, hostEmail: gameData?.hostEmail }, session.user.email);
        if (!voiceSeat?.host && voiceSeat?.character !== name) {
            throw new Error('Only the host can change another character\'s voice.');
        }

        // The direction is pasted into every speech call for this character: screened like
        // any other typed text (skipped when blank).
        const { apiKeys } = await getUserTierAndApiKeys(session.user.email);
        const screen = await screenHumanInput({ source: 'voice_style', text: voiceStyle, userEmail: session.user.email, apiKeys, gameId });
        if (screen.blocked) {
            throw new Error(screen.message);
        }

        // Voice ids are provider-specific: the new voice must belong to this game's set.
        const voiceProvider: VoiceProvider = gameData?.voiceProvider || LEGACY_VOICE_PROVIDER;
        if (!isVoiceOfProvider(voiceProvider, patch.voice)) {
            throw new Error(`"${patch.voice}" is not a voice of this game's ${voiceProvider} voice set.`);
        }

        let update: Record<string, unknown>;
        if (name === GAME_MASTER) {
            update = { gameMasterVoice: patch.voice, gameMasterVoiceStyle: voiceStyle };
        } else {
            const bots = (gameData?.bots || []) as Bot[];
            if (!bots.some(bot => bot.name === name)) {
                throw new Error(`No character named "${name}" in this game.`);
            }
            update = {
                bots: bots.map(bot => bot.name === name ? { ...bot, voice: patch.voice, voiceStyle } : bot),
            };
        }
        await gameRef.update(update);
        return changedGameForSession(gameFromFirestore(gameId, { ...gameData, ...update }));
    } catch (error: any) {
        logger.error("Error updating character voice", { error: error.message, gameId, name });
        throw new Error(`Failed to update voice: ${error.message}`);
    }
}

export async function updateGameMasterModel(gameId: string, newAiType: string): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    
    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();
        
        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }
        
        const gameData = gameSnap.data();
        const {gameTier} = await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });

        const bots = (gameData?.bots || []) as Bot[];
        assertProviderNotBlocked({ providerBlocks: gameData?.providerBlocks }, newAiType);
        const { apiKeys: currentApiKeys } = await getUserTierAndApiKeys(session.user.email);
        assertAllowedAsGameMaster(newAiType);
        validateModelUsageForTier(gameTier, newAiType, bots.map((bot: Bot) => bot.aiType), [gameData?.gameMasterAiType, ...bots.map((bot: Bot) => bot.aiType)].filter(Boolean));
        assertStarterModels(gameData, [newAiType]);

        // Update the Game Master AI type in Firestore
        await gameRef.update({ gameMasterAiType: newAiType });

        // Return the updated game
        const updatedGameData = { 
            ...gameData, 
            gameMasterAiType: newAiType
        };
        return changedGameForSession(gameFromFirestore(gameId, updatedGameData));
    } catch (error: any) {
        logger.error("Error updating Game Master model: ", { error: error.message, gameId, newAiType });
        throw new Error(`Failed to update Game Master model: ${error.message}`);
    }
}

/**
 * Get messages for a specific bot (messages sent to all players or directly to this bot)
 * Includes day summaries from previous days and filters at the database level for better performance
 */
export async function getBotMessages(gameId: string, botName: string, day: number): Promise<GameMessage[]> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Get the game to check if this bot is a werewolf and get summaries
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }
    
    // Check if this bot has a special role
    const bot = game.bots.find(b => b.name === botName);
    const isWerewolf = bot?.role === GAME_ROLES.WEREWOLF ||
                      (botName === game.humanPlayerName && game.humanPlayerRole === GAME_ROLES.WEREWOLF);
    const isDetective = bot?.role === GAME_ROLES.DETECTIVE ||
                       (botName === game.humanPlayerName && game.humanPlayerRole === GAME_ROLES.DETECTIVE);
    const isDoctor = bot?.role === GAME_ROLES.DOCTOR ||
                    (botName === game.humanPlayerName && game.humanPlayerRole === GAME_ROLES.DOCTOR);
    const isManiac = bot?.role === GAME_ROLES.MANIAC ||
                    (botName === game.humanPlayerName && game.humanPlayerRole === GAME_ROLES.MANIAC);

    const allMessages: GameMessage[] = [];

    // Add day summaries from previous days as system messages
    if (bot && bot.daySummaries && bot.daySummaries.length > 0) {
        // Add summaries for all days before the current day
        for (let i = 0; i < Math.min(bot.daySummaries.length, day - 1); i++) {
            if (bot.daySummaries[i] && bot.daySummaries[i].trim()) {
                const summaryMessage: GameMessage = {
                    id: `summary-day-${i + 1}-${botName}`, // Unique ID for summary
                    recipientName: botName,
                    authorName: GAME_MASTER,
                    msg: {
                        story: `Day ${i + 1} Summary: ${bot.daySummaries[i]}`
                    },
                    messageType: MessageType.GAME_STORY,
                    day: day, // Associate with current day for proper ordering
                    timestamp: 0 // Use timestamp 0 to ensure summaries appear first
                };
                allMessages.push(summaryMessage);
            }
        }
    }

    // Base queries that all bots get:
    // 1. Messages where recipientName is RECIPIENT_ALL
    // 2. Messages where recipientName is the specific bot name
    const queries = [
        db.collection('games')
            .doc(gameId)
            .collection('messages')
            .where('day', '==', day)
            .where('recipientName', '==', RECIPIENT_ALL)
            .orderBy('timestamp', 'asc'),
            
        db.collection('games')
            .doc(gameId)
            .collection('messages')
            .where('day', '==', day)
            .where('recipientName', '==', botName)
            .orderBy('timestamp', 'asc')
    ];
    
    // Add werewolf-only messages if this bot is a werewolf
    if (isWerewolf) {
        queries.push(
            db.collection('games')
                .doc(gameId)
                .collection('messages')
                .where('day', '==', day)
                .where('recipientName', '==', RECIPIENT_WEREWOLVES)
                .orderBy('timestamp', 'asc')
        );
    }

    // Add detective-only messages if this bot is a detective
    if (isDetective) {
        queries.push(
            db.collection('games')
                .doc(gameId)
                .collection('messages')
                .where('day', '==', day)
                .where('recipientName', '==', RECIPIENT_DETECTIVE)
                .orderBy('timestamp', 'asc')
        );
    }

    // Add doctor-only messages if this bot is a doctor
    if (isDoctor) {
        queries.push(
            db.collection('games')
                .doc(gameId)
                .collection('messages')
                .where('day', '==', day)
                .where('recipientName', '==', RECIPIENT_DOCTOR)
                .orderBy('timestamp', 'asc')
        );
    }

    // Add maniac-only messages if this bot is a maniac
    if (isManiac) {
        queries.push(
            db.collection('games')
                .doc(gameId)
                .collection('messages')
                .where('day', '==', day)
                .where('recipientName', '==', RECIPIENT_MANIAC)
                .orderBy('timestamp', 'asc')
        );
    }

    // Execute all queries
    const snapshots = await Promise.all(queries.map((query: any) => query.get()));
    
    // Combine all current day messages
    snapshots.forEach((snapshot: any) => {
        snapshot.docs.forEach((doc: any) => {
            allMessages.push({
                id: doc.id,
                recipientName: doc.data().recipientName,
                authorName: doc.data().authorName,
                msg: doc.data().msg,
                messageType: doc.data().messageType,
                day: doc.data().day,
                timestamp: doc.data().timestamp,
                // The turn tail sent with a GM command to this bot, replayed in its history
                ...(doc.data().turnTail ? { turnTail: doc.data().turnTail } : {})
            });
        });
    });
    
    // Remove duplicates and sort by timestamp (summaries with timestamp 0 will appear first)
    const uniqueMessages = allMessages.filter((message, index, array) => 
        array.findIndex(m => m.id === message.id) === index
    );
    
    return uniqueMessages.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
}

/**
 * Set error state for a game (persisted to database)
 */
export async function setGameErrorState(gameId: string, errorState: SystemErrorMessage): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    
    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();
        
        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }
        
        const gameData = gameSnap.data();
        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free') });
        
        // Update the error state in Firestore
        await gameRef.update({ errorState: errorState });
        
        // Return the updated game
        return changedGameForSession(gameFromFirestore(gameId, { ...gameData, errorState: errorState }));
    } catch (error: any) {
        logger.error("Error setting game error state: ", { error: error.message, gameId, errorState });
        throw new Error(`Failed to set game error state: ${error.message}`);
    }
}

/**
 * Clear error state for a game (persisted to database)
 */
export async function clearGameErrorState(gameId: string): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    
    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();
        
        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }
        
        const gameData = gameSnap.data();
        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });
        
        // Plain Retry: carry the explanation recorded at the throw site into the rebuilt prompt, so
        // the model is not replayed byte-identical context it already got wrong. Failures with
        // nothing useful to say (timeouts, 5xx) carry no explanation and retry exactly as before.
        const errorState = gameData?.errorState as SystemErrorMessage | undefined;
        const hintText = errorState?.explanation ?? null;
        const hintTarget = hintText
            ? resolveRetryTarget(gameFromFirestore(gameId, gameData))
            : null;
        const retryHint = hintText && hintTarget ? { botName: hintTarget, hint: hintText } : null;
        if (retryHint) {
            logger.info('RETRY_HINT set for user-triggered retry', { gameId, botName: retryHint.botName });
        }

        await gameRef.update({ errorState: null, retryHint });

        // Return the updated game
        return changedGameForSession(gameFromFirestore(gameId, { ...gameData, errorState: null, retryHint }));
    } catch (error: any) {
        logger.error("Error clearing game error state: ", { error: error.message, gameId });
        throw new Error(`Failed to clear game error state: ${error.message}`);
    }
}

/**
 * Figures out whose failed AI call a retry should target: the exact agent name from the
 * error context when the agent reported it, otherwise the head of the queue that was
 * being processed when the failure happened (paramQueue holds player names during
 * WELCOME/NIGHT, processQueue elsewhere), otherwise the Game Master for GM-side
 * failures (night summary / narration) that carry gmAiType in their context.
 */
function resolveRetryTarget(game: Game): string | null {
    const ctx = (game.errorState?.context ?? {}) as Record<string, any>;
    const isValidTarget = (name: unknown): name is string =>
        typeof name === 'string' && (name === GAME_MASTER || game.bots.some(b => b.name === name));

    const queueHead = game.gameState === GAME_STATES.WELCOME || game.gameState === GAME_STATES.NIGHT
        ? game.gameStateParamQueue?.[0]
        : game.gameStateProcessQueue?.[0];

    const candidates: unknown[] = [
        ctx.agentName,
        ctx.botName,
        queueHead,
        ctx.gmAiType ? GAME_MASTER : undefined,
        // Night-results narration runs with an empty process queue — the only actor
        // that can fail there is the Game Master.
        game.gameState === GAME_STATES.NIGHT && game.gameStateProcessQueue.length === 0 ? GAME_MASTER : undefined
    ];
    for (const candidate of candidates) {
        if (isValidTarget(candidate)) {
            return candidate;
        }
    }
    return null;
}

/**
 * "Retry with different model" from the error banner: switches the failed player's model
 * for the rest of the game (the player kept hitting the same wall when this was a one-shot
 * override — 12 retries in one game on 2026-10-14) and clears the error state in the same
 * write, so the auto-processing effects re-run the failed action with the chosen model.
 * A hidden role's night action keeps the one-shot form; see `isHiddenRoleRetry`.
 */
export async function retryWithModelOverride(gameId: string, model: string, enableThinking?: boolean): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const gameRef = db.collection('games').doc(gameId);
    const gameSnap = await gameRef.get();
    if (!gameSnap.exists) {
        throw new Error('Game not found');
    }

    const gameData = gameSnap.data();
    const {gameTier} = await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });
    const game = gameFromFirestore(gameId, gameData);

    // Stale call (double click / second tab already handled it): nothing to retry.
    if (!game.errorState) {
        return gameForSession(game);
    }

    const target = resolveRetryTarget(game);
    if (!target) {
        throw new Error('Could not determine whose action to retry');
    }

    // A provider this game has blocked cannot be picked for the retry either.
    assertProviderNotBlocked(game, model);

    // Enforce the same tier/usage rules as a permanent model change, with the
    // override substituted for the target's model.
    const gmModel = target === GAME_MASTER ? model : game.gameMasterAiType;
    if (target === GAME_MASTER) assertAllowedAsGameMaster(model);
    const botModels = game.bots.map(b => (b.name === target ? model : b.aiType));
    const { apiKeys } = await getUserTierAndApiKeys(session.user.email);
    validateModelUsageForTier(gameTier, gmModel, botModels, [game.gameMasterAiType, ...game.bots.map(b => b.aiType)]);
    assertStarterModels(game, [model]);

    // No hint on this path by design: a different model has not made the mistake being described,
    // and any hint left over from an earlier plain Retry is cleared here rather than inherited.
    const { permanent, ...patch } = retryModelPatch(game, target, model, enableThinking);
    await gameRef.update(patch);
    logger.info(permanent ? 'Model switched for retry' : 'One-shot model override set for retry (hidden role)',
        { gameId, model, target: permanent ? target : undefined, gameState: game.gameState });

    return changedGameForSession(gameFromFirestore(gameId, { ...gameData, ...patch }));
}

/**
 * Consumes a pending one-shot model override: deletes it from Firestore BEFORE the AI
 * call runs (so it applies to exactly one request — if that request fails again, the
 * next attempt is back on the player's own model) while keeping it on the in-memory
 * game object so the current request can still honor it via getEffectiveModel.
 */
export async function consumeModelOverride(gameId: string, game: Game): Promise<Game> {
    if (!game.modelOverride) {
        return game;
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    await db.collection('games').doc(gameId).update({ modelOverride: null });
    return game;
}

/**
 * Returns the retry hint for `botName` and deletes it from Firestore, mirroring
 * `consumeModelOverride`: cleared BEFORE the AI call so it applies to exactly one request, but
 * still returned to the caller so the current prompt can use it. If that request fails again the
 * next Retry writes a fresh hint from the new error.
 *
 * Returns null when there is no hint, or when the stored hint belongs to a different actor — a
 * hint about one bot's bad target must never leak into another bot's prompt.
 */
export async function consumeRetryHint(gameId: string, game: Game, botName: string): Promise<string | null> {
    const stored = game.retryHint;
    if (!stored) {
        return null;
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    await db.collection('games').doc(gameId).update({ retryHint: null });
    if (stored.botName !== botName) {
        return null;
    }
    logger.info('RETRY_HINT consumed', { gameId, botName });
    return stored.hint;
}

/**
 * Move game to AFTER_GAME_DISCUSSION state
 * This is called when the Game Over button is clicked
 */
export async function afterGameDiscussion(gameId: string): Promise<GameActionResponse> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameSnap = await gameRef.get();

        if (!gameSnap.exists) {
            throw new Error('Game not found');
        }

        const gameData = gameSnap.data();
        const game = gameFromFirestore(gameId, gameData);

        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });

        // Create Game Master message explaining the after-game discussion phase
        const allPlayerRoles = [
            { name: game.humanPlayerName, role: game.humanPlayerRole, wasEliminated: false },
            ...game.bots.map(b => ({ name: b.name, role: b.role, wasEliminated: !b.isAlive }))
        ];

        const roleReveal = allPlayerRoles
            .map(p => {
                const eliminatedNote = p.wasEliminated ? ` ${gameText(game, 'was_eliminated')}` : '';
                const roleEmoji = p.role === 'werewolf' ? '🐺' : p.role === 'doctor' ? '🏥' : p.role === 'detective' ? '🔍' : p.role === 'maniac' ? '🔪' : '👤';
                return `• ${p.name}: ${roleEmoji} **${roleName(game, p.role)}**${eliminatedNote}`;
            })
            .join('\n');

        const gmMessage = `${gameText(game, 'post_game_title')}\n\n` +
            `${gameText(game, 'post_game_intro')}\n\n` +
            `${gameText(game, 'post_game_roles')}\n${roleReveal}\n\n` +
            gameText(game, 'post_game_outro');

        const nextDay = game.currentDay + 1;

        const gameMessage: GameMessage = {
            id: null,
            recipientName: RECIPIENT_ALL,
            authorName: GAME_MASTER,
            msg: { story: gmMessage },
            messageType: MessageType.GAME_STORY,
            day: nextDay,
            timestamp: Date.now()
        };

        // Save the Game Master message
        const savedMessage = await addMessageToChatAndSaveToDb(gameMessage, gameId);

        // Reset all bots to alive status for after-game discussion
        const revivedBots = game.bots.map(bot => ({
            ...bot,
            isAlive: true
        }));

        // Update the game state to AFTER_GAME_DISCUSSION with empty queues and revived bots
        // (bots will be added to queue when keepBotsGoing is called)
        await gameRef.update({
            gameState: GAME_STATES.AFTER_GAME_DISCUSSION,
            gameStateProcessQueue: [],
            gameStateParamQueue: [],
            bots: revivedBots,
            currentDay: nextDay,
            dayActivityCounter: {} // Reset activity counter for the post-game discussion
        });

        logger.info(`Game moved to after-game discussion: ${gameId}`);

        // Return the updated game with messages
        const updatedGame = await getGame(gameId) as Game;
        return responseForSession({ game: updatedGame, messages: [savedMessage] });
    } catch (error: any) {
        logger.error("Error moving to after game discussion: ", { error: error.message, gameId });
        throw new Error(`Failed to move to after game discussion: ${error.message}`);
    }
}




/**
 * Exported so bot-actions can access user details
 */
export async function getUserFromFirestore(email: string): Promise<User | null> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const userRef = db.collection('users').doc(email);
    const userSnap = await userRef.get();

    if (userSnap.exists) {
        const userData = userSnap.data();
        return {
            name: userData?.name,
            email: userData?.email,
            tier: userData?.tier === 'paid' ? 'paid' : 'free',
            spendings: normalizeSpendings(userData?.spendings)
        };
    } else {
        return null;
    }
}

/* -----------------------------------------
    Private / helper functions
----------------------------------------- */

/**
 * Extracts timestamp from game ID for backward compatibility
 * Game IDs are in format: "theme-timestamp"
 */
function extractTimestampFromGameId(gameId: string): number {
    try {
        const lastHyphenIndex = gameId.lastIndexOf('-');
        if (lastHyphenIndex === -1) {
            return Date.now(); // Fallback to current time
        }
        
        const timestampStr = gameId.substring(lastHyphenIndex + 1);
        const timestamp = parseInt(timestampStr, 10);
        
        // Validate that it's a reasonable timestamp (after year 2000)
        if (isNaN(timestamp) || timestamp < 946684800000) {
            return Date.now(); // Fallback to current time
        }
        
        return timestamp;
    } catch {
        return Date.now(); // Fallback to current time
    }
}

function gameFromFirestore(id: string, data: any): Game {
    return {
        id,
        description: data.description,
        theme: data.theme,
        werewolfCount: data.werewolfCount,
        specialRoles: data.specialRoles,
        // Games from before the setting keep today's long style — that's what they were created with.
        longReplies: data.longReplies ?? true,
        // Pre-setting games were played as strategists wearing personas — keep them that way.
        gameMode: data.gameMode ?? GAME_MODES.TACTICAL,
        language: data.language ?? DEFAULT_GAME_LANGUAGE,
        ...(data.gameText ? {gameText: data.gameText} : {}),
        gameMasterAiType: data.gameMasterAiType,
        voiceProvider: data.voiceProvider || LEGACY_VOICE_PROVIDER, // games from before the field were cast from OpenAI ids
        gameMasterVoice: data.gameMasterVoice || getRandomVoiceForGender('male'), // Fallback for existing games
        gameMasterVoiceStyle: data.gameMasterVoiceStyle,
        gameMasterVoiceInstructions: data.gameMasterVoiceInstructions, // Legacy field
        story: data.story,
        bots: data.bots,
        humanPlayerName: data.humanPlayerName,
        humanPlayerRole: data.humanPlayerRole,
        humanPlayerIsAlive: data.humanPlayerIsAlive ?? true, // Legacy games without the field default to alive
        currentDay: data.currentDay,
        gameState: data.gameState,
        gameStateParamQueue: data.gameStateParamQueue,
        gameStateProcessQueue: data.gameStateProcessQueue,
        errorState: data.errorState || null,
        modelOverride: data.modelOverride || null,
        retryHint: data.retryHint || null,
        providerBlocks: data.providerBlocks || {},
        ...(data.providerSecondChances ? { providerSecondChances: data.providerSecondChances } : {}),
        nightResults: data.nightResults || {},
        previousNightResults: data.previousNightResults || {},
        messageCounter: data.messageCounter || 0, // Default to 0 for existing games
        dayActivityCounter: data.dayActivityCounter || {}, // Default to empty object for existing games
        ownerEmail: data.ownerEmail || '', // Empty string for legacy games without owner
        createdAt: data.createdAt || extractTimestampFromGameId(id), // Use stored timestamp or extract from ID for existing games
        totalGameCost: data.totalGameCost || 0,
        totalImagesCost: data.totalImagesCost || 0,
        gameMasterTokenUsage: data.gameMasterTokenUsage || data.tokenUsage?.gameMasterUsage || null,
        // Stray legacy values (e.g. the retired 'api' tier) read as free so the game stays openable.
        createdWithTier: data.createdWithTier === 'paid' ? 'paid' : 'free',
        ...(data.seats ? {seats: data.seats} : {}),
        ...(data.hostEmail ? {hostEmail: data.hostEmail} : {}),
        ...(data.seatInvites ? {seatInvites: data.seatInvites} : {}),
        ...(data.starterTemplateId ? {starterTemplateId: data.starterTemplateId} : {}),
        ...(data.starterClips ? {starterClips: data.starterClips} : {}),
        ...(data.helperMode ? {helperMode: true} : {}),
        votingHistory: data.votingHistory || [],
        nightNarratives: data.nightNarratives || [],
        storyChapters: data.storyChapters || [],
        pendingDayOpening: data.pendingDayOpening || null,
        dayDiscussionSummaries: data.dayDiscussionSummaries || [],
        chatResetCounts: data.chatResetCounts || {},
        avatarsStatus: data.avatarsStatus, // absent on games from before themed avatars
        avatarsVersion: data.avatarsVersion,
        avatarVariants: data.avatarVariants || {}, // portrait candidates per key; empty before variants existed
        avatarVersions: data.avatarVersions || {},
        avatarRegenCount: data.avatarRegenCount || 0,
        avatarsRegeneratingAt: data.avatarsRegeneratingAt ?? null,
        oneTimeAbilitiesUsed: data.oneTimeAbilitiesUsed || {},
        resolvedNightState: data.resolvedNightState || null
    };
}


/**
 * Records that `model`'s provider refused this game's story. Called by the action wrapper
 * alongside the error state write; no session check because it runs inside a server action
 * that already passed one. Idempotent per provider: the first refusal wins, later ones (a
 * second bot on the same provider hitting the wall before the player reassigned) keep the
 * original day and reason.
 */
export async function recordProviderBlock(gameId: string, model: string, reason: string, botName?: string, day?: number): Promise<string | undefined> {
    const providerKey = providerKeyOf(model);
    if (!providerKey || !db) {
        return undefined;
    }
    const gameRef = db.collection('games').doc(gameId);
    const snap = await gameRef.get();
    if (!snap.exists) {
        return undefined;
    }
    const existing = snap.data()?.providerBlocks?.[providerKey];
    if (existing) {
        return providerKey;
    }
    // A hidden message already gave this provider a second attempt (app/utils/content-hide.ts):
    // this refusal is the last word, hiding more does not lift it.
    const final = isFinalBlock({ providerSecondChances: snap.data()?.providerSecondChances }, providerKey);
    const block: ProviderBlock = {
        provider: providerDisplayName(providerKey),
        reason,
        model,
        ...(botName ? { botName } : {}),
        day: day ?? snap.data()?.currentDay ?? 0,
        at: Date.now(),
        ...(final ? { final: true as const } : {}),
    };
    await gameRef.update({ [`providerBlocks.${providerKey}`]: block });
    logger.warn(`PROVIDER_BLOCKED ${providerKey} for the rest of the game`, { gameId, providerKey, model, reason, botName });
    return providerKey;
}

/**
 * "Reassign everyone on the blocked provider": moves every bot (alive or not — a dead bot's
 * model is still shown in the players list) and the Game Master that run on `providerKey`
 * to `newModel` in one write. Used from the refusal banner so the player does not have to
 * discover the same wall once per bot.
 */
export async function reassignProviderModels(gameId: string, providerKey: string, newModel: string): Promise<Game> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const gameRef = db.collection('games').doc(gameId);
    const gameSnap = await gameRef.get();
    if (!gameSnap.exists) {
        throw new Error('Game not found');
    }
    const gameData = gameSnap.data();
    const {gameTier} = await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: (gameData?.createdWithTier ?? 'free'), hostOnly: true });
    assertProviderNotBlocked({ providerBlocks: gameData?.providerBlocks }, newModel);

    const bots = (gameData?.bots || []) as Bot[];
    const updatedBots = bots.map(bot => providerKeyOf(bot.aiType) === providerKey ? { ...bot, aiType: newModel } : bot);
    const gameMasterAiType = providerKeyOf(gameData?.gameMasterAiType) === providerKey ? newModel : gameData?.gameMasterAiType;
    // Only when the GM itself moves: an existing slow GM on another provider is left alone.
    if (gameMasterAiType !== gameData?.gameMasterAiType) assertAllowedAsGameMaster(gameMasterAiType);
    validateModelUsageForTier(gameTier, gameMasterAiType, updatedBots.map(bot => bot.aiType), [gameData?.gameMasterAiType, ...bots.map(bot => bot.aiType)].filter(Boolean));
    assertStarterModels(gameData, [newModel]);

    await gameRef.update({ bots: updatedBots, gameMasterAiType });
    logger.info(`Reassigned ${providerKey} players to ${newModel}`, { gameId, providerKey, newModel, count: updatedBots.filter((b, i) => b !== bots[i]).length });
    return changedGameForSession(gameFromFirestore(gameId, { ...gameData, bots: updatedBots, gameMasterAiType }));
}
