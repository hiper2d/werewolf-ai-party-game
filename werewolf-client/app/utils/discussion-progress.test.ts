import {autoVoteThreshold, discussionProgress} from './discussion-progress';

describe('autoVoteThreshold', () => {
    it('is players x 3.5 at a full table and longer per head at a small one', () => {
        expect(autoVoteThreshold(16)).toBe(56);
        expect(autoVoteThreshold(12)).toBe(42);
        expect(autoVoteThreshold(8)).toBe(38);
        expect(autoVoteThreshold(4)).toBe(34);
        expect(autoVoteThreshold(0)).toBe(0);
    });
    it('never grows when a player dies', () => {
        for (let alive = 3; alive < 16; alive++) {
            expect(autoVoteThreshold(alive)).toBeLessThanOrEqual(autoVoteThreshold(alive + 1));
        }
    });
});

describe('discussionProgress', () => {
    const bots = (n: number) => Array.from({length: n}, () => ({isAlive: true}));
    it('counts the day against the same threshold the server votes at', () => {
        // 7 bots + the human = 8 players = 38 messages.
        expect(discussionProgress({bots: bots(7), dayActivityCounter: {a: 10, b: 9}})).toEqual({percentage: 50, messagesLeft: 19, canVote: true});
        expect(discussionProgress({bots: bots(7), dayActivityCounter: {a: 10}}).canVote).toBe(false);
    });
});
