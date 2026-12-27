'use server';

import { assertProviderNotBlocked } from '@/app/api/provider-blocks';
import {unwrapJsonReply} from "@/app/utils/text-format";
import {clampUserText, INPUT_LIMITS} from "@/app/utils/input-limits";
import {db} from "@/firebase/server";
import {
    BOT_SELECTION_CONFIG,
    Bot,
    BotAnswer,
    BotResponseError,
    Game,
    GAME_MASTER,
    GAME_ROLES,
    GAME_STATES,
    GameMessage,
    MESSAGE_ROLE,
    MessageType,
    RECIPIENT_ALL,
    RECIPIENT_DETECTIVE,
    RECIPIENT_DOCTOR,
    RECIPIENT_MANIAC,
    RECIPIENT_WEREWOLVES,
    IndividualVote,
    VotingDayResult,
    GameActionResponse
} from "@/app/api/game-models";
import {
    GM_COMMAND_INTRODUCE_YOURSELF,
    GM_COMMAND_REPLY_TO_DISCUSSION
} from "@/app/ai/prompts/gm-commands";
import {BOT_VOTE_PROMPT} from "@/app/ai/prompts/bot-prompts";
import {HUMAN_SUGGESTION_PROMPT} from "@/app/ai/prompts/gm-prompts";
import {askBotChoice, askBotText, replaysOwnTurnsAsJson } from "@/app/ai/bot-turn";
import {invalidTargetExplanation, selfSelectionExplanation} from "@/app/api/retry-hint";
import {normalizeTargetName} from "@/app/api/target-resolution";
import {AgentFactory} from "@/app/ai/agent-factory";
import {format} from "@/app/ai/prompts/utils";
import {languageInstruction} from "@/app/ai/game-language";
import {auth} from "@/auth";
import {
    convertToAIMessages,
    generateEliminationMessage,
    generateVotingResultsMessage
} from "@/app/utils/message-utils";
import {ModelError} from "@hiper2d/ai-agents";
import {
    addMessageToChatAndSaveToDb,
    consumeModelOverride,
    consumeRetryHint,
    getBotMessages,
    getGame,
    getGameMessages,
    getUserFromFirestore
} from "./game-actions";
import {getApiKeysForUser} from "@/app/utils/tier-utils";
import {screenHumanInput} from "@/app/api/jev-screen";
import {isSuspectVerdict} from "@/app/utils/content-hide";
import {selectRespondingBots} from "@/app/api/bot-selection";
import {withGameErrorHandling} from "@/app/utils/server-action-wrapper";
import {staleActionNoOp} from "@/app/api/action-guards";
import {
    buildBotSystemPrompt,
    buildBotTurnTail,
    getAlivePlayerNames,
    getEffectiveModel
} from "@/app/utils/bot-utils";
import {checkGameEndConditions} from "@/app/utils/game-utils";
import {markSelectionFailure} from "@/app/api/selection-failure";
import {getProviderSignatureFields} from "@/app/ai/ai-models";
import {recordBotTokenUsage, recordGameMasterTokenUsage} from "@/app/api/cost-tracking";
import {ensureUserCanAccessGame} from "@/app/api/tier-guards";
import {selectEliminatedPlayer} from "@/app/api/vote-utils";
import { RoleProcessorFactory } from "./roles";
import {logger} from "@/app/utils/logger";
import {actingSeat} from "@/app/api/game-seats";
import {aiBots, alivePlayerNames, humanNames, isHumanName, isPlayerAlive, isSharedGame, livingHumanNames, playerRole, sendCooldownLeft, sendCooldownMessage} from "@/app/utils/cast";
import {autoVoteThreshold} from "@/app/utils/discussion-progress";
import {acquireTurnLock, oneStepAtATime, releaseTurnLock} from "@/app/api/turn-lock";

/**
 * Parse a vote-tally / individual-votes blob from gameStateParamQueue.
 *
 * These blobs are accumulated across a voting round, so a corrupt entry means the
 * round's votes so far are unrecoverable. Rather than silently resetting to an
 * empty tally (which discards every prior vote and degrades to the no-votes path),
 * we throw — the server-action wrapper turns this into a visible error state the
 * user can retry from, instead of a silently wrong elimination.
 */
function parseVoteTally(raw: string): Record<string, number> {
    try {
        return JSON.parse(raw);
    } catch (e) {
        throw new Error(`Corrupted vote tally in game state — cannot parse voting results: ${String(raw).slice(0, 100)}`);
    }
}

function parseIndividualVotes(raw: string): IndividualVote[] {
    try {
        return JSON.parse(raw);
    } catch (e) {
        throw new Error(`Corrupted vote data in game state — cannot parse individual votes: ${String(raw).slice(0, 100)}`);
    }
}

/**
 * Sanitize names for use in message IDs
 * Converts to lowercase, replaces spaces and special chars with hyphens
 */
function sanitizeForId(name: string): string {
    return name.toLowerCase()
        .replace(/\s+/g, '-')           // Replace spaces with hyphens
        .replace(/[^a-z0-9-]/g, '')     // Remove non-alphanumeric chars except hyphens
        .replace(/-+/g, '-')            // Replace multiple hyphens with single hyphen
        .replace(/^-|-$/g, '');         // Remove leading/trailing hyphens
}

/**
 * Increment day activity counter for a bot
 * Initializes the counter if it doesn't exist for the current day
 */
async function incrementDayActivity(gameId: string, botName: string, currentDay: number): Promise<void> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const gameRef = db.collection('games').doc(gameId);
    
    try {
        const gameDoc = await gameRef.get();
        if (!gameDoc.exists) {
            throw new Error('Game not found during activity increment');
        }
        
        const game = gameDoc.data() as Game;
        const currentCounter = game.dayActivityCounter || {};
        
        // Initialize counter for the bot if it doesn't exist
        const updatedCounter = {
            ...currentCounter,
            [botName]: (currentCounter[botName] || 0) + 1
        };
        
        await gameRef.update({
            dayActivityCounter: updatedCounter
        });
    } catch (error) {
        logger.error(`Failed to increment day activity for ${botName}:`, { error, gameId, botName });
        // Don't throw here - activity tracking shouldn't break the game flow
    }
}

/**
 * Recalculate day activity counter from actual messages in the database
 * This ensures accuracy after message resets or other operations
 */
export async function recalculateDayActivity(gameId: string, currentDay: number): Promise<void> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    try {
        // Get all messages for the current day
        const messages = await getGameMessages(gameId);
        const dayMessages = messages.filter(m => m.day === currentDay);

        // Count BOT_ANSWER messages for each bot that are sent to ALL
        const activityCounter: Record<string, number> = {};
        
        dayMessages.forEach(message => {
            // Only count BOT_ANSWER and BOT_WELCOME messages sent to ALL (public discussion messages)
            // This excludes private messages like werewolf coordination or detective reports
            if ((message.messageType === MessageType.BOT_ANSWER || message.messageType === MessageType.BOT_WELCOME) && 
                message.recipientName === RECIPIENT_ALL &&
                message.authorName !== GAME_MASTER &&
                message.authorName && 
                message.authorName.trim() !== '') {
                
                activityCounter[message.authorName] = (activityCounter[message.authorName] || 0) + 1;
            }
        });

        logger.info(`Recalculated day ${currentDay} activity for game ${gameId}`, { gameId, day: currentDay, activity: activityCounter });

        // Update the game with recalculated counter
        const gameRef = db.collection('games').doc(gameId);
        await gameRef.update({
            dayActivityCounter: activityCounter
        });

    } catch (error) {
        logger.error(`Failed to recalculate day activity for game ${gameId}, day ${currentDay}:`, { error, gameId, currentDay });
        // Don't throw here - activity tracking shouldn't break the game flow
    }
}

/**
 * Ensure the game has a day activity counter initialized
 * For backward compatibility with games created before this feature
 */
async function ensureDayActivityCounter(gameId: string): Promise<void> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    try {
        const gameRef = db.collection('games').doc(gameId);
        const gameDoc = await gameRef.get();
        
        if (!gameDoc.exists) {
            return;
        }
        
        const game = gameDoc.data() as Game;
        
        // If the game doesn't have a dayActivityCounter, initialize it
        if (!game.dayActivityCounter) {
            logger.info(`🆕 Initializing day activity counter for game ${gameId}`);
            await gameRef.update({
                dayActivityCounter: {}
            });
        }
    } catch (error) {
        logger.error(`Failed to ensure day activity counter for game ${gameId}:`, { error, gameId });
        // Don't throw - this is a best-effort initialization
    }
}

/**
 * Calculate the message threshold for automatic voting trigger
 * Based on number of alive players multiplied by a coefficient
 */
function calculateAutoVoteThreshold(game: Game): number {
    // Everybody alive, humans and bots (one human in a solo game).
    return autoVoteThreshold(alivePlayerNames(game).length);
}

/**
 * Get total messages sent during current day discussion
 * Counts all BOT_ANSWER and HUMAN_PLAYER_MESSAGE messages for the current day
 */
function getTotalDayMessages(game: Game): number {
    const activityCounter = game.dayActivityCounter || {};
    return Object.values(activityCounter).reduce((sum, count) => sum + count, 0);
}

/**
 * Check if the message threshold has been reached and voting should be triggered
 * Returns true if automatic voting should start
 */
