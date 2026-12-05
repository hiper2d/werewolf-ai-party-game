import {hideMessagesAfterRefusal} from './content-hide-actions';
import {db} from '@/firebase/server';
import {auth} from '@/auth';
import {getGame} from '@/app/api/game-actions';
import {publishGame} from '@/app/api/game-session-view';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {Bot, Game, GAME_ROLES, GAME_STATES, MessageType, RECIPIENT_ALL} from '@/app/api/game-models';
import {LLM_CONSTANTS} from '@/app/ai/ai-models';
import {providerKeyOf} from '@/app/api/provider-blocks';
import {HIDDEN_MESSAGE_TEXT} from '@/app/utils/content-hide';

jest.mock('@/firebase/server', () => ({db: {collection: jest.fn(), batch: jest.fn()}}));
jest.mock('firebase-admin', () => ({firestore: {FieldValue: {delete: () => '__DELETE__'}}}));
jest.mock('@/auth', () => ({auth: jest.fn()}));
jest.mock('@/app/api/game-actions', () => ({getGame: jest.fn()}));
jest.mock('@/app/api/tier-guards', () => ({ensureUserCanAccessGame: jest.fn(async () => ({gameTier: 'free', userTier: 'free'}))}));
jest.mock('@/app/api/game-session-view', () => ({
    publishGame: jest.fn(async () => 7),
    gameForSession: jest.fn(async (game: any) => game),
    messagesForSession: jest.fn(async (_game: any, messages: any) => messages),
}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn(), flush: jest.fn()}}));

const HOST = 'host@example.com';
const FRIEND = 'friend@example.com';
const MODEL = LLM_CONSTANTS.GEMINI_FLASH;
const KEY = providerKeyOf(MODEL)!;
const block = {provider: 'Google', reason: 'PROHIBITED_CONTENT', model: MODEL, day: 2, at: 1};
const bot = (name: string) => ({name, role: GAME_ROLES.VILLAGER, isAlive: true, aiType: MODEL} as Bot);

let stored: Game;
let messages: Record<string, any>;
let gameWrites: any[];
let messageWrites: Array<{id: string; data: any}>;
const signIn = (email: string | null) => (auth as jest.Mock).mockResolvedValue(email ? {user: {email}} : null);

beforeEach(() => {
    jest.clearAllMocks();
    gameWrites = [];
    messageWrites = [];
    stored = {
        id: 'g1', ownerEmail: HOST, humanPlayerName: 'Ann', humanPlayerRole: GAME_ROLES.VILLAGER,
        gameState: GAME_STATES.DAY_DISCUSSION, currentDay: 2, createdAt: 5, bots: [bot('Bo'), bot('Cy')],
        providerBlocks: {[KEY]: block},
        errorState: {
            error: 'refused', details: '', recoverable: true, timestamp: 1, code: 'MODEL_REFUSAL',
            context: {model: MODEL, botName: 'Cy', suspects: [{id: 'm1', author: 'Ann'}, {id: 'm2', author: 'Bo'}]},
        },
    } as unknown as Game;
    messages = {
        m1: {recipientName: RECIPIENT_ALL, authorName: 'Ann', msg: 'crude', messageType: MessageType.HUMAN_PLAYER_MESSAGE, day: 2, timestamp: 1},
        m2: {recipientName: RECIPIENT_ALL, authorName: 'Bo', msg: 'crude too', messageType: MessageType.HUMAN_PLAYER_MESSAGE, day: 2, timestamp: 2},
        m3: {recipientName: RECIPIENT_ALL, authorName: 'Cy', msg: {reply: 'quoting it', thinking: 'hm'}, messageType: MessageType.BOT_ANSWER, day: 2, timestamp: 3},
        old: {recipientName: RECIPIENT_ALL, authorName: 'Ann', msg: 'yesterday', messageType: MessageType.HUMAN_PLAYER_MESSAGE, day: 1, timestamp: 0},
    };
    (getGame as jest.Mock).mockImplementation(async () => stored);
    (db!.collection as jest.Mock).mockImplementation(() => ({doc: () => ({
        update: async (data: any) => { gameWrites.push(data); },
        collection: () => ({doc: (id: string) => ({
            get: async () => ({id, exists: !!messages[id], data: () => messages[id], ref: {id}}),
        })}),
    })}));
    (db!.batch as jest.Mock).mockImplementation(() => ({
        update: (ref: {id: string}, data: any) => { messageWrites.push({id: ref.id, data}); },
        commit: async () => {},
    }));
    signIn(HOST);
});

