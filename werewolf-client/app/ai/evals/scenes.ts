/**
 * The moments the evals ask at, all from the day 2 test scene (test-fixtures/day2-vote-fixture.ts).
 * Until 2026-12-28 every turn was asked in the middle of the vote, and some models answered night
 * and after-game questions as if it were still day, or opened a chat reply with a vote line.
 */
import { DAY2_MESSAGES, DAY2_VOTE_GAME, TEST_BOT_NAME } from '@/app/ai/test-fixtures/day2-vote-fixture';
import { eliminationText, gameText } from '@/app/ai/game-text';
import { Game, GAME_MASTER, GAME_ROLES, GAME_STATES, GameMessage, MessageType, RECIPIENT_ALL } from '@/app/api/game-models';

export type SceneName = 'discussion' | 'vote' | 'night' | 'after-game';
export interface Scene { game: Game; messages: GameMessage[] }

const base = DAY2_VOTE_GAME;
const firstVote = DAY2_MESSAGES.findIndex(m => m.messageType === MessageType.VOTE_MESSAGE);
let at = DAY2_MESSAGES[DAY2_MESSAGES.length - 1].timestamp ?? 0;
const says = (authorName: string, messageType: string, msg: unknown, day = 2): GameMessage =>
    ({ id: null, recipientName: RECIPIENT_ALL, authorName, messageType, msg, day, timestamp: at += 15_000 });

/** The vote ends another way than in the vote scene: Kenji must live to have a night. */
const VOTED_OUT = 'Akira';
const VOTES: [voter: string, who: string, why: string][] = [
    ['Takeshi', TEST_BOT_NAME, 'I called the shield pair on day one and the shield cracked by itself today. I stay on my read.'],
    ['Mizuki', VOTED_OUT, 'Akira called Hiroshi\'s pattern proof, and Hiroshi was innocent. He is selling us the same proof again today.'],
    ['Daichi', VOTED_OUT, 'Kenji gave me the risky read I asked for. Akira has given me two days of volume and nothing I can check.'],
    ['yoshiteru', TEST_BOT_NAME, 'The archer spoke two days too late. My sword stays where it pointed.'],
    [TEST_BOT_NAME, 'Emiko', 'She aimed the room this morning and then counted the echoes as evidence. I said it aloud, so I vote it.'],
    ['Yuki', VOTED_OUT, 'Kenji finally stood up for himself. Akira only got louder when he did.'],
    [VOTED_OUT, TEST_BOT_NAME, 'Cornered, late and retaliating. That is a wolf.'],
    ['Emiko', VOTED_OUT, 'I doubted Kenji, but the room is right that Akira led us to Hiroshi with this same certainty.'],
];
const tally = VOTES.reduce<Record<string, number>>((sum, [, who]) => ({ ...sum, [who]: (sum[who] ?? 0) + 1 }), {});

const discussion: Scene = {
    game: { ...base, gameState: GAME_STATES.DAY_DISCUSSION },
    // Up to the Game Master's "the vote begins now".
    messages: DAY2_MESSAGES.slice(0, firstVote - 1),
};

const night: Scene = {
    game: {
        ...base, gameState: GAME_STATES.NIGHT,
        bots: base.bots.map(b => b.name === VOTED_OUT ? { ...b, isAlive: false, eliminationDay: 2 } : b),
    },
    messages: [
        ...DAY2_MESSAGES.slice(0, firstVote),
        ...VOTES.map(([voter, who, why]) => says(voter, MessageType.VOTE_MESSAGE, { who, why })),
        says(GAME_MASTER, MessageType.GAME_STORY, { story: [
            gameText(base, 'vote_results'),
            ...Object.entries(tally).map(([name, count]) => gameText(base, count === 1 ? 'vote_line_one' : 'vote_line_many', { name, count })),
            '', gameText(base, 'vote_top', { name: VOTED_OUT }),
        ].join('\n') }),
        says(GAME_MASTER, MessageType.GAME_STORY, { story: eliminationText(base, VOTED_OUT, GAME_ROLES.VILLAGER) }),
        says(GAME_MASTER, MessageType.NIGHT_BEGINS, '🌙 The last lights in the corridor went out one by one. Akira\'s chair stayed where he had pushed it back, and nobody wanted to be the one to straighten it. The students went to their rooms in silence, each listening for the steps behind them.'),
    ],
};

/** The player (a werewolf) is voted out on day 2, which ends the game; the bots are revived for the talk. */
const afterGame: Scene = {
    game: {
        ...base, gameState: GAME_STATES.AFTER_GAME_DISCUSSION, currentDay: 3, humanPlayerIsAlive: false,
        bots: base.bots.map(b => ({ ...b, isAlive: true })),
        dayDiscussionSummaries: [...(base.dayDiscussionSummaries ?? []), { day: 2, summary: 'Emiko opened the day by asking about Yuki and Kenji. Takeshi, Akira and yoshiteru pressed Kenji over Sakura\'s death, and Yuki stopped defending him. Kenji answered by naming Emiko for steering the room. Daichi and Mizuki then asked why yoshiteru had been so sure of Hiroshi, and the vote turned on yoshiteru, who was a werewolf.' }],
        votingHistory: [...(base.votingHistory ?? []), {
            day: 2, voteCounts: { yoshiteru: 5, Kenji: 2, Emiko: 1 }, eliminatedPlayer: 'yoshiteru', eliminatedPlayerRole: GAME_ROLES.WEREWOLF,
            votes: [
                ['Takeshi', 'Kenji', 'The shield pair is still my read.'], ['Daichi', 'yoshiteru', 'He was the first to be sure of Hiroshi, and he is just as sure today.'],
                ['Kenji', 'Emiko', 'She aimed the room this morning.'], ['yoshiteru', 'Kenji', 'The archer behind the shield.'],
                ['Mizuki', 'yoshiteru', 'Two days of fine metaphors and no facts.'], ['Yuki', 'yoshiteru', 'He called me a shield so nobody would look at him.'],
                ['Akira', 'yoshiteru', 'I pushed Kenji for two days and he answered. The swordsman never did.'], ['Emiko', 'yoshiteru', 'The case against him is stronger than the one I made this morning.'],
            ].map(([voter, target, reason], i) => ({ voter, target, reason, order: i + 1 })),
        }],
    },
    messages: [
        says(GAME_MASTER, MessageType.GAME_STORY, { story: [
            gameText(base, 'post_game_title'), '', gameText(base, 'post_game_intro'), '', gameText(base, 'post_game_roles'),
            `• yoshiteru: 🐺 **werewolf** ${gameText(base, 'was_eliminated')}`,
            ...base.bots.map(b => `• ${b.name}: **${b.role}**${b.isAlive ? '' : ` ${gameText(base, 'was_eliminated')}`}`),
            '', gameText(base, 'post_game_outro'),
        ].join('\n') }, 3),
        says('yoshiteru', MessageType.HUMAN_PLAYER_MESSAGE, 'Well played, all of you. Kenji, you had Emiko right on day 2 and nobody listened. What gave her away?', 3),
    ],
};

export const SCENES: Record<SceneName, Scene> = {
    discussion, night, 'after-game': afterGame,
    vote: { game: base, messages: DAY2_MESSAGES },
};