function shouldTriggerAutoVote(game: Game): boolean {
    if (game.gameState !== GAME_STATES.DAY_DISCUSSION) {
        return false;
    }

    // Don't trigger auto-vote if there are bots in the queue
    // This allows the current conversation flow to finish even if message limit is reached
    if (game.gameStateProcessQueue && game.gameStateProcessQueue.length > 0) {
        return false;
    }

        const threshold = calculateAutoVoteThreshold(game);
        const currentMessages = getTotalDayMessages(game);
    
        logger.debug(`🗳️ AUTO-VOTE CHECK: ${currentMessages}/${threshold} messages (${alivePlayerNames(game).length} players)`, { gameId: game.id, currentMessages, threshold });
    
        return currentMessages >= threshold;
    }
    
    
    async function welcomeImpl(gameId: string): Promise<GameActionResponse> {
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

        // Tolerant of double-fire / stale calls: only do work while actually in WELCOME.
        if (game.gameState !== GAME_STATES.WELCOME) {
            logger.info(`🎭 WELCOME: game ${gameId} is in ${game.gameState}, nothing to do`);
            return { game, messages: [] };
        }

        // One-shot "Retry with different model" override: consume it now so it applies
        // to exactly this request (it stays on the in-memory game object).
        await consumeModelOverride(gameId, game);

        try {
            // If queue is empty, move to DAY_DISCUSSION state
            if (game.gameStateParamQueue.length === 0) {
                logger.info(`🎭 WELCOME: Queue is empty, transitioning to DAY_DISCUSSION for game ${gameId}`);
                await db.collection('games').doc(gameId).update({
                    gameState: GAME_STATES.DAY_DISCUSSION,
                    gameStateProcessQueue: [] // Ensure the process queue is empty for DAY_DISCUSSION
                });
                return { game: await getGame(gameId) as Game, messages: [] };
            }
    
            // Get the first bot name and remove it from queue
            const botName = game.gameStateParamQueue[0];
            const newQueue = game.gameStateParamQueue.slice(1);
    
            // Find the bot in the game's bots array
            const bot: Bot | undefined = game.bots.find(b => b.name === botName);
            if (!bot) {
                // Advance past the bad entry first so a retry doesn't loop on the same
                // unknown name forever, then surface the error.
                await db.collection('games').doc(gameId).update({
                    gameStateParamQueue: newQueue
                });
                throw new Error(`Bot ${botName} not found in game`);
            }
    
            const apiKeys = await getApiKeysForUser(session.user.email);
    
            const botPrompt = buildBotSystemPrompt(bot, game);
    
            const welcomeModel = getEffectiveModel(game, bot.name, bot.aiType);
            const agent = AgentFactory.createAgent(bot.name, botPrompt, welcomeModel.aiType, apiKeys, welcomeModel.enableThinking);
            agent.gameId = gameId;
            agent.userId = session.user.email;

            // Create the game master command message
            const gmMessage: GameMessage = {
                id: null,
                recipientName: bot.name,
                authorName: GAME_MASTER,
                msg: format(GM_COMMAND_INTRODUCE_YOURSELF, { bot_name: bot.name }),
                messageType: MessageType.GM_COMMAND,
                day: game.currentDay,
                timestamp: Date.now()
            };
    
            // Get messages for this bot (ALL + direct messages to this bot)
            const botMessages = await getBotMessages(gameId, bot.name, game.currentDay);
    
            // The turn tail (state lists, role status, reminder, how to answer) rides on the command:
            // it closes the command's block now and is saved with it, so the bot's next call
            // replays exactly what this one sent (the provider prompt cache matches on that).
            gmMessage.turnTail = buildBotTurnTail(bot, game, 'table');
            const history = convertToAIMessages(bot.name, [...botMessages, gmMessage], replaysOwnTurnsAsJson(welcomeModel.aiType));
            const [answer, thinking, tokenUsage, thinkingSignature] = await askBotText(agent, history, welcomeModel.aiType);

            if (!answer) {
                throw new BotResponseError(
                    'Bot failed to provide introduction',
                    `Bot ${bot.name} did not respond to introduction request`,
                    { botName: bot.name, aiType: bot.aiType },
                    true
                );
            }

            const botMessage: GameMessage = {
                id: null,
                recipientName: RECIPIENT_ALL,
                authorName: bot.name,
                msg: { reply: answer, thinking: thinking || "", ...getProviderSignatureFields(bot.aiType, thinkingSignature) },
                messageType: MessageType.BOT_WELCOME,
                day: game.currentDay,
                timestamp: Date.now(),
                cost: tokenUsage?.costUSD
            };
            
    
            // Bill BEFORE persisting the reply. The charge can be refused (paid
            // tier, balance too low) and then the whole step must look like it
            // never happened: with the messages saved first, every Retry left
            // another intro from the same bot in the chat while the queue never
            // advanced (four Hermiones, 2026-08-30).
            if (tokenUsage) {
                await recordBotTokenUsage(gameId, bot.name, tokenUsage, session.user.email);
            }

            // Save the game master command to the database first
            const savedGmMessage = await addMessageToChatAndSaveToDb(gmMessage, gameId);

            // Then save the bot's response
            const savedBotMessage = await addMessageToChatAndSaveToDb(botMessage, gameId);

            // Increment day activity counter for the bot
            await incrementDayActivity(gameId, bot.name, game.currentDay);

            // Check if this was the last bot in the queue
            if (newQueue.length === 0) {
                // Transition to DAY_DISCUSSION state
                logger.info(`🎭 WELCOME: Last bot introduced, transitioning to DAY_DISCUSSION for game ${gameId}`);
                await db.collection('games').doc(gameId).update({
                    gameStateParamQueue: newQueue,
                    gameState: GAME_STATES.DAY_DISCUSSION,
                    gameStateProcessQueue: [] // Ensure the process queue is empty for DAY_DISCUSSION
                });
            } else {
                // Update game with the modified queue but stay in WELCOME state
                logger.debug(`🎭 WELCOME: ${newQueue.length} bots remaining in introduction queue for game ${gameId}`);
                await db.collection('games').doc(gameId).update({
                    gameStateParamQueue: newQueue
                });
            }
    
            // Return the updated game state with messages
            const updatedGame = await getGame(gameId) as Game;
            return { game: updatedGame, messages: [savedGmMessage, savedBotMessage] };
        } catch (error) {
            logger.error('Error in welcome function:', { error, gameId });
            throw error;
        }
    }

    async function talkToAllImpl(gameId: string, userMessage: string): Promise<GameActionResponse> {
        // Common authentication and validation
        const session = await auth();
        if (!session || !session.user?.email) {
            throw new Error('Not authenticated');
        }
        // Every bot that answers reads this message, so its length is multiplied
        // by the table size before it is billed.
        userMessage = clampUserText(userMessage, INPUT_LIMITS.chatMessage);
        if (!db) {
            throw new Error('Firestore is not initialized');
        }
    
        // Fetch the current game
        const game = await getGame(gameId);
        if (!game) {
            throw new Error('Game not found');
        }
    
        await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });
    
        // Tolerant of stale calls: the game may have advanced (e.g. to VOTE)
        // while this request was in flight — re-sync the client, don't error.
        const isAfterGameDiscussion = game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION;
        if (game.gameState !== GAME_STATES.DAY_DISCUSSION && !isAfterGameDiscussion) {
            return staleActionNoOp('talkToAll', `game is in ${game.gameState}, not a discussion state`, game);
        }

        // One-shot "Retry with different model" override: consume it now so it applies
        // to exactly this request (it stays on the in-memory game object).
        await consumeModelOverride(gameId, game);

        try {
            let newMessages: GameMessage[] = [];

            // The caller's own character (app/api/game-seats.ts). In a solo game that is
            // the human player and the host, as it always was.
            const seat = actingSeat(game, session.user.email);
            const shared = isSharedGame(game);
            const queueBusy = game.gameStateProcessQueue.length > 0;

            // Case 1: a person says something. With an empty queue the message also picks
            // the bots that answer. In a shared game the chat is never locked: a message
            // sent while bots are talking is saved and read by the bots still to come.
            if (userMessage && (!queueBusy || shared)) {
                if (shared && !isAfterGameDiscussion && !isPlayerAlive(game, seat.character)) {
                    return staleActionNoOp('talkToAll', `${seat.character} is dead and cannot speak`, game);
                }
                if (shared) {
                    // One message per SEND_COOLDOWN_MS per player: nothing is saved, the
                    // composer keeps the draft. The stamp is written before the screening
                    // call, so a refused message counts too.
                    const now = Date.now();
                    const left = sendCooldownLeft(seat.lastMessageAt, now);
                    if (left > 0) {
                        return { game, messages: [], rejected: { reason: 'cooldown', message: sendCooldownMessage(left) } };
                    }
                    // A uid is 'u_' + hex (app/utils/firebase-uid.ts), so the dotted path is safe.
                    await db.collection('games').doc(gameId).update({[`seats.${seat.uid}.lastMessageAt`]: now});
                }
                const handled = await handleHumanPlayerMessage(gameId, game, userMessage, session.user.email, seat.character, !queueBusy);
                if (handled.rejected) {
                    // Nothing was saved and no bot was queued: the game is exactly as it was.
                    return { game, messages: [], rejected: handled.rejected };
                }
                newMessages = handled.messages;
            }
            // Case 2: Process next bot in queue. The host's screen runs the table; a
            // second screen asking would make the same bot answer twice.
            else if (queueBusy) {
                if (!seat.host) {
                    return staleActionNoOp('talkToAll', 'only the host runs the bots', game);
                }
                // One request per bot's turn (app/api/turn-lock.ts): a second one, from a
                // reloaded page or a second tab, waits and then finds the queue moved on.
                const lock = await acquireTurnLock(gameId);
                if (!lock) {
                    return staleActionNoOp('talkToAll', 'another request is still running this turn', game);
                }
                try {
                    const current = lock.waited ? await getGame(gameId) : game;
                    const stillTalking = current
                        && (current.gameState === GAME_STATES.DAY_DISCUSSION || current.gameState === GAME_STATES.AFTER_GAME_DISCUSSION)
                        && current.gameStateProcessQueue.length > 0;
                    if (stillTalking) {
                        newMessages = await processNextBotInQueue(gameId, current, session.user.email);
                    }
                } finally {
                    await releaseTurnLock(gameId, lock);
                }
            }

            // Get updated game state
            const updatedGame = await getGame(gameId) as Game;

            // Check if we should auto-trigger voting (only during DAY_DISCUSSION, not AFTER_GAME_DISCUSSION)
            if (!isAfterGameDiscussion && shouldTriggerAutoVote(updatedGame)) {
                logger.info('🗳️ AUTO-VOTE TRIGGERED: Message threshold reached, starting voting phase', { gameId });
                // Trigger voting by transitioning to VOTE state
                const allPlayers = alivePlayerNames(updatedGame);
                const shuffledPlayers = [...allPlayers].sort(() => Math.random() - 0.5);

                await db.collection('games').doc(gameId).update({
                    gameState: GAME_STATES.VOTE,
                    gameStateProcessQueue: shuffledPlayers,
                    gameStateParamQueue: []
                });

                return { game: await getGame(gameId) as Game, messages: newMessages };
            } else if (isAfterGameDiscussion && shouldTriggerAutoVote(updatedGame)) {
                logger.info('🛑 DISCUSSION LIMIT REACHED (After Game): Stopping auto-responses', { gameId });
                // Stop further discussion by clearing the queue
                await db.collection('games').doc(gameId).update({
                    gameStateProcessQueue: []
                });
                return { game: await getGame(gameId) as Game, messages: newMessages };
            }

            return { game: updatedGame, messages: newMessages };
        } catch (error) {
            logger.error('Error in talkToAll function:', { error, gameId });
            throw error;
        }
    }

