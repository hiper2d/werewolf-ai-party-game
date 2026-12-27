import {AIMessage, GAME_MASTER, GameMessage, MESSAGE_ROLE, MessageType} from "@/app/api/game-models";
import {unwrapJsonReply} from "@/app/utils/text-format";
import {eliminationText, gameText, GameTextSource} from "@/app/ai/game-text";

/**
 * Converts message content to a human-readable string format
 * Handles different message types appropriately to prevent "[object Object]" display
 */
export function convertMessageContent(message: GameMessage): string {
    if (typeof message.msg === 'string') {
        return message.msg;
    }

    switch (message.messageType) {
        case MessageType.VOTE_MESSAGE:
            const voteMsg = message.msg as { who: string; why: string };
            return `🗳️ Votes for ${voteMsg.who}: "${voteMsg.why}"`;
        
        case MessageType.BOT_ANSWER:
        case MessageType.BOT_WELCOME:
            const botMsg = message.msg as { reply: string };
            return unwrapJsonReply(botMsg.reply);
        
        case MessageType.WEREWOLF_ACTION:
            const werewolfMsg = message.msg as { target: string; reasoning: string };
            return `Selected ${werewolfMsg.target} for elimination. Reasoning: ${werewolfMsg.reasoning}`;
        
        case MessageType.DOCTOR_ACTION:
            const doctorMsg = message.msg as { target: string; reasoning: string; action_type?: string };
            if (doctorMsg.action_type === 'kill') {
                return `Used Doctor's Mistake to kill ${doctorMsg.target}. Reasoning: ${doctorMsg.reasoning}`;
            }
            return `Protected ${doctorMsg.target} from werewolf attacks. Reasoning: ${doctorMsg.reasoning}`;

        case MessageType.MANIAC_ACTION:
            const maniacMsg = message.msg as { target: string; reasoning: string };
            return `Abducted ${maniacMsg.target} for the night. Reasoning: ${maniacMsg.reasoning}`;

        case MessageType.DETECTIVE_ACTION:
            const detectiveMsg = message.msg as { target: string; reasoning: string; action_type?: string };
            if (detectiveMsg.action_type === 'kill') {
                return `Used one-time kill on ${detectiveMsg.target}. Reasoning: ${detectiveMsg.reasoning}`;
            }
            return `Investigated ${detectiveMsg.target}. Reasoning: ${detectiveMsg.reasoning}`;

        case MessageType.GAME_STORY:
        case MessageType.NIGHT_SUMMARY:
            const storyMsg = message.msg as { story: string };
            return storyMsg.story;
        
        case MessageType.SYSTEM_ERROR:
        case MessageType.SYSTEM_WARNING:
            const errorMsg = message.msg as { error: string; details: string };
            return `${errorMsg.error}: ${errorMsg.details}`;

        case MessageType.GM_ILLUSTRATION:
            // Image-only message; the bytes live in the avatars subcollection.
            return '🖼️ (scene illustration)';
        
        default:
            // Fallback to JSON string for unknown types
            return JSON.stringify(message.msg);
    }
}

/**
 * Converts an array of GameMessages to AIMessages, handling the message history appropriately.
 * 
 * @param messages - Array of game messages to convert
 * @param systemInstruction - Optional system instruction to prepend
 * @returns Array of AIMessages suitable for AI API communication
 */
/**
 * Calculates a hash for a message to identify duplicates
 */
function calculateMessageHash(message: GameMessage): string {
    // Extract message content, stringify if not a string
    const msgContent = typeof message.msg === 'string'
        ? message.msg
        : JSON.stringify(message.msg);
    
    // If the author is GAME_MASTER, include both author and content in the hash
    // Otherwise, only include the author name
    if (message.authorName === GAME_MASTER) {
        return `${message.authorName}|${msgContent}`;
    } else {
        return `${message.authorName}`;
    }
}

