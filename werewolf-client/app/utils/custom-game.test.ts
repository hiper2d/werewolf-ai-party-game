import {CUSTOM_GAME_USED_MESSAGE, isCustomGameUsedError, mayCreateCustomGame} from './custom-game';

describe('the one free custom game', () => {
    it('a Free account that has not made one may', () => {
        expect(mayCreateCustomGame('free', undefined)).toBe(true);
        expect(mayCreateCustomGame('free', null)).toBe(true);
        expect(mayCreateCustomGame(undefined, undefined)).toBe(true);
    });

    it('a Free account that has made one may not', () => {
        expect(mayCreateCustomGame('free', {gameId: 'g1', at: 1})).toBe(false);
    });

    it('a Paid account always may, whatever it did while Free', () => {
        expect(mayCreateCustomGame('paid', undefined)).toBe(true);
        expect(mayCreateCustomGame('paid', {gameId: 'g1', at: 1})).toBe(true);
    });

    it('the refusal is recognised by its wording', () => {
        expect(isCustomGameUsedError(CUSTOM_GAME_USED_MESSAGE)).toBe(true);
        expect(isCustomGameUsedError(`Failed to create game: ${CUSTOM_GAME_USED_MESSAGE}`)).toBe(true);
        expect(isCustomGameUsedError('Insufficient balance')).toBe(false);
        expect(isCustomGameUsedError(undefined)).toBe(false);
    });
});