async function keepBotsGoingImpl(gameId: string): Promise<GameActionResponse> {
    // Common authentication and validation
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Fetch the current game
    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // Tolerant of stale calls: no-op and re-sync if the game advanced or bots
    // are already talking (double-clicked "Go on").
    const isAfterGameDiscussion = game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION;
    if (game.gameState !== GAME_STATES.DAY_DISCUSSION && !isAfterGameDiscussion) {
        return staleActionNoOp('keepBotsGoing', `game is in ${game.gameState}, not a discussion state`, game);
    }

    // Only proceed if no bots are currently in queue; a non-empty queue means the
    // intent is already satisfied and the client's auto-processing will drain it.
    if (game.gameStateProcessQueue.length > 0) {
        return staleActionNoOp('keepBotsGoing', 'bots are already in the conversation queue', game);
    }

    // Check if we should auto-trigger voting instead of continuing discussion (only during DAY_DISCUSSION)
    if (!isAfterGameDiscussion && shouldTriggerAutoVote(game)) {
        console.log('🗳️ AUTO-VOTE TRIGGERED in keepBotsGoing: Message threshold reached, starting voting phase');
        // Trigger voting by transitioning to VOTE state
        const allPlayers = alivePlayerNames(game);
        const shuffledPlayers = [...allPlayers].sort(() => Math.random() - 0.5);

        await db.collection('games').doc(gameId).update({
            gameState: GAME_STATES.VOTE,
            gameStateProcessQueue: shuffledPlayers,
            gameStateParamQueue: []
        });

        return { game: await getGame(gameId) as Game, messages: [] };
    }

    try {
        const apiKeys = await getApiKeysForUser(session.user.email);

        // Ensure day activity counter is initialized for backward compatibility
        await ensureDayActivityCounter(gameId);

        // One-shot "Retry with different model" override (e.g. after a GM selection
        // failure): consume it now so it applies to exactly this request.
        await consumeModelOverride(gameId, game);

        // Ask the GM which bots should continue the conversation (without human input)
        const selectedBots = await selectRespondingBots(game, apiKeys, session.user.email)
            .catch(error => { throw markSelectionFailure(error); });

        await db.collection('games').doc(gameId).update({
            gameStateProcessQueue: selectedBots
        });

        // Return updated game state (no visible messages — selection is hidden debug message)
        return { game: await getGame(gameId) as Game, messages: [] };
    } catch (error) {
        console.error('Error in keepBotsGoing function:', error);
        throw error;
    }
}

/**
 * Manually select bots to respond in the discussion.
 * This bypasses the Game Master AI selection and directly sets the queue.
 */
