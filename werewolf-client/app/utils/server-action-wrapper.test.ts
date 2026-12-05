/**
 * Unit tests for the global server-action error-handling wrapper.
 *
 * Pins current behavior of withErrorHandling / withGameErrorHandling:
 * success passthrough, error → SystemErrorMessage conversion via
 * setGameErrorState, tier-mismatch rethrow, and bot/model attribution.
 */
import { withErrorHandling, withGameErrorHandling } from '@/app/utils/server-action-wrapper';
import {
  BotResponseError,
  GAME_STATES,
  GameActionResponse,
  SystemErrorMessage,
} from '@/app/api/game-models';
import { TierMismatchError } from '@/app/api/errors';
import { ModelRefusalError } from '@hiper2d/ai-agents';
import { setGameErrorState, getGame, recordProviderBlock, getRecentIllustrationMessages } from '@/app/api/game-actions';
import { ProviderBlockedError } from '@/app/api/provider-blocks';
import { logger } from '@/app/utils/logger';
import { responseForSession } from '@/app/api/game-session-view';
import { findSuspectMessages } from '@/app/api/content-hide';

jest.mock('@/app/api/game-actions', () => ({
  setGameErrorState: jest.fn(),
  getGame: jest.fn(),
  recordProviderBlock: jest.fn(),
  getRecentIllustrationMessages: jest.fn(async () => []),
}));

// What a browser may see of a game is tested in game-view.test.ts; here the cut is a
// marker, so these tests can tell that every response went through it.
jest.mock('@/app/api/content-hide', () => ({
  findSuspectMessages: jest.fn(async () => []),
}));
jest.mock('@/app/api/game-session-view', () => ({
  gameForSession: jest.fn(async (game: any) => game),
  responseForSession: jest.fn(async (response: any) => response),
}));

jest.mock('@/app/utils/logger', () => ({
  logger: {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  },
}));

const mockSetGameErrorState = setGameErrorState as jest.MockedFunction<typeof setGameErrorState>;
const mockGetGame = getGame as jest.MockedFunction<typeof getGame>;
const mockRecordProviderBlock = recordProviderBlock as jest.MockedFunction<typeof recordProviderBlock>;
const mockRecentIllustrations = getRecentIllustrationMessages as jest.MockedFunction<typeof getRecentIllustrationMessages>;

const GAME_ID = 'game-123';

// Minimal game object — only the fields the wrapper reads.
function makeGame(overrides: Record<string, any> = {}): any {
  return {
    id: GAME_ID,
    gameState: GAME_STATES.DAY_DISCUSSION,
    gameStateParamQueue: [],
    gameStateProcessQueue: [],
    gameMasterAiType: 'gm-model-x',
    bots: [
      { name: 'Alice', aiType: 'model-alice' },
      { name: 'Bob', aiType: 'model-bob' },
    ],
    ...overrides,
  };
}

const ERROR_GAME = makeGame({ errorState: { error: 'persisted' } });

function lastErrorStateCall(): { gameId: string; systemError: SystemErrorMessage } {
  expect(mockSetGameErrorState).toHaveBeenCalledTimes(1);
  const [gameId, systemError] = mockSetGameErrorState.mock.calls[0];
  return { gameId, systemError };
}

let consoleErrorSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetGame.mockResolvedValue(makeGame());
  mockSetGameErrorState.mockResolvedValue(ERROR_GAME);
  consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleErrorSpy.mockRestore();
});

