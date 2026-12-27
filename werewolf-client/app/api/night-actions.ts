'use server';

import {assertNoStarterRewind} from "@/app/utils/starter-limits";
import {GUEST_WALL_MESSAGE, isGuestEmail} from "@/app/utils/guest";
import { db } from "@/firebase/server";
import { askBotText, replaysOwnTurnsAsJson } from "@/app/ai/bot-turn";
import {
    Game,
    GAME_STATES,
    BotResponseError,
    ROLE_CONFIGS,
    GAME_ROLES,
    GAME_MASTER,
    GameMessage,
    GameActionResponse,
    MessageType,
    NightNarrativeResult,
    DayDiscussionSummary,
    MESSAGE_ROLE,
    RECIPIENT_ALL,
    RECIPIENT_WEREWOLVES,
    RECIPIENT_DOCTOR,
    RECIPIENT_DETECTIVE,
    DetectiveInvestigation,
    DoctorProtection,
    ManiacAbduction,
    WerewolfAttack,
    USER_TIERS
} from "@/app/api/game-models";
import { auth } from "@/auth";
import { getGame, addMessageToChatAndSaveToDb, consumeModelOverride } from "./game-actions";
import { RoleProcessorFactory } from "./roles";
import { withGameErrorHandling } from "@/app/utils/server-action-wrapper";
import { staleActionNoOp } from "@/app/api/action-guards";
import { oneStepAtATime } from "@/app/api/turn-lock";
import { AgentFactory } from "@/app/ai/agent-factory";
import { getUserFromFirestore, getBotMessages, getGameMessages } from "@/app/api/game-actions";
import { getApiKeysForUser } from "@/app/utils/tier-utils";
import { selectRandomDayOpeningBots } from "@/app/api/bot-selection";
import { GM_NIGHT_RESULTS_SYSTEM_PROMPT, GM_DAY_SUMMARY_SYSTEM_PROMPT, GM_DAY_SUMMARY_COMMAND, GM_NIGHT_BEGINS_SYSTEM_PROMPT } from "@/app/ai/prompts/gm-prompts";
import { GM_COMMAND_GENERATE_NIGHT_RESULTS } from "@/app/ai/prompts/gm-commands";
import { buildNightRoleBriefing } from "@/app/api/night-briefing";
import { NightResultsStoryZodSchema } from "@/app/ai/prompts/zod-schemas";
import { buildStoryContext, lynchSummaryForDay, sanitizeNarrativeHint } from "@/app/utils/story-utils";
import { BOT_DAY_SUMMARY_PROMPT } from "@/app/ai/prompts/bot-prompts";
import { buildBotSystemPrompt, buildBotTurnTail, getEffectiveModel } from "@/app/utils/bot-utils";
import { format } from "@/app/ai/prompts/utils";
import { languageInstruction } from "@/app/ai/game-language";
import { gameText } from "@/app/ai/game-text";
import { convertToAIMessages, convertMessageContent, formatMessagesForNightSummary } from "@/app/utils/message-utils";
import { after } from "next/server";
import { midGameImagesEnabled, runNightIllustration } from "@/app/utils/illustration-generation";
import { checkGameEndConditions } from "@/app/utils/game-utils";
import { getProviderSignatureFields, SUMMARY_REQUEST_TIMEOUT_MS } from "@/app/ai/ai-models";
import { GameEndChecker } from "@/app/utils/game-end-checker";
import { recordBotTokenUsage, recordGameMasterTokenUsage } from "@/app/api/cost-tracking";
import { ensureUserCanAccessGame } from "@/app/api/tier-guards";
import { actingSeat } from "@/app/api/game-seats";
import { aiBots, alivePlayerNames, asBotForOneTurn, isHumanName, isSharedGame, playerRole, SHARED_GAME_REWIND_MESSAGE } from "@/app/utils/cast";
import { logger } from "@/app/utils/logger";
import { clampUserText, INPUT_LIMITS } from "@/app/utils/input-limits";
import { screenHumanInput } from "@/app/api/jev-screen";

/**
 * Helper function to handle night end logic with results processing
 * @param gameId - The game ID
 * @param game - The current game state
 */