async function manualSelectBotsImpl(gameId: string, selectedBots: string[]): Promise<GameActionResponse> {
    const session = await auth();
    if (!session?.user?.email) {
        throw new Error('Unauthorized: No session found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email);

    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    // Tolerant of stale calls: the selection dialog may have been confirmed
    // after the game advanced or another selection landed — re-sync, don't error.
    if (game.gameState !== GAME_STATES.DAY_DISCUSSION && game.gameState !== GAME_STATES.AFTER_GAME_DISCUSSION) {
        return staleActionNoOp('manualSelectBots', `game is in ${game.gameState}, not a discussion state`, game);
    }

    if (game.gameStateProcessQueue.length > 0) {
        return staleActionNoOp('manualSelectBots', 'bots are already responding', game);
    }

    // Validate selected bots
    if (selectedBots.length < BOT_SELECTION_CONFIG.MIN || selectedBots.length > BOT_SELECTION_CONFIG.MAX) {
        throw new Error(`Must select between ${BOT_SELECTION_CONFIG.MIN} and ${BOT_SELECTION_CONFIG.MAX} bots`);
    }

    // Validate that all selected names are valid alive bots (not human, not dead)
    const aliveBotNames = aiBots(game).filter(b => b.isAlive).map(b => b.name);
    for (const name of selectedBots) {
        if (isHumanName(game, name)) {
            throw new Error('Cannot select human player');
        }
        if (!aliveBotNames.includes(name)) {
            throw new Error(`Invalid bot selection: ${name} is not an alive bot`);
        }
    }

    // Update game state with selected bots queue
    await db.collection('games').doc(gameId).update({
        gameStateProcessQueue: selectedBots
    });

    return { game: await getGame(gameId) as Game, messages: [] };
}

export const manualSelectBots = withGameErrorHandling(manualSelectBotsImpl);

/**
 * Handle the case when a human player initiates a discussion.
 * Saves the human message and selects bots to respond.
 * @private
 */
async function handleHumanPlayerMessage(
    gameId: string,
    game: Game,
    userMessage: string,
    userEmail: string,
    authorName: string,
    selectBots: boolean,
): Promise<{ messages: GameMessage[]; rejected?: GameActionResponse['rejected'] }> {
    const apiKeys = await getApiKeysForUser(userEmail);

    // Content screen (Jev) before the message is saved or reaches any provider. In monitor
    // mode it only records a verdict; in enforce mode a would-block verdict rejects the
    // message here — nothing written, the client keeps the draft and shows the reason.
    const screen = await screenHumanInput({
        source: 'chat', text: userMessage, userEmail, apiKeys, gameId, day: game.currentDay,
    });
    if (screen.blocked) {
        return { messages: [], rejected: { reason: screen.reason ?? 'score', message: screen.message! } };
    }

    // Save the user's message to chat
    const userChatMessage: GameMessage = {
        id: null,
        recipientName: RECIPIENT_ALL,
        authorName,
        msg: userMessage,
        messageType: MessageType.HUMAN_PLAYER_MESSAGE,
        day: game.currentDay,
        timestamp: Date.now(),
        // Kept on the message when the screen disliked it: marks the likely cause if a model
        // later refuses the day (app/utils/content-hide.ts).
        ...(isSuspectVerdict(screen.verdict) ? { contentVerdict: screen.verdict } : {}),
    };

    // Persist the human's message FIRST, before the GM selection call. Previously
    // it was only saved after validation, so any selection failure forced the user
    // to retype their message.
    const savedUserMessage = await addMessageToChatAndSaveToDb(userChatMessage, gameId);
    if (!selectBots) {
        // Bots are already talking: the message is plain chat for those still to come.
        return { messages: [savedUserMessage] };
    }

    // Ensure day activity counter is initialized for backward compatibility
    await ensureDayActivityCounter(gameId);

    // Ask the GM which bots should respond. selectRespondingBots reads the saved
    // day messages (including the message just persisted above), clamps invalid
    // names, and enforces BOT_SELECTION_CONFIG.MIN — so we never set an empty queue.
    let selectedBots: string[];
    try {
        selectedBots = await selectRespondingBots(game, apiKeys, userEmail);
    } catch (error) {
        // The message is already in the chat: it goes back with the error, so the sender's
        // box is emptied and nobody sends it a second time.
        throw markSelectionFailure(error, [savedUserMessage]);
    }

    // Update game state with selected bots queue
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    // Two people can send at the same moment: only the first selection fills the queue,
    // the other message stays plain chat (one routing call spent for nothing).
    const gameRef = db.collection('games').doc(gameId);
    await db.runTransaction(async tx => {
        const queue = (await tx.get(gameRef)).data()?.gameStateProcessQueue;
        if (Array.isArray(queue) && queue.length > 0) return;
        tx.update(gameRef, { gameStateProcessQueue: selectedBots });
    });

    // Return the human player message (selection message is hidden/debug, not shown in chat)
    return { messages: [savedUserMessage] };
}

/**
 * Process the next bot in the queue to generate a response.
 * @private
 */
async function processNextBotInQueue(
    gameId: string,
    game: Game,
    userEmail: string
): Promise<GameMessage[]> {
    // Get the first bot from queue
    const botName = game.gameStateProcessQueue[0];
    const newQueue = game.gameStateProcessQueue.slice(1);
    if (isHumanName(game, botName)) {
        // A person is never asked by the table: drop the name and go on
        // Update queue
        if (!db) {
            throw new Error('Firestore is not initialized');
        }
        await db.collection('games').doc(gameId).update({
            gameStateProcessQueue: newQueue
        });
        return [];
    }

    // Find the bot
    const bot = game.bots.find(b => b.name === botName);
    if (!bot) {
        throw new Error(`Bot ${botName} not found in game`);
    }

    // Calculate voting progress for the bot
    const threshold = calculateAutoVoteThreshold(game);
    const currentMessages = getTotalDayMessages(game);
    const progressPct = threshold > 0 ? Math.min(Math.round((currentMessages / threshold) * 100), 100) : 0;

    // Create the game master command message
    const gmMessage: GameMessage = {
        id: null,
        recipientName: bot.name,
        authorName: GAME_MASTER,
        msg: format(GM_COMMAND_REPLY_TO_DISCUSSION, {
            bot_name: bot.name,
            messages_used: String(currentMessages),
            messages_total: String(Math.round(threshold)),
            vote_progress_pct: `${progressPct}%`
        }),
        messageType: MessageType.GM_COMMAND,
        day: game.currentDay,
        timestamp: Date.now()
    };

    // Get messages for this bot (ALL + direct) using the optimized query
    const botMessages = await getBotMessages(gameId, bot.name, game.currentDay);

    // Get bot's response
    const apiKeys = await getApiKeysForUser(userEmail);

    const botPrompt = buildBotSystemPrompt(bot, game);

    const replyModel = getEffectiveModel(game, bot.name, bot.aiType);
    const agent = AgentFactory.createAgent(bot.name, botPrompt, replyModel.aiType, apiKeys, replyModel.enableThinking);
    agent.gameId = gameId;
    agent.userId = userEmail;
    // The turn tail (state lists, role status, reminder, how to answer) rides on the command:
    // it closes the command's block now and is saved with it, so the bot's next call
    // replays exactly what this one sent (the provider prompt cache matches on that).
    gmMessage.turnTail = buildBotTurnTail(bot, game, 'table');
    const history = convertToAIMessages(bot.name, [...botMessages, gmMessage], replaysOwnTurnsAsJson(replyModel.aiType));
    const [botReply, thinking, tokenUsage, thinkingSignature] = await askBotText(agent, history, replyModel.aiType);
    if (!botReply) {
        throw new BotResponseError(
            'Bot failed to respond to discussion',
            `Bot ${bot.name} did not respond to discussion prompt`,
            { botName: bot.name, aiType: bot.aiType, action: 'discussion_reply' },
            true
        );
    }
    const botMessage: GameMessage = {
        id: null,
        recipientName: RECIPIENT_ALL,
        authorName: bot.name,
        msg: { reply: botReply, thinking: thinking || "", ...getProviderSignatureFields(replyModel.aiType, thinkingSignature) },
        messageType: MessageType.BOT_ANSWER,
        day: game.currentDay,
        timestamp: Date.now(),
        cost: tokenUsage?.costUSD
    };

    // Bill before persisting: a refused charge (balance too low) must leave no
    // half-saved turn behind, or every Retry duplicates the reply in the chat.
    if (tokenUsage) {
        await recordBotTokenUsage(gameId, bot.name, tokenUsage, userEmail);
    }

    // Save the game master command to the database first
    const savedGmMessage = await addMessageToChatAndSaveToDb(gmMessage, gameId);

    // Then save the bot's response
    const savedBotMessage = await addMessageToChatAndSaveToDb(botMessage, gameId);

    // Increment day activity counter for the bot
    await incrementDayActivity(gameId, bot.name, game.currentDay);

    // Update queue — re-read from Firestore to respect cancellation
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const freshGame = await getGame(gameId);
    // Only advance the queue if it is still OUR turn at the head. A bare
    // length-0 check missed the case where the queue was cancelled AND a new
    // round repopulated it with different bots — writing our stale newQueue
    // would then clobber the fresh round. Requiring the head to still equal
    // botName covers both: an empty queue (cancel) and a queue that has since
    // moved on to a different player.
    if (freshGame && freshGame.gameStateProcessQueue[0] === botName) {
        await db.collection('games').doc(gameId).update({
            gameStateProcessQueue: newQueue
        });
    } else {
        logger.info(`Queue changed while processing bot ${botName} (no longer at head), not overwriting`, { gameId });
    }

    return [savedGmMessage, savedBotMessage];
}

async function voteImpl(gameId: string): Promise<GameActionResponse> {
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

    console.log('🔍 VOTE FUNCTION CALLED:', {
        gameId,
        gameState: game.gameState,
        queueLength: game.gameStateProcessQueue.length,
        queue: game.gameStateProcessQueue,
        timestamp: new Date().toISOString(),
        userEmail: session.user.email
    });

    try {
        // The host's screen runs the vote: starting it, asking each bot, closing it. From
        // any other seat this call changes nothing (a person votes with humanPlayerVote).
        if (!actingSeat(game, session.user.email).host) {
            return staleActionNoOp('vote', 'only the host runs the vote', game);
        }

        // Mode 1: DAY_DISCUSSION state - Initialize voting
        if (game.gameState === GAME_STATES.DAY_DISCUSSION) {
            // Bots still queued to speak: starting the vote now would wipe their
            // queue mid-conversation. Only reachable via a race/stale client —
            // the UI hides the Vote button while the queue is non-empty.
            if (game.gameStateProcessQueue.length > 0) {
                return staleActionNoOp('vote', 'discussion queue is not empty yet', game);
            }

            // Clean the queues
            const gameStateProcessQueue: string[] = [];
            const gameStateParamQueue: string[] = [];
            
            // Everybody alive votes, humans and bots
            const allPlayers = alivePlayerNames(game);
            
            // Shuffle the list
            const shuffledPlayers = [...allPlayers].sort(() => Math.random() - 0.5);
            
            // Update game state
            await db.collection('games').doc(gameId).update({
                gameState: GAME_STATES.VOTE,
                gameStateProcessQueue: shuffledPlayers,
                gameStateParamQueue: gameStateParamQueue
            });

            return { game: await getGame(gameId) as Game, messages: [] };
        }
        
        // Mode 2: VOTE state - Process voting
        else if (game.gameState === GAME_STATES.VOTE) {
            // Check if queue is empty
            if (game.gameStateProcessQueue.length === 0) {
                console.log('🎯 VOTE FUNCTION: Empty queue detected, transitioning to VOTE_RESULTS:', {
                    gameId,
                    gameState: game.gameState,
                    queueLength: game.gameStateProcessQueue.length,
                    timestamp: new Date().toISOString()
                });
                
                // Validate the accumulated tally BEFORE transitioning, so a corrupt
                // blob surfaces an error without leaving the game stuck in VOTE_RESULTS.
                const votingResults: Record<string, number> = game.gameStateParamQueue.length > 0
                    ? parseVoteTally(game.gameStateParamQueue[0])
                    : {};

                // Transition to VOTE_RESULTS state
                await db.collection('games').doc(gameId).update({
                    gameState: GAME_STATES.VOTE_RESULTS
                });

                console.log('✅ VOTE FUNCTION: Successfully updated game state to VOTE_RESULTS');
                console.log('📊 VOTE FUNCTION: Parsed voting results:', votingResults);

                // Get updated game state
                const updatedGame = await getGame(gameId) as Game;
                
                // Generate GM message with voting results
                const resultsMessage = generateVotingResultsMessage(votingResults, updatedGame);
                console.log('📝 VOTE FUNCTION: Generated results message:', resultsMessage);
                
                // Create and save GM message
                const voteResultMessages: GameMessage[] = [];
                const gmMessage: GameMessage = {
                    id: null, // Will be generated by Firestore
                    recipientName: RECIPIENT_ALL,
                    authorName: GAME_MASTER,
                    msg: { story: resultsMessage },
                    messageType: MessageType.GAME_STORY,
                    day: updatedGame.currentDay,
                    timestamp: Date.now(),
                };
                voteResultMessages.push(await addMessageToChatAndSaveToDb(gmMessage, gameId));
                
                console.log('✅ VOTE FUNCTION: Successfully saved GM results message');
                
                // ELIMINATION LOGIC: Process elimination after everyone has voted
                if (Object.keys(votingResults).length > 0) {
                    const eliminatedPlayer = selectEliminatedPlayer(votingResults, humanNames(updatedGame))!;
                    let eliminatedRole: string;
                    let isHumanEliminated = false;

                    // Determine if eliminated player is human
                    if (eliminatedPlayer === updatedGame.humanPlayerName) {
                        isHumanEliminated = true;
                        eliminatedRole = updatedGame.humanPlayerRole;
                    } else {
                        // Find the bot and get their role
                        const eliminatedBot = updatedGame.bots.find(bot => bot.name === eliminatedPlayer);
                        if (eliminatedBot) {
                            eliminatedRole = eliminatedBot.role;
                        } else {
                            console.error(`Could not find eliminated player: ${eliminatedPlayer}`);
                            eliminatedRole = 'unknown';
                        }
                    }
                    
                    // Generate elimination message
                    const eliminationMessage = generateEliminationMessage(eliminatedPlayer, eliminatedRole, updatedGame);

                    // Parse individual votes from gameStateParamQueue[1]
                    let savedIndividualVotes: IndividualVote[] = [];
                    if (updatedGame.gameStateParamQueue.length > 1) {
                        savedIndividualVotes = parseIndividualVotes(updatedGame.gameStateParamQueue[1]);
                    }

                    // Create voting history entry
                    const votingDayResult: VotingDayResult = {
                        day: updatedGame.currentDay,
                        voteCounts: votingResults,
                        votes: savedIndividualVotes,
                        eliminatedPlayer: eliminatedPlayer || null,
                        eliminatedPlayerRole: eliminatedRole || null
                    };
                    const existingVotingHistory = updatedGame.votingHistory || [];
                    const updatedVotingHistory = [...existingVotingHistory, votingDayResult];

                    // Create and save elimination message
                    const eliminationGmMessage: GameMessage = {
                        id: null,
                        recipientName: RECIPIENT_ALL,
                        authorName: GAME_MASTER,
                        msg: { story: eliminationMessage },
                        messageType: MessageType.GAME_STORY,
                        day: updatedGame.currentDay,
                        timestamp: Date.now(),
                    };
                    voteResultMessages.push(await addMessageToChatAndSaveToDb(eliminationGmMessage, gameId));

                    // Update game state based on elimination
                    const otherHumansLive = livingHumanNames(updatedGame).some(name => name !== eliminatedPlayer);
                    if (isHumanEliminated && otherHumansLive) {
                        // The first human is out and other people play on: record the
                        // death, then see whether it decided the game.
                        await db.collection('games').doc(gameId).update({
                            humanPlayerIsAlive: false,
                            votingHistory: updatedVotingHistory
                        });
                        const tempGame = { ...updatedGame, humanPlayerIsAlive: false, votingHistory: updatedVotingHistory };
                        const endCheck = checkGameEndConditions(tempGame);
                        if (endCheck.isEnded) {
                            const gameEndMessage: GameMessage = {
                                id: null,
                                recipientName: RECIPIENT_ALL,
                                authorName: GAME_MASTER,
                                msg: { story: endCheck.reason || 'Game has ended!' },
                                messageType: MessageType.GAME_STORY,
                                day: updatedGame.currentDay,
                                timestamp: Date.now(),
                            };
                            voteResultMessages.push(await addMessageToChatAndSaveToDb(gameEndMessage, gameId));
                            await db.collection('games').doc(gameId).update({
                                gameState: GAME_STATES.GAME_OVER
                            });
                        }
                    } else if (isHumanEliminated) {
                        // Human eliminated: record the death and set game state to GAME_OVER
                        await db.collection('games').doc(gameId).update({
                            gameState: GAME_STATES.GAME_OVER,
                            humanPlayerIsAlive: false,
                            votingHistory: updatedVotingHistory
                        });
                        console.log('🎮 ELIMINATION: Human player eliminated, game over');
                    } else {
                        // Bot eliminated: set Bot.isAlive = false and track elimination day
                        const updatedBots = updatedGame.bots.map(bot =>
                            bot.name === eliminatedPlayer
                                ? { ...bot, isAlive: false, eliminationDay: updatedGame.currentDay }
                                : bot
                        );
                        
                        await db.collection('games').doc(gameId).update({
                            bots: updatedBots,
                            votingHistory: updatedVotingHistory
                        });
                        console.log(`🤖 ELIMINATION: Bot ${eliminatedPlayer} eliminated`);

                        // Check for game end conditions after updating bots
                        const tempGame = { ...updatedGame, bots: updatedBots, votingHistory: updatedVotingHistory };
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
                                day: updatedGame.currentDay,
                                timestamp: Date.now(),
                            };
                            voteResultMessages.push(await addMessageToChatAndSaveToDb(gameEndMessage, gameId));

                            // Update game state to GAME_OVER
                            await db.collection('games').doc(gameId).update({
                                gameState: GAME_STATES.GAME_OVER
                            });
                        }
                    }
                    
                    console.log('✅ ELIMINATION: Successfully processed elimination logic');
                }
                
                // Get final updated game state
                const finalGame = await getGame(gameId) as Game;
                console.log('✅ VOTE FUNCTION: Successfully completed voting and elimination, returning final game');
                return { game: finalGame, messages: voteResultMessages };
            }
            
            // Get the first name from queue
            const currentVoter = game.gameStateProcessQueue[0];
            
            // A person at the head: their own screen shows the vote form (humanPlayerVote)
            if (isHumanName(game, currentVoter)) {
                return { game, messages: [] };
            }
            
            // Find the bot
            const bot = game.bots.find(b => b.name === currentVoter);
            if (!bot) {
                throw new Error(`Bot ${currentVoter} not found in game`);
            }
            
            // Process the bot's vote using simple sequential operations
            console.log(`Processing vote for bot ${bot.name}`);
            
            // Get current game state
            const currentGame = await getGame(gameId) as Game;
            
            // Idempotency check: Verify this bot is still in the queue
            if (!currentGame.gameStateProcessQueue.includes(currentVoter)) {
                console.log(`Bot ${currentVoter} already processed, skipping`);
                return { game: currentGame, messages: [] };
            }
            
            // Voting closed while this request was queued — nothing written yet,
            // so the un-cast vote is simply moot.
            if (currentGame.gameState !== GAME_STATES.VOTE) {
                return staleActionNoOp('vote', `game state changed during processing: ${currentGame.gameState}`, currentGame);
            }

            // One-shot "Retry with different model" override: consume it now so it applies
            // to exactly this vote request (it stays on the in-memory currentGame).
            await consumeModelOverride(gameId, currentGame);


            // Get all alive players for voting options
            const voteTargets = alivePlayerNames(currentGame).filter(name => name !== bot.name);
            
            if (voteTargets.length === 0) {
                throw new Error('No valid voting targets available');
            }
            
            // Get API keys and create bot agent
            const apiKeys = await getApiKeysForUser(session.user!.email!);
            
            const botPrompt = buildBotSystemPrompt(bot, currentGame);

            // Build the strict candidate list and (for werewolves) a teammate reminder
            // injected directly into the vote command so the bot copies a name verbatim.
            const validTargetsList = voteTargets.map(n => `- ${n}`).join("\n");
            const aliveWerewolfTeammates = bot.role === GAME_ROLES.WEREWOLF
                ? [
                    ...currentGame.bots
                        .filter(b => b.role === GAME_ROLES.WEREWOLF && b.isAlive && b.name !== bot.name)
                        .map(b => b.name),
                    ...(currentGame.humanPlayerRole === GAME_ROLES.WEREWOLF && currentGame.humanPlayerIsAlive !== false
                        ? [currentGame.humanPlayerName]
                        : [])
                ]
                : [];
            const werewolfVoteNote = aliveWerewolfTeammates.length > 0
                ? `\n**WEREWOLF NOTE — your fellow Werewolves still alive:** ${aliveWerewolfTeammates.join(', ')}. Voting for a teammate is allowed ONLY when it is clearly strategic (e.g., to blend in when the table is already piling on them). Otherwise, do NOT vote for them.`
                : "";
            
            const voteModel = getEffectiveModel(currentGame, bot.name, bot.aiType);
            const agent = AgentFactory.createAgent(bot.name, botPrompt, voteModel.aiType, apiKeys, voteModel.enableThinking);
            agent.gameId = gameId;
            agent.userId = session.user!.email!;

            // Compute voting position info
            const totalVoters = alivePlayerNames(currentGame).length;
            const votePosition = totalVoters - currentGame.gameStateProcessQueue.length + 1;

            // One-shot hint from a user-triggered Retry explaining why the previous vote was
            // rejected (a dead/unknown name, or the bot voting for itself). Null on a first
            // attempt and on "Retry with different model"; cleared in Firestore as it is read.
            const voteRetryHint = await consumeRetryHint(gameId, currentGame, bot.name);

            // Create the voting command message
            const gmMessage: GameMessage = {
                id: null,
                recipientName: bot.name,
                authorName: GAME_MASTER,
                msg: format(BOT_VOTE_PROMPT, { bot_name: bot.name, vote_position: String(votePosition), total_voters: String(totalVoters), valid_targets: validTargetsList, werewolf_vote_note: werewolfVoteNote })
                    + (voteRetryHint ? `\n\n${voteRetryHint}` : ''),
                messageType: MessageType.GM_COMMAND,
                day: currentGame.currentDay,
                timestamp: Date.now()
            };
            
            // Get messages for this bot
            const botMessages = await getBotMessages(gameId, bot.name, currentGame.currentDay);
            
            // The turn tail (state lists, role status, reminder, how to answer) rides on the command:
            // it closes the command's block now and is saved with it, so the bot's next call
            // replays exactly what this one sent (the provider prompt cache matches on that).
            gmMessage.turnTail = buildBotTurnTail(bot, currentGame, 'vote');
            const history = convertToAIMessages(bot.name, [...botMessages, gmMessage], replaysOwnTurnsAsJson(voteModel.aiType));
            
            let voteResponse: any;
            let thinking: string;
            let tokenUsage: any;
            let thinkingSignature: string | undefined;
            try {
                // The shared answer schema (bot-turn.ts), read back into the vote's stored shape
                let voteAnswer;
                [voteAnswer, thinking, tokenUsage, thinkingSignature] = await askBotChoice(agent, history);
                voteResponse = voteAnswer ? { who: voteAnswer.target ?? '', why: voteAnswer.comment ?? '' } : null;
            } catch (error) {
                // Handle specific model errors by using their message
                if (error instanceof ModelError) {
                    throw new BotResponseError(
                        error.message, // Use the error's message directly
                        `Bot ${bot.name} (${bot.aiType}) encountered an error during voting`,
                        { botName: bot.name, aiType: bot.aiType, action: 'vote', originalError: error.constructor.name },
                        true
                    );
                }
                // Re-throw other errors as-is
                throw error;
            }
            
            if (!voteResponse) {
                throw new BotResponseError(
                    'Bot failed to cast vote',
                    `Bot ${bot.name} did not respond to voting prompt`,
                    { botName: bot.name, aiType: bot.aiType, action: 'vote' },
                    true
                );
            }
            
            // Repair a name that starts right and trails into garbage (see target-resolution.ts).
            voteResponse.who = normalizeTargetName(voteResponse.who, voteTargets, {
                gameId, botName: bot.name, model: bot.aiType, action: 'vote'
            });

            // Validate the vote target is alive and valid
            if (!voteTargets.includes(voteResponse.who)) {
                // Voting for yourself is never legal, so it gets its own explanation — the generic
                // "not on the list" wording reads as a typo and doesn't state the actual rule.
                const explanation = voteResponse.who === bot.name
                    ? selfSelectionExplanation('vote for', voteTargets)
                    : invalidTargetExplanation(voteResponse.who, voteTargets);
                throw new BotResponseError(
                    `Invalid vote target: ${voteResponse.who}`,
                    `Bot ${bot.name} attempted to vote for an invalid target. Valid targets: ${voteTargets.join(', ')}`,
                    { botName: bot.name, aiType: bot.aiType, action: 'vote', invalidTarget: voteResponse.who },
                    true,
                    explanation
                );
            }
            
            // The model call above can take a minute or more, and the pre-call checks
            // do not survive it: a page reload mid-call fires a second vote() for the
            // same bot, and whichever finishes last would write its queue snapshot over
            // whatever happened meanwhile. Seen 2026-09-16 (dracula game): two late votes
            // for Lucy landed after the night had begun and replaced the night queues
            // with the vote tally, so the night processor looked for a bot named
            // `{"Quincey":4,...}` and the game was stuck. Re-read and persist only if
            // voting is still open AND this bot is still the one at the head.
            const gameAfterAsk = await getGame(gameId) as Game;
            if (gameAfterAsk.gameState !== GAME_STATES.VOTE || gameAfterAsk.gameStateProcessQueue[0] !== bot.name) {
                // The provider still served (and charged for) this reply; bill it, save nothing.
                if (tokenUsage) {
                    await recordBotTokenUsage(gameId, bot.name, tokenUsage, session.user.email);
                }
                return staleActionNoOp(
                    'vote',
                    `${bot.name}'s vote arrived after the queue moved on (state ${gameAfterAsk.gameState}, head ${gameAfterAsk.gameStateProcessQueue[0] ?? 'empty'})`,
                    gameAfterAsk
                );
            }

            // Update voting results in gameStateParamQueue (as a map of names to vote counts).
            // Read from the fresh doc: the human's vote may have landed since currentGame was read.
            let votingResults: Record<string, number> = {};
            if (gameAfterAsk.gameStateParamQueue.length > 0) {
                votingResults = parseVoteTally(gameAfterAsk.gameStateParamQueue[0]);
            }

            // Track individual votes in gameStateParamQueue[1]
            let individualVotes: IndividualVote[] = [];
            if (gameAfterAsk.gameStateParamQueue.length > 1) {
                individualVotes = parseIndividualVotes(gameAfterAsk.gameStateParamQueue[1]);
            }

            // Add this vote
            votingResults[voteResponse.who] = (votingResults[voteResponse.who] || 0) + 1;
            individualVotes.push({
                voter: bot.name,
                target: voteResponse.who,
                reason: voteResponse.why,
                order: individualVotes.length + 1
            });

            // Save the vote as a message
            const voteMessage: GameMessage = {
                id: null,
                recipientName: RECIPIENT_ALL,
                authorName: bot.name,
                msg: {
                    who: voteResponse.who,
                    why: voteResponse.why,
                    thinking: thinking || "",
                    ...getProviderSignatureFields(voteModel.aiType, thinkingSignature)
                },
                messageType: MessageType.VOTE_MESSAGE,
                day: currentGame.currentDay,
                timestamp: Date.now()
            };

            // Bill before persisting: a refused charge (balance too low) must
            // leave no half-saved vote behind, or every Retry duplicates it.
            if (tokenUsage) {
                await recordBotTokenUsage(gameId, bot.name, tokenUsage, session.user.email);
            }

            // Save messages to database sequentially
            const savedGmMsg = await addMessageToChatAndSaveToDb(gmMessage, gameId);
            const savedVoteMsg = await addMessageToChatAndSaveToDb(voteMessage, gameId);

            // Remove the bot from queue and update voting results (head === bot.name was verified above)
            const newQueue = gameAfterAsk.gameStateProcessQueue.slice(1);

            await db.collection('games').doc(gameId).update({
                gameStateProcessQueue: newQueue,
                gameStateParamQueue: [JSON.stringify(votingResults), JSON.stringify(individualVotes)]
            });

            logger.info(`Successfully processed vote for bot ${bot.name}, removed from queue`, { gameId, botName: bot.name });

            // Return updated game state
            return { game: await getGame(gameId) as Game, messages: [savedGmMsg, savedVoteMsg] };
        }
        
        else {
            // Double-fire after the queue drained (e.g. state already moved to
            // VOTE_RESULTS) — re-sync the client instead of erroring.
            return staleActionNoOp('vote', `game is in ${game.gameState}, not DAY_DISCUSSION or VOTE`, game);
        }
    } catch (error) {
        logger.error('Error in vote function:', { error, gameId });
        throw error;
    }
}

