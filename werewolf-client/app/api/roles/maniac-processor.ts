import { BaseRoleProcessor, NightActionResult, NightState } from "./base-role-processor";
import { registerRoleProcessor } from "./role-processor-factory";
import {
    BotResponseError,
    GAME_MASTER,
    GAME_ROLES,
    GameMessage,
    MessageType,
    RECIPIENT_MANIAC,
    MESSAGE_ROLE
} from "@/app/api/game-models";
import { AgentFactory } from "@/app/ai/agent-factory";
import { addMessageToChatAndSaveToDb, consumeRetryHint, getBotMessages } from "@/app/api/game-actions";
import { getApiKeysForUser } from "@/app/utils/tier-utils";
import { auth } from "@/auth";
import { convertToAIMessages } from "@/app/utils/message-utils";
import { BOT_MANIAC_ACTION_PROMPT, STRICT_TARGET_NAME_INSTRUCTION } from "@/app/ai/prompts/bot-prompts";
import { format } from "@/app/ai/prompts/utils";
import { buildBotSystemPrompt, buildBotTurnTail, getEffectiveModel } from "@/app/utils/bot-utils";
import { ManiacActionZodSchema } from "@/app/ai/prompts/zod-schemas";
import { invalidTargetExplanation, repeatTargetExplanation, selfSelectionExplanation } from "@/app/api/retry-hint";
import { normalizeTargetName } from "@/app/api/target-resolution";
import { askBotChoice, replaysOwnTurnsAsJson } from "@/app/ai/bot-turn";
import { recordBotTokenUsage } from "@/app/api/cost-tracking";
import { getProviderSignatureFields } from "@/app/ai/ai-models";

/**
 * Maniac role processor
 * Handles maniac night actions (abduction of players)
 *
 * Key Rules:
 * - Acts FIRST in night order (before werewolves)
 * - Abducted player's night action fails
 * - Any role targeting abducted player fails
 * - If Maniac dies at night, abducted victim also dies
 * - Cannot abduct same player two nights in a row
 * - Abduction is NOT announced in morning narrative
 */
export class ManiacProcessor extends BaseRoleProcessor {
    constructor(gameId: string, game: any) {
        super(gameId, game, GAME_ROLES.MANIAC);
    }

    computeIntermediateNightState(nightResults: Record<string, any>, state: NightState): NightState {
        if (nightResults.maniac && nightResults.maniac.target) {
            state.abductedPlayer = nightResults.maniac.target;
        }
        return state;
    }