function flushGmMessages(
    currentBotName: string,
    gmMessages: Array<string>,
    otherPlayerMessages: { name: string; message: string }[],
    aiMessages: AIMessage[],
    turnTails: string[] = []
) {
    if (gmMessages.length > 0) {
        let gmBlock: string = gmMessages.join("\n\n");
        let otherPlayerConcatBlock = "";
        if (otherPlayerMessages.length > 0) {
            otherPlayerConcatBlock = `## Messages from Other Players\n\nBelow are messages from the other players you haven't yet seen, listed in order:\n\n`;
            otherPlayerMessages.forEach((pair, index) => {
                otherPlayerConcatBlock += `**${index + 1}. ${pair.name}:** ${pair.message}\n\n`;
            });
            otherPlayerMessages.splice(0, otherPlayerMessages.length);
        }
        let fullGmMessage = gmBlock += "\n\n" + otherPlayerConcatBlock;
        gmMessages.splice(0, gmMessages.length); // clear
        
        // The turn tail of a command in this block closes the block, after the other
        // players' messages: the same bytes the call that carried the command ended with.
        const tailBlock = turnTails.map(t => t.trim()).filter(Boolean).join("\n\n");
        turnTails.splice(0, turnTails.length);
        const content = [fullGmMessage.trim(), tailBlock].filter(Boolean).join("\n\n");

        const aiMessage = {role: MESSAGE_ROLE.USER, content};
        aiMessages.push(aiMessage);
    };
}

/**
 * The bot's own earlier turn in the shape the model wrote it: the shared answer schema
 * (BotTurnZodSchema in app/ai/bot-turn.ts), same keys in the same order. Null for a message
 * that was not a schema answer.
 */
function ownTurnAsJson(message: GameMessage): string | null {
    const msg = message.msg as any;
    if (!msg || typeof msg !== 'object') return null;
    const turn = (comment?: string, target?: string, action?: string, story?: string) =>
        JSON.stringify({ comment: comment ?? '', target: target ?? '', action: action ?? '', story: story ?? '' });
    switch (message.messageType) {
        case MessageType.BOT_ANSWER:
        case MessageType.BOT_WELCOME:
            return turn(unwrapJsonReply(msg.reply));
        case MessageType.VOTE_MESSAGE:
            return turn(msg.why, msg.who);
        case MessageType.WEREWOLF_ACTION:
        case MessageType.DOCTOR_ACTION:
        case MessageType.DETECTIVE_ACTION:
        case MessageType.MANIAC_ACTION:
            return turn(msg.reasoning, msg.target, msg.action_type, msg.narrativeHint);
        default:
            return null;
    }
}

/**
 * @param ownTurnsAsJson - replay the bot's own turns as the JSON it answered with instead of
 *   readable text; the caller asks `replaysOwnTurnsAsJson(aiType)` (app/ai/bot-turn.ts)
 */