async function humanPlayerVoteImpl(gameId: string, targetPlayer: string, reason: string): Promise<GameActionResponse> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    reason = clampUserText(reason, INPUT_LIMITS.voteReason);
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // Tolerant of stale calls: a vote submitted from an outdated modal (state
    // advanced, or turn already consumed) is moot — re-sync, don't error.
    if (game.gameState !== GAME_STATES.VOTE) {
        return staleActionNoOp('humanPlayerVote', `game is in ${game.gameState}, not VOTE`, game);
    }

    // Check if it's the human player's turn to vote
    // The vote is the caller's own character's (app/api/game-seats.ts)
    const voterName = actingSeat(game, session.user.email).character;
    if (game.gameStateProcessQueue.length === 0 || game.gameStateProcessQueue[0] !== voterName) {
        return staleActionNoOp('humanPlayerVote', 'not the human player\'s turn to vote', game);
    }

    // Validate target player is alive and not the voter
    if (targetPlayer === voterName || !alivePlayerNames(game).includes(targetPlayer)) {
        throw new Error('Invalid target player');
    }

    // Content screen on the reason: it is shown to every player and sent in the AI players'
    // prompts. In enforce mode a would-block verdict refuses the vote before anything is written;
    // the modal keeps the draft and shows why. Monitor mode only records.
    const reasonScreen = await screenHumanInput({
        source: 'vote', text: reason, userEmail: session.user.email, apiKeys: await getApiKeysForUser(session.user.email), gameId, day: game.currentDay,
    });
    if (reasonScreen.blocked) {
        return { game, messages: [], rejected: { reason: reasonScreen.reason ?? 'score', message: reasonScreen.message! } };
    }

    try {
        logger.info(`Processing vote for human player ${voterName}`, { gameId, player: voterName, target: targetPlayer });
        
        // Re-read current game state to ensure consistency
        const currentGame = await getGame(gameId);
        if (!currentGame) {
            throw new Error('Game not found');
        }
        
        // Already voted (double-submit): the first request persisted the vote,
        // so this one is an idempotent no-op.
        if (!currentGame.gameStateProcessQueue.includes(voterName)) {
            return staleActionNoOp('humanPlayerVote', 'human player already voted', currentGame);
        }

        // Voting closed while this request was queued — nothing written yet.
        if (currentGame.gameState !== GAME_STATES.VOTE) {
            return staleActionNoOp('humanPlayerVote', `game state changed during processing: ${currentGame.gameState}`, currentGame);
        }
        
        // Update voting results in gameStateParamQueue
        let votingResults: Record<string, number> = {};
        if (currentGame.gameStateParamQueue.length > 0) {
            votingResults = parseVoteTally(currentGame.gameStateParamQueue[0]);
        }

        // Track individual votes in gameStateParamQueue[1]
        let individualVotes: IndividualVote[] = [];
        if (currentGame.gameStateParamQueue.length > 1) {
            individualVotes = parseIndividualVotes(currentGame.gameStateParamQueue[1]);
        }

        // Add this vote
        votingResults[targetPlayer] = (votingResults[targetPlayer] || 0) + 1;
        individualVotes.push({
            voter: voterName,
            target: targetPlayer,
            reason: reason,
            order: individualVotes.length + 1
        });

        // Create the vote message
        const voteMessage: GameMessage = {
            id: null,
            recipientName: RECIPIENT_ALL,
            authorName: voterName,
            msg: {
                who: targetPlayer,
                why: reason
            },
            messageType: MessageType.VOTE_MESSAGE,
            day: currentGame.currentDay,
            timestamp: Date.now(),
            ...(isSuspectVerdict(reasonScreen.verdict) ? { contentVerdict: reasonScreen.verdict } : {}),
        };

        // Save vote message to database using the existing helper function
        const savedVoteMessage = await addMessageToChatAndSaveToDb(voteMessage, gameId);

        // Remove the human player from queue and update voting results
        const newQueue = currentGame.gameStateProcessQueue.slice(1);

        const gameRef = db.collection('games').doc(gameId);
        await gameRef.update({
            gameStateProcessQueue: newQueue,
            gameStateParamQueue: [JSON.stringify(votingResults), JSON.stringify(individualVotes)]
        });
        
        logger.info(`Successfully processed vote for human player ${voterName}, removed from queue`, { gameId });
        
        // Return updated game state. Echo back BOTH blobs exactly as persisted to
        // Firestore (tally + individual votes) so the returned game matches storage.
        return {
            game: {
                ...currentGame,
                gameStateProcessQueue: newQueue,
                gameStateParamQueue: [JSON.stringify(votingResults), JSON.stringify(individualVotes)]
            },
            messages: [savedVoteMessage]
        };
    } catch (error) {
        logger.error('Error in humanPlayerVote function:', { error, gameId });
        throw error;
    }
}

