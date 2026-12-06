import type {BrowserSignals} from "@/app/utils/browser-signals";

/**
 * Free credits (since 2026-11-25, docs/plan-growth-roadmap.md track 4): an account gets a
 * ONE-TIME amount of free AI (`users.credits`, USD left) instead of a daily and monthly
 * refill. When it is gone the player tops up a prepaid balance (the Paid tier, as before)
 * or claims a second amount once through the Discord server.
 *
 * Who gets what (`startingCredit`, amounts in `config/limits`; Alex, 2026-12-05):
 *   - an account that existed before credits   the existing amount ($2), no questions
 *   - a new account                            the sign-up amount ($3)
 *   - a new account that played as a guest     the guest amount ($2), whatever the trial cost
 *   - a new account whose browser hides too    the smaller start ($1), raised to its full
 *     much to match (`unverifiableMarks`)      start once it is seen plainly
 *   - a duplicate of an older account          nothing of its own: it SHARES that account's
 *     (`decideSignupCredit` says deny)         credit (`creditOwner`)
 *   - a guest (app/utils/guest.ts)             nothing: a guest has its own trial caps
 * The check for a duplicate runs and is stored whether credits are on or off.
 *
 * This module is pure (no Firestore, no DOM): the amounts' names, the messages, and the
 * rule that reads the evidence. The reads and writes are in app/api/credits.ts.
 */

/** Status marker `upsertUser` writes on a new account: the sign-up credit is not decided yet. */
export const SIGNUP_CREDIT_PENDING = 'pending';

export type CreditEventKind =
    | 'existing'        // an account from before credits got its amount
    | 'signup'          // a new account got the sign-up amount
    | 'signup_flagged'  // a new account got it, with one weak sign of a repeat person
    | 'signup_denied'   // (rows before 2026-12-05) a new account did not get it
    | 'signup_linked'   // a new account is another account's duplicate: it shares that credit
    | 'signup_unverifiable' // a new account whose browser hides too much got the smaller start
    | 'linked_late'     // an account was found to be a duplicate after its credit was decided
    | 'verified'        // an unverifiable account was seen plainly and got the rest of its start
    | 'discord'         // the one-time Discord claim
    | 'admin';          // scripts/credits.ts

/** What the refusal says when the free credits are used up. Recognised by `isCreditsSpentError`. */
export const CREDITS_SPENT_MESSAGE = "You've used all your free credits. Get more free on our Discord (ask Marlow with /credits), or add funds on your profile page to keep playing now.";

export function isCreditsSpentError(text: string | undefined | null): boolean {
    return !!text && /used all your free credits/i.test(text);
}

/** The slash command a player types in the Discord server, with their personal code. */
export const DISCORD_CREDITS_COMMAND = 'credits';

// ─── Claim codes ─────────────────────────────────────────────────────────────

/** No 0/O, 1/I/L: a code is read off one screen and typed into another. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_PREFIX = 'WOLF-';

/** A personal claim code, e.g. `WOLF-7KQ2M9XA`. `random` yields integers below `max`. */
export function makeClaimCode(random: (max: number) => number): string {
    let body = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
        body += CODE_ALPHABET[random(CODE_ALPHABET.length)];
    }
    return CODE_PREFIX + body;
}

/** What a player typed, as the stored code: upper case, spaces dropped, prefix optional. Null when it cannot be one. */
export function normalizeClaimCode(input: unknown): string | null {
    if (typeof input !== 'string') return null;
    const cleaned = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const body = cleaned.startsWith('WOLF') ? cleaned.slice(4) : cleaned;
    if (body.length !== CODE_LENGTH || [...body].some(ch => !CODE_ALPHABET.includes(ch))) return null;
    return CODE_PREFIX + body;
}

// ─── Sibling handles ─────────────────────────────────────────────────────────

const MIN_STEM = 5;

/**
 * The part of an email's name that numbered burner accounts share: lower case, Gmail dots
 * and `+tag` dropped, trailing digits removed (`reqaccv4@gmail.com` → `reqaccv`). Null when
 * the name carries no trailing number or the rest is too short to mean anything (`john12`).
 */
