/**
 * Guest play (docs/plan-growth-roadmap.md, track 1): a visitor with no account can play one
 * ready-made game from the landing page. A guest IS a user as far as the game code is
 * concerned: a `users/{guestEmail}` doc with `guest: true`, a normal session, the free tier.
 * That is the whole point of the shape: every ownership check, spend ledger, cap and report
 * that keys on the user's email works on a guest without a second code path.
 *
 * What a guest gets: each ready-made story ONCE (since 2026-12-03; before that one game in
 * all, and a visitor who pressed the first card to see what happens was held to it), played
 * through day 1 and night 1. The morning of day 2 asks for a sign-in (`GUEST_WALL_MESSAGE`),
 * and signing in moves the games to the account (`claimGuest` in app/api/guest-accounts.ts).
 *
 * Pure helpers only: imported by client components as well as the server.
 */

/** No real mailbox can exist here, so an OAuth account can never collide with a guest. */
export const GUEST_EMAIL_DOMAIN = 'guest.aiwerewolf.net';
export const GUEST_PROVIDER_ID = 'guest';
export const GUEST_DISPLAY_NAME = 'Guest';
/** Pre-filled on the landing page so one click is enough; the visitor can change it. */
export const GUEST_DEFAULT_PLAYER_NAME = 'Traveler';

const GUEST_EMAIL_RE = /^guest-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}@guest\.aiwerewolf\.net$/;

export function guestEmailFor(guestId: string): string {
    return `guest-${guestId.toLowerCase()}@${GUEST_EMAIL_DOMAIN}`;
}

/** True only for the exact shape `guestEmailFor` writes: the value reaches document paths. */
export function isGuestEmail(email: string | null | undefined): boolean {
    return typeof email === 'string' && GUEST_EMAIL_RE.test(email);
}

/** The last day a guest plays: day 1 and the night after it. */
export const GUEST_LAST_DAY = 1;

/** Shown where a guest's game stops. The UI recognizes the refusal by `isGuestWallError`. */
export const GUEST_WALL_MESSAGE = 'Sign in to play day 2. Your game is saved and continues from here.';
export const GUEST_ONLY_STARTER_MESSAGE = 'Sign in to create your own games.';
export const GUEST_DEVICE_LIMIT_MESSAGE = 'This device already has an account or has used its free games. Sign in to keep playing: it is free.';
/** How many of the stories a guest may start (any of them; each once). */
export const GUEST_STORY_LIMIT = 3;
export const GUEST_STORY_LIMIT_MESSAGE = 'You have played your three free stories. Sign in to play the others: it is free.';
export const GUEST_BUDGET_MESSAGE = 'Your free trial of AI is used up. Sign in to keep playing: your game is saved.';
export const GUEST_PAUSED_MESSAGE = 'Free trial play is paused for today. Sign in to keep playing (your game is saved), or come back tomorrow.';
/**
 * The same shared daily budget, met when a guest tries to START a game: there is no game to
 * save yet, and no guest is minted. The day is the UTC day, like every daily cap.
 */
export const GUEST_FULL_TODAY_MESSAGE = 'Today\u2019s free guest games are all taken. Try again tomorrow (a new day starts at 00:00 UTC), or sign in to play now.';

/**
 * A refusal a guest is meant to get: one of the sign-in prompts above. The player sees the
 * message as written; in the logs it is a warning, not an error (an error pages Alex).
 */
const GUEST_REFUSALS = () => [
    GUEST_WALL_MESSAGE, GUEST_ONLY_STARTER_MESSAGE, GUEST_DEVICE_LIMIT_MESSAGE,
    GUEST_BUDGET_MESSAGE, GUEST_PAUSED_MESSAGE, GUEST_FULL_TODAY_MESSAGE, GUEST_STORY_LIMIT_MESSAGE,
];
export function isGuestRefusal(text: string | undefined | null): boolean {
    return !!text && GUEST_REFUSALS().some(message => text.includes(message));
}

export function isGuestWallError(text: string | undefined | null): boolean {
    return !!text && text.includes(GUEST_WALL_MESSAGE);
}

/** Either guest budget refusal (the guest's own cap, or the shared daily guest budget). */
export function isGuestBudgetError(text: string | undefined | null): boolean {
    return !!text && (text.includes(GUEST_BUDGET_MESSAGE) || text.includes(GUEST_PAUSED_MESSAGE));
}

/** True when a guest may not take this game any further: it has reached day 2. */
export function guestWallReached(game: { currentDay?: number }): boolean {
    return (game.currentDay ?? 1) > GUEST_LAST_DAY;
}

/**
 * Whether this device may mint a NEW guest. It may not once it is known: a guest was made on
 * it before, or an account has signed in on it. A browser that arrives here without its
 * guest cookie on a known device has cleared its cookies (or is a private window, or
 * inherited the device through the same-IP rule in device-actions.ts), and the answer to
 * all of those is the same: sign in (Alex, 2026-11-21). `enabled` 0 turns the rule off.
 */
export function deviceMayMintGuest(device: { lastGuestAt?: number | null; users?: unknown } | undefined | null, enabled: number): boolean {
    if (!(enabled > 0)) return true;
    if (!device) return true;
    return !device.lastGuestAt && !(Array.isArray(device.users) && device.users.length > 0);
}

/** How long after its first game a guest can be found again without its cookie. */
export const GUEST_REOPEN_MS = 60 * 60 * 1000;

/** What the device remembers of the last guest made on it: `devices/{id}.lastGuest`. */
export interface LastGuest { id: string; at: number; ip: string; signalHash: string }

/**
 * The exception to `deviceMayMintGuest` (Alex, 2026-12-29): a browser that comes back without
 * its guest cookie within the hour, from the same address and with exactly the same signals,
 * is given the guest it had instead of a refusal. A newcomer on a phone pressed Play twice in
 * 28 seconds, lost the cookie in between, and was locked out of the game just started.
 * It gives no extra play: same guest, same limits. Two identical phones on one network can
 * be taken for one another, which is why the window is short and all three must agree; an
 * account on the device rules it out. Returns the guest's id, or null.
 */
export function guestToReopen(
    device: { lastGuest?: Partial<LastGuest> | null; users?: unknown } | undefined | null,
    now: number,
    seen: { ip?: string; signalHash?: string },
): string | null {
    const last = device?.lastGuest;
    if (!last?.id || !last.at || !seen.ip || !seen.signalHash) return null;
    // The page also lists the guest itself here (DeviceProvider): only a real account counts.
    if (Array.isArray(device?.users) && device.users.some(user => !isGuestEmail(user))) return null;
    if (now - last.at > GUEST_REOPEN_MS) return null;
    return last.ip === seen.ip && last.signalHash === seen.signalHash ? last.id : null;
}

/** All free spend a guest has ever made: a guest's trial is one amount for all its games, so no window applies. */
export function guestTotalSpend(spendings: unknown): number {
    if (!Array.isArray(spendings)) return 0;
    return spendings.reduce((sum: number, record: any) => sum + (Number(record?.freeAmountUSD ?? record?.amountUSD) || 0), 0);
}

/** Refuses a guest on an action that belongs to an account (own games, payments, tiers). */
export function assertNotGuest(email: string | null | undefined, message: string = GUEST_ONLY_STARTER_MESSAGE): void {
    if (isGuestEmail(email)) {
        throw new Error(message);
    }
}