export function convertToAIMessages(currentBotName: string, messages: GameMessage[], ownTurnsAsJson: boolean = false): AIMessage[] {
    let otherPlayerMessages: { name: string, message: string }[] = [];
    let gmMessages: Array<string> = [];
    // Turn tails of the GM commands waiting in gmMessages (GameMessage.turnTail)
    let turnTails: Array<string> = [];
    let aiMessages: AIMessage[] = [];

    // Track the hash of the last processed message
    let lastMessageHash: string | null = null;
    
    messages.forEach(((message, index) => {
        // Chat illustrations are for the human's eyes only: bots must never see
        // them (the GM branch below would stringify the payload into history).
        if (message.messageType === MessageType.GM_ILLUSTRATION) {
            return;
        }

        // Calculate hash for current message
        const currentHash = calculateMessageHash(message);
        
        // Check if this message is a duplicate of the previous one
        const isDuplicate = lastMessageHash === currentHash;
        
        // Remember this message's hash for next iteration
        lastMessageHash = currentHash;
        
        // If it's a duplicate, skip processing it
        if (isDuplicate) {
            return;
        }
        
        let content: string;

        if (message.authorName === GAME_MASTER) {
            // GAME_STORY and NIGHT_SUMMARY are both persisted with msg as an object
            // ({ story, thinking, ...signature }), so extract the story text. Without
            // this, NIGHT_SUMMARY fell through to `msg as string` and replayed as
            // the literal "[object Object]".
            if (message.messageType === MessageType.GAME_STORY || message.messageType === MessageType.NIGHT_SUMMARY) {
                content = (message.msg as { story: string }).story;
            } else {
                content = message.msg as string;
            }
            gmMessages.push(content);
            if (message.turnTail) {
                turnTails.push(message.turnTail);
            }
        } else if (message.authorName === currentBotName) {
            // Flush GM and other players messages
            flushGmMessages(currentBotName, gmMessages, otherPlayerMessages, aiMessages, turnTails);

            // Prepare own message (assistant type)
            if (message.messageType === MessageType.BOT_ANSWER || message.messageType === MessageType.BOT_WELCOME) {
                content = unwrapJsonReply((message.msg as { reply: string }).reply);
            } else if (message.messageType === MessageType.WEREWOLF_ACTION) {
                const werewolfMsg = message.msg as { target: string; reasoning: string };
                content = `Selected ${werewolfMsg.target} for elimination. Reasoning: ${werewolfMsg.reasoning}`;
            } else if (message.messageType === MessageType.DOCTOR_ACTION) {
                const doctorMsg = message.msg as { target: string; reasoning: string; action_type?: string };
                if (doctorMsg.action_type === 'kill') {
                    content = `Used Doctor's Mistake to kill ${doctorMsg.target}. Reasoning: ${doctorMsg.reasoning}`;
                } else {
                    content = `Protected ${doctorMsg.target} from werewolf attacks. Reasoning: ${doctorMsg.reasoning}`;
                }
            } else if (message.messageType === MessageType.MANIAC_ACTION) {
                const maniacMsg = message.msg as { target: string; reasoning: string };
                content = `Abducted ${maniacMsg.target} for the night. Reasoning: ${maniacMsg.reasoning}`;
            } else if (message.messageType === MessageType.DETECTIVE_ACTION) {
                const detectiveMsg = message.msg as { target: string; reasoning: string; action_type?: string };
                if (detectiveMsg.action_type === 'kill') {
                    content = `Used one-time kill on ${detectiveMsg.target}. Reasoning: ${detectiveMsg.reasoning}`;
                } else {
                    content = `Investigated ${detectiveMsg.target}. Reasoning: ${detectiveMsg.reasoning}`;
                }
            } else if (message.messageType === MessageType.VOTE_MESSAGE) {
                const voteMsg = message.msg as { who: string; why: string };
                content = `🗳️ Votes for ${voteMsg.who}: "${voteMsg.why}"`;
            } else {
                content = message.msg as string;
            }
            if (ownTurnsAsJson) {
                content = ownTurnAsJson(message) ?? content;
            }
            // Thinking content and provider signatures are stored uniformly on every
            // assistant-authored msg object, whatever its message type.
            let thinking: string | undefined;
            let anthropicThinkingSignature: string | undefined;
            let googleThoughtSignature: string | undefined;
            let grokEncryptedReasoning: string | undefined;
            let metaEncryptedReasoning: string | undefined;
            let openaiEncryptedReasoning: string | undefined;
            if (message.msg && typeof message.msg === 'object') {
                const signedMsg = message.msg as { thinking?: string; anthropicThinkingSignature?: string; googleThoughtSignature?: string; grokEncryptedReasoning?: string; metaEncryptedReasoning?: string; openaiEncryptedReasoning?: string };
                thinking = signedMsg.thinking;
                anthropicThinkingSignature = signedMsg.anthropicThinkingSignature;
                googleThoughtSignature = signedMsg.googleThoughtSignature;
                grokEncryptedReasoning = signedMsg.grokEncryptedReasoning;
                metaEncryptedReasoning = signedMsg.metaEncryptedReasoning;
                openaiEncryptedReasoning = signedMsg.openaiEncryptedReasoning;
            }
            const aiMessage: AIMessage = { role: MESSAGE_ROLE.ASSISTANT, content: content, thinking, anthropicThinkingSignature, googleThoughtSignature, grokEncryptedReasoning, metaEncryptedReasoning, openaiEncryptedReasoning };
            aiMessages.push(aiMessage);
        } else {
            // Use convertMessageContent to properly handle all message types
            content = convertMessageContent(message);
            // Add to otherPlayerMessages as a name/message pair
            otherPlayerMessages.push({ name: message.authorName, message: content });
        }
    }));

    flushGmMessages(currentBotName, gmMessages, otherPlayerMessages, aiMessages, turnTails);
    return aiMessages;
}