export function handleStem(email: string | undefined | null): string | null {
    if (!email || !email.includes('@')) return null;
    const [rawLocal, domain] = email.toLowerCase().split('@');
    let local = rawLocal.split('+')[0];
    if (domain === 'gmail.com' || domain === 'googlemail.com') local = local.replace(/\./g, '');
    const stem = local.replace(/\d+$/, '');
    if (stem === local || stem.length < MIN_STEM) return null;
    return stem;
}

// ─── The sign-up rule ────────────────────────────────────────────────────────

/**
 * A machine many honest people share, so its fingerprint cannot name one of them: Apple
 * hardware (one graphics name per chip, a handful of screens), every phone and tablet (two
 * phones of one model are identical), and browsers that hide or invent the graphics card.
 */
export function isGenericMachine(signals: BrowserSignals | undefined | null): boolean {
    if (!signals) return true;
    const renderer = (signals.glRenderer ?? '').toLowerCase();
    if (!renderer) return true;
    if (signals.mobile === true || (signals.touchPoints ?? 0) > 0) return true;
    return /apple|brave|swiftshader|llvmpipe|software|mesa|virtualbox|vmware|parallels|adreno|mali|powervr/.test(renderer);
}

/** What was found about a new account before its sign-up credit is decided. Emails of OTHER accounts only. */
export interface CreditEvidence {
    /** Other accounts on this browser: the same device id (cookie, localStorage, or inherited by the same-IP rule). */
    sameDevice: string[];
    /** Other accounts on another browser id with the same machine fingerprint. */
    sameMachine: string[];
    /** When the newest of those matching browsers was last seen (epoch ms). */
    machineSeenAt?: number;
    /** Many honest people share this machine's fingerprint (`isGenericMachine`). */
    machineGeneric: boolean;
    /** Other accounts seen from this IP address in the last days. */
    sameIp: string[];
    /** Accounts created recently whose name differs from this one only by its trailing number. */
    siblings: string[];
}

export const EMPTY_CREDIT_EVIDENCE: CreditEvidence = {sameDevice: [], sameMachine: [], machineGeneric: true, sameIp: [], siblings: []};

/** A machine-only match counts as a repeat person only this soon after the other browser was seen. */
export const MACHINE_ONLY_WINDOW_MS = 72 * 60 * 60 * 1000;

export type CreditRule = 'device' | 'machine+ip' | 'machine+handle' | 'ip+handle' | 'machine' | 'ip' | 'handle';

/**
 * Does the machine key ALONE link (a PC with a named graphics card, the other browser seen
 * within 72 hours)? Off since 2026-12-05: the first read of the stored fingerprints
 * (docs/plan-duplicate-detection.md) found PC keys that collide between unrelated automated
 * browsers and too few accounts to trust the rule, so it is recorded (a flag) and not acted
 * on until a later read says otherwise.
 */
export const MACHINE_ALONE_LINKS = false;

export interface CreditDecision {
    /** `deny`: no sign-up credit. `flag`: credit given, one weak sign recorded. `grant`: nothing found. */
    action: 'grant' | 'flag' | 'deny';
    rules: CreditRule[];
    /** The other accounts the evidence points at. */
    linked: string[];
}

/**
 * Is this new account another account's duplicate? `deny` means LINKED (since 2026-12-05 a
 * duplicate is not refused, it shares the older account's credit: `duplicateVerdict`). On
 * strong evidence only, because a wrong link costs a real newcomer their own start and a
 * missed one costs the amount once:
 *
 *   - the same browser id as another account                         → deny
 *   - two independent signs together (machine, IP, sibling name)     → deny
 *   - the machine alone, when the machine is a specific one (a PC with a named graphics
 *     card, not Apple hardware or a phone) and the other browser was seen within 72 hours
 *     → deny only with `MACHINE_ALONE_LINKS`, else flag
 *   - one weak sign alone (a shared IP is a household or a campus, a common laptop is a
 *     common laptop, `maria1990` and `maria1987` are two people)      → flag
 *
 * A person linked by mistake is put right by hand (`scripts/credits.ts unlink`).
 */