async function endNightWithResults(gameId: string, game: Game): Promise<GameActionResponse> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Run all role resolvers in order to build the definitive NightState
    const nightState = RoleProcessorFactory.resolveNightState(gameId, game);

    // 3. Use Game Master AI to generate the night results story
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });
    const apiKeys = await getApiKeysForUser(session.user.email);

    // Determine which night-acting roles were still alive during this night and may
    // therefore be featured in the narrative. Deaths from THIS night are applied later
    // (in startNewDay), so a role-holder who dies tonight is still alive here and their
    // action is correctly narrated; a role-holder killed on an earlier night is already
    // isAlive=false and must be excluded. The maniac is intentionally omitted — its
    // activity is always secret and never narrated.
    const aliveRoles = new Set<string>(game.bots.filter(bot => bot.isAlive).map(bot => bot.role));
    if (game.humanPlayerIsAlive ?? true) {
        aliveRoles.add(game.humanPlayerRole);
    }
    const activeNightRoles = [
        { role: GAME_ROLES.WEREWOLF, label: 'werewolves' },
        { role: GAME_ROLES.DOCTOR, label: 'doctor' },
        { role: GAME_ROLES.DETECTIVE, label: 'detective' }
    ]
        .filter(({ role }) => aliveRoles.has(role))
        .map(({ label }) => label)
        .join(", ") || 'NONE';

    // Create GM system prompt with game context
    const gmSystemPrompt = format(GM_NIGHT_RESULTS_SYSTEM_PROMPT, {
        players_names: alivePlayerNames(game).join(", "),
        dead_players_names_with_roles: game.bots
            .filter(bot => !bot.isAlive)
            .map(bot => `${bot.name} (${bot.role})`)
            .join(", "),
        active_night_roles: activeNightRoles,
        humanPlayerName: game.humanPlayerName,
        currentDay: game.currentDay,
        theme: game.theme || 'Werewolf Village',
        story_so_far: buildStoryContext(game),
        lynch_summary: lynchSummaryForDay(game, game.currentDay)
    }) + languageInstruction(game.language, 'gm');

    // Build simplified GM prompt params from NightState
    const deathsSummary = nightState.deaths.length > 0
        ? nightState.deaths.map(d => `${d.player} (${d.role}) — ${d.cause.replace(/_/g, ' ')}`).join('; ')
        : 'NONE';

    // A living detective must always get a beat in the story. An abducted detective never
    // acts (the processor skips the turn and only records the block), so there is no
    // detectiveResult — that case is BLOCKED, not INACTIVE. INACTIVE is reserved for
    // "no living detective", which the system prompt already keeps out of the narrative.
    const detectiveBlocked = nightState.actionsPrevented.some(ap => ap.role === GAME_ROLES.DETECTIVE);
    const detectiveResultSummary = nightState.detectiveResult
        ? (nightState.detectiveResult.success
            ? (nightState.detectiveResult.isEvil ? 'FOUND_EVIL' : 'FOUND_INNOCENT')
            : 'BLOCKED')
        : (detectiveBlocked ? 'BLOCKED' : 'INACTIVE');

    // Roles only, never player names: the GM is told to keep blocked actions out of
    // the story, and a name here is one model slip away from the public narrative.
    const actionsPreventedSummary = nightState.actionsPrevented && nightState.actionsPrevented.length > 0
        ? nightState.actionsPrevented.map(ap => `${ap.role} blocked by ${ap.reason}`).join('; ')
        : 'NONE';

    const werewolfKillPrevented = nightState.actionsPrevented.some(ap => ap.role === GAME_ROLES.WEREWOLF && ap.reason === 'doctor_save');

    const quietNight = nightState.deaths.length === 0 && !werewolfKillPrevented;

    // Collect narrative hints from night actions (human and bots alike). Hints are
    // anonymous mood/imagery by contract, but sanitizeNarrativeHint strips any player
    // name a model slipped in — a named target woven into the narrative would expose
    // the doctor's/detective's/maniac's secret action.
    const narrativeHints: string[] = [];
    const nightResults = game.nightResults || {};
    for (const [role, result] of Object.entries(nightResults)) {
        if (result.narrativeHint) {
            narrativeHints.push(`${role}: "${sanitizeNarrativeHint(result.narrativeHint, game)}"`);
        }
    }
    const narrativeHintsSummary = narrativeHints.length > 0
        ? narrativeHints.join('; ')
        : 'NONE';

    // Create GM command with simplified night events
    // We append actionsPreventedSummary to the command context
    const nightResultsCommand = format(GM_COMMAND_GENERATE_NIGHT_RESULTS, {
        deathsSummary,
        werewolfKillPrevented: werewolfKillPrevented ? 'TRUE' : 'FALSE',
        quietNight: quietNight ? 'TRUE' : 'FALSE',
        detectiveResultSummary
    }) + `\n\n**Blocked Actions:** ${actionsPreventedSummary}`
       + `\n\n**Narrative Hints:** ${narrativeHintsSummary}`;

    // Create Game Master agent with system prompt
    const gmModel = getEffectiveModel(game, GAME_MASTER, game.gameMasterAiType);
    const gmAgent = AgentFactory.createAgent(GAME_MASTER, gmSystemPrompt, gmModel.aiType, apiKeys, gmModel.enableThinking);
    gmAgent.gameId = gameId;
    gmAgent.userId = session.user.email;

    // For night summary, we only need the night results data (voting + night actions)
    // No need for full day conversation history
    const history = formatMessagesForNightSummary(nightResultsCommand);
    const [nightResultsResponse, thinking, tokenUsage, thinkingSignature] = await gmAgent.askWithZodSchema(NightResultsStoryZodSchema, history);
    if (!nightResultsResponse || !nightResultsResponse.story) {
        throw new BotResponseError(
            'Game Master failed to generate night results story',
            'GM did not respond to night results generation request',
            { gmAiType: game.gameMasterAiType, action: 'night_results' },
            true
        );
    }
    const nightResultsMessage = nightResultsResponse.story;

    // Update game master's token usage
    if (tokenUsage) {
        await recordGameMasterTokenUsage(gameId, tokenUsage, session.user.email);
    }

    // Log thinking for debugging
    if (thinking) {
        logger.debug(`🎭 Game Master thinking captured (${thinking.length} chars)`, { gameId, thinkingLength: thinking.length });
    }

    // Check for game end conditions after night actions
    // Simulate the game state after applying all deaths from nightState
    let tempBots = [...game.bots];
    for (const death of nightState.deaths) {
        tempBots = tempBots.map(bot => {
            if (bot.name === death.player) {
                return { ...bot, isAlive: false, eliminationDay: game.currentDay };
            }
            return bot;
        });
    }
    // The human is not in game.bots — fold their death into the simulated state so
    // a night kill of the human is detected as game-over.
    const humanDiedTonight = nightState.deaths.some(d => d.player === game.humanPlayerName);
    const tempGame = {
        ...game,
        bots: tempBots,
        humanPlayerIsAlive: humanDiedTonight ? false : (game.humanPlayerIsAlive ?? true)
    };

    const gameEndChecker = new GameEndChecker();
    const endGameCheck = gameEndChecker.check(tempGame);

    // The detective's result is public by rule, but the GM only hints at it in
    // prose ("shadows clung deep"), and the wording drifts. One fixed line makes
    // it explicit for bots and humans alike. Nothing is added when there is no
    // detective — the prose already stays silent in that case.
    const detectiveLine = detectiveResultSummary === 'FOUND_EVIL'
        ? `\n\n${gameText(game, 'detective_evil')}`
        : detectiveResultSummary === 'FOUND_INNOCENT'
            ? `\n\n${gameText(game, 'detective_innocent')}`
            : detectiveResultSummary === 'BLOCKED'
                ? `\n\n${gameText(game, 'detective_blocked')}`
                : '';

    // Append end game message to night results if game is ending
    let finalNightResultsMessage = nightResultsMessage + detectiveLine;
    if (endGameCheck.isEnded) {
        const endGameMessage = gameEndChecker.getEndGameMessage(tempGame);
        finalNightResultsMessage = nightResultsMessage + detectiveLine + endGameMessage;
        logger.info(`🎮 GAME END DETECTED: ${endGameCheck.reason}`, { gameId, reason: endGameCheck.reason });
    }

    // Create Game Master message with the AI-generated night results (and end game announcement if applicable)
    const gameMessage: GameMessage = {
        id: null,
        recipientName: RECIPIENT_ALL,
        authorName: GAME_MASTER,
        msg: {
            story: finalNightResultsMessage,
            thinking: thinking || "",
            // Who died this night, for the memorial avatar row in the chat.
            // Names only — roles stay in the narrative to avoid leaking more
            // than the GM chose to reveal.
            deaths: nightState.deaths.map(d => d.player),
            ...getProviderSignatureFields(gmModel.aiType, thinkingSignature),
        },
        messageType: MessageType.NIGHT_SUMMARY,
        day: game.currentDay,
        timestamp: Date.now(),
        cost: tokenUsage?.costUSD
    };

    // Save the Game Master message
    const savedNightSummaryMsg = await addMessageToChatAndSaveToDb(gameMessage, gameId);

    // Eventful nights (a death, or a kill foiled by the doctor) get ONE
    // illustration posted to the chat as its own GM_ILLUSTRATION message —
    // generated after the response is sent so night pacing never waits on the
    // image model. Quiet nights aren't worth the $0.07. It posts into the NEXT
    // day so the image opens the morning discussion (unless the game just
    // ended — then there is no next day and it stays under the final summary).
    if ((nightState.deaths.length > 0 || werewolfKillPrevented) && midGameImagesEnabled(game)) {
        const illustrationUserEmail = session.user.email;
        const illustrationPostDay = endGameCheck.isEnded ? game.currentDay : game.currentDay + 1;
        try {
            after(() => runNightIllustration(gameId, illustrationUserEmail, game.currentDay, finalNightResultsMessage, savedNightSummaryMsg.id!, illustrationPostDay).catch(error =>
                logger.warn(`Night illustration kickoff failed for ${gameId}`, { gameId, error: error.message })
            ));
        } catch {
            // Outside a request scope (unit tests, scripts): no illustration.
        }
    }


    // Store the night story for bot context. Only the public narrative is kept:
    // the per-night factual event list that used to sit beside it named the
    // maniac's victim to every bot.
    const nightNarrativeResult: NightNarrativeResult = {
        day: game.currentDay,
        narrative: finalNightResultsMessage
    };
    const existingNightNarratives = game.nightNarratives || [];
    const updatedNightNarratives = [...existingNightNarratives, nightNarrativeResult];

    // Append this night's chapter to the GM's plot memory. Replay-safe: a replayed
    // night replaces its own day's entry instead of duplicating it.
    const updatedStoryChapters = [
        ...(game.storyChapters || []).filter(c => c.day !== game.currentDay),
        { day: game.currentDay, summary: nightResultsResponse.chapterSummary || '' }
    ].filter(c => c.summary);

    // 4. Update game state to NIGHT_RESULTS (don't eliminate players yet - that happens when starting next day)
    const gameUpdates: any = {
        gameState: GAME_STATES.NIGHT_RESULTS,
        gameStateProcessQueue: [],
        gameStateParamQueue: [],
        nightNarratives: updatedNightNarratives,
        resolvedNightState: nightState,
        storyChapters: updatedStoryChapters,
        // The next morning's opening story, written together with the night results
        // (no new events happen in between). Posted and cleared when the day begins.
        pendingDayOpening: nightResultsResponse.dayOpening || null
    };

    // Update game state
    await db.collection('games').doc(gameId).update(gameUpdates);

    logger.info('🌅 NIGHT_RESULTS: All night actions completed with results', { gameId });
    const finalGame = await getGame(gameId) as Game;
    return { game: finalGame, messages: [savedNightSummaryMsg] };
}


/**
 * Handles night phase progression — ONE step per call.
 * The client drives the loop via useEffect that re-fires on queue changes.
 *
 * Steps:
 *   VOTE_RESULTS → beginNightImpl() → returns game (state=NIGHT, queues populated)
 *   NIGHT + bot's turn → processNightQueue() once → returns game (queues updated)
 *   NIGHT + human's turn → returns game as-is (UI handles via modal)
 *   NIGHT + queues empty → endNightWithResults() → returns game (state=NIGHT_RESULTS)
 */
async function performNightActionImpl(gameId: string): Promise<GameActionResponse> {
    // Authentication check
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }

    // Firestore initialization check
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Fetch the current game
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // Consume any pending one-shot "Retry with different model" override up front: it is
    // deleted from the DB now but stays on this in-memory game object, so it applies to
    // exactly the request being retried and nothing after it.
    await consumeModelOverride(gameId, game);

    // The host's screen runs the night: starting it, asking each bot, ending it. From any
    // other seat this call changes nothing (a person acts with their own night action).
    if (!actingSeat(game, session.user.email).host) {
        return staleActionNoOp('performNightAction', 'only the host runs the night', game);
    }

    // Handle different game states
    if (game.gameState === GAME_STATES.VOTE_RESULTS) {
        // Initialize night: set up role queues, transition to NIGHT, return
        return await beginNightImpl(gameId);
    } else if (game.gameState === GAME_STATES.NIGHT) {
        // Process ONE step of the night phase
        return await processNightQueue(gameId, game);
    } else if (game.gameState === GAME_STATES.NIGHT_RESULTS) {
        // Night has already ended, return current game state
        console.log('🌅 Night actions already completed, returning current game state');
        return { game, messages: [] };
    } else {
        // Stale call: the game advanced past the night flow while this request
        // was in flight — re-sync the client, don't error.
        return staleActionNoOp('performNightAction', `game is in ${game.gameState}, not a night state`, game);
    }
}