export function convertToAIMessage(message: GameMessage): AIMessage {
    return {
        role: MESSAGE_ROLE.USER,
        content: String(message.msg)
    };
}

/**
 * Converts an array of GameMessages to AIMessages from the Game Master's perspective.
 * - assistant = Game Master's own messages
 * - user = all player messages grouped together
 *
 * @param messages - Array of game messages to convert
 * @returns Array of AIMessages suitable for Game Master AI communication
 */
/**
 * Formats player discussion messages for GM bot selection.
 * GM sees the conversation and picks which bots should respond next.
 * Returns a single user message with player discussion + selection task.
 */
export function formatMessagesForBotSelection(messages: GameMessage[], selectionCommand: string): AIMessage[] {
    const playerMessages: { name: string; message: string }[] = [];

    // Collect only player messages (not GM messages)
    messages.forEach((message) => {
        if (message.authorName !== GAME_MASTER) {
            const content = convertMessageContent(message);
            playerMessages.push({ name: message.authorName, message: content });
        }
    });

    // Build the content
    let content = '';

    if (playerMessages.length > 0) {
        content += `## Recent Discussion\n\n`;
        playerMessages.forEach((pair, index) => {
            content += `**${index + 1}. ${pair.name}:** ${pair.message}\n\n`;
        });
    }

    content += `## Your Task\n\n${selectionCommand}`;

    return [{ role: MESSAGE_ROLE.USER, content: content.trim() }];
}

/**
 * Formats night results data for GM story generation.
 * GM receives voting results and night action outcomes to create a narrative.
 * Returns a single user message with the results + story generation task.
 */
export function formatMessagesForNightSummary(nightResultsCommand: string): AIMessage[] {
    // The night results command already contains all the necessary info
    // (voting results, night actions, who died, etc.)
    return [{ role: MESSAGE_ROLE.USER, content: nightResultsCommand }];
}

// cleanResponse moved to @hiper2d/ai-agents; re-exported to keep this import path alive.
export { cleanResponse } from '@hiper2d/ai-agents';


/**
 * Generates a natural language summary of voting results, in the game's language
 * @param results - Record of player names to vote counts
 * @param game - the game, for its text pack (absent = English)
 * @returns Formatted voting results message
 */
export function generateVotingResultsMessage(results: Record<string, number>, game?: GameTextSource): string {
    // Handle no votes case
    const totalVotes = Object.values(results).reduce((sum, count) => sum + count, 0);
    if (totalVotes === 0) {
        return gameText(game, 'vote_none');
    }

    // Find highest vote count and players
    const maxVotes = Math.max(...Object.values(results));
    const topPlayers = Object.entries(results)
        .filter(([_, count]) => count === maxVotes)
        .map(([name]) => name);

    // Format results
    const resultLines = Object.entries(results)
        .filter(([_, count]) => count > 0)
        .map(([name, count]) => gameText(game, count === 1 ? 'vote_line_one' : 'vote_line_many', { name, count }))
        .join('\n');

    // Handle ties
    if (topPlayers.length > 1) {
        return `${gameText(game, 'vote_results_tie')}\n${resultLines}\n\n${gameText(game, 'vote_tie_between', { names: topPlayers.join(', ') })}`;
    }

    return `${gameText(game, 'vote_results')}\n${resultLines}\n\n${gameText(game, 'vote_top', { name: topPlayers[0] })}`;
}