/**
 * The host passes over a person who is at the head of the vote and not voting (a closed
 * laptop must not stall the table): that player abstains, nothing is counted for them.
 * Host only, shared games only, and never the host's own vote. The night has its own,
 * unnamed skip (`skipAbsentNight` in night-actions.ts: the host may not know whose turn it is).
 */
async function skipAbsentVoteImpl(gameId: string): Promise<GameActionResponse> {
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
    const head = game.gameStateProcessQueue[0];
    if (game.gameState !== GAME_STATES.VOTE || !head) {
        return staleActionNoOp('skipAbsentVote', `nobody is voting (${game.gameState})`, game);
    }
    if (!isSharedGame(game) || !isHumanName(game, head) || head === seat.character) {
        return staleActionNoOp('skipAbsentVote', `${head} is not another player's pending vote`, game);
    }

    // Only if that player is still at the head: their vote may arrive at the same moment.
    const gameRef = db.collection('games').doc(gameId);
    const skipped = await db.runTransaction(async tx => {
        const queue = (await tx.get(gameRef)).data()?.gameStateProcessQueue;
        if (!Array.isArray(queue) || queue[0] !== head) return false;
        tx.update(gameRef, { gameStateProcessQueue: queue.slice(1) });
        return true;
    });
    if (skipped) {
        logger.info(`The host skipped ${head}'s vote`, { gameId, player: head });
    }
    return { game: await getGame(gameId) as Game, messages: [] };
}