/**
 * Begins the night phase by setting up role actions based on configuration
 * Validates the game is in VOTE_RESULTS state and tr ansitions through night preparation
 */
async function beginNightImpl(gameId: string): Promise<GameActionResponse> {
    // Authentication check
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }

    // Firestore initialization check
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Fetch the current game
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // The host's screen moves the game from phase to phase.
    if (!actingSeat(game, session.user.email).host) {
        return staleActionNoOp('beginNight', 'only the host moves the game on', game);
    }

    // Stale call (e.g. double-clicked "Start Night" — the first click already
    // moved VOTE_RESULTS → NIGHT): re-sync the client, don't error.
    if (game.gameState !== GAME_STATES.VOTE_RESULTS) {
        return staleActionNoOp('beginNight', `game is in ${game.gameState}, not VOTE_RESULTS`, game);
    }

    try {
        // Get unique roles with night actions that have alive players, sorted by action order
        const activeNightRoles = new Set<string>();

        // Check all bots for night actions
        game.bots
            .filter(bot => bot.isAlive && ROLE_CONFIGS[bot.role])
            .forEach(bot => {
                activeNightRoles.add(bot.role);
            });

        // Check human player for night actions
        if (ROLE_CONFIGS[game.humanPlayerRole] && game.humanPlayerIsAlive !== false) {
            activeNightRoles.add(game.humanPlayerRole);
        }

        // Convert to sorted array based on nightActionOrder (filter out roles without night actions)
        const sortedNightRoles = Array.from(activeNightRoles)
            .filter(role => ROLE_CONFIGS[role]?.hasNightAction)
            .sort((a, b) => (ROLE_CONFIGS[a].nightActionOrder ?? 999) - (ROLE_CONFIGS[b].nightActionOrder ?? 999));

        // Create Game Master message explaining the night phase (only roles with night actions)
        const roleDescriptions = buildNightRoleBriefing(game);

        // GM-written nightfall passage continuing the game's chronicle. Pure flavor:
        // any failure falls back to the static line and never blocks the night.
        let nightfallStory = gameText(game, 'night_fallback');
        try {
            const apiKeys = await getApiKeysForUser(session.user.email);
            const nightBeginsPrompt = format(GM_NIGHT_BEGINS_SYSTEM_PROMPT, {
                theme: game.theme || 'Werewolf Village',
                story_so_far: buildStoryContext(game),
                lynch_summary: lynchSummaryForDay(game, game.currentDay),
                currentDay: game.currentDay
            }) + languageInstruction(game.language, 'gm');
            const gmModel = getEffectiveModel(game, GAME_MASTER, game.gameMasterAiType);
            const gmAgent = AgentFactory.createAgent(GAME_MASTER, nightBeginsPrompt, gmModel.aiType, apiKeys, gmModel.enableThinking);
            gmAgent.gameId = gameId;
            gmAgent.userId = session.user.email;
            const [nightfallResponse, , tokenUsage] = await gmAgent.askText([
                { role: MESSAGE_ROLE.USER, content: `Write the nightfall passage for Day ${game.currentDay}.` }
            ]);
            if (tokenUsage) {
                await recordGameMasterTokenUsage(gameId, tokenUsage, session.user.email);
            }
            if (nightfallResponse && nightfallResponse.trim()) {
                nightfallStory = nightfallResponse.trim();
            }
        } catch (error: any) {
            logger.warn(`🌙 Nightfall story generation failed, using static fallback`, { gameId, error: error?.message });
        }

        const gmMessage = `🌙 ${nightfallStory}\n\n${gameText(game, 'night_intro')}\n${roleDescriptions}\n\n${gameText(game, 'night_outro')}`;

        const gameMessage: GameMessage = {
            id: null,
            recipientName: RECIPIENT_ALL,
            authorName: GAME_MASTER,
            msg: gmMessage,
            messageType: MessageType.NIGHT_BEGINS,
            day: game.currentDay,
            timestamp: Date.now()
        };

        // Save the Game Master message
        const savedNightBeginsMsg = await addMessageToChatAndSaveToDb(gameMessage, gameId);

        // Initialize gameStateParamQueue with players for the first role using processor's init method
        let initialParamQueue: string[] = [];
        if (sortedNightRoles.length > 0) {
            const firstRole = sortedNightRoles[0];
            const firstRoleProcessor = RoleProcessorFactory.createProcessor(firstRole, gameId, game);

            if (firstRoleProcessor) {
                const preState = RoleProcessorFactory.resolveNightState(gameId, game, firstRole);
                const initResult = await firstRoleProcessor.init(preState);
                if (initResult.success) {
                    initialParamQueue = initResult.paramQueue;
                } else {
                    throw new BotResponseError(
                        `Failed to initialize ${firstRole} processor`,
                        initResult.error || 'Unknown initialization error',
                        { role: firstRole, gameId },
                        true
                    );
                }
            }
        }

        // Update game state with night action queue
        await db.collection('games').doc(gameId).update({
            gameState: GAME_STATES.NIGHT,
            gameStateProcessQueue: sortedNightRoles,
            gameStateParamQueue: initialParamQueue
        });

        console.log(`🌙 NIGHT: Set up night actions for ${sortedNightRoles.length} roles: ${sortedNightRoles.join(', ')}`);

        // Return the updated game state
        const beginNightGame = await getGame(gameId) as Game;
        return { game: beginNightGame, messages: [savedNightBeginsMsg] };
    } catch (error) {
        console.error('Error in beginNight function:', error);

        // Re-throw BotResponseError as-is for frontend handling
        if (error instanceof BotResponseError) {
            throw error;
        }

        // Wrap other errors in BotResponseError for consistent handling
        throw new BotResponseError(
            'System error occurred during night setup',
            error instanceof Error ? error.message : 'Unknown error',
            { originalError: error instanceof Error ? error.message : String(error) },
            false // System errors are typically not recoverable
        );
    }
}

/**
 * Replays the night phase by resetting the game back to VOTE_RESULTS state
 * This clears all night actions and allows the night to be started again
 */