/** Bo is a person: a shared game with two seats. */
const share = () => {
    stored = {...stored, seats: {
        [firebaseUidForEmail(HOST)]: {email: HOST, character: 'Ann', payer: true, joinedAt: 1},
        [firebaseUidForEmail(FRIEND)]: {email: FRIEND, character: 'Bo', payer: false, joinedAt: 2},
    }} as Game;
};

describe('hideMessagesAfterRefusal', () => {
    it('rewrites the message, keeps the original, and gives the same model its one more attempt', async () => {
        const result = await hideMessagesAfterRefusal('g1', ['m1']);
        expect(result).toMatchObject({ok: true, retried: true});
        expect(messageWrites).toEqual([{id: 'm1', data: expect.objectContaining({msg: HIDDEN_MESSAGE_TEXT, hidden: 'host', hiddenOriginal: 'crude'})}]);
        expect(gameWrites).toHaveLength(1);
        expect(gameWrites[0]).toMatchObject({errorState: null, retryHint: null, [`providerBlocks.${KEY}`]: '__DELETE__'});
        expect(gameWrites[0][`providerSecondChances.${KEY}`]).toMatchObject({model: MODEL, liftedAt: expect.any(Number)});
        if (!result.ok) throw new Error('unreachable');
        expect(result.game.errorState).toBeNull();
        expect(result.game.providerBlocks).toEqual({});
        expect(result.game.pulse).toBe(7);
        expect(result.messages).toEqual([expect.objectContaining({id: 'm1', msg: HIDDEN_MESSAGE_TEXT, hidden: 'host'})]);
        // Every screen gets the hidden message under its id.
        expect((publishGame as jest.Mock).mock.calls[0][1]).toEqual(result.messages);
    });

    it("hides a bot's reply without its thinking", async () => {
        await hideMessagesAfterRefusal('g1', ['m3']);
        expect(messageWrites[0].data).toMatchObject({msg: {reply: HIDDEN_MESSAGE_TEXT}, hiddenOriginal: {reply: 'quoting it', thinking: 'hm'}});
    });

    it('after the second refusal hides the message but leaves the block and the error', async () => {
        stored = {...stored, providerSecondChances: {[KEY]: {...block, liftedAt: 3}}, providerBlocks: {[KEY]: {...block, final: true}}} as Game;
        const result = await hideMessagesAfterRefusal('g1', ['m1']);
        expect(result).toMatchObject({ok: true, retried: false});
        expect(messageWrites).toHaveLength(1);
        // The hidden message is no longer marked; the other one still is.
        expect(gameWrites[0].errorState.context.suspects).toEqual([{id: 'm2', author: 'Bo'}]);
        expect(gameWrites[0]).not.toHaveProperty(`providerBlocks.${KEY}`);
    });

    it('lets a joined player hide their own message and nobody else\'s', async () => {
        share();
        signIn(FRIEND);
        expect(await hideMessagesAfterRefusal('g1', ['m1'])).toMatchObject({ok: false});
        expect(messageWrites).toHaveLength(0);
        expect(await hideMessagesAfterRefusal('g1', ['m2'])).toMatchObject({ok: true, retried: true});
        expect(messageWrites[0].data.hidden).toBe('author');
    });

    it('refuses an earlier day, a stranger and a missing message', async () => {
        expect(await hideMessagesAfterRefusal('g1', ['old'])).toMatchObject({ok: false});
        expect(await hideMessagesAfterRefusal('g1', ['nope'])).toMatchObject({ok: false});
        signIn('stranger@example.com');
        expect(await hideMessagesAfterRefusal('g1', ['m1'])).toMatchObject({ok: false});
        signIn(null);
        expect(await hideMessagesAfterRefusal('g1', ['m1'])).toMatchObject({ok: false});
        expect(messageWrites).toHaveLength(0);
        expect(gameWrites).toHaveLength(0);
    });

    it('does nothing when the game is not stopped on a refusal', async () => {
        stored = {...stored, errorState: {...stored.errorState!, code: undefined, error: 'timeout'}} as Game;
        expect(await hideMessagesAfterRefusal('g1', ['m1'])).toMatchObject({ok: true, retried: false, messages: []});
        stored = {...stored, errorState: null} as Game;
        expect(await hideMessagesAfterRefusal('g1', ['m1'])).toMatchObject({ok: true, retried: false, messages: []});
        expect(messageWrites).toHaveLength(0);
        expect(gameWrites).toHaveLength(0);
    });

    it('skips a message somebody else hid meanwhile', async () => {
        messages.m1 = {...messages.m1, msg: HIDDEN_MESSAGE_TEXT, hidden: 'author'};
        const result = await hideMessagesAfterRefusal('g1', ['m1']);
        expect(result).toMatchObject({ok: true, retried: false, messages: []});
        expect(messageWrites).toHaveLength(0);
    });
});