    async processNightAction(): Promise<NightActionResult> {
        try {
            const playersInfo = this.getPlayersWithRole();

            if (playersInfo.allPlayers.length === 0) {
                // No maniacs alive, skip this action
                this.logNightAction("No maniacs alive, skipping action");
                return { success: true };
            }

            // The gameStateParamQueue should already be populated by the generic night action logic
            if (this.game.gameStateParamQueue.length === 0) {
                this.logNightAction("No maniacs in action queue, skipping");
                return { success: true };
            }

            // Get the current maniac from the param queue
            const maniacName = this.game.gameStateParamQueue[0];
            const remainingQueue = this.game.gameStateParamQueue.slice(1);

            this.logNightAction(`Maniac (${maniacName}) is taking their night action`);

            // Get the maniac bot (skip if human player)
            const maniacBot = playersInfo.bots.find(bot => bot.name === maniacName);
            if (!maniacBot) {
                // If human maniac, skip for now (handled by UI)
                this.logNightAction(`HUMAN MANIAC DETECTED: Skipping auto-processing for human maniac: ${maniacName}`);
                return {
                    success: true,
                    gameUpdates: {
                        gameStateParamQueue: remainingQueue
                    }
                };
            }

            // Get authentication for API calls
            const session = await auth();
            if (!session || !session.user?.email) {
                throw new Error('Not authenticated');
            }

            // Get API keys
            const apiKeys = await getApiKeysForUser(session.user.email);

            // Create maniac prompt
            const maniacPrompt = buildBotSystemPrompt(maniacBot, this.game);

            // Create agent (honors a one-shot "Retry with different model" override)
            const maniacModel = getEffectiveModel(this.game, maniacBot.name, maniacBot.aiType, maniacBot.enableThinking);
            const agent = AgentFactory.createAgent(maniacBot.name, maniacPrompt, maniacModel.aiType, apiKeys, maniacModel.enableThinking);
            agent.gameId = this.gameId;
            agent.userId = session.user.email;

            // Get all living players except the maniac for abduction
            const allLivePlayers = [
                ...this.game.bots.filter(bot => bot.isAlive && bot.name !== maniacBot.name).map(bot => bot.name),
                ...(this.game.humanPlayerIsAlive !== false ? [this.game.humanPlayerName] : [])
            ];

            // Check who was abducted last night (cannot abduct same target twice in a row)
            const previousAbductedTarget = this.game.previousNightResults?.maniac?.target || null;

            // Filter out the previous target if it exists
            const availableTargets = previousAbductedTarget
                ? allLivePlayers.filter(player => player !== previousAbductedTarget)
                : allLivePlayers;

            const targetNames = availableTargets.join(', ');

            // Create prompt with previous target restriction info
            let maniacActionPrompt = format(BOT_MANIAC_ACTION_PROMPT, { bot_name: maniacBot.name });

            if (previousAbductedTarget) {
                maniacActionPrompt += `\n\n**IMPORTANT RESTRICTION:** You abducted **${previousAbductedTarget}** last night. You CANNOT abduct the same player two nights in a row, so ${previousAbductedTarget} is NOT available as a target tonight.`;
            }

            maniacActionPrompt += `\n\n**Available targets for abduction:** ${targetNames}`;
            maniacActionPrompt += STRICT_TARGET_NAME_INSTRUCTION;

            // One-shot hint from a user-triggered Retry explaining why the previous answer was
            // rejected. Null on a first attempt and on "Retry with different model"; cleared in
            // Firestore as it is read, so it rides exactly this one prompt.
            const retryHint = await consumeRetryHint(this.gameId, this.game, maniacBot.name);
            if (retryHint) {
                maniacActionPrompt += `\n\n${retryHint}`;
            }

            const gmMessage: GameMessage = {
                id: null,
                recipientName: maniacBot.name,
                authorName: GAME_MASTER,
                msg: maniacActionPrompt,
                messageType: MessageType.GM_COMMAND,
                day: this.game.currentDay,
                timestamp: Date.now()
            };

            // Get messages for this maniac bot
            const botMessages = await getBotMessages(this.gameId, maniacBot.name, this.game.currentDay);

            // Create conversation history
            // The turn tail (state lists, role status, reminder, how to answer) rides on the command:
            // it closes the command's block now and is saved with it, so the bot's next call
            // replays exactly what this one sent (the provider prompt cache matches on that).
            gmMessage.turnTail = buildBotTurnTail(maniacBot, this.game, 'night');
            const history = convertToAIMessages(maniacBot.name, [...botMessages, gmMessage], replaysOwnTurnsAsJson(maniacModel.aiType));

            // The shared answer schema (bot-turn.ts), read back into this role's stored shape
            const [maniacAnswer, thinking, tokenUsage, thinkingSignature] = await askBotChoice(agent, history);
            const maniacResponse = maniacAnswer && {
                reasoning: maniacAnswer.comment ?? '',
                target: maniacAnswer.target ?? '',
                narrativeHint: maniacAnswer.story,
            };

            if (!maniacResponse) {
                throw new Error(`Maniac ${maniacBot.name} failed to respond to abduction prompt`);
            }

            // Repair a name that starts right and trails into garbage (see target-resolution.ts).
            // Against every living player so a damaged repeat of last night's name still lands
            // in the repeat-target branch below.
            maniacResponse.target = normalizeTargetName(maniacResponse.target, allLivePlayers, {
                gameId: this.gameId, botName: maniacBot.name, model: maniacModel.aiType, action: 'maniac'
            });

            // Validate target - must be a living player AND not the same as last night
            if (!availableTargets.includes(maniacResponse.target)) {
                if (maniacResponse.target === previousAbductedTarget) {
                    throw new BotResponseError(
                        `Maniac cannot abduct same target twice in a row`,
                        `Maniac ${maniacBot.name} tried to abduct ${maniacResponse.target} again, but they abducted this player last night. Must choose a different target.`,
                        {
                            selectedTarget: maniacResponse.target,
                            previousTarget: previousAbductedTarget,
                            availableTargets: availableTargets,
                            maniacName: maniacBot.name
                        },
                        true,
                        repeatTargetExplanation(maniacResponse.target, availableTargets)
                    );
                } else if (!allLivePlayers.includes(maniacResponse.target)) {
                    throw new BotResponseError(
                        `Invalid maniac target: ${maniacResponse.target}`,
                        `The target must be a living player. Available targets: ${availableTargets.join(', ')}`,
                        {
                            selectedTarget: maniacResponse.target,
                            availableTargets: availableTargets,
                            maniacName: maniacBot.name
                        },
                        true,
                        // Self is excluded from the maniac's list, so a self-pick lands here.
                        maniacResponse.target === maniacBot.name
                            ? selfSelectionExplanation('abduct', availableTargets)
                            : invalidTargetExplanation(maniacResponse.target, availableTargets)
                    );
                } else {
                    throw new BotResponseError(
                        `Invalid maniac target: ${maniacResponse.target}`,
                        `The target is not available. Available targets: ${availableTargets.join(', ')}`,
                        {
                            selectedTarget: maniacResponse.target,
                            availableTargets: availableTargets,
                            previousTarget: previousAbductedTarget,
                            maniacName: maniacBot.name
                        },
                        true,
                        invalidTargetExplanation(maniacResponse.target, availableTargets)
                    );
                }
            }

            // Save the target to nightResults
            const currentNightResults = this.game.nightResults || {};
            const maniacHint = maniacResponse.narrativeHint?.trim();
            currentNightResults[GAME_ROLES.MANIAC] = { target: maniacResponse.target, ...(maniacHint ? { narrativeHint: maniacHint } : {}) };

            // Create maniac response message (sent only to the maniac role)
            const maniacMessage: GameMessage = {
                id: null,
                recipientName: RECIPIENT_MANIAC,
                authorName: maniacBot.name,
                msg: { ...maniacResponse, thinking: thinking || "", ...getProviderSignatureFields(maniacModel.aiType, thinkingSignature) },
                messageType: MessageType.MANIAC_ACTION,
                day: this.game.currentDay,
                timestamp: Date.now(),
                cost: tokenUsage?.costUSD
            };

            // Save messages
            const savedGmMessage = await addMessageToChatAndSaveToDb(gmMessage, this.gameId);
            const savedManiacMessage = await addMessageToChatAndSaveToDb(maniacMessage, this.gameId);

            if (tokenUsage) {
                await recordBotTokenUsage(this.gameId, maniacBot.name, tokenUsage, session.user.email);
            }

            this.logNightAction(`Maniac ${maniacBot.name} abducted: ${maniacResponse.target}`);

            // Calculate intermediate resolvedNightState and save it
            const intermediateNightState = this.computeIntermediateNightState(currentNightResults, this.getBaseNightState());

            return {
                success: true,
                gameUpdates: {
                    nightResults: currentNightResults,
                    gameStateParamQueue: remainingQueue,
                    resolvedNightState: intermediateNightState
                },
                messages: [savedGmMessage, savedManiacMessage]
            };

        } catch (error) {
            console.error('Error in ManiacProcessor:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error in maniac action',
                explanation: error instanceof BotResponseError ? error.explanation : undefined
            };
        }
    }
}

// Register this processor
registerRoleProcessor(GAME_ROLES.MANIAC, ManiacProcessor);