async function replayNightImpl(gameId: string): Promise<GameActionResponse> {
    // Authentication check
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }

    // Firestore initialization check
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Fetch the current game
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // The host's screen moves the game from phase to phase.
    if (!actingSeat(game, session.user.email).host) {
        return staleActionNoOp('replayNight', 'only the host moves the game on', game);
    }
    assertNoStarterRewind(game);
    if (isSharedGame(game)) throw new Error(SHARED_GAME_REWIND_MESSAGE);

    // A replay re-runs every night action from scratch, so it is a paid-tier feature.
    if (game.createdWithTier !== USER_TIERS.PAID) {
        throw new Error('Replaying the night is available on the paid tier only');
    }

    // Stale call (e.g. double-clicked "Replay Night" — the first click already
    // reset the night): re-sync the client, don't error.
    if (game.gameState !== GAME_STATES.NIGHT && game.gameState !== GAME_STATES.NIGHT_RESULTS) {
        return staleActionNoOp('replayNight', `game is in ${game.gameState}, not NIGHT or NIGHT_RESULTS`, game);
    }

    try {
        // Find the FIRST (earliest) NIGHT_BEGINS message for the current day
        // This ensures we delete ALL night-related messages, even from previous replay attempts
        const nightBeginsSnapshot = await db.collection('games')
            .doc(gameId)
            .collection('messages')
            .where('messageType', '==', MessageType.NIGHT_BEGINS)
            .where('day', '==', game.currentDay)
            .orderBy('timestamp', 'asc')  // Get the EARLIEST/FIRST one
            .limit(1)
            .get();

        if (nightBeginsSnapshot.empty) {
            logger.warn(`⚠️ REPLAY NIGHT: No NIGHT_BEGINS message found for day ${game.currentDay}, cannot delete messages`, { gameId, day: game.currentDay });
        } else {
            const nightBeginsDoc = nightBeginsSnapshot.docs[0];
            const nightBeginsTimestamp = nightBeginsDoc.data().timestamp;

            logger.info(`🔍 REPLAY NIGHT: Found FIRST NIGHT_BEGINS message for day ${game.currentDay} at timestamp ${nightBeginsTimestamp}`, { gameId, timestamp: nightBeginsTimestamp });

            // Use Firestore query to find all messages FROM the NIGHT_BEGINS message onward (including the night message itself)
            const messagesToDeleteSnapshot = await db.collection('games')
                .doc(gameId)
                .collection('messages')
                .where('timestamp', '>=', nightBeginsTimestamp)
                .get();

            if (messagesToDeleteSnapshot.empty) {
                logger.info(`ℹ️ REPLAY NIGHT: No messages found from night start onward`, { gameId });
            } else {
                // Delete messages individually
                const deletePromises = messagesToDeleteSnapshot.docs.map(doc => doc.ref.delete());
                await Promise.all(deletePromises);
                logger.info(`🔄 REPLAY NIGHT: Successfully deleted ${messagesToDeleteSnapshot.size} night messages from database`, { gameId, count: messagesToDeleteSnapshot.size });
            }
        }

        // Filter out night narratives for the current day to avoid duplication
        const existingNightNarratives = game.nightNarratives || [];
        const updatedNightNarratives = existingNightNarratives.filter(n => n.day !== game.currentDay);

        // Reset game state back to VOTE_RESULTS and clear night results
        await db.collection('games').doc(gameId).update({
            gameState: GAME_STATES.VOTE_RESULTS,
            gameStateProcessQueue: [],
            gameStateParamQueue: [],
            nightResults: {},
            resolvedNightState: null,
            nightNarratives: updatedNightNarratives
        });

        logger.info('🔄 REPLAY NIGHT: Game state reset to VOTE_RESULTS', { gameId });

        // Return the updated game state (no messages created during replay)
        const replayedGame = await getGame(gameId) as Game;
        return { game: replayedGame, messages: [] };
    } catch (error) {
        logger.error('Error in replayNight function:', { error, gameId });

        // Re-throw BotResponseError as-is for frontend handling
        if (error instanceof BotResponseError) {
            throw error;
        }

        // Wrap other errors in BotResponseError for consistent handling
        throw new BotResponseError(
            'System error occurred during night replay',
            error instanceof Error ? error.message : 'Unknown error',
            { originalError: error instanceof Error ? error.message : String(error) },
            false // System errors are typically not recoverable
        );
    }
}


/**
 * Advances to the next night role or clears queues when all roles are done.
 * Does NOT call endNightWithResults — the client will re-fire performNightAction
 * when it sees empty processQueue, which then calls endNightWithResults.
 */
async function advanceToNextNightRole(gameId: string, game: Game): Promise<GameActionResponse> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Outside NIGHT the process queue holds bot names (or the summaries
    // sentinel), not roles — advancing it here would clear or corrupt a queue
    // another state owns. Only a stale racer can get here in that situation.
    if (game.gameState !== GAME_STATES.NIGHT) {
        return staleActionNoOp('advanceToNextNightRole', `game is in ${game.gameState}, not NIGHT`, game);
    }

    const newProcessQueue = game.gameStateProcessQueue.slice(1);

    if (newProcessQueue.length === 0) {
        // No more roles — clear both queues so the client sees empty processQueue
        // and calls performNightAction again, which will call endNightWithResults
        await db.collection('games').doc(gameId).update({
            gameStateProcessQueue: [],
            gameStateParamQueue: []
        });
        console.log('🌙 All night roles processed, queues cleared');
        const clearedGame = await getGame(gameId) as Game;
        return { game: clearedGame, messages: [] };
    }

    // Move to next role using processor's init method
    const nextRole = newProcessQueue[0];
    const nextRoleProcessor = RoleProcessorFactory.createProcessor(nextRole, gameId, game);

    if (!nextRoleProcessor) {
        throw new BotResponseError(
            `No processor for role: ${nextRole}`,
            `Could not create processor for role ${nextRole}`,
            { role: nextRole, gameId },
            true
        );
    }

    const preState = RoleProcessorFactory.resolveNightState(gameId, game, nextRole);
    const initResult = await nextRoleProcessor.init(preState);
    if (!initResult.success) {
        throw new BotResponseError(
            `Failed to initialize ${nextRole} processor`,
            initResult.error || 'Unknown initialization error',
            { role: nextRole, gameId },
            true
        );
    }

    await db.collection('games').doc(gameId).update({
        gameStateProcessQueue: newProcessQueue,
        gameStateParamQueue: initResult.paramQueue
    });

    console.log(`🌙 MOVED TO NEXT ROLE: ${nextRole} with players [${initResult.paramQueue.join(', ')}]`);
    const advancedGame = await getGame(gameId) as Game;
    return { game: advancedGame, messages: [] };
}

/**
 * The host passes on the night turn of a person who is not acting (a closed laptop must
 * not stall the night): the character's own model plays this ONE turn, and the player
 * keeps the seat. The button names nobody and the answer is cut to the host's view like
 * any night step, so the host learns no role. The first human's character has no model:
 * that slot is passed (see processNightQueue). Host only, shared games, never the host's
 * own turn.
 */
async function skipAbsentNightImpl(gameId: string): Promise<GameActionResponse> {
    const session = await auth();
    if (!session?.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }
    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier, hostOnly: true });

    const seat = actingSeat(game, session.user.email);
    const head = game.gameStateParamQueue[0];
    if (game.gameState !== GAME_STATES.NIGHT || game.gameStateProcessQueue.length === 0 || !head) {
        return staleActionNoOp('skipAbsentNight', `nobody is at a night turn (${game.gameState})`, game);
    }
    if (!isSharedGame(game) || !isHumanName(game, head) || head === seat.character) {
        return staleActionNoOp('skipAbsentNight', 'the night is not waiting for another player', game);
    }
    logger.info('The host passed an absent player\'s night turn on', { gameId });
    return await processNightQueue(gameId, game, head);
}

/**
 * Process the next item in the night action queue.
 * Processes exactly ONE step and returns. Human players are handled by frontend UI.
 */
