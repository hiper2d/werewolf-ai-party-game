import { setGameErrorState, getGame, recordProviderBlock, getRecentIllustrationMessages } from '@/app/api/game-actions';
import { SystemErrorMessage, BotResponseError, GameActionResponse, GAME_STATES, Game } from '@/app/api/game-models';
import { invalidJsonExplanation, isResponseFormatFailure } from '@/app/api/retry-hint';
import { isTierMismatchError, refusalOf } from '@/app/api/errors';
import { isProviderBlockedError } from '@/app/api/provider-blocks';
import { logger } from '@/app/utils/logger';
import { gameForSession, responseForSession } from '@/app/api/game-session-view';
import { findSuspectMessages } from '@/app/api/content-hide';
import { selectionFailureOf } from '@/app/api/selection-failure';
import type { SuspectMessage } from '@/app/utils/content-hide';

/**
 * Best-effort resolution of which bot/model made the failing call, plus the
 * current game state. Used to attribute errors to a specific model without
 * having to grep the stack trace / details string.
 */
async function resolveErrorAttribution(
  gameId: string,
  baseContext: Record<string, any>
): Promise<{ game: Game | null; botName?: string; model?: string; gameState?: string }> {
  let game: Game | null = null;
  try {
    game = await getGame(gameId);
  } catch {
    // Loading the game for attribution must never mask the original error.
  }

  // The bot whose turn failed sits at the head of the relevant queue — the same
  // logic the UI uses to label the failure.
  const queuedBot = game
    ? (game.gameState === GAME_STATES.WELCOME
        ? game.gameStateParamQueue?.[0]
        : game.gameStateProcessQueue?.[0])
    : undefined;

  // Agent-thrown BotResponseError already carries the precise name/model.
  const botName = (baseContext.agentName as string) || (baseContext.botName as string) || queuedBot;

  let model = baseContext.model as string | undefined;
  if (!model && game && botName) {
    model = botName === 'Game Master'
      ? game.gameMasterAiType
      : game.bots.find(b => b.name === botName)?.aiType;
  }

  return { game, botName, model, gameState: game?.gameState };
}

/**
 * Piggyback: illustrations are drawn after a response has gone out (after()), and the chat
 * only receives new messages through action responses. So every successful game action
 * also carries any GM_ILLUSTRATION message posted recently that it isn't already returning;
 * the client drops duplicates by id. Best effort — a failed lookup never fails the action.
 */
async function withRecentIllustrations(result: GameActionResponse, gameId: string): Promise<GameActionResponse> {
  if (!result || !Array.isArray(result.messages)) {
    return result;
  }
  try {
    const recent = await getRecentIllustrationMessages(gameId);
    if (recent.length === 0) {
      return result;
    }
    const known = new Set(result.messages.map(m => m.id).filter(Boolean));
    const extra = recent.filter(m => m.id && !known.has(m.id));
    if (extra.length === 0) {
      return result;
    }
    return { ...result, messages: [...result.messages, ...extra] };
  } catch (error: any) {
    logger.warn('Could not attach recent illustrations to the action response', { gameId, error: error?.message });
    return result;
  }
}

/**
 * Higher-order function that wraps server actions with global error handling.
 * Automatically catches errors and updates the game object with persistent error state.
 * Returns GameActionResponse with the error game state and empty messages array.
 *
 * @param fn - The server action function to wrap
 * @param gameIdExtractor - Function to extract gameId from the arguments
 * @returns Wrapped function that handles errors by updating game state
 */
