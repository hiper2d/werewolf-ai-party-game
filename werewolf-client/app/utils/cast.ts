import type {Bot, Game} from '@/app/api/game-models';

/**
 * Who at the table is played by a person (docs/plan-multiplayer.md, "B. Seats"). Pure:
 * usable on the server and in tests, and on the full game only (a view has no seats).
 *
 * The data has two kinds of human, for history's sake:
 *  - the FIRST human, who created the game: `humanPlayerName / Role / IsAlive` on the game
 *    itself, never an entry in `bots`. A solo game has only this one, stored exactly as
 *    before seats existed.
 *  - every OTHER human: an ordinary entry in `bots` (name, role, alive flag, voice, story,
 *    portrait) whose name is some seat's `character`. Taking a bot over is adding a seat,
 *    leaving is removing it; the entry keeps its model for the day it is a bot again.
 * `game.seats` is the one record of who plays whom; nothing on the entry repeats it.
 */
type Cast = Pick<Game, 'bots' | 'humanPlayerName' | 'humanPlayerRole' | 'humanPlayerIsAlive' | 'seats'>;

/** Names of the cast entries played by a person (never the first human, who is not in the cast). */
export function humanCastNames(game: Pick<Game, 'seats' | 'humanPlayerName'>): Set<string> {
    const names = new Set<string>();
    for (const seat of Object.values(game.seats || {})) {
        if (seat?.character && seat.character !== game.humanPlayerName) names.add(seat.character);
    }
    return names;
}

/** Every human's name, the first human first. */
export function humanNames(game: Pick<Game, 'seats' | 'humanPlayerName'>): string[] {
    return [game.humanPlayerName, ...humanCastNames(game)];
}

/**
 * The game as if `character` were a bot for ONE step: the host passed an absent player's
 * night turn to the character's own model (`skipAbsentNight`). Nothing is stored; the seat
 * stays, and the player acts again on their next turn.
 */
export function asBotForOneTurn<G extends Pick<Game, 'seats'>>(game: G, character: string): G {
    const seats = Object.fromEntries(Object.entries(game.seats || {}).filter(([, seat]) => seat?.character !== character));
    return {...game, seats};
}

export function isHumanName(game: Pick<Game, 'seats' | 'humanPlayerName'>, name: string): boolean {
    return name === game.humanPlayerName || humanCastNames(game).has(name);
}

/** The cast entries a model plays: the ones to ask for a reply, a vote, a night action, notes. */
export function aiBots(game: Pick<Game, 'bots' | 'seats' | 'humanPlayerName'>): Bot[] {
    const humans = humanCastNames(game);
    return humans.size === 0 ? game.bots : game.bots.filter(bot => !humans.has(bot.name));
}

/** A player's role by name, human or bot; null for a name that is not at the table. */
export function playerRole(game: Cast, name: string): string | null {
    if (name === game.humanPlayerName) return game.humanPlayerRole;
    return game.bots.find(bot => bot.name === name)?.role ?? null;
}

/** Is the player alive? False for a name that is not at the table. */
export function isPlayerAlive(game: Cast, name: string): boolean {
    if (name === game.humanPlayerName) return game.humanPlayerIsAlive !== false;
    return game.bots.find(bot => bot.name === name)?.isAlive === true;
}

/**
 * Everybody alive at the table, humans and bots: who votes, who can be voted for, how
 * large the table is. The cast in its order, then the first human (as the vote queue
 * has always been built).
 */
export function alivePlayerNames(game: Cast): string[] {
    return [
        ...game.bots.filter(bot => bot.isAlive).map(bot => bot.name),
        ...(game.humanPlayerIsAlive !== false ? [game.humanPlayerName] : []),
    ];
}

/**
 * The account that RUNS the table (the host): the owner, unless another seat took the table
 * over while the owner was away (`hostEmail`, written by `takeOverAsHost`). A stored host
 * who no longer has a seat (they left, or the game is solo again) does not count: the
 * owner is the host again. The owner stays the owner either way.
 */
export function hostEmailOf(game: Pick<Game, 'ownerEmail' | 'hostEmail' | 'seats'>): string {
    const taken = game.hostEmail?.trim().toLowerCase();
    if (taken && game.seats && Object.values(game.seats).some(seat => seat.email.trim().toLowerCase() === taken)) {
        return game.hostEmail!;
    }
    return game.ownerEmail;
}

/** The character the host plays. */
export function hostCharacterOf(game: Pick<Game, 'ownerEmail' | 'hostEmail' | 'seats' | 'humanPlayerName'>): string {
    const host = hostEmailOf(game).trim().toLowerCase();
    const seat = game.seats ? Object.values(game.seats).find(candidate => candidate.email.trim().toLowerCase() === host) : undefined;
    return seat?.character ?? game.humanPlayerName;
}

/** More than one person plays this game. */
export function isSharedGame(game: Pick<Game, 'seats' | 'humanPlayerName'>): boolean {
    return humanCastNames(game).size > 0;
}

/**
 * A shared game has no rewinds (Alex, 2026-11-27): deleting or trimming messages and
 * replaying the night undo what other people at the table did and saw. Solo games only.
 */
export const SHARED_GAME_REWIND_MESSAGE =
    'Rewinds are not available in a game played with other people: messages cannot be deleted and a night cannot be replayed.';

/** The humans still alive. A shared game ends for everybody when this is empty. */
export function livingHumanNames(game: Cast): string[] {
    return humanNames(game).filter(name => isPlayerAlive(game, name));
}

/**
 * A shared game's chat is never locked, so each player may send one message per this long
 * (docs/plan-multiplayer.md, decision 8): a message costs a screening call, a routing call,
 * a server invocation and writes, whoever sends it. Enforced in `talkToAll`, mirrored by
 * the composer. Solo games have no cooldown: their chat is locked while the bots answer.
 */
export const SEND_COOLDOWN_MS = 5000;

/** Milliseconds a seat must still wait before its next message; 0 when it may send. */
export function sendCooldownLeft(lastMessageAt: number | undefined, now: number): number {
    if (!lastMessageAt) return 0;
    return Math.max(0, SEND_COOLDOWN_MS - (now - lastMessageAt));
}

export function sendCooldownMessage(leftMs: number): string {
    return `One message every ${SEND_COOLDOWN_MS / 1000} seconds. You can send again in ${Math.max(1, Math.ceil(leftMs / 1000))}s.`;
}