async function processNightQueue(gameId: string, game: Game, standIn?: string): Promise<GameActionResponse> {
    // Firestore initialization check
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    try {
        // If process queue is empty, end the night with results
        if (game.gameStateProcessQueue.length === 0) {
            return await endNightWithResults(gameId, game);
        }

        // If param queue is empty, advance to next role or end night
        if (game.gameStateParamQueue.length === 0) {
            return await advanceToNextNightRole(gameId, game);
        }

        const currentRole = game.gameStateProcessQueue[0];
        const currentPlayer = game.gameStateParamQueue[0];

        console.log(`🌙 PROCESS NIGHT QUEUE: Role=${currentRole}, Player=${currentPlayer}, ParamQueue=[${game.gameStateParamQueue.join(', ')}]`);

        // A person at the head (the first human or a cast entry somebody plays): their
        // own screen shows the night action form
        if (isHumanName(game, currentPlayer)) {
            // Pre-resolve night state up to the current role to check if
            // the human player is dead or abducted — if so, skip their turn
            const preState = RoleProcessorFactory.resolveNightState(gameId, game, currentRole);
            const isDead = preState.deaths.some(d => d.player === currentPlayer);
            const isAbducted = preState.abductedPlayer === currentPlayer;

            if (isDead || isAbducted) {
                const reason = isDead ? 'will die tonight' : 'was abducted';
                console.log(`🌙 SKIPPING HUMAN PLAYER: ${currentPlayer} ${reason} — advancing queue`);
                const newParamQueue = game.gameStateParamQueue.slice(1);
                await db.collection('games').doc(gameId).update({
                    gameStateParamQueue: newParamQueue
                });
                const skippedGame = await getGame(gameId) as Game;
                return { game: skippedGame, messages: [] };
            }

            if (currentPlayer !== standIn) {
                console.log(`🌙 SKIPPING NIGHT PROCESSING: Human player ${currentPlayer} needs to act via UI`);
                return { game, messages: [] }; // Return current game state without changes
            }

            // The host passed this absent player's turn on (skipAbsentNight). The first
            // human has no model behind the character, so that slot is simply passed: the
            // role does nothing tonight, except that a pack's decision goes to another
            // living wolf instead of being lost.
            if (currentPlayer === game.humanPlayerName) {
                let newParamQueue = game.gameStateParamQueue.slice(1);
                if (newParamQueue.length === 0 && currentRole === GAME_ROLES.WEREWOLF) {
                    const otherWolves = game.bots.filter(bot => bot.isAlive && bot.role === GAME_ROLES.WEREWOLF
                        && !preState.deaths.some(d => d.player === bot.name) && preState.abductedPlayer !== bot.name);
                    const decider = otherWolves.find(bot => !isHumanName(game, bot.name)) ?? otherWolves[0];
                    if (decider) newParamQueue = [decider.name];
                }
                await db.collection('games').doc(gameId).update({ gameStateParamQueue: newParamQueue });
                const passedGame = await getGame(gameId) as Game;
                if (newParamQueue.length === 0) {
                    return await advanceToNextNightRole(gameId, passedGame);
                }
                return { game: passedGame, messages: [] };
            }
            // Any other person is a cast entry with a model: it plays this one turn.
        }

        // The game the processors read: with a stand-in, that character is a bot for this step.
        const playGame = standIn ? asBotForOneTurn(game, standIn) : game;

        // Current player is a bot - process the action
        const currentBot = game.bots.find(bot => bot.name === currentPlayer && bot.isAlive);
        if (!currentBot) {
            throw new BotResponseError(
                `Bot not found: ${currentPlayer}`,
                `Expected to find alive bot named ${currentPlayer} for role ${currentRole}`,
                { currentPlayer, currentRole, gameId },
                true
            );
        }

        // Create role processor for the current role
        const roleProcessor = RoleProcessorFactory.createProcessor(currentRole, gameId, playGame);

        if (!roleProcessor) {
            throw new BotResponseError(
                `No processor for role: ${currentRole}`,
                `Could not create processor for role ${currentRole}`,
                { currentRole, gameId },
                true
            );
        }

        // Process the night action for this role
        const result = await roleProcessor.processNightAction();

        if (!result.success) {
            console.error(`🌙 NIGHT ACTION ERROR: Failed to process ${currentRole} action: ${result.error}`);
            throw new BotResponseError(
                `Night action failed for ${currentRole}`,
                result.error || 'Unknown error in role processor',
                {
                    role: currentRole,
                    player: currentPlayer,
                    gameId,
                    gameState: game.gameState,
                    gameStateProcessQueue: game.gameStateProcessQueue,
                    gameStateParamQueue: game.gameStateParamQueue
                },
                true, // Recoverable - user can replay night phase
                result.explanation
            );
        }

        // The bot's LLM call above can outlive the night: a concurrent duplicate
        // request may have finished the remaining roles and moved the game on
        // (e.g. to NEW_DAY_BOT_SUMMARIES) while this one was in flight. Re-check
        // before writing anything — stale night updates would pollute the new
        // day's state, and advancing would treat the summaries queue's bot names
        // as roles ("No processor for role: <botName>").
        const postActionGame = await getGame(gameId) as Game;
        if (postActionGame.gameState !== GAME_STATES.NIGHT) {
            return staleActionNoOp('processNightQueue', `game advanced to ${postActionGame.gameState} during night action`, postActionGame);
        }
        // A stand-in's turn: the player may have acted themselves while the model answered.
        if (standIn && postActionGame.gameStateParamQueue.join(',') !== game.gameStateParamQueue.join(',')) {
            return staleActionNoOp('processNightQueue', 'the player took the turn while the stand-in was answering', postActionGame);
        }

        // Apply game updates from the role processor
        if (result.gameUpdates && Object.keys(result.gameUpdates).length > 0) {
            await db.collection('games').doc(gameId).update(result.gameUpdates);
        }

        // After processing, check if we need to advance to the next role
        // We do NOT call endNightWithResults here — the client will re-fire the effect
        // when it sees the updated queues, and performNightAction will handle it
        const updatedGame = await getGame(gameId) as Game;

        if (updatedGame.gameStateParamQueue.length === 0) {
            // Current role finished, advance to next role or clear queues
            const advanceResult = await advanceToNextNightRole(gameId, updatedGame);
            return { game: advanceResult.game, messages: [...(result.messages || []), ...advanceResult.messages] };
        }

        // Return the updated game state
        return { game: updatedGame, messages: result.messages || [] };
    } catch (error) {
        console.error('Error in processNightQueue function:', error);

        // Re-throw BotResponseError as-is for frontend handling
        if (error instanceof BotResponseError) {
            throw error;
        }

        // Wrap other errors in BotResponseError for consistent handling
        throw new BotResponseError(
            'System error occurred during night queue processing',
            error instanceof Error ? error.message : 'Unknown error',
            { originalError: error instanceof Error ? error.message : String(error) },
            false // System errors are typically not recoverable
        );
    }
}

/**
 * Handles human player talking during werewolves coordination phase
 * This function is called when the human werewolf is not the last in the param queue
 * and needs to participate in discussion without making the final target decision
 */
async function humanPlayerTalkWerewolvesImpl(gameId: string, message: string): Promise<GameActionResponse> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    message = clampUserText(message, INPUT_LIMITS.chatMessage);
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    // Tolerant of stale calls: a coordination message sent as the werewolf
    // phase advanced is moot — re-sync the client (the draft is preserved
    // client-side), don't error.
    if (game.gameState !== GAME_STATES.NIGHT) {
        return staleActionNoOp('humanPlayerTalkWerewolves', `game is in ${game.gameState}, not NIGHT`, game);
    }

    if (game.gameStateProcessQueue.length === 0 || game.gameStateParamQueue.length === 0) {
        return staleActionNoOp('humanPlayerTalkWerewolves', 'no night actions in progress', game);
    }

    const currentRole = game.gameStateProcessQueue[0];
    const currentPlayer = game.gameStateParamQueue[0];

    if (currentRole !== GAME_ROLES.WEREWOLF) {
        return staleActionNoOp('humanPlayerTalkWerewolves', 'not currently the werewolf phase', game);
    }

    // The message is the caller's own character's (app/api/game-seats.ts)
    const speaker = actingSeat(game, session.user.email).character;
    if (playerRole(game, speaker) !== GAME_ROLES.WEREWOLF || currentPlayer !== speaker) {
        return staleActionNoOp('humanPlayerTalkWerewolves', 'not the human player\'s werewolf turn', game);
    }

    // Coordination phase only: with one player left in the param queue the
    // client should use performHumanPlayerNightAction. The queue can shrink
    // between the client's check and this read, so treat it as a stale call —
    // the re-synced state opens the final-action modal.
    if (game.gameStateParamQueue.length === 1) {
        return staleActionNoOp('humanPlayerTalkWerewolves', 'werewolf coordination is over; final action expected', game);
    }

    // Content screen, as for a day message: the note goes to the werewolf bots' prompts. Enforce
    // mode refuses a would-block before it is saved; the composer keeps the draft and shows why.
    const screen = await screenHumanInput({
        source: 'night', text: message, userEmail: session.user.email, apiKeys: await getApiKeysForUser(session.user.email), gameId, day: game.currentDay,
    });
    if (screen.blocked) {
        return { game, messages: [], rejected: { reason: screen.reason ?? 'score', message: screen.message! } };
    }

    try {
        // Create werewolf coordination message
        const werewolfMessage: GameMessage = {
            id: null,
            recipientName: RECIPIENT_WEREWOLVES,
            authorName: speaker,
            msg: { reply: message },
            messageType: MessageType.BOT_ANSWER,
            day: game.currentDay,
            timestamp: Date.now()
        };

        // Save message to database
        const savedWerewolfMsg = await addMessageToChatAndSaveToDb(werewolfMessage, gameId);

        // Remove the human player from param queue
        const newParamQueue = game.gameStateParamQueue.slice(1);

        // If param queue becomes empty after removing this player, populate it for the next role
        let finalUpdates: any = {
            gameStateParamQueue: newParamQueue
        };

        if (newParamQueue.length === 0) {
            // Remove current role from process queue and move to next role
            const newProcessQueue = game.gameStateProcessQueue.slice(1);
            finalUpdates.gameStateProcessQueue = newProcessQueue;

            // If there are more roles, initialize param queue for the next role
            if (newProcessQueue.length > 0) {
                const nextRole = newProcessQueue[0];
                const nextRoleProcessor = RoleProcessorFactory.createProcessor(nextRole, gameId, game);

                if (nextRoleProcessor) {
                    const preState = RoleProcessorFactory.resolveNightState(gameId, game, nextRole);
                    const initResult = await nextRoleProcessor.init(preState);
                    if (initResult.success) {
                        finalUpdates.gameStateParamQueue = initResult.paramQueue;
                    } else {
                        // Log error but don't throw - let the main night processing handle it
                        logger.error(`Failed to initialize ${nextRole} processor:`, { error: initResult.error, gameId, role: nextRole });
                        finalUpdates.gameStateParamQueue = [];
                    }
                } else {
                    finalUpdates.gameStateParamQueue = [];
                }
            }
        }

        // Update game state
        await db.collection('games').doc(gameId).update(finalUpdates);

        logger.info(`Human player ${speaker} participated in werewolf discussion`, { gameId });

        // Return updated game state
        const updatedGame = await getGame(gameId) as Game;
        return { game: updatedGame, messages: [savedWerewolfMsg] };
    } catch (error) {
        logger.error('Error in humanPlayerTalkWerewolves function:', { error, gameId });
        throw error;
    }
}

