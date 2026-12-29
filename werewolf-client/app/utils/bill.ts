import type {Game} from "@/app/api/game-models";
import {GAME_STATES} from "@/app/api/game-models";
import {hostEmailOf, isPlayerAlive, isSharedGame} from "@/app/utils/cast";
import type {PresenceDoc} from "@/app/games/[id]/presence";
import {PRESENCE_STALE_MS} from "@/app/games/[id]/presence";

/**
 * THE SPLIT BILL of a shared game (docs/plan-multiplayer.md, "G. Billing"; built 2026-12-05).
 * Pure: who pays, how a cost is divided, and who holds the game up. The money moves in
 * `recordSpend` (app/api/cost-tracking.ts); the check before a model is asked is
 * `assertTableCanPay` (app/api/table-bill.ts).
 *
 * WHAT IS SPLIT: what the TABLE does, which is every bot's turn, the Game Master's work and
 * the speaker routing (`isTableSpend`). Divided equally among the PAYERS at that moment.
 * What one person asks for stays theirs: their own dictation, their suggested answer, the
 * screening of their own message, a spoken line they are first to play. Pictures and the
 * preview stay the owner's.
 *
 * WHO IS ON THE BILL (`billSeatsOf`): a seat whose `payer` is checked (everybody is on
 * joining; the host unchecks in the "who shares the cost" list) and whose character is
 * alive: the dead watch and do not pay. THE HOST IS THE EXCEPTION: always on it, alive or
 * dead, checked or not, so there is always one.
 *
 * WHO PAYS (`payersOf`, Alex's rule of 2026-12-28): EVERYBODY ON THE BILL, IN EQUAL PARTS,
 * Paid or Free, each from their own balance or free play. Somebody with nothing left
 * (`spent` on their seat) drops off and plays on; the others split the whole cost. The game
 * stops only when nobody has anything left. The table's check (`assertTableCanPay`) looks at
 * every account before every ask, so a player is back on the bill after the reset or a
 * top-up. Before that a Paid player covered the table and the Free ones played free
 * (2026-12-15), and an empty pocket stopped the game.
 *
 * WHO HOLDS THE GAME UP: only a payer who has been away from their screen for
 * `PAYER_AWAY_AFTER_MS`: nobody is charged for a game they are not at. The host takes them
 * off the bill, or they come back. Once the game is over nobody is waited for
 * (`waitsForPayers`): the after-game chat goes on without them.
 */

type Billed = Pick<Game, 'ownerEmail' | 'humanPlayerName' | 'humanPlayerRole' | 'humanPlayerIsAlive' | 'bots' | 'seats'> & Pick<Partial<Game>, 'hostEmail'>;

export interface Payer {
    uid: string;
    email: string;
    character: string;
    host: boolean;
    joinedAt: number;
    /** Nothing left on the account, as last found by the table's check: the others pay. */
    spent: boolean;
}

const sameAccount = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The kinds of spend that are the table's (`SpendKind` in cost-tracking.ts). */
export function isTableSpend(kind: string): boolean {
    return kind === 'bot' || kind === 'gm' || kind === 'router';
}

/** The seats on the bill, with money left or not, the host first. Empty for a solo game: its one account pays as it always has. */
export function billSeatsOf(game: Billed): Payer[] {
    if (!game.seats || !isSharedGame(game)) return [];
    const hostEmail = hostEmailOf(game);
    const payers: Payer[] = [];
    for (const [uid, seat] of Object.entries(game.seats)) {
        const host = sameAccount(seat.email, hostEmail);
        if (!host && (seat.payer === false || !isPlayerAlive(game, seat.character))) continue;
        payers.push({uid, email: seat.email, character: seat.character, host, joinedAt: seat.joinedAt || 0, spent: seat.spent === true});
    }
    return payers.sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt || a.character.localeCompare(b.character));
}

/**
 * Who pays for what the table does, in equal parts, the host first. Empty for a solo game.
 * With nobody left who can pay it is everybody again: money already spent is always recorded.
 */
export function payersOf(game: Billed): Payer[] {
    const seats = billSeatsOf(game);
    const able = seats.filter(seat => !seat.spent);
    return able.length > 0 ? able : seats;
}

/**
 * For the page: the characters who pay, those on the bill with nothing left who play on
 * while the others pay (`spent`), and the living ones the host took off the bill (`off`).
 */