export function decideSignupCredit(evidence: CreditEvidence, now: number = Date.now(), machineAloneLinks: boolean = MACHINE_ALONE_LINKS): CreditDecision {
    const machine = evidence.sameMachine.length > 0;
    const ip = evidence.sameIp.length > 0;
    const handle = evidence.siblings.length > 0;
    const linked = (...lists: string[][]) => [...new Set(lists.flat())];

    if (evidence.sameDevice.length > 0) {
        return {action: 'deny', rules: ['device'], linked: linked(evidence.sameDevice)};
    }
    const pairs: CreditRule[] = [];
    if (machine && ip) pairs.push('machine+ip');
    if (machine && handle) pairs.push('machine+handle');
    if (ip && handle) pairs.push('ip+handle');
    if (pairs.length > 0) {
        return {action: 'deny', rules: pairs, linked: linked(evidence.sameMachine, evidence.sameIp, evidence.siblings)};
    }
    if (machine) {
        const recent = evidence.machineSeenAt !== undefined && now - evidence.machineSeenAt <= MACHINE_ONLY_WINDOW_MS;
        const specific = !evidence.machineGeneric;
        return {action: machineAloneLinks && specific && recent ? 'deny' : 'flag', rules: ['machine'], linked: linked(evidence.sameMachine)};
    }
    if (ip) return {action: 'flag', rules: ['ip'], linked: linked(evidence.sameIp)};
    if (handle) return {action: 'flag', rules: ['handle'], linked: linked(evidence.siblings)};
    return {action: 'grant', rules: [], linked: []};
}

// ─── The verdict and the starting amount ─────────────────────────────────────

/**
 * What the check at registration found (docs/plan-duplicate-detection.md). Stored on the
 * account as `duplicateCheck` whether credits are on or off.
 *   linked        another, older account is the same person: the two share one credit
 *   flagged       one weak sign; a full start, listed for a look
 *   unverifiable  nothing matched, but the browser hides too much to match anything
 *   ordinary      nothing found
 */
export type DuplicateVerdict = 'linked' | 'flagged' | 'unverifiable' | 'ordinary';

/** A reason a browser cannot be matched against anything. Two of them make an account unverifiable. */
export type UnverifiableMark = 'brave' | 'timezone' | 'datacenter';

export const UNVERIFIABLE_MARKS_NEEDED = 2;

/** Minutes east of UTC for an IANA zone at `at`, or undefined for a name the runtime does not know. */
export function timezoneOffsetMinutes(zone: string | undefined | null, at: number = Date.now()): number | undefined {
    if (!zone) return undefined;
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
        }).formatToParts(new Date(at));
        const part = (type: string) => Number(parts.find(p => p.type === type)?.value);
        const local = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'));
        const minutes = Math.round((local - Math.floor(at / 60_000) * 60_000) / 60_000);
        return Number.isFinite(minutes) ? minutes : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Two zones are DIFFERENT only when both are known and their clocks disagree right now.
 * Compared by offset, not by name: `Europe/Kiev` and `Europe/Kyiv`, or Berlin and Paris,
 * are the same clock, and the edge's zone for an IP is often a neighbour's.
 */
export function timezonesDiffer(a: string | undefined | null, b: string | undefined | null, at: number = Date.now()): boolean {
    const [first, second] = [timezoneOffsetMinutes(a, at), timezoneOffsetMinutes(b, at)];
    return first !== undefined && second !== undefined && first !== second;
}

/**
 * The marks of a browser that cannot be matched: Brave (it invents the graphics card,
 * canvas, screen and memory per session), a system clock unlike the IP's (a VPN), a
 * datacenter address (a VPN exit, a relay). "A fresh browser with no id" is NOT a mark: 13
 * of 16 new accounts came that way in the first read, which is what a newcomer looks like.
 */