/**
 * Start new day by applying night results and transitioning to NEW_DAY_BOT_SUMMARIES state
 * Merges the functionality of newDayBegins + endNight
 */
async function startNewDayImpl(gameId: string): Promise<GameActionResponse> {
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
        const currentGame = { id: gameId, ...gameData } as Game;

        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: currentGame.createdWithTier });

    // The host's screen moves the game from phase to phase.
    if (!actingSeat(currentGame, session.user.email).host) {
        return staleActionNoOp('startNewDay', 'only the host moves the game on', currentGame);
    }

        // A guest's game stops here, with the night's story told: day 2 needs a sign-in,
        // which moves the game to the account (app/utils/guest.ts). Returned, not thrown:
        // a throw would put an error banner on a game that is simply waiting.
        if (isGuestEmail(session.user.email)) {
            return { game: gameFromFirestore(gameId, gameData), messages: [], rejected: { reason: 'guest_wall', message: GUEST_WALL_MESSAGE } };
        }

        // Stale call (e.g. double-clicked "Next Day" — the first click already
        // advanced the state): re-sync the client, don't error.
        if (gameData?.gameState !== GAME_STATES.NIGHT_RESULTS) {
            return staleActionNoOp('startNewDay', `game is in ${gameData?.gameState}, not NIGHT_RESULTS`, currentGame);
        }

        console.log(`🌅 Starting new day by applying night results and transitioning to NEW_DAY_BOT_SUMMARIES`);

        // Apply night results using resolvedNightState — the single source of truth
        let updatedBots = [...currentGame.bots];
        const nightResults = currentGame.nightResults || {};

        // Store night results for future reference before clearing
        const previousNightResults = { ...nightResults };

        // Use resolvedNightState computed during endNightWithResults
        const nightState = currentGame.resolvedNightState;
        if (nightState && nightState.deaths.length > 0) {
            for (const death of nightState.deaths) {
                console.log(`💀 ${death.player} was eliminated (${death.cause.replace(/_/g, ' ')})`);
                updatedBots = updatedBots.map(bot => {
                    if (bot.name === death.player) {
                        return { ...bot, isAlive: false, eliminationDay: currentGame.currentDay };
                    }
                    return bot;
                });

            }
        }

        // Build roleKnowledge from nightResults + resolvedNightState
        // This is done here (not in role processors) so that night replay
        // naturally works: nightResults/resolvedNightState are cleared on replay,
        // and roleKnowledge is only built when the day actually starts.

        // Detective knowledge
        if (nightState?.detectiveResult) {
            const detectiveBot = updatedBots.find(bot => bot.role === GAME_ROLES.DETECTIVE);
            if (detectiveBot) {
                const investigation: DetectiveInvestigation = {
                    day: currentGame.currentDay,
                    target: nightState.detectiveResult.target,
                    isEvil: nightState.detectiveResult.isEvil,
                    success: nightState.detectiveResult.success
                };
                const existingInvestigations = detectiveBot.roleKnowledge?.investigations || [];
                updatedBots = updatedBots.map(bot => {
                    if (bot.name === detectiveBot.name) {
                        return {
                            ...bot,
                            roleKnowledge: {
                                ...bot.roleKnowledge,
                                investigations: [...existingInvestigations, investigation]
                            }
                        };
                    }
                    return bot;
                });
            }
        }

        // Doctor knowledge
        if (nightResults.doctor) {
            const doctorBot = updatedBots.find(bot => bot.role === GAME_ROLES.DOCTOR);
            if (doctorBot) {
                const doctorWasAbducted = nightState?.abductedPlayer === doctorBot.name;
                const savedTarget = nightState?.actionsPrevented?.some(
                    ap => ap.role === GAME_ROLES.WEREWOLF && ap.reason === 'doctor_save'
                ) || false;
                const protection: DoctorProtection = {
                    day: currentGame.currentDay,
                    target: nightResults.doctor.target,
                    success: !doctorWasAbducted && nightState?.abductedPlayer !== nightResults.doctor.target,
                    actionType: (nightResults.doctor.actionType as 'protect' | 'kill') || 'protect',
                    ...(nightResults.doctor.actionType !== 'kill' ? { savedTarget } : {})
                };
                const existingProtections = doctorBot.roleKnowledge?.protections || [];
                updatedBots = updatedBots.map(bot => {
                    if (bot.name === doctorBot.name) {
                        return {
                            ...bot,
                            roleKnowledge: {
                                ...bot.roleKnowledge,
                                protections: [...existingProtections, protection]
                            }
                        };
                    }
                    return bot;
                });
            }
        }

        // Maniac knowledge
        if (nightResults.maniac) {
            const maniacBot = updatedBots.find(bot => bot.role === GAME_ROLES.MANIAC);
            if (maniacBot) {
                const maniacDied = nightState?.deaths?.some(d => d.player === maniacBot.name) || false;
                const abduction: ManiacAbduction = {
                    day: currentGame.currentDay,
                    target: nightResults.maniac.target,
                    success: true,
                    maniacDied
                };
                const existingAbductions = maniacBot.roleKnowledge?.abductions || [];
                updatedBots = updatedBots.map(bot => {
                    if (bot.name === maniacBot.name) {
                        return {
                            ...bot,
                            roleKnowledge: {
                                ...bot.roleKnowledge,
                                abductions: [...existingAbductions, abduction]
                            }
                        };
                    }
                    return bot;
                });
            }
        }

        // Werewolf knowledge: the pack's attack and its outcome, recorded on every
        // werewolf bot. The night chat is day-scoped and drops out of context the
        // next morning, so without this the pack forgets who it attacked.
        if (nightResults.werewolf?.target) {
            const target = nightResults.werewolf.target;
            const killed = (nightState?.deaths || []).some(d => d.player === target && d.cause === 'werewolf_attack');
            const savedByDoctor = (nightState?.actionsPrevented || []).some(
                ap => ap.role === GAME_ROLES.WEREWOLF && ap.reason === 'doctor_save'
            );
            const attack: WerewolfAttack = {
                day: currentGame.currentDay,
                target,
                outcome: killed ? 'killed' : savedByDoctor ? 'survived' : 'failed'
            };
            updatedBots = updatedBots.map(bot => {
                if (bot.role !== GAME_ROLES.WEREWOLF) return bot;
                return {
                    ...bot,
                    roleKnowledge: {
                        ...bot.roleKnowledge,
                        attacks: [...(bot.roleKnowledge?.attacks || []), attack]
                    }
                };
            });
        }

        // The living bots write their end-of-day notes; a person's character has none
        const aliveBotNames = aiBots({ ...currentGame, bots: updatedBots }).filter(bot => bot.isAlive).map(bot => bot.name);

        // The human is not in game.bots — fold their night death into the persisted
        // alive flag so the game ends if the human was killed.
        const humanDiedTonight = (nightState?.deaths || []).some(d => d.player === currentGame.humanPlayerName);
        const humanPlayerIsAlive = humanDiedTonight ? false : (currentGame.humanPlayerIsAlive ?? true);

        // Check for game end conditions after applying night results
        const tempGame = { ...currentGame, bots: updatedBots, humanPlayerIsAlive };
        const endCheck = checkGameEndConditions(tempGame);

        if (endCheck.isEnded) {
            console.log(`🎮 GAME END: ${endCheck.reason}`);

            // Create game end message
            const gameEndMessage: GameMessage = {
                id: null,
                recipientName: RECIPIENT_ALL,
                authorName: GAME_MASTER,
                msg: { story: endCheck.reason || 'Game has ended!' },
                messageType: MessageType.GAME_STORY,
                day: currentGame.currentDay,
                timestamp: Date.now(),
            };
            const savedGameEndMsg = await addMessageToChatAndSaveToDb(gameEndMessage, gameId);

            // Update game state to GAME_OVER
            await gameRef.update({
                gameState: GAME_STATES.GAME_OVER,
                gameStateParamQueue: [],
                gameStateProcessQueue: [],
                bots: updatedBots,
                humanPlayerIsAlive,
                previousNightResults: previousNightResults,
                nightResults: {},
                resolvedNightState: null
            });

            const gameOverGame = await getGame(gameId) as Game;
            return { game: gameOverGame, messages: [savedGameEndMsg] };
        }

        // Transition to NEW_DAY_BOT_SUMMARIES state and populate processing queue
        // First entry is a sentinel to trigger GM day discussion summary generation
        // Move nightResults to previousNightResults and clear nightResults for next night
        await gameRef.update({
            gameState: GAME_STATES.NEW_DAY_BOT_SUMMARIES,
            gameStateParamQueue: [],
            gameStateProcessQueue: ['__GM_DAY_SUMMARY__', ...aliveBotNames],
            bots: updatedBots,
            humanPlayerIsAlive,
            previousNightResults: previousNightResults,
            nightResults: {}, // Clear night results for the next night phase
            resolvedNightState: null
        });

        console.log(`💭 Transitioned to NEW_DAY_BOT_SUMMARIES with ${aliveBotNames.length} bots to summarize`);

        // Return the updated game (no messages saved in this path)
        const newDayGame = await getGame(gameId) as Game;
        return { game: newDayGame, messages: [] };
    } catch (error: any) {
        console.error("Error starting new day: ", error);
        throw new Error(`Failed to start new day: ${error.message}`);
    }
}

