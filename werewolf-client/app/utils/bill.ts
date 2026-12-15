import type {Game} from "@/app/api/game-models";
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
 * WHO PAYS: a seat whose `payer` is checked (the host checks and unchecks in the "who splits
 * the bill" list) and whose character is alive: the dead watch and do not pay. THE HOST IS THE
 * EXCEPTION: always a payer, alive or dead, checked or not, so there is always one.
 *
 * A SHARED GAME RUNS ON REAL MONEY ONLY (since 2026-12-15, Alex's decisions of 2026-12-13 and
 * 2026-12-15): playing with friends is a Paid feature. The HOST must be a Paid account (to make
 * an invitation, to share a preview, to take a table over), and only Paid accounts share the
 * bill, each from its own balance with the markup. A FREE friend may join and play: they are
 * never on the bill (`payer` is off for them on joining and the host cannot check them), and
 * the Paid payers carry the table. No free daily allowance, anybody's, is spent on the table.
 * From 2026-12-05 until then a Free account could host and pay its share from its allowance.
 *
 * WHO HOLDS THE GAME UP: a payer who cannot pay (`assertTableCanPay`), and a payer who has
 * been away from their screen for `PAYER_AWAY_AFTER_MS`: nobody is charged for a game they
 * are not at. The host takes them off the bill, or they come back.
 */

type Billed = Pick<Game, 'ownerEmail' | 'humanPlayerName' | 'humanPlayerRole' | 'humanPlayerIsAlive' | 'bots' | 'seats'> & Pick<Partial<Game>, 'hostEmail'>;

export interface Payer {
    uid: string;
    email: string;
    character: string;
    host: boolean;
    joinedAt: number;
}

const sameAccount = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The kinds of spend that are the table's (`SpendKind` in cost-tracking.ts). */
export function isTableSpend(kind: string): boolean {
    return kind === 'bot' || kind === 'gm' || kind === 'router';
}

/** The payers of a shared game, the host first. Empty for a solo game: its one account pays as it always has. */
export function payersOf(game: Billed): Payer[] {
    if (!game.seats || !isSharedGame(game)) return [];
    const hostEmail = hostEmailOf(game);
    const payers: Payer[] = [];
    for (const [uid, seat] of Object.entries(game.seats)) {
        const host = sameAccount(seat.email, hostEmail);
        if (!host && (seat.payer === false || !isPlayerAlive(game, seat.character))) continue;
        payers.push({uid, email: seat.email, character: seat.character, host, joinedAt: seat.joinedAt || 0});
    }
    return payers.sort((a, b) => Number(b.host) - Number(a.host) || a.joinedAt - b.joinedAt || a.character.localeCompare(b.character));
}

/** The characters on the bill and the living ones the host took off it, for the page. */
export function billOf(game: Billed): {payers: string[]; off: string[]} {
    const payers = payersOf(game).map(payer => payer.character);
    const off = Object.values(game.seats ?? {})
        .filter(seat => !payers.includes(seat.character) && isPlayerAlive(game, seat.character))
        .map(seat => seat.character)
        .sort();
    return {payers, off};
}

/** `costUSD` in `count` equal parts of six decimals; the first part (the host's) takes what rounding leaves. */
export function splitShares(costUSD: number, count: number): number[] {
    if (count <= 1) return [costUSD];
    // In whole millionths of a dollar, so the parts add up to the cost exactly.
    const total = Math.round(costUSD * 1e6);
    const share = Math.floor(total / count);
    return [(total - share * (count - 1)) / 1e6, ...Array(count - 1).fill(share / 1e6)];
}

/** A payer away this long holds the game up (the same wait as before a host takeover). */
export const PAYER_AWAY_AFTER_MS = 120_000;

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

export type BillBlockReason = 'away' | 'funds';

const BLOCK_PREFIX = 'The game is waiting for';

/**
 * What everybody at the table reads when a payer holds the game up. It names a character,
 * never an account, so it goes to every seat (`viewGameAs` lets it through).
 */
export function billBlockMessage(character: string, reason: BillBlockReason): string {
    return reason === 'away'
        ? `${BLOCK_PREFIX} ${character}: they share the bill and have been away from the game. It goes on when they come back, or when the host takes them off the bill.`
        : `${BLOCK_PREFIX} ${character}: they share the bill and have no balance left. It goes on when they add funds, or when the host takes them off the bill.`;
}

export function isBillBlockError(text: string | undefined | null): boolean {
    return !!text && text.includes(BLOCK_PREFIX) && text.includes('share the bill');
}

/** A Free account asked for something only a Paid host may do: an invitation, a shared preview. */
export const SHARED_GAME_PAID_MESSAGE =
    'Playing with friends is part of Paid. Add a balance on your profile page to invite players.';

/** A Free player pressed "Take over as host". */
export const HOST_TAKEOVER_PAID_MESSAGE =
    'Only a Paid account can run a game with friends. Add a balance on your profile page to take it over.';

/** The host tried to put a Free player on the bill. */
export function freePayerMessage(character: string): string {
    return `${character} plays on a Free account. Only Paid accounts share the bill.`;
}

/**
 * What the caller reads when THEIR OWN account is on the bill of a shared game and is not Paid
 * (a host who switched back to Free, a game from before the rule). It starts like every empty
 * balance refusal, so the page shows the same "add funds" popup.
 */
export const SHARED_GAME_NEEDS_BALANCE_MESSAGE =
    'Insufficient balance: a game with friends runs on a Paid account with a balance, so nothing was charged. '
    + 'Add funds on your profile page to go on.';

/** Whether an account's stored tier lets it host a shared game or share its bill. */
export function mayShareBill(tier: string | undefined | null): boolean {
    return tier === 'paid';
}

/** The line the chat gets when the host changes who shares the bill. */
export function billChangeLine(character: string, payer: boolean): string {
    return payer ? `${character} now shares the cost of this game.` : `${character} no longer shares the cost of this game.`;
}
