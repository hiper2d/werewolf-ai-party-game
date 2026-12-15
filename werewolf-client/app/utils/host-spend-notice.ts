import {freeSpendLimitScope, freeSpendLimitWindow} from '@/app/api/errors';
import {GUEST_BUDGET_MESSAGE, GUEST_PAUSED_MESSAGE} from '@/app/utils/guest';

/**
 * What the HOST says when a game stops on a free-play limit (HostSpendNotice). Before
 * 2026-12-14 it was a popup with the server's message; a player who hit the $2 day cap a
 * minute into the after-game discussion wrote on Discord that the discussion had stopped
 * working, so the Host now says plainly that nothing is broken, the game is saved and when
 * it goes on.
 *
 * Pure: the page passes the refusal's text (the only thing it has: the error round-trips
 * through `game.errorState` as a string) and the clock.
 *
 * The free credits and an empty prepaid balance keep the popup (SpendLimitModal): those
 * need a Discord code or the profile page, not a wait.
 *
 * The VOICE is recorded once (`scripts/record-host-hints.ts --notices`), so it names no
 * amount and no time, which change with `config/limits` and the clock; the text on the
 * card does. English only for now, text and voice, whatever the game's language.
 */

export type HostSpendKind = 'day' | 'month' | 'global' | 'guest' | 'guest-paused';

export interface HostSpendNoticeCopy {
    kind: HostSpendKind;
    line: string;
    /** The way on besides waiting: add funds, or (a guest) sign in. */
    action: 'funds' | 'signin';
    audio: string;
}

/** His recorded lines. A reworded line is recorded again with --force and gets a new `?v=`. */
export const HOST_SPEND_VOICE: Record<HostSpendKind, {line: string; audio: string}> = {
    day: {
        line: "You've reached today's free limit. Don't worry, your game is saved. The limit resets at midnight, U.T.C. Come back then and press Retry.",
        audio: '/host-voice/limit-day.mp3',
    },
    month: {
        line: "You've used this month's free play. Don't worry, your game is saved. The limit resets on the first of the month.",
        audio: '/host-voice/limit-month.mp3',
    },
    global: {
        line: "Free play is paused for today. Everyone's shared free pool is spent, not just yours. Your game is saved. Come back after midnight, U.T.C.",
        audio: '/host-voice/limit-global.mp3',
    },
    guest: {
        line: 'Your free trial is used up. Sign in, and your game moves to your account, right where you left it.',
        audio: '/host-voice/limit-guest.mp3',
    },
    'guest-paused': {
        line: 'Free trial play is paused for today. Sign in to keep playing. Your game is saved.',
        audio: '/host-voice/limit-guest-paused.mp3',
    },
};

/** "in about 3 hours", "in about 40 minutes": how long until the next midnight UTC. */
export function untilMidnightUTC(now: number): string {
    const date = new Date(now);
    const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
    const minutes = Math.max(1, Math.round((midnight - now) / 60_000));
    if (minutes < 55) return `in about ${Math.max(5, Math.round(minutes / 5) * 5)} minutes`;
    const hours = Math.round(minutes / 60);
    return hours === 1 ? 'in about an hour' : `in about ${hours} hours`;
}

export function hostSpendNotice(message: string | undefined | null, now: number): HostSpendNoticeCopy | null {
    if (!message) return null;
    const notice = (kind: HostSpendKind, line: string, action: 'funds' | 'signin' = 'funds'): HostSpendNoticeCopy =>
        ({kind, line, action, audio: HOST_SPEND_VOICE[kind].audio});
    if (message.includes(GUEST_BUDGET_MESSAGE)) {
        return notice('guest', HOST_SPEND_VOICE.guest.line, 'signin');
    }
    if (message.includes(GUEST_PAUSED_MESSAGE)) {
        return notice('guest-paused', "Free trial play is paused for today. Sign in to keep playing: your game is saved. Or come back after midnight UTC, " + untilMidnightUTC(now) + '.', 'signin');
    }
    const scope = freeSpendLimitScope(message);
    if (scope === 'global') {
        return notice('global', `Free play is paused for today: everyone's shared free pool is spent, not just yours. Your game is saved. It goes on after midnight UTC, ${untilMidnightUTC(now)}, or add funds to keep playing now.`);
    }
    if (scope !== 'account') return null;
    const amount = /free (\$[\d.]+) of AI/i.exec(message)?.[1];
    if (freeSpendLimitWindow(message) === 'month') {
        return notice('month', `You've used this month's ${amount ? `${amount} of ` : ''}free play. Don't worry, your game is saved: the limit resets on the 1st. Add funds to keep playing now.`);
    }
    return notice('day', `You've reached your ${amount ? `${amount} ` : ''}daily free limit. Don't worry, your game is saved: the limit resets at midnight UTC, ${untilMidnightUTC(now)}. Come back then and press Retry, or add funds to keep playing now.`);
}