/**
 * Summarize past day for one bot (called sequentially from UI)
 */
async function summarizePastDayImpl(gameId: string): Promise<GameActionResponse> {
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
        const currentGame = gameFromFirestore(gameId, gameData);

        // Stale call (double-fire of the summaries effect, or a second tab):
        // re-sync the client, don't error.
        if (gameData?.gameState !== GAME_STATES.NEW_DAY_BOT_SUMMARIES) {
            return staleActionNoOp('summarizePastDay', `game is in ${gameData?.gameState}, not NEW_DAY_BOT_SUMMARIES`, currentGame);
        }

        // The host's screen runs the end-of-day notes.
        if (!actingSeat(currentGame, (await auth())?.user?.email).host) {
            return staleActionNoOp('summarizePastDay', 'only the host moves the game on', currentGame);
        }

        // One-shot "Retry with different model" override: consume it now so it applies
        // to exactly this request (it stays on the in-memory currentGame).
        await consumeModelOverride(gameId, currentGame);

        // Get the first bot from the processing queue
        const processQueue = [...(gameData.gameStateProcessQueue || [])];
        if (processQueue.length === 0) {
            // No more bots to summarize. Increment the day, post the day-begins story, and
            // move to NIGHT_IMPRESSION. That state (driven by the client, like WELCOME)
            // picks a few bots to open the discussion so the game doesn't look stuck.
            const nextDay = (currentGame.currentDay || 1) + 1;

            // Create Game Master message for new day. Prefer the story-driven opening the
            // night-results call wrote (continuing the game's chronicle); fall back to the
            // static template for legacy games or if the GM omitted it.
            const dayOpening = (currentGame.pendingDayOpening || '').trim()
                || gameText(currentGame, 'day_opening_fallback');
            const gmStory = `${gameText(currentGame, 'day_begins', { day: nextDay })}\n\n${dayOpening}\n\n${gameText(currentGame, 'day_outro')}`;

            const gameMessage: GameMessage = {
                id: null,
                recipientName: RECIPIENT_ALL,
                authorName: GAME_MASTER,
                msg: { story: gmStory },
                messageType: MessageType.GAME_STORY,
                day: nextDay,
                timestamp: Date.now()
            };

            // Save the Game Master message
            const savedDayBeginsMsg = await addMessageToChatAndSaveToDb(gameMessage, gameId);

            await gameRef.update({
                gameState: GAME_STATES.NIGHT_IMPRESSION,
                gameStateProcessQueue: [],
                gameStateParamQueue: [],
                currentDay: nextDay,
                dayActivityCounter: {}, // Reset activity counter for new day
                pendingDayOpening: null // Consumed by the day-begins message above
            });
            logger.info(`💭 All bot summaries completed, selecting responders for Day ${nextDay}`, { gameId, nextDay });

            const dayBeginsGame = await getGame(gameId) as Game;
            return { game: dayBeginsGame, messages: [savedDayBeginsMsg] };
        }

        const nextInQueue = processQueue.shift()!; // Get first entry and remove from queue

        // Handle GM day discussion summary generation (sentinel entry)
        if (nextInQueue === '__GM_DAY_SUMMARY__') {
            logger.info(`📝 Generating GM day discussion summary for day ${currentGame.currentDay}`, { gameId, day: currentGame.currentDay });

            const session = await auth();
            if (!session || !session.user?.email) {
                throw new Error('Not authenticated');
            }
            await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: currentGame.createdWithTier });

            try {
                const apiKeys = await getApiKeysForUser(session.user.email);

                // Get all public messages from this day for the GM to summarize
                const allMessages = await getGameMessages(gameId);
                const publicMessages = allMessages.filter(m =>
                    m.day === currentGame.currentDay &&
                    m.recipientName === RECIPIENT_ALL &&
                    (m.messageType === MessageType.BOT_ANSWER ||
                     m.messageType === MessageType.BOT_WELCOME ||
                     m.messageType === MessageType.HUMAN_PLAYER_MESSAGE ||
                     m.messageType === MessageType.VOTE_MESSAGE ||
                     m.messageType === MessageType.GAME_STORY)
                );

                if (publicMessages.length > 0) {
                    // Build a simple conversation text for the GM
                    const conversationText = publicMessages.map(m => {
                        const content = typeof m.msg === 'string' ? m.msg : convertMessageContent(m);
                        return `**${m.authorName}:** ${content}`;
                    }).join('\n\n');

                    const gmSummaryCommand = format(GM_DAY_SUMMARY_COMMAND, {
                        day_number: String(currentGame.currentDay)
                    });

                    const gmSummaryModel = getEffectiveModel(currentGame, GAME_MASTER, currentGame.gameMasterAiType);
                    const gmAgent = AgentFactory.createAgent(
                        GAME_MASTER, GM_DAY_SUMMARY_SYSTEM_PROMPT + languageInstruction(currentGame.language, 'gm'),
                        gmSummaryModel.aiType, apiKeys, gmSummaryModel.enableThinking
                    );
                    gmAgent.gameId = gameId;
                    gmAgent.userId = session.user.email;

                    const history = [{ role: MESSAGE_ROLE.USER, content: `${conversationText}\n\n---\n\n${gmSummaryCommand}` }];
                    const [summaryResponse, , tokenUsage] = await gmAgent.askText(history);

                    if (tokenUsage) {
                        await recordGameMasterTokenUsage(gameId, tokenUsage, session.user.email);
                    }

                    if (summaryResponse) {
                        const daySummaryEntry: DayDiscussionSummary = {
                            day: currentGame.currentDay,
                            summary: summaryResponse
                        };
                        const existingSummaries = currentGame.dayDiscussionSummaries || [];
                        await gameRef.update({
                            gameStateProcessQueue: processQueue,
                            dayDiscussionSummaries: [...existingSummaries, daySummaryEntry]
                        });
                        logger.info(`📝 GM day summary generated for day ${currentGame.currentDay}`, { gameId });
                        const updatedGame = await getGame(gameId) as Game;
                        return { game: updatedGame, messages: [] };
                    }
                }
            } catch (error) {
                logger.warn(`📝 Failed to generate GM day summary, skipping`, { gameId, error });
            }

            // If we get here (no messages or failure), just skip the sentinel
            await gameRef.update({ gameStateProcessQueue: processQueue });
            const skippedGame = await getGame(gameId) as Game;
            return { game: skippedGame, messages: [] };
        }

        const botName = nextInQueue;
        const bot = currentGame.bots.find(b => b.name === botName);

        if (!bot || !bot.isAlive || isHumanName(currentGame, botName)) {
            // Bot not found or not alive (or a person took the character over while
            // it waited in this queue: a person writes no notes), skip and continue with next
            await gameRef.update({
                gameStateProcessQueue: processQueue
            });
            logger.warn(`💭 Bot ${botName} not found or not alive, skipping summary`, { gameId, botName });
            const skippedBotGame = await getGame(gameId) as Game;
            return { game: skippedBotGame, messages: [] };
        }

        logger.info(`💭 Generating day ${currentGame.currentDay} summary for bot: ${botName}`, { gameId, botName, day: currentGame.currentDay });

        // Get all messages visible to this bot for the current day
        const botMessages = await getBotMessages(gameId, botName, currentGame.currentDay);

        if (botMessages.length === 0) {
            logger.info(`💭 No messages found for bot ${botName} on day ${currentGame.currentDay}, skipping summary`, { gameId, botName, day: currentGame.currentDay });
            await gameRef.update({
                gameStateProcessQueue: processQueue
            });
            const noMessagesGame = await getGame(gameId) as Game;
            return { game: noMessagesGame, messages: [] };
        }

        const session = await auth();
        if (!session || !session.user?.email) {
            throw new Error('Not authenticated');
        }
        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: currentGame.createdWithTier });

        // Get API keys
        const apiKeys = await getApiKeysForUser(session.user.email);

        // Create bot system prompt
        const botPrompt = buildBotSystemPrompt(bot, currentGame);

        // The request for today's entry; earlier entries are already in the system prompt
        const summaryPrompt = format(BOT_DAY_SUMMARY_PROMPT, {
            bot_name: bot.name,
            day_number: currentGame.currentDay,
            human_player_name: currentGame.humanPlayerName
        });

        const summaryMessage: GameMessage = {
            id: null,
            recipientName: bot.name,
            authorName: GAME_MASTER,
            msg: summaryPrompt,
            messageType: MessageType.GM_COMMAND,
            day: currentGame.currentDay,
            timestamp: Date.now()
        };

        // Create agent
        const summaryModel = getEffectiveModel(currentGame, bot.name, bot.aiType);
        const agent = AgentFactory.createAgent(bot.name, botPrompt, summaryModel.aiType, apiKeys, summaryModel.enableThinking);
        agent.requestTimeoutMs = SUMMARY_REQUEST_TIMEOUT_MS;
        agent.gameId = gameId;
        agent.userId = session.user.email;

        // Create conversation history with all day messages + summary request
        // The turn tail (who is alive and dead after the night, this bot's own night-action
        // result, how to answer) closes the request's block, where every other turn has it.
        // This command is not saved: the day's messages are compacted by this very call.
        summaryMessage.turnTail = buildBotTurnTail(bot, currentGame, 'summary');
        const history = convertToAIMessages(bot.name, [...botMessages, summaryMessage], replaysOwnTurnsAsJson(summaryModel.aiType));

        // Get summary as plain text
        const [summaryResponse, , tokenUsage] = await askBotText(agent, history, summaryModel.aiType);

        // Update bot's token usage
        if (tokenUsage) {
            await recordBotTokenUsage(gameId, bot.name, tokenUsage, session.user.email);
        }

        if (!summaryResponse) {
            logger.warn(`💭 Bot ${bot.name} failed to generate summary for day ${currentGame.currentDay}`, { gameId, botName: bot.name, day: currentGame.currentDay });
            await gameRef.update({
                gameStateProcessQueue: processQueue
            });
            const noSummaryGame = await getGame(gameId) as Game;
            return { game: noSummaryGame, messages: [] };
        }

        let summary: string = summaryResponse;

        // Ensure summary is never undefined or null
        if (!summary || summary === "undefined" || summary === "null") {
            summary = `Summary for day ${currentGame.currentDay}`;
        }

        // Append today's entry to the bot's notes (a re-run of the same day replaces its entry).
        // Earlier entries are never rewritten: they are part of the cached prompt prefix.
        const updatedBots = currentGame.bots.map(b => {
            if (b.name === botName) {
                return {
                    ...b,
                    personalSummaries: [
                        ...(b.personalSummaries || []).filter(s => s.day !== currentGame.currentDay),
                        { day: currentGame.currentDay, summary }
                    ]
                };
            }
            return b;
        });

        // Update game with new bot data and remaining queue
        await gameRef.update({
            bots: updatedBots,
            gameStateProcessQueue: processQueue
        });

        logger.info(`💭 ✅ Generated summary for bot ${botName} (${summary.length} chars). ${processQueue.length} bots remaining.`, { gameId, botName, length: summary.length, remaining: processQueue.length });

        const summarizedGame = await getGame(gameId) as Game;
        return { game: summarizedGame, messages: [] };

    } catch (error: any) {
        logger.error("Error summarizing current day: ", { error: error.message, gameId });
        throw new Error(`Failed to summarize current day: ${error.message}`);
    }
}