export function withErrorHandling<T extends any[]>(
  fn: (...args: T) => Promise<GameActionResponse>,
  gameIdExtractor: (...args: T) => string
) {
  return async (...args: T): Promise<GameActionResponse> => {
    try {
      const result = await fn(...args);
      const withPictures = await withRecentIllustrations(result, gameIdExtractor(...args));
      // The action worked on the whole game and returns every message it created; the
      // browser gets the player's view of the game and the messages meant for them.
      return await responseForSession(withPictures);
    } catch (error) {
      if (isTierMismatchError(error)) {
        throw error;
      }
      const gameId = gameIdExtractor(...args);
      // Anonymous arrow actions have an empty fn.name; fall back so the error
      // log / context always carries a usable function name.
      const fnName = fn.name || 'anonymousAction';

      const baseContext: Record<string, any> = error instanceof BotResponseError
        ? { ...error.context }
        : {};

      // Attribute the failure to a specific bot/model/state so it can be
      // diagnosed without parsing the stack trace or details string.
      const { game, botName, model, gameState } = await resolveErrorAttribution(gameId, baseContext);

      const errorMessage = error instanceof Error ? error.message : 'Unknown system error occurred';

      // The game doc no longer exists and the action failed because of it: the
      // player deleted the game while the action (or a retry) was in flight.
      // There is nothing to persist an errorState onto — setGameErrorState
      // would just throw "Game not found" again, producing a 3-4 line error
      // cascade per attempt. Treat it as a stale action instead: one warn
      // line, benign response, client re-syncs and drops the dead game.
      if (game === null && errorMessage.includes('Game not found')) {
        logger.warn(`STALE_ACTION ${fnName}: game deleted mid-action`, {
          gameId,
          function: fnName,
        });
        return { game: { id: gameId, errorState: null } as Game, messages: [] };
      }

      const errorDetails = error instanceof BotResponseError
        ? error.details
        : error instanceof Error
          ? error.stack || error.message
          : String(error);
      const recoverable = error instanceof BotResponseError ? error.recoverable : true;
      // Set at the throw site when there is something worth telling the model on a Retry. Agent-layer
      // failures don't carry one — and most reach here as plain Errors, not BotResponseError (the
      // vote and night-action paths rethrow agent errors as-is) — so derive the response-format
      // case from the message/details string for both shapes. It's the one explanation that isn't
      // about a game rule.
      const explanation = error instanceof BotResponseError
        ? error.explanation ?? (isResponseFormatFailure(error.details) ? invalidJsonExplanation() : undefined)
        : isResponseFormatFailure(errorMessage) ? invalidJsonExplanation() : undefined;

      // A content-filter refusal is not a hiccup: the same model refuses the same prompt
      // again, so the UI has to steer the player to a different model. Typed on the
      // error state (`code`) rather than left for the banner to regex out of the message.
      const refusal = refusalOf(error);
      // The call never left the server: getEffectiveModel stopped it because the provider
      // was blocked by an earlier refusal in this game.
      const providerBlocked = !refusal && ((error as any)?.code === 'PROVIDER_BLOCKED' || isProviderBlockedError(errorMessage));
      const code: SystemErrorMessage['code'] | undefined = refusal ? 'MODEL_REFUSAL' : providerBlocked ? 'PROVIDER_BLOCKED' : undefined;

      // Put the provider on this game's block list so no call from it goes out again —
      // best effort, the error state below is written regardless.
      if (refusal && model) {
        try {
          await recordProviderBlock(gameId, model, refusal.reason ?? 'refusal', botName, game?.currentDay);
        } catch (blockError) {
          logger.error(`Failed to record provider block for ${fnName}`, {
            gameId,
            model,
            blockError: blockError instanceof Error ? blockError.message : String(blockError),
          });
        }
      }

      // What the refusal banner marks as the likely cause: today's human messages our own
      // screen disliked (app/utils/content-hide.ts). Best effort, a hint and never a finding.
      let suspects: SuspectMessage[] = [];
      if (code && game) {
        try {
          suspects = await findSuspectMessages(gameId, game.currentDay);
        } catch (suspectError) {
          logger.warn(`Could not look up suspect messages for ${fnName}`, {
            gameId,
            error: suspectError instanceof Error ? suspectError.message : String(suspectError),
          });
        }
      }

      // The speakers were never chosen: Retry runs the selection again (app/api/selection-failure.ts).
      const selectionFailure = selectionFailureOf(error);

      const context: Record<string, any> = {
        ...(selectionFailure ? { action: 'bot_selection' } : {}),
        ...baseContext,
        function: fnName,
        gameId,
        ...(suspects.length > 0 ? { suspects } : {}),
        ...(refusal?.reason ? { refusalReason: refusal.reason } : {}),
        ...(botName ? { botName } : {}),
        ...(model ? { model } : {}),
        ...(gameState ? { gameState } : {}),
        timestamp: new Date().toISOString(),
      };

      // Structured, attributable log (shipped to Better Stack), not just a bare console dump.
      logger.error(`Game action failed: ${fnName}`, {
        gameId,
        function: fnName,
        botName,
        model,
        gameState,
        apiProvider: baseContext.apiProvider,
        recoverable,
        ...(code ? { code } : {}),
        ...(refusal?.reason ? { refusalReason: refusal.reason } : {}),
        error: errorMessage,
        details: errorDetails,
      });
      console.error(
        `Error in ${fnName} [game=${gameId}${botName ? ` bot=${botName}` : ''}${model ? ` model=${model}` : ''}${gameState ? ` state=${gameState}` : ''}]:`,
        error
      );

      // Convert error to SystemErrorMessage format
      const systemError: SystemErrorMessage = {
        error: errorMessage,
        details: errorDetails,
        context,
        recoverable,
        timestamp: Date.now(),
        ...(explanation ? { explanation } : {}),
        ...(code ? { code } : {}),
      };

      // Update game with error state and return it wrapped in GameActionResponse.
      // Persisting the error state must never mask the original failure: if the
      // write itself throws (e.g. Firestore down), fall back to the game we
      // already loaded for attribution (or a minimal stub) carrying the error,
      // so the UI still surfaces the real error instead of a write error.
      try {
        const errorGame = await setGameErrorState(gameId, systemError);
        const saved = selectionFailure?.savedMessages ?? [];
        // The person's message was saved before the failure: every screen gets it now.
        const fullGame = saved.length > 0 ? await getGame(gameId).catch(() => null) : null;
        if (fullGame) {
          return await responseForSession({ game: { ...fullGame, errorState: systemError }, messages: saved });
        }
        return { game: errorGame, messages: [] };
      } catch (persistError) {
        logger.error(`Failed to persist error state for ${fnName}`, {
          gameId,
          function: fnName,
          originalError: errorMessage,
          persistError: persistError instanceof Error ? persistError.message : String(persistError),
        });
        const fallbackGame = (game
          ? { ...game, errorState: systemError }
          : { id: gameId, errorState: systemError }) as Game;
        return { game: await gameForSession(fallbackGame), messages: [] };
      }
    }
  };
}

/**
 * Convenience wrapper for server actions that take gameId as first parameter
 */
export function withGameErrorHandling<T extends any[]>(
  fn: (gameId: string, ...args: T) => Promise<GameActionResponse>
) {
  return withErrorHandling(fn, (gameId: string, ...args: T) => gameId);
}
