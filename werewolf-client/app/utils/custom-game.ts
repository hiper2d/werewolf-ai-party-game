/**
 * The game form is a Paid feature with one free game (Alex's decisions of 2026-12-13 and
 * 2026-12-15). A Free account plays the ready-made stories as often as its daily allowance
 * lets it, and may create ONE game of its own with the form, on the Free models. After that the
 * form asks for a balance. Every Free account gets the one game counted from the day of the
 * change, also an account that made form games before it: the mark is `users.freeCustomGame`,
 * which no account had before.
 *
 * Pure: the read and the write are in app/api/custom-game.ts.
 */

/** What createGame writes on the account when its free game is created. */
export interface FreeCustomGameMark {
    gameId: string;
    /** Epoch ms. */
    at: number;
}

export const CUSTOM_GAME_USED_MESSAGE =
    'You have used your free custom game. Creating your own games is part of Paid: add a balance on your profile page. The stories stay free.';

export function isCustomGameUsedError(message: string | undefined | null): boolean {
    return !!message && message.includes('used your free custom game');
}

/** Whether an account on `tier` may still create a game with the form. A Paid account always may. */
export function mayCreateCustomGame(tier: string | undefined, mark: FreeCustomGameMark | undefined | null): boolean {
    return tier === 'paid' || !mark?.gameId;
}