function gameFromFirestore(id: string, data: any): Game {
    return {
        id,
        description: data.description,
        theme: data.theme,
        werewolfCount: data.werewolfCount,
        specialRoles: data.specialRoles,
        gameMasterAiType: data.gameMasterAiType,
        gameMasterVoice: data.gameMasterVoice,
        story: data.story,
        bots: data.bots,
        humanPlayerName: data.humanPlayerName,
        humanPlayerRole: data.humanPlayerRole,
        currentDay: data.currentDay,
        gameState: data.gameState,
        gameStateParamQueue: data.gameStateParamQueue,
        gameStateProcessQueue: data.gameStateProcessQueue,
        errorState: data.errorState || null,
        modelOverride: data.modelOverride || null,
        nightResults: data.nightResults || {},
        previousNightResults: data.previousNightResults || {},
        messageCounter: data.messageCounter || 0,
        dayActivityCounter: data.dayActivityCounter || {},
        ownerEmail: data.ownerEmail || '',
        // Stray legacy values (e.g. the retired 'api' tier) read as free so the game stays openable.
        createdWithTier: data.createdWithTier === 'paid' ? 'paid' : 'free',
        ...(data.seats ? {seats: data.seats} : {}),
        ...(data.seatInvites ? {seatInvites: data.seatInvites} : {}),
        ...(data.starterTemplateId ? {starterTemplateId: data.starterTemplateId} : {}),
        ...(data.starterClips ? {starterClips: data.starterClips} : {}),
        ...(data.helperMode ? {helperMode: true} : {}),
        votingHistory: data.votingHistory || [],
        nightNarratives: data.nightNarratives || [],
        dayDiscussionSummaries: data.dayDiscussionSummaries || [],
        oneTimeAbilitiesUsed: data.oneTimeAbilitiesUsed || {},
        resolvedNightState: data.resolvedNightState || null,
        avatarsStatus: data.avatarsStatus, // absent on games from before themed avatars
        avatarsVersion: data.avatarsVersion,
        avatarVariants: data.avatarVariants || {},
        avatarVersions: data.avatarVersions || {},
        avatarRegenCount: data.avatarRegenCount || 0,
        avatarsRegeneratingAt: data.avatarsRegeneratingAt ?? null,
        totalImagesCost: data.totalImagesCost || 0,
    };
}

/**
 * Process the NIGHT_IMPRESSION state: pick a few random alive bots to open the
 * new day's discussion, seed the process queue, and move to DAY_DISCUSSION. Driven
 * by the client the same way WELCOME is. Tolerant of double-fire (no-op if already
 * past this state) and best-effort on selection (always reaches DAY_DISCUSSION).
 */
async function selectDayRespondersImpl(gameId: string): Promise<GameActionResponse> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // The host's screen moves the game from phase to phase.
    if (!actingSeat(game, session.user.email).host) {
        return staleActionNoOp('selectDayResponders', 'only the host moves the game on', game);
    }

    // Tolerant of double-fire: if we're no longer in NIGHT_IMPRESSION, the work was
    // already done by a prior call — just return the current game unchanged.
    if (game.gameState !== GAME_STATES.NIGHT_IMPRESSION) {
        return { game, messages: [] };
    }

    // Pick a few random alive bots to open the day. Best-effort: even if selection
    // fails, still move to DAY_DISCUSSION so the day starts (human can use "Go on").
    let selectedBots: string[] = [];
    try {
        selectedBots = await selectRandomDayOpeningBots(game);
    } catch (error) {
        logger.warn(`🌅 Failed to select day-opening bots, starting Day ${game.currentDay} paused`, { gameId, error });
    }

    await db.collection('games').doc(gameId).update({
        gameState: GAME_STATES.DAY_DISCUSSION,
        gameStateProcessQueue: selectedBots,
        gameStateParamQueue: []
    });
    logger.info(`🌅 Day ${game.currentDay} opens with ${selectedBots.length} responders`, { gameId, selectedBots });

    return { game: await getGame(gameId) as Game, messages: [] };
}

// Wrapped exports with error handling
export const performNightAction = withGameErrorHandling(oneStepAtATime('performNightAction', getGame, performNightActionImpl));
export const skipAbsentNight = withGameErrorHandling(oneStepAtATime('skipAbsentNight', getGame, skipAbsentNightImpl));
export const selectDayResponders = withGameErrorHandling(selectDayRespondersImpl);
export const beginNight = withGameErrorHandling(beginNightImpl);
export const replayNight = withGameErrorHandling(replayNightImpl);
export const humanPlayerTalkWerewolves = withGameErrorHandling(humanPlayerTalkWerewolvesImpl);
export const startNewDay = withGameErrorHandling(startNewDayImpl);
export const summarizePastDay = withGameErrorHandling(oneStepAtATime('summarizePastDay', getGame, summarizePastDayImpl));
