import {AUTO_VOTE_COEFFICIENT, AUTO_VOTE_FULL_TABLE, AUTO_VOTE_SMALL_TABLE_EXTRA, MIN_VOTE_PROGRESS_PCT} from "@/app/api/game-models";

/** Messages in a day before the game votes on its own, for this many living players (server and page). */
export function autoVoteThreshold(alivePlayers: number): number {
    if (alivePlayers <= 0) return 0;
    return Math.round(alivePlayers * AUTO_VOTE_COEFFICIENT + Math.max(0, AUTO_VOTE_FULL_TABLE - alivePlayers) * AUTO_VOTE_SMALL_TABLE_EXTRA);
}

/**
 * How far the day's discussion has come, as the Vote button shows it: the messages said
 * today against the count at which the game votes on its own (`autoVoteThreshold`). `canVote` is the rule that the player may start the vote only
 * from MIN_VOTE_PROGRESS_PCT on.
 */
export function discussionProgress(game: {bots: {isAlive: boolean}[]; dayActivityCounter?: Record<string, number>}): {percentage: number; messagesLeft: number; canVote: boolean} {
    const alivePlayers = game.bots.filter(bot => bot.isAlive).length + 1; // +1 for the human
    const threshold = autoVoteThreshold(alivePlayers);
    const said = Object.values(game.dayActivityCounter || {}).reduce((sum, count) => sum + count, 0);
    const percentage = threshold > 0 ? (said / threshold) * 100 : 0;
    return {percentage, messagesLeft: Math.max(0, threshold - said), canVote: percentage >= MIN_VOTE_PROGRESS_PCT};
}