/**
 * Handles human player's final night action (werewolf, doctor, or detective)
 * NEW LOGIC: This function is only called when human player is the last in gameStateParamQueue
 * and needs to make the final target decision for their role
 */
async function performHumanPlayerNightActionImpl(gameId: string, targetPlayer: string, message: string, actionType?: 'protect' | 'kill'): Promise<GameActionResponse> {
    const session = await auth();
    if (!session || !session.user?.email) {
        throw new Error('Not authenticated');
    }
    message = clampUserText(message, INPUT_LIMITS.nightHint);
    if (!db) {
        throw new Error('Firestore is not initialized');
    }

    const game = await getGame(gameId);
    if (!game) {
        throw new Error('Game not found');
    }

    await ensureUserCanAccessGame(gameId, session.user.email, { gameTier: game.createdWithTier });

    // Tolerant of stale calls: a night action from an outdated modal (night
    // over, or turn already consumed) is moot — re-sync, don't error.
    if (game.gameState !== GAME_STATES.NIGHT) {
        return staleActionNoOp('performHumanPlayerNightAction', `game is in ${game.gameState}, not NIGHT`, game);
    }

    if (game.gameStateProcessQueue.length === 0 || game.gameStateParamQueue.length === 0) {
        return staleActionNoOp('performHumanPlayerNightAction', 'no night actions in progress', game);
    }

    const currentRole = game.gameStateProcessQueue[0];
    const currentPlayer = game.gameStateParamQueue[0];

    // The action is the caller's own character's (app/api/game-seats.ts)
    const actorName = actingSeat(game, session.user.email).character;
    if (currentRole !== playerRole(game, actorName) || currentPlayer !== actorName) {
        return staleActionNoOp('performHumanPlayerNightAction', 'not the human player\'s turn for a night action', game);
    }

    // NEW LOGIC: This function should only be called when human is the last in queue (final action)
    if (game.gameStateParamQueue.length !== 1) {
        throw new Error('Use humanPlayerTalkWerewolves for werewolf coordination phase');
    }

    // Validate target player based on role-specific rules
    const aliveNames = [
        ...(game.humanPlayerIsAlive !== false ? [game.humanPlayerName] : []),
        ...game.bots.filter(bot => bot.isAlive).map(bot => bot.name)
    ];
    
    // Role-specific target validation
    if (currentRole === GAME_ROLES.WEREWOLF) {
        // Werewolves cannot target other werewolves
        const werewolfNames = [
            game.humanPlayerRole === GAME_ROLES.WEREWOLF && game.humanPlayerIsAlive !== false ? game.humanPlayerName : null,
            ...game.bots.filter(bot => bot.isAlive && bot.role === GAME_ROLES.WEREWOLF).map(bot => bot.name)
        ].filter(name => name !== null);
        
        const validTargets = aliveNames.filter(name => !werewolfNames.includes(name));
        if (!validTargets.includes(targetPlayer)) {
            throw new Error(`Invalid werewolf target. Available targets: ${validTargets.join(', ')}`);
        }
    } else if (currentRole === GAME_ROLES.DOCTOR) {
        // Doctor cannot protect the same player two nights in a row
        const previousProtectedTarget = game.previousNightResults?.doctor?.target || null;
        const validTargets = previousProtectedTarget 
            ? aliveNames.filter(name => name !== previousProtectedTarget)
            : aliveNames;
            
        if (!validTargets.includes(targetPlayer)) {
            if (targetPlayer === previousProtectedTarget) {
                throw new Error(`Cannot protect ${targetPlayer} again - you protected them last night. Available targets: ${validTargets.join(', ')}`);
            } else {
                throw new Error(`Invalid doctor target. Available targets: ${validTargets.join(', ')}`);
            }
        }
    } else {
        // Detective and other roles can target any alive player
        if (!aliveNames.includes(targetPlayer)) {
            throw new Error(`Invalid target. Available targets: ${aliveNames.join(', ')}`);
        }
    }

    // Content screen on the narrative hint (skipped when blank): it reaches the Game Master's
    // night-story prompt. Enforce mode refuses it before anything is written; the modal keeps
    // the draft and shows why.
    const hintScreen = await screenHumanInput({
        source: 'night', text: message, userEmail: session.user.email, apiKeys: await getApiKeysForUser(session.user.email), gameId, day: game.currentDay,
    });
    if (hintScreen.blocked) {
        return { game, messages: [], rejected: { reason: hintScreen.reason ?? 'score', message: hintScreen.message! } };
    }

    try {
        // Determine recipient and message type based on role
        let recipient: string;
        let messageType: MessageType;
        
        if (currentRole === GAME_ROLES.WEREWOLF) {
            recipient = RECIPIENT_WEREWOLVES;
            messageType = MessageType.WEREWOLF_ACTION;
        } else if (currentRole === GAME_ROLES.DOCTOR) {
            recipient = RECIPIENT_DOCTOR;
            messageType = MessageType.DOCTOR_ACTION;
        } else if (currentRole === GAME_ROLES.DETECTIVE) {
            recipient = RECIPIENT_DETECTIVE;
            messageType = MessageType.DETECTIVE_ACTION;
        } else if (currentRole === GAME_ROLES.MANIAC) {
            recipient = RECIPIENT_MANIAC;
            messageType = MessageType.MANIAC_ACTION;
        } else {
            // Fallback for other roles
            recipient = RECIPIENT_ALL;
            messageType = MessageType.BOT_ANSWER;
        }

        // Create the night action message with final target decision
        const nightActionMessage: GameMessage = {
            id: null,
            recipientName: recipient,
            authorName: actorName,
            msg: { target: targetPlayer, reasoning: message, ...((currentRole === GAME_ROLES.DOCTOR || currentRole === GAME_ROLES.DETECTIVE) && actionType ? { action_type: actionType } : {}) },
            messageType: messageType,
            day: game.currentDay,
            timestamp: Date.now()
        };
        
        // Save night action message to database
        const savedNightActionMessage = await addMessageToChatAndSaveToDb(nightActionMessage, gameId);
        
        // Update night results with the target (include actionType for doctor's/detective's kill ability)
        const nightResultEntry: Record<string, any> = { target: targetPlayer };
        if ((currentRole === GAME_ROLES.DOCTOR || currentRole === GAME_ROLES.DETECTIVE) && actionType) {
            nightResultEntry.actionType = actionType;
        }
        // Store narrative hint from human player for GM story generation
        if (message.trim()) {
            nightResultEntry.narrativeHint = message.trim();
        }
        const updatedNightResults = {
            ...(game.nightResults || {}),
            [currentRole]: nightResultEntry
        };

        // If doctor or detective used kill ability, mark it as used
        let oneTimeAbilitiesUpdate: Record<string, any> | undefined;
        if (currentRole === GAME_ROLES.DOCTOR && actionType === 'kill') {
            oneTimeAbilitiesUpdate = {
                ...(game.oneTimeAbilitiesUsed || {}),
                doctorKill: true
            };
        } else if (currentRole === GAME_ROLES.DETECTIVE && actionType === 'kill') {
            oneTimeAbilitiesUpdate = {
                ...(game.oneTimeAbilitiesUsed || {}),
                detectiveKill: true
            };
        }

        // Remove current player from param queue (should make it empty)
        const newParamQueue = game.gameStateParamQueue.slice(1);

        // Since this was the last player, move to next role or end night
        let finalUpdates: any = {
            gameStateParamQueue: newParamQueue,
            nightResults: updatedNightResults
        };

        if (oneTimeAbilitiesUpdate) {
            finalUpdates.oneTimeAbilitiesUsed = oneTimeAbilitiesUpdate;
        }

        if (newParamQueue.length === 0) {
            // Current role finished, move to next role or end night
            const newProcessQueue = game.gameStateProcessQueue.slice(1);
            finalUpdates.gameStateProcessQueue = newProcessQueue;

            if (newProcessQueue.length > 0) {
                // Move to next role - import populateParamQueueForRole logic
                const nextRole = newProcessQueue[0];
                const playersWithRole: string[] = [];
                
                // Check bots for next role
                game.bots
                    .filter(bot => bot.isAlive && bot.role === nextRole)
                    .forEach(bot => playersWithRole.push(bot.name));
                
                // Check human player for next role
                if (game.humanPlayerRole === nextRole && game.humanPlayerIsAlive !== false) {
                    playersWithRole.push(game.humanPlayerName);
                }
                
                // For werewolves, duplicate the list if multiple werewolves exist (for coordination phase)
                let nextParamQueue: string[] = [];
                if (nextRole === GAME_ROLES.WEREWOLF && playersWithRole.length > 1) {
                    nextParamQueue = [...playersWithRole, ...playersWithRole];
                } else {
                    nextParamQueue = [...playersWithRole];
                }
                
                // Randomize the order
                finalUpdates.gameStateParamQueue = nextParamQueue.sort(() => Math.random() - 0.5);
            } else {
                // No more roles, keep NIGHT state but with empty queues
                // The frontend will detect this and trigger night summary generation
                // Don't set NIGHT_ENDS here - let endNightWithResults in night-actions.ts handle it
            }
        }
        
        // NEW LOGIC: Calculate intermediate resolvedNightState and save it
        // This ensures we have a running state after the human turn
        const tempGame = { ...game, ...finalUpdates };
        // Ensure nightResults are correctly set in tempGame
        tempGame.nightResults = updatedNightResults;
        
        const intermediateNightState = RoleProcessorFactory.resolveNightState(gameId, tempGame);
        finalUpdates.resolvedNightState = intermediateNightState;

        // Update game state
        await db.collection('games').doc(gameId).update(finalUpdates);
        
        logger.info(`Successfully processed final night action for human player ${actorName} targeting ${targetPlayer}`, { gameId, role: currentRole, target: targetPlayer });
        
        // Return updated game state
        return { game: await getGame(gameId) as Game, messages: [savedNightActionMessage] };
    } catch (error) {
        logger.error('Error in performHumanPlayerNightAction function:', { error, gameId });
        throw error;
    }
}