/**
 * What makes two refusals "the same notice": the kind, not the wording. The limit reaches
 * the page from a bot's turn (`game.errorState`) and from a line read aloud, each wrapped in
 * its own prefix; once the player has closed the Host, the other one must not bring him back.
 */
export function spendNoticeKey(message: string | undefined | null): string | undefined {
    if (!message) return undefined;
    return hostSpendNotice(message, 0)?.kind ?? message;
}

/**
 * THE WARNING BEFORE THE WALL (since 2026-12-14): once a free account has spent this share
 * of its day (or month), the Host says so ONCE, when the bots have finished their round, so
 * a stop does not come as a surprise mid-scene. The server attaches the spend to the game it
 * returns (`game.freeSpend`, `freeSpendWarning` in app/api/game-session-view.ts).
 */
export const SPEND_WARNING_SHARE = 0.8;

export interface FreeSpendWarning {
    window: 'day' | 'month';
    spentUSD: number;
    limitUSD: number;
}

/** The window closest to its cap, when at least SPEND_WARNING_SHARE of it is spent and it still allows play. */
export function spendWarningOf(verdicts: Array<{allowed: boolean; window: 'day' | 'month'; spentUSD: number; limitUSD: number}>): FreeSpendWarning | null {
    let best: FreeSpendWarning | null = null;
    for (const v of verdicts) {
        if (!v.allowed || !(v.limitUSD > 0)) continue;
        const share = v.spentUSD / v.limitUSD;
        if (share < SPEND_WARNING_SHARE - 1e-9) continue; // 2.4 / 3 is 0.7999…
        if (!best || share > best.spentUSD / best.limitUSD) best = {window: v.window, spentUSD: v.spentUSD, limitUSD: v.limitUSD};
    }
    return best;
}

/** One warning per window per period, whatever the game: "day:2026-12-14", "month:2026-12". */
export function spendWarningKey(warning: FreeSpendWarning, now: number): string {
    const iso = new Date(now).toISOString();
    return warning.window === 'day' ? `day:${iso.slice(0, 10)}` : `month:${iso.slice(0, 7)}`;
}

function usd(amount: number): string {
    return `$${amount.toFixed(2).replace(/\.00$/, '')}`;
}

export function hostSpendWarningLine(warning: FreeSpendWarning, now: number): string {
    const left = Math.max(0, warning.limitUSD - warning.spentUSD);
    return warning.window === 'day'
        ? `Heads up: you've used ${usd(warning.spentUSD)} of today's ${usd(warning.limitUSD)} of free play, so about ${usd(left)} is left. If it runs out, the game is saved and waits: the limit resets at midnight UTC, ${untilMidnightUTC(now)}.`
        : `Heads up: you've used ${usd(warning.spentUSD)} of this month's ${usd(warning.limitUSD)} of free play, so about ${usd(left)} is left. If it runs out, the game is saved and waits until the 1st.`;
}

/** His recorded warnings: no amounts, no time. */
export const HOST_SPEND_WARNING_VOICE: Record<'day' | 'month', {line: string; audio: string}> = {
    day: {
        line: "Heads up: you've used most of today's free play. If it runs out, your game is saved and waits. The limit resets at midnight, U.T.C.",
        audio: '/host-voice/limit-warn-day.mp3',
    },
    month: {
        line: "Heads up: you've used most of this month's free play. If it runs out, your game is saved and waits until the first of the month.",
        audio: '/host-voice/limit-warn-month.mp3',
    },
};