describe('withErrorHandling', () => {
  describe('success passthrough', () => {
    it('returns the wrapped function result untouched and writes no error state', async () => {
      const result: GameActionResponse = {
        game: makeGame(),
        messages: [{ id: 'm1' } as any],
      };
      const fn = jest.fn(async (_gameId: string) => result);
      const wrapped = withErrorHandling(fn, (gameId) => gameId);

      const actual = await wrapped(GAME_ID);

      // Same messages and game, and the answer went through the player's-view cut.
      expect(actual).toEqual(result);
      expect(responseForSession).toHaveBeenCalledWith(result);
      expect(fn).toHaveBeenCalledWith(GAME_ID);
      expect(mockSetGameErrorState).not.toHaveBeenCalled();
      expect(mockGetGame).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('recent illustration piggyback', () => {
    const illustration = (id: string): any => ({
      id, recipientName: 'ALL', authorName: 'Game Master', msg: { sceneKey: 'day-2-illustration' },
      messageType: 'GM_ILLUSTRATION', day: 2, timestamp: 5,
    });

    it('appends recently posted illustrations the action did not return itself', async () => {
      mockRecentIllustrations.mockResolvedValueOnce([illustration('ill-1')]);
      const own: any = { id: 'm-1', authorName: 'Alice', msg: 'hi', recipientName: 'ALL', messageType: 'BOT_ANSWER', day: 2, timestamp: 4 };
      const wrapped = withGameErrorHandling(async () => ({ game: { id: GAME_ID } as any, messages: [own] }));
      const result = await wrapped(GAME_ID);
      expect(mockRecentIllustrations).toHaveBeenCalledWith(GAME_ID);
      expect(result.messages.map(m => m.id)).toEqual(['m-1', 'ill-1']);
    });

    it('does not duplicate an illustration the action already returns', async () => {
      mockRecentIllustrations.mockResolvedValueOnce([illustration('ill-1')]);
      const wrapped = withGameErrorHandling(async () => ({ game: { id: GAME_ID } as any, messages: [illustration('ill-1')] }));
      const result = await wrapped(GAME_ID);
      expect(result.messages).toHaveLength(1);
    });

    it('returns the action result untouched when the lookup fails', async () => {
      mockRecentIllustrations.mockRejectedValueOnce(new Error('index missing'));
      const wrapped = withGameErrorHandling(async () => ({ game: { id: GAME_ID } as any, messages: [] }));
      const result = await wrapped(GAME_ID);
      expect(result.messages).toEqual([]);
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  describe('generic Error conversion', () => {
    it('writes a SystemErrorMessage with message, stack as details, recoverable=true and context metadata', async () => {
      const boom = new Error('something exploded');
      async function namedAction(_gameId: string): Promise<GameActionResponse> {
        throw boom;
      }
      const wrapped = withErrorHandling(namedAction, (gameId) => gameId);

      const before = Date.now();
      const response = await wrapped(GAME_ID);
      const after = Date.now();

      const { gameId, systemError } = lastErrorStateCall();
      expect(gameId).toBe(GAME_ID);
      expect(systemError.error).toBe('something exploded');
      expect(systemError.details).toBe(boom.stack);
      expect(systemError.recoverable).toBe(true);
      expect(systemError.context.function).toBe('namedAction');
      expect(systemError.context.gameId).toBe(GAME_ID);
      expect(typeof systemError.context.timestamp).toBe('string');
      expect(Number.isNaN(Date.parse(systemError.context.timestamp))).toBe(false);
      expect(systemError.timestamp).toBeGreaterThanOrEqual(before);
      expect(systemError.timestamp).toBeLessThanOrEqual(after);

      // Wrapper returns the setGameErrorState result with empty messages
      expect(response).toEqual({ game: ERROR_GAME, messages: [] });
      expect(response.game).toBe(ERROR_GAME);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('falls back to error.message as details when the Error has no stack', async () => {
      const boom = new Error('no stack here');
      delete (boom as any).stack;
      const wrapped = withErrorHandling(async () => { throw boom; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.details).toBe('no stack here');
    });

    it('handles non-Error throwables with a generic message and String(error) details', async () => {
      const wrapped = withErrorHandling(async () => { throw 'string failure'; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.error).toBe('Unknown system error occurred');
      expect(systemError.details).toBe('string failure');
      expect(systemError.recoverable).toBe(true);
    });

    it('derives the JSON-format retry explanation from a plain Error (agent parse failures reach here unwrapped)', async () => {
      // The vote and night-action paths rethrow agent errors as-is — observed live with
      // qwen-max answering a vote prompt in prose instead of JSON.
      const boom = new Error(
        "Failed to get response from Qwen API: Failed to parse JSON response: SyntaxError: Unexpected token 'L'"
      );
      const wrapped = withErrorHandling(async () => { throw boom; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.explanation).toContain('Reply with ONLY the JSON');
    });

    it('sets no explanation on a plain Error that is not a response-format failure', async () => {
      const wrapped = withErrorHandling(
        async () => { throw new Error('Empty or undefined response from MiniMax API'); },
        () => GAME_ID
      );

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.explanation).toBeUndefined();
    });
  });

  describe('BotResponseError handling', () => {
    it('honors details, context and recoverable from the BotResponseError', async () => {
      const botError = new BotResponseError(
        'bot refused to answer',
        'raw provider payload',
        { apiProvider: 'openai', customKey: 'custom-value' },
        false
      );
      const wrapped = withErrorHandling(async () => { throw botError; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.error).toBe('bot refused to answer');
      expect(systemError.details).toBe('raw provider payload');
      expect(systemError.recoverable).toBe(false);
      // BotResponseError context is merged into the stored context
      expect(systemError.context.apiProvider).toBe('openai');
      expect(systemError.context.customKey).toBe('custom-value');
    });

    it('keeps empty-string details from a BotResponseError instead of substituting the stack', async () => {
      const botError = new BotResponseError('terse failure'); // details default ''
      const wrapped = withErrorHandling(async () => { throw botError; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.details).toBe('');
      expect(systemError.recoverable).toBe(true);
    });
  });

  describe('tier mismatch errors', () => {
    it('rethrows TierMismatchError instances without writing error state', async () => {
      const tierError = new TierMismatchError(GAME_ID, 'paid', 'free');
      const wrapped = withErrorHandling(async () => { throw tierError; }, () => GAME_ID);

      await expect(wrapped()).rejects.toBe(tierError);
      expect(mockSetGameErrorState).not.toHaveBeenCalled();
      expect(mockGetGame).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('rethrows duck-typed tier mismatch errors (code === TIER_MISMATCH)', async () => {
      const duckTyped = Object.assign(new Error('TIER_MISMATCH'), { code: 'TIER_MISMATCH' });
      const wrapped = withErrorHandling(async () => { throw duckTyped; }, () => GAME_ID);

      await expect(wrapped()).rejects.toBe(duckTyped);
      expect(mockSetGameErrorState).not.toHaveBeenCalled();
    });
  });

  describe('error attribution', () => {
    it('prefers context.agentName over the queue head for botName and context.model for model', async () => {
      mockGetGame.mockResolvedValue(makeGame({
        gameState: GAME_STATES.DAY_DISCUSSION,
        gameStateProcessQueue: ['Bob'],
      }));
      const botError = new BotResponseError('agent failed', 'd', {
        agentName: 'Alice',
        model: 'explicit-model',
      });
      const wrapped = withErrorHandling(async () => { throw botError; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.botName).toBe('Alice');
      expect(systemError.context.model).toBe('explicit-model');
    });

    it('falls back to context.botName when agentName is absent', async () => {
      const botError = new BotResponseError('agent failed', 'd', { botName: 'Bob' });
      const wrapped = withErrorHandling(async () => { throw botError; }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.botName).toBe('Bob');
      // model resolved from game.bots by name
      expect(systemError.context.model).toBe('model-bob');
    });

    it('uses gameStateParamQueue[0] as botName when game is in WELCOME state', async () => {
      mockGetGame.mockResolvedValue(makeGame({
        gameState: GAME_STATES.WELCOME,
        gameStateParamQueue: ['Alice', 'Bob'],
        gameStateProcessQueue: ['Bob'],
      }));
      const wrapped = withErrorHandling(async () => { throw new Error('boom'); }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.botName).toBe('Alice');
      expect(systemError.context.model).toBe('model-alice');
      expect(systemError.context.gameState).toBe(GAME_STATES.WELCOME);
    });

    it('uses gameStateProcessQueue[0] as botName for non-WELCOME states', async () => {
      mockGetGame.mockResolvedValue(makeGame({
        gameState: GAME_STATES.VOTE,
        gameStateParamQueue: ['Alice'],
        gameStateProcessQueue: ['Bob', 'Alice'],
      }));
      const wrapped = withErrorHandling(async () => { throw new Error('boom'); }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.botName).toBe('Bob');
      expect(systemError.context.model).toBe('model-bob');
      expect(systemError.context.gameState).toBe(GAME_STATES.VOTE);
    });

    it('resolves the Game Master model from gameMasterAiType', async () => {
      mockGetGame.mockResolvedValue(makeGame({
        gameState: GAME_STATES.NIGHT,
        gameStateProcessQueue: ['Game Master'],
      }));
      const wrapped = withErrorHandling(async () => { throw new Error('gm boom'); }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.botName).toBe('Game Master');
      expect(systemError.context.model).toBe('gm-model-x');
    });

    it('omits botName/model/gameState from context when they cannot be resolved', async () => {
      mockGetGame.mockResolvedValue(makeGame({
        gameState: undefined,
        gameStateParamQueue: [],
        gameStateProcessQueue: [],
      }));
      const wrapped = withErrorHandling(async () => { throw new Error('boom'); }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context).not.toHaveProperty('botName');
      expect(systemError.context).not.toHaveProperty('model');
      expect(systemError.context).not.toHaveProperty('gameState');
    });

    it('still writes the original error state when getGame fails during attribution', async () => {
      mockGetGame.mockRejectedValue(new Error('firestore down'));
      const wrapped = withErrorHandling(async () => { throw new Error('original failure'); }, () => GAME_ID);

      const response = await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.error).toBe('original failure');
      // No attribution available, but error is not masked
      expect(systemError.context).not.toHaveProperty('botName');
      expect(systemError.context).not.toHaveProperty('model');
      expect(response).toEqual({ game: ERROR_GAME, messages: [] });
    });
  });

  describe('deleted-game stale no-op', () => {
    // Observed live 2026-08-13: a player deleted a game while welcome retries
    // were in flight; every retry produced a 3-4 line error cascade because
    // setGameErrorState also failed on the missing doc.
    it('logs a single STALE_ACTION warn and returns a benign response when the game doc is gone', async () => {
      mockGetGame.mockRejectedValue(new Error('Game not found'));
      async function welcomeAction(_gameId: string): Promise<GameActionResponse> {
        throw new Error('Game not found');
      }
      const wrapped = withErrorHandling(welcomeAction, (gameId) => gameId);

      const response = await wrapped(GAME_ID);

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('STALE_ACTION welcomeAction'),
        expect.objectContaining({ gameId: GAME_ID, function: 'welcomeAction' })
      );
      expect(logger.error).not.toHaveBeenCalled();
      expect(mockSetGameErrorState).not.toHaveBeenCalled();
      expect(response).toEqual({ game: { id: GAME_ID, errorState: null }, messages: [] });
    });

    it('also matches wrapped messages like "Failed to add message: Game not found"', async () => {
      mockGetGame.mockRejectedValue(new Error('Game not found'));
      const wrapped = withErrorHandling(
        async () => { throw new Error('Failed to add message: Game not found'); },
        () => GAME_ID
      );

      const response = await wrapped();

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.error).not.toHaveBeenCalled();
      expect(mockSetGameErrorState).not.toHaveBeenCalled();
      expect((response.game as any).errorState).toBeNull();
    });

    it('still persists the error state when the game doc exists despite a "Game not found" message', async () => {
      // e.g. a subquery threw "Game not found" but the game itself is alive —
      // that is a genuine error, not a deleted game.
      mockGetGame.mockResolvedValue(makeGame());
      const wrapped = withErrorHandling(
        async () => { throw new Error('Game not found'); },
        () => GAME_ID
      );

      const response = await wrapped();

      expect(logger.warn).not.toHaveBeenCalled();
      expect(mockSetGameErrorState).toHaveBeenCalledTimes(1);
      expect(response).toEqual({ game: ERROR_GAME, messages: [] });
    });
  });

  describe('error-state persistence failures (#12)', () => {
    it('does not mask the original error when setGameErrorState throws — returns a fallback game carrying the error', async () => {
      const game = makeGame();
      mockGetGame.mockResolvedValue(game);
      mockSetGameErrorState.mockRejectedValue(new Error('firestore write failed'));
      const wrapped = withErrorHandling(async () => { throw new Error('original failure'); }, () => GAME_ID);

      const response = await wrapped();

      // The original error still surfaces via the returned game's errorState,
      // built from the game we already loaded for attribution.
      expect(response.messages).toEqual([]);
      expect((response.game as any).errorState.error).toBe('original failure');
      expect((response.game as any).id).toBe(GAME_ID);
      // The persist failure is logged, not thrown.
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to persist error state'),
        expect.objectContaining({ originalError: 'original failure' })
      );
    });

    it('falls back to a minimal error game when both attribution and persistence fail', async () => {
      mockGetGame.mockRejectedValue(new Error('firestore down'));
      mockSetGameErrorState.mockRejectedValue(new Error('firestore write failed'));
      const wrapped = withErrorHandling(async () => { throw new Error('original failure'); }, () => GAME_ID);

      const response = await wrapped();

      expect((response.game as any).id).toBe(GAME_ID);
      expect((response.game as any).errorState.error).toBe('original failure');
    });
  });

  describe('function name attribution (#13a)', () => {
    it('falls back to "anonymousAction" when the wrapped function has no name', async () => {
      const wrapped = withErrorHandling(async () => { throw new Error('boom'); }, () => GAME_ID);

      await wrapped();

      const { systemError } = lastErrorStateCall();
      expect(systemError.context.function).toBe('anonymousAction');
      expect(logger.error).toHaveBeenCalledWith(
        'Game action failed: anonymousAction',
        expect.objectContaining({ function: 'anonymousAction' })
      );
    });

    it('uses the real function name when present', async () => {
      async function namedImpl(_gameId: string): Promise<GameActionResponse> {
        throw new Error('boom');
      }
      const wrapped = withErrorHandling(namedImpl, () => GAME_ID);

      await wrapped(GAME_ID);

      expect(lastErrorStateCall().systemError.context.function).toBe('namedImpl');
    });
  });

  describe('gameId extraction', () => {
    it('uses the gameIdExtractor to pick the gameId from arbitrary argument shapes', async () => {
      const wrapped = withErrorHandling(
        async (_a: number, _opts: { gameId: string }) => { throw new Error('boom'); },
        (_a, opts) => opts.gameId
      );

      await wrapped(42, { gameId: 'extracted-id' });

      expect(mockGetGame).toHaveBeenCalledWith('extracted-id');
      const { gameId, systemError } = lastErrorStateCall();
      expect(gameId).toBe('extracted-id');
      expect(systemError.context.gameId).toBe('extracted-id');
    });
  });
});

describe('content-filter refusals', () => {
  it('types a ModelRefusalError as MODEL_REFUSAL with the provider reason in context and the log', async () => {
    const err = new ModelRefusalError('gemini-3.8-flash', 'gemini-3.8-flash refused the prompt (blockReason: PROHIBITED_CONTENT)', 'PROHIBITED_CONTENT');
    const wrapped = withErrorHandling(async function talkToAll() { throw err; }, () => GAME_ID);

    await wrapped();

    const { systemError } = lastErrorStateCall();
    expect(systemError.code).toBe('MODEL_REFUSAL');
    expect(systemError.context.refusalReason).toBe('PROHIBITED_CONTENT');
    expect(systemError.error).toBe('gemini-3.8-flash refused the prompt (blockReason: PROHIBITED_CONTENT)');
    expect(systemError.recoverable).toBe(true);
    expect(logger.error).toHaveBeenCalledWith(
      'Game action failed: talkToAll',
      expect.objectContaining({ code: 'MODEL_REFUSAL', refusalReason: 'PROHIBITED_CONTENT' })
    );
  });

  it('puts the refusing model\'s provider on the game\'s block list, attributed to the failing bot', async () => {
    mockGetGame.mockResolvedValue(makeGame({ gameStateProcessQueue: ['Alice'], currentDay: 2 }));
    const err = new ModelRefusalError('gemini-3.8-flash', 'gemini-3.8-flash refused the prompt (blockReason: PROHIBITED_CONTENT)', 'PROHIBITED_CONTENT');
    const wrapped = withErrorHandling(async () => { throw err; }, () => GAME_ID);

    await wrapped();

    expect(mockRecordProviderBlock).toHaveBeenCalledWith(GAME_ID, 'model-alice', 'PROHIBITED_CONTENT', 'Alice', 2);
    // A failed block write must not mask the refusal itself.
    mockRecordProviderBlock.mockRejectedValueOnce(new Error('firestore down'));
    await withErrorHandling(async () => { throw err; }, () => GAME_ID)();
    expect(mockSetGameErrorState).toHaveBeenCalledTimes(2);
  });

  it('marks today\'s human messages our own screen disliked as the likely cause', async () => {
    mockGetGame.mockResolvedValue(makeGame({ gameStateProcessQueue: ['Alice'], currentDay: 2 }));
    (findSuspectMessages as jest.Mock).mockResolvedValueOnce([{ id: 'm7', author: 'Human' }]);
    const err = new ModelRefusalError('gemini-3.8-flash', 'gemini-3.8-flash refused the prompt (blockReason: PROHIBITED_CONTENT)', 'PROHIBITED_CONTENT');

    await withErrorHandling(async () => { throw err; }, () => GAME_ID)();

    expect(findSuspectMessages).toHaveBeenCalledWith(GAME_ID, 2);
    expect(lastErrorStateCall().systemError.context.suspects).toEqual([{ id: 'm7', author: 'Human' }]);
    // A failed lookup must not mask the refusal, and an ordinary error looks nothing up.
    (findSuspectMessages as jest.Mock).mockRejectedValueOnce(new Error('firestore down'));
    await withErrorHandling(async () => { throw err; }, () => GAME_ID)();
    expect(mockSetGameErrorState.mock.calls[1][1].code).toBe('MODEL_REFUSAL');
    expect(mockSetGameErrorState.mock.calls[1][1].context).not.toHaveProperty('suspects');
    (findSuspectMessages as jest.Mock).mockClear();
    await withErrorHandling(async () => { throw new Error('timeout'); }, () => GAME_ID)();
    expect(findSuspectMessages).not.toHaveBeenCalled();
  });

  it('types a server-side block (provider already refused this game) as PROVIDER_BLOCKED and records nothing new', async () => {
    const err = new ProviderBlockedError('GOOGLE_API_KEY', { provider: 'Google', reason: 'PROHIBITED_CONTENT', model: 'gemini-flash', day: 1, at: 1 });
    const wrapped = withErrorHandling(async () => { throw err; }, () => GAME_ID);

    await wrapped();

    const { systemError } = lastErrorStateCall();
    expect(systemError.code).toBe('PROVIDER_BLOCKED');
    expect(systemError.error).toMatch(/Google is blocked in this game/);
    expect(mockRecordProviderBlock).not.toHaveBeenCalled();
  });

  it('types the vote path\'s BotResponseError wrapper the same way', async () => {
    const err = new BotResponseError(
      'gemini-3.1-pro-preview refused the prompt (blockReason: PROHIBITED_CONTENT)',
      'Bot Solana (gemini-pro) encountered an error during voting',
      { botName: 'Solana', aiType: 'gemini-pro', action: 'vote', originalError: 'ModelRefusalError' },
      true
    );
    const wrapped = withErrorHandling(async () => { throw err; }, () => GAME_ID);

    await wrapped();

    const { systemError } = lastErrorStateCall();
    expect(systemError.code).toBe('MODEL_REFUSAL');
    expect(systemError.context.refusalReason).toBe('PROHIBITED_CONTENT');
    expect(systemError.context.botName).toBe('Solana');
  });

  it('leaves an ordinary failure untyped', async () => {
    const wrapped = withErrorHandling(async () => { throw new Error('Empty response from Google API (finishReason=STOP)'); }, () => GAME_ID);

    await wrapped();

    const { systemError } = lastErrorStateCall();
    expect(systemError.code).toBeUndefined();
    expect(systemError.context.refusalReason).toBeUndefined();
  });
});

describe('withGameErrorHandling', () => {
  it('treats the first argument as the gameId', async () => {
    const wrapped = withGameErrorHandling(
      async (_gameId: string, _other: string) => { throw new Error('boom'); }
    );

    await wrapped('first-arg-game', 'something-else');

    expect(mockGetGame).toHaveBeenCalledWith('first-arg-game');
    const { gameId } = lastErrorStateCall();
    expect(gameId).toBe('first-arg-game');
  });

  it('passes through successful results unchanged', async () => {
    const result: GameActionResponse = { game: makeGame(), messages: [] };
    const wrapped = withGameErrorHandling(async (_gameId: string) => result);

    await expect(wrapped(GAME_ID)).resolves.toEqual(result);
    expect(mockSetGameErrorState).not.toHaveBeenCalled();
  });
});