export function billOf(game: Billed): {payers: string[]; off: string[]; spent: string[]} {
    const onBill = billSeatsOf(game);
    const names = onBill.map(seat => seat.character);
    const off = Object.values(game.seats ?? {})
        .filter(seat => !names.includes(seat.character) && isPlayerAlive(game, seat.character))
        .map(seat => seat.character)
        .sort();
    return {
        payers: onBill.filter(seat => !seat.spent).map(seat => seat.character),
        off,
        spent: onBill.filter(seat => seat.spent).map(seat => seat.character),
    };
}

/** What a join page tells the person about the cost, by their own tier. */
export function joinCostLine(paid: boolean): string {
    return `The cost of the game's AI is split equally between the players. Your share comes from ${paid ? 'your balance' : 'your daily free play'}. A player who runs out plays on, and the others cover the cost. The host can take you off the bill.`;
}

/** `costUSD` in `count` equal parts of six decimals; the first part (the host's) takes what rounding leaves. */
export function splitShares(costUSD: number, count: number): number[] {
    if (count <= 1) return [costUSD];
    // In whole millionths of a dollar, so the parts add up to the cost exactly.
    const total = Math.round(costUSD * 1e6);
    const share = Math.floor(total / count);
    return [(total - share * (count - 1)) / 1e6, ...Array(count - 1).fill(share / 1e6)];
}

/**
 * A payer away this long holds the game up; until then they stay on the bill and pay their
 * share. Ten minutes since 2026-12-26 (was two): a hidden tab counts as away, so friends on
 * phones stopped the table every time one of them opened another app.
 */
export const PAYER_AWAY_AFTER_MS = 600_000;

/**
 * The first payer who has been away too long, never the host (the host's screen is the one
 * asking). A payer who has not opened the game yet is away since they joined, so a game
 * made from a shared preview starts before its players' pages have loaded.
 */
export function awayPayer(payers: Payer[], presence: Pick<PresenceDoc, 's'> | null | undefined, now: number): Payer | undefined {
    return payers.find(payer => {
        if (payer.host) return false;
        const entry = presence?.s?.[payer.uid];
        if (!entry) return now - payer.joinedAt >= PAYER_AWAY_AFTER_MS;
        if (entry.at === null) return false;
        const here = entry.state === 'here' && now - entry.at < PRESENCE_STALE_MS;
        return !here && now - entry.at >= PAYER_AWAY_AFTER_MS;
    });
}

/** Is an away payer waited for? Not once the game is over: people leave, and the talk that is left is small. */
export function waitsForPayers(game: Pick<Game, 'gameState'>): boolean {
    return game.gameState !== GAME_STATES.GAME_OVER && game.gameState !== GAME_STATES.AFTER_GAME_DISCUSSION;
}

const BLOCK_PREFIX = 'The game is waiting for';

/**
 * What everybody at the table reads when an away payer holds the game up. It names a
 * character, never an account, so it goes to every seat (`viewGameAs` lets it through).
 */
export function billBlockMessage(character: string): string {
    return `${BLOCK_PREFIX} ${character}: they share the bill and have been away from the game. It goes on when they come back, or when the host takes them off the bill.`;
}

/** The stop when nobody on the bill has anything left; every seat reads it. */
export const TABLE_OUT_MESSAGE = 'Nobody at the table has free play or balance left. The game is saved: it goes on after midnight UTC, when the daily free play is back, or as soon as one player adds funds.';

export function isBillBlockError(text: string | undefined | null): boolean {
    return !!text && ((text.includes(BLOCK_PREFIX) && text.includes('share the bill')) || text.includes(TABLE_OUT_MESSAGE));
}

/** The character a bill stop is waiting for, for the host's "Continue without" button; null for any other error. */
export function billBlockCharacter(text: string | undefined | null): string | null {
    if (!isBillBlockError(text) || !text!.includes(BLOCK_PREFIX)) return null;
    return text!.slice(text!.indexOf(BLOCK_PREFIX) + BLOCK_PREFIX.length).split(': they share the bill')[0].trim() || null;
}

/** The line the chat gets when the host changes who shares the bill. */
export function billChangeLine(character: string, payer: boolean): string {
    return payer ? `${character} now shares the cost of this game.` : `${character} no longer shares the cost of this game.`;
}
