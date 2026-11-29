
import { replayNight } from './night-actions';
import { db } from "@/firebase/server";
import { auth } from "@/auth";
import { GAME_STATES, Game, MessageType } from "@/app/api/game-models";

// Mock dependencies
// One step of a game at a time (turn-lock.ts): free in these tests, covered by turn-lock.test.ts.
jest.mock("@/app/api/turn-lock", () => ({
    acquireTurnLock: jest.fn(async () => ({id: "test-lock", waited: false})),
    releaseTurnLock: jest.fn(async () => undefined),
    oneStepAtATime: (_name: string, _getGame: unknown, impl: unknown) => impl,
}));

jest.mock("@/firebase/server", () => ({
    db: {
        collection: jest.fn(),
        runTransaction: jest.fn()
    }
}));

jest.mock("@/auth", () => ({
    auth: jest.fn()
}));

jest.mock("./game-actions", () => ({
    getGame: jest.fn(),
    setGameErrorState: jest.fn().mockImplementation((gameId, error) => {
        return { errorState: error };
    }),
    consumeModelOverride: jest.fn(async (_gameId: string, game: any) => game),
    getRecentIllustrationMessages: jest.fn(async () => [])
}));

jest.mock("@/app/utils/tier-utils", () => ({
    getApiKeysForUser: jest.fn()
}));

jest.mock("@/app/api/tier-guards", () => ({
    ensureUserCanAccessGame: jest.fn()
}));

import { getGame } from "./game-actions";

describe('replayNight', () => {
    const mockGameId = 'test-game-id';
    const mockUserEmail = 'test@example.com';
    const currentDay = 2;

    beforeEach(() => {
        jest.clearAllMocks();

        // Mock auth
        (auth as jest.Mock).mockResolvedValue({
            user: { email: mockUserEmail }
        });
    });

    it('should clear night narratives for the current day', async () => {
        // Setup mock game state
        const mockGame: Partial<Game> = {
            id: mockGameId,
            gameState: GAME_STATES.NIGHT_RESULTS,
            currentDay: currentDay,
            createdWithTier: 'paid',
            nightNarratives: [
                { day: 1, narrative: "Day 1 narrative" },
                { day: 2, narrative: "Day 2 narrative (to be cleared)" }
            ]
        };

        (getGame as jest.Mock).mockResolvedValue(mockGame);

        // Mock DB chain
        const mockGetMessages = jest.fn().mockResolvedValue({
            empty: false,
            docs: [{ 
                ref: { delete: jest.fn() }, 
                data: () => ({ timestamp: 1000 }) 
            }],
            size: 1
        });

        const mockLimit = jest.fn().mockReturnValue({ get: mockGetMessages });
        const mockOrderBy = jest.fn().mockReturnValue({ limit: mockLimit });
        
        // Helper to create a chainable query object
        const createQueryMock = () => {
            const queryMock: any = {
                where: jest.fn().mockReturnThis(),
                orderBy: mockOrderBy,
                limit: mockLimit,
                get: mockGetMessages
            };
            return queryMock;
        };

        const mockUpdate = jest.fn();
        const mockDoc = jest.fn().mockReturnValue({
            collection: jest.fn().mockImplementation((colName) => {
                if (colName === 'messages') {
                    return createQueryMock();
                }
                return {};
            }),
            update: mockUpdate,
            get: jest.fn()
        });

        // db is module-mocked above, so it is always defined here; the non-null
        // assertion only silences the `Firestore | undefined` static type.
        (db!.collection as jest.Mock).mockReturnValue({
            doc: mockDoc
        });

        // Execute replayNight
        await replayNight(mockGameId);

        // Verify update call
        expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({
            gameState: GAME_STATES.VOTE_RESULTS,
            nightResults: {},
            resolvedNightState: null,
            nightNarratives: [{ day: 1, narrative: "Day 1 narrative" }] // Day 2 should be removed
        }));
    });

    it('refuses to replay a free-tier game', async () => {
        const mockGame: Partial<Game> = {
            id: mockGameId,
            gameState: GAME_STATES.NIGHT_RESULTS,
            currentDay: currentDay,
            createdWithTier: 'free',
            nightNarratives: []
        };
        (getGame as jest.Mock).mockResolvedValue(mockGame);

        const mockUpdate = jest.fn();
        (db!.collection as jest.Mock).mockReturnValue({
            doc: jest.fn().mockReturnValue({ collection: jest.fn(), update: mockUpdate, get: jest.fn() })
        });

        const result = await replayNight(mockGameId);

        // The guard rejects before anything is deleted or reset.
        expect(mockUpdate).not.toHaveBeenCalled();
        expect(result.game.errorState?.error).toContain('paid tier');
    });
});