async function getSuggestionImpl(gameId: string): Promise<string> {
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

    // Tolerant of stale calls: if the game left DAY_DISCUSSION while the
    // request was in flight, return an empty suggestion (caller ignores it).
    if (game.gameState !== GAME_STATES.DAY_DISCUSSION) {
        logger.warn(`STALE_ACTION getSuggestion: game is in ${game.gameState}, not DAY_DISCUSSION`, {
            gameId, function: 'getSuggestion', gameState: game.gameState,
        });
        return '';
    }

    try {
        // Get all messages for the current day to provide context
        const messages = await getGameMessages(gameId);
        const dayMessages = messages.filter(m => m.day === game.currentDay);

        // Filter to only public messages (addressed to ALL) - exclude private messages
        // like werewolf coordination, detective reports, doctor actions, etc.
        const publicDayMessages = dayMessages.filter(m => m.recipientName === RECIPIENT_ALL);

        // Get API keys for the human player
        const apiKeys = await getApiKeysForUser(session.user.email);

        // Create prompt with game context
        const suggestionPrompt = format(HUMAN_SUGGESTION_PROMPT, {
            player_name: actingSeat(game, session.user.email).character,
            players_names: getAlivePlayerNames(game),
            dead_players_names_with_roles: game.bots
                .filter(b => !b.isAlive)
                .map(b => `${b.name} (${b.role})`)
                .join(", ")
        }) + languageInstruction(game.language, 'gm');

        // Use the game master AI to generate suggestion
        assertProviderNotBlocked(game, game.gameMasterAiType);
        const agent = AgentFactory.createAgent('SuggestionBot', suggestionPrompt, game.gameMasterAiType, apiKeys, false);
        // No `gameId` on purpose: a suggestion is the asker's own spend, so the guard before
        // the ask is theirs alone and not the table's (app/utils/bill.ts).
        agent.userId = session.user.email;

        // Convert public day messages to AI format for context
        const history = convertToAIMessages('SuggestionBot', publicDayMessages);
        
        // Get suggestion from AI as plain text
        const [suggestionResponse, , tokenUsage] = await agent.askText(history);

        if (!suggestionResponse) {
            throw new Error('Failed to generate suggestion');
        }

        // Update game master's token usage (since suggestion uses GM AI)
        if (tokenUsage) {
            await recordGameMasterTokenUsage(gameId, tokenUsage, session.user.email, {personal: true});
        }

        return suggestionResponse.trim();
    } catch (error) {
        logger.error('Error in getSuggestion function:', { error, gameId });
        throw error;
    }
}

async function cancelBotResponsesImpl(gameId: string): Promise<GameActionResponse> {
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

    // Only DAY_DISCUSSION and AFTER_GAME_DISCUSSION have a bot reply queue to cancel. A
    // click that lands after the game moved on (the button shows after 10s of processing,
    // the state can flip underneath it) is stale, not an error: no-op, like the other
    // STALE_ACTION cases, instead of a thrown error the player sees as a failure.
    if (game.gameState !== GAME_STATES.DAY_DISCUSSION && game.gameState !== GAME_STATES.AFTER_GAME_DISCUSSION) {
        logger.warn(`STALE_ACTION cancelBotResponses: game is in ${game.gameState}, nothing to cancel`, {
            gameId, function: 'cancelBotResponses', gameState: game.gameState,
        });
        return { game, messages: [] };
    }

    if (game.gameStateProcessQueue.length === 0) {
        // Nothing to cancel
        return { game, messages: [] };
    }

    logger.info(`Cancelling bot responses, clearing ${game.gameStateProcessQueue.length} bots from queue`, { gameId });

    await db.collection('games').doc(gameId).update({
        gameStateProcessQueue: []
    });

    const updatedGame = await getGame(gameId) as Game;
    return { game: updatedGame, messages: [] };
}

// Wrapped exports with error handling
export const welcome = withGameErrorHandling(oneStepAtATime('welcome', getGame, welcomeImpl));
export const talkToAll = withGameErrorHandling(talkToAllImpl);
export const keepBotsGoing = withGameErrorHandling(keepBotsGoingImpl);
export const vote = withGameErrorHandling(oneStepAtATime('vote', getGame, voteImpl));
export const humanPlayerVote = withGameErrorHandling(humanPlayerVoteImpl);
export const skipAbsentVote = withGameErrorHandling(skipAbsentVoteImpl);
export const performHumanPlayerNightAction = withGameErrorHandling(performHumanPlayerNightActionImpl);
export const cancelBotResponses = withGameErrorHandling(cancelBotResponsesImpl);
export const getSuggestion = getSuggestionImpl;