export function unverifiableMarks(input: {signals?: BrowserSignals | null; ipTimezone?: string | null; network?: string | null}, at: number = Date.now()): UnverifiableMark[] {
    const marks: UnverifiableMark[] = [];
    const signals = input.signals;
    const brave = /brave/i;
    if (signals && (brave.test(signals.glRenderer ?? '') || brave.test(signals.glVendor ?? '') || brave.test(signals.browser ?? ''))) marks.push('brave');
    if (timezonesDiffer(signals?.timezone, input.ipTimezone, at)) marks.push('timezone');
    if (input.network === 'datacenter') marks.push('datacenter');
    return marks;
}

/**
 * A candidate found by the IP alone is NOT the same person when their browser's OS family
 * or system clock differs from this one's: one home shares an address, and two people in
 * it usually differ in one of the two. (The rest of the "soft key" is not a sign either
 * way: 67 of 72 pairs of browsers sharing one had no address in common.)
 */
export function ipSignVetoed(mine: BrowserSignals | undefined | null, theirs: BrowserSignals | undefined | null, at: number = Date.now()): boolean {
    if (!mine || !theirs) return false;
    const os = (signals: BrowserSignals) => (signals.platform ?? '').trim().toLowerCase();
    if (os(mine) && os(theirs) && os(mine) !== os(theirs)) return true;
    return timezonesDiffer(mine.timezone, theirs.timezone, at);
}

/** The verdict: a link wins, then too many marks, then a weak sign. */
export function duplicateVerdict(decision: CreditDecision, marks: UnverifiableMark[]): DuplicateVerdict {
    if (decision.action === 'deny') return 'linked';
    if (marks.length >= UNVERIFIABLE_MARKS_NEEDED) return 'unverifiable';
    return decision.action === 'flag' ? 'flagged' : 'ordinary';
}

/** The amounts the start is cut from (`config/limits`). */
export interface StartAmounts {
    signupCreditUSD: number;
    existingCreditUSD: number;
    guestSignupCreditUSD: number;
    unverifiableCreditUSD: number;
}

/**
 * What an account starts with (Alex, 2026-12-05):
 *   - from before credits: the existing amount, less the trial of a guest it took over;
 *   - a duplicate: nothing of its own, it spends the older account's credit;
 *   - new, having played as a guest first: the guest amount, whatever the trial cost;
 *   - new: the sign-up amount;
 *   - unverifiable: never more than the smaller start. `fullUSD` is what it is raised to
 *     once the account is seen plainly.
 */
export function startingCredit(
    input: {isNew: boolean; verdict: DuplicateVerdict; tookOverGuest: boolean; guestSpendUSD: number},
    amounts: StartAmounts,
): {amountUSD: number; fullUSD: number} {
    const usd = (n: number) => Math.max(0, parseFloat(n.toFixed(6)));
    if (input.verdict === 'linked') return {amountUSD: 0, fullUSD: 0};
    if (!input.isNew) {
        const amount = usd(amounts.existingCreditUSD - input.guestSpendUSD);
        return {amountUSD: amount, fullUSD: amount};
    }
    const fullUSD = usd(input.tookOverGuest ? amounts.guestSignupCreditUSD : amounts.signupCreditUSD);
    const amountUSD = input.verdict === 'unverifiable' ? Math.min(fullUSD, usd(amounts.unverifiableCreditUSD)) : fullUSD;
    return {amountUSD, fullUSD};
}

/** One spend split between the account's own credits (first) and the shared ones. */
export function splitCreditSpend(own: number, shared: number, costUSD: number): {own: number; shared: number} {
    const fromOwn = Math.min(Math.max(0, own), costUSD);
    return {own: creditsAfterSpend(own, fromOwn), shared: creditsAfterSpend(shared, costUSD - fromOwn)};
}

/** USD with six decimals, never negative: what is left after a spend. */
export function creditsAfterSpend(credits: number, costUSD: number): number {
    return Math.max(0, parseFloat((credits - costUSD).toFixed(6)));
}