/**
 * Generates an elimination message with role reveal, in the game's language
 * @param playerName - Name of the eliminated player
 * @param playerRole - Role of the eliminated player
 * @param game - the game, for its text pack (absent = English)
 * @returns Formatted elimination message
 */
export function generateEliminationMessage(playerName: string, playerRole: string, game?: GameTextSource): string {
    return eliminationText(game, playerName, playerRole);
}

export function generateNightResultsMessage(nightResults: Record<string, { target: string }>, game: any): string {
    if (!nightResults || Object.keys(nightResults).length === 0) {
        return "🌅 **Dawn breaks over the village.**\n\nThe night was peaceful... or was it? No special actions were taken during the night.";
    }

    const resultLines: string[] = [];
    resultLines.push("🌅 **Dawn breaks over the village.**");
    resultLines.push("");
    resultLines.push("As the sun rises, the events of the night become clear...");
    resultLines.push("");

    // Process werewolf results (eliminations)
    if (nightResults.werewolf) {
        const target = nightResults.werewolf.target;
        
        // Check if target was protected by doctor
        const wasProtected = nightResults.doctor && nightResults.doctor.target === target;
        
        if (wasProtected) {
            resultLines.push(`🛡️ **${target}** was attacked by the werewolves during the night, but the doctor's protection saved their life!`);
            resultLines.push(`**${target}** wakes up safely, unaware of how close they came to death.`);
        } else {
            resultLines.push(`💀 **${target}** was found dead at dawn. The werewolves have claimed another victim.`);
            
            // Reveal the victim's role
            const targetBot = game.bots.find((bot: any) => bot.name === target);
            if (targetBot) {
                resultLines.push(`They were a **${targetBot.role}**.`);
            } else if (target === game.humanPlayerName) {
                resultLines.push(`They were a **${game.humanPlayerRole}**.`);
            }
        }
        resultLines.push("");
    }

    // Process detective results (if detective investigated a werewolf, it's important information)
    if (nightResults.detective) {
        const investigatedTarget = nightResults.detective.target;
        
        // Get the investigated player's role
        let targetRole: string;
        const targetBot = game.bots.find((bot: any) => bot.name === investigatedTarget);
        if (targetBot) {
            targetRole = targetBot.role;
        } else if (investigatedTarget === game.humanPlayerName) {
            targetRole = game.humanPlayerRole;
        } else {
            targetRole = 'unknown';
        }
        
        // Only reveal if a werewolf was discovered (this is significant public information)
        if (targetRole === 'werewolf') {
            resultLines.push(`🔍 The detective's investigation revealed shocking news: **${investigatedTarget}** is a werewolf!`);
            resultLines.push(`This crucial information has been shared with the village.`);
            resultLines.push("");
        } else {
            // For non-werewolf investigations, just mention detective was active but keep results private
            resultLines.push(`🔍 The detective was seen investigating during the night, but their findings remain confidential.`);
            resultLines.push("");
        }
    }

    // Mention doctor activity (if active but didn't save anyone)
    if (nightResults.doctor && (!nightResults.werewolf || nightResults.doctor.target !== nightResults.werewolf.target)) {
        resultLines.push(`🏥 The doctor was active during the night, providing protection to someone in the village.`);
        resultLines.push("");
    }

    resultLines.push("The surviving villagers gather in the town square to discuss the night's events and plan their next move.");

    return resultLines.join("\n");
}