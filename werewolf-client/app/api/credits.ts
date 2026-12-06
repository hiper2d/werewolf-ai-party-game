import {randomInt} from "crypto";
import {FieldValue} from "firebase-admin/firestore";
import {db} from "@/firebase/server";
import {getFreeTierLimits} from "@/app/api/limits-actions";
import {getRequestDeviceId} from "@/app/api/device-actions";
import {guestTotalSpend, isGuestEmail} from "@/app/utils/guest";
import {BrowserSignals, isWeakSignalVector, StoredFingerprint} from "@/app/utils/browser-signals";
import {
    CreditEventKind, CreditEvidence, creditsAfterSpend, decideSignupCredit, DuplicateVerdict, duplicateVerdict, handleStem,
    ipSignVetoed, isGenericMachine, makeClaimCode, normalizeClaimCode, SIGNUP_CREDIT_PENDING, startingCredit,
    UNVERIFIABLE_MARKS_NEEDED, UnverifiableMark, unverifiableMarks,
} from "@/app/utils/credits";
import {logger} from "@/app/utils/logger";
import {lookupNetwork} from "@/app/utils/network-lookup";
import {ipIsShared, NetworkType} from "@/app/utils/network-type";

/**
 * Free credits, the server side (rules and wording: app/utils/credits.ts).
 *
 * DELIBERATELY NOT a 'use server' module: every export here gives or takes money and would
 * otherwise be callable from any browser with any arguments. Browser-facing calls are in
 * app/api/credit-actions.ts, which reads the account from the session.
 *
 * On the user doc:
 *   credits               USD of free AI left, the account's OWN. Absent = not decided yet.
 *   signupCreditStatus    'pending' (written at sign-up) → 'granted' | 'flagged' |
 *                         'unverifiable' | 'linked' ('denied' on accounts decided before
 *                         2026-12-05); 'existing' for an account from before credits
 *   signupCreditInfo      {at, amountUSD, fullUSD, rules, linked}: why. `fullUSD` is what an
 *                         unverifiable account is raised to once it is seen plainly
 *   duplicateCheck        {at, verdict, rules, linked, marks, ...}: what the check for a
 *                         repeat person found (`DuplicateCheckRecord`). Written whether
 *                         credits are on or off
 *   creditOwner           the account whose credits this one SHARES: the oldest account of
 *                         the same person. Spend takes the account's own credits first
 *                         (a grant by hand, the Discord claim), then the owner's
 *   creditsBeforeLink     own credits set aside when the link was found after the decision
 *   creditUnlinked        accounts this one is never linked with again (a correction by hand)
 *   discordCredit         {at, amountUSD, discordUserId, discordUsername}: the one Discord claim
 *   discordClaimCode      the personal code typed into Discord
 *   handleStem            the name without its trailing number (`handleStem`), for the sibling rule
 *   guestSpendCharged     guests whose trial spend was already taken off the credits
 *
 * Collections: `creditEvents` (one flat row per grant, denial or claim, 180 days: what
 * Marlow's digest reads), `creditClaimCodes/{code}` → the account, `discordClaims/{discord
 * user id}` → the account that used that Discord user's one claim.
 */

export const CREDIT_EVENTS_COLLECTION = 'creditEvents';
const CLAIM_CODES = 'creditClaimCodes';
const DISCORD_CLAIMS = 'discordClaims';
const CREDIT_EVENT_TTL_MS = 180 * 24 * 60 * 60 * 1000;
/** A shared IP counts as a sign for this long: addresses are handed to someone else. */
const SAME_IP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Two numbered names are siblings only when both accounts are this new to each other. */
const SIBLING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function round6(n: number): number {
    return parseFloat((Number(n) || 0).toFixed(6));
}

function millisOf(value: any): number | undefined {
    if (!value) return undefined;
    if (typeof value === 'number') return value;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (value instanceof Date) return value.getTime();
    return undefined;
}

function environment(): string {
    return process.env.VERCEL_ENV || process.env.NODE_ENV || 'development';
}

interface CreditEventInput {
    email: string;
    kind: CreditEventKind;
    amountUSD: number;
    creditsAfter: number;
    rules?: string[];
    linked?: string[];
    deviceId?: string;
    ip?: string;
    city?: string;
    /** The type of network of `ip` (app/utils/network-type.ts). */
    network?: string;
    discordUserId?: string;
    discordUsername?: string;
    note?: string;
}

/** One row per grant, denial or claim. Best effort: the money is already on the user doc. */
async function writeCreditEvent(event: CreditEventInput): Promise<void> {
    if (!db) return;
    const now = Date.now();
    const row: Record<string, any> = {env: environment(), createdAt: new Date(now), expireAt: new Date(now + CREDIT_EVENT_TTL_MS)};
    for (const [key, value] of Object.entries(event)) {
        if (value !== undefined) row[key] = value;
    }
    try {
        await db.collection(CREDIT_EVENTS_COLLECTION).add(row);
    } catch (error: any) {
        logger.error(`creditEvents row not written: ${error?.message ?? error}`, {userEmail: event.email, kind: event.kind});
    }
}

/** Accounts on a device doc, without guests and without the account being judged. */
function accountsOn(device: Record<string, any> | undefined, self: string): string[] {
    const users: unknown[] = Array.isArray(device?.users) ? device!.users : [];
    return users.filter((u): u is string => typeof u === 'string' && u !== self && !isGuestEmail(u));
}

function newestFingerprint(device: Record<string, any> | undefined): StoredFingerprint | undefined {
    const list: StoredFingerprint[] = Array.isArray(device?.fingerprints) ? device!.fingerprints : [];
    return [...list].sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0))[0];
}

async function readDevices(ids: string[]): Promise<Map<string, Record<string, any>>> {
    const out = new Map<string, Record<string, any>>();
    if (!db || ids.length === 0) return out;
    const snaps = await db.getAll(...ids.map(id => db!.collection('devices').doc(id)));
    for (const snap of snaps) {
        if (snap.exists) out.set(snap.id, snap.data() || {});
    }
    return out;
}

type GatheredEvidence = CreditEvidence & {
    deviceId?: string; ip?: string; city?: string; network?: NetworkType;
    /** Why this browser cannot be matched against anything (`unverifiableMarks`). */
    marks: UnverifiableMark[];
};

/**
 * What points from this new account at accounts that existed before it: the same browser,
 * the same machine on another browser id, the same IP in the last week, a sibling name.
 * The IP is no sign when it is one that strangers share (a mobile carrier's IPv4 address, a
 * datacenter's: `ipIsShared`); `network` says which type it was, for the record. A
 * candidate found by the IP whose browser has another OS family or system clock is dropped
 * (`ipSignVetoed`). `marks` are the reasons this browser cannot be matched at all.
 * Reads only; every lookup that fails counts as nothing found (a failed read must not cost
 * a newcomer their credit).
 */
export async function gatherCreditEvidence(email: string, user: Record<string, any>, now: number = Date.now()): Promise<GatheredEvidence> {
    const evidence: GatheredEvidence = {
        sameDevice: [], sameMachine: [], machineGeneric: true, sameIp: [], siblings: [], marks: [],
    };
    if (!db) return evidence;
    const deviceId: string | undefined = typeof user.lastDeviceId === 'string' ? user.lastDeviceId : undefined;
    const ip: string | undefined = typeof user.lastIp === 'string' ? user.lastIp : undefined;
    evidence.deviceId = deviceId;
    evidence.ip = ip;
    evidence.city = user.lastGeo?.city;
    // Looked up from the address itself, so an account stamped before the type was stored
    // is read the same way.
    const network = ip ? lookupNetwork(ip).type : undefined;
    if (network) evidence.network = network;

    try {
        const device = deviceId ? (await db.collection('devices').doc(deviceId).get()).data() : undefined;
        evidence.sameDevice = accountsOn(device, email);

        const fingerprint = newestFingerprint(device);
        const signals: BrowserSignals | undefined = fingerprint?.signals;
        evidence.marks = unverifiableMarks({signals, ipTimezone: fingerprint?.ipTimezone ?? user.lastGeo?.timezone, network}, now);
        if (fingerprint && !isWeakSignalVector(fingerprint.signals)) {
            evidence.machineGeneric = isGenericMachine(fingerprint.signals);
            const fp = (await db.collection('fingerprints').doc(fingerprint.machineHash).get()).data();
            const sightings: {deviceId: string; at: number}[] = (Array.isArray(fp?.devices) ? fp!.devices : [])
                .filter((s: any) => s && typeof s.deviceId === 'string' && s.deviceId !== deviceId);
            const devices = await readDevices([...new Set(sightings.map(s => s.deviceId))]);
            for (const sighting of sightings) {
                const accounts = accountsOn(devices.get(sighting.deviceId), email);
                if (accounts.length === 0) continue;
                evidence.sameMachine.push(...accounts);
                evidence.machineSeenAt = Math.max(evidence.machineSeenAt ?? 0, sighting.at ?? 0);
            }
        }

        if (ip && !ipIsShared(ip, network)) {
            const ipDoc = (await db.collection('ips').doc(ip.replace(/\//g, '_')).get()).data();
            const sightings: {deviceId: string; at: number}[] = (Array.isArray(ipDoc?.devices) ? ipDoc!.devices : [])
                .filter((s: any) => s && typeof s.deviceId === 'string' && s.deviceId !== deviceId && now - (s.at ?? 0) <= SAME_IP_WINDOW_MS);
            const devices = await readDevices([...new Set(sightings.map(s => s.deviceId))]);
            for (const sighting of sightings) {
                const other = devices.get(sighting.deviceId);
                if (ipSignVetoed(signals, newestFingerprint(other)?.signals, now)) continue;
                evidence.sameIp.push(...accountsOn(other, email));
            }
        }

        const stem = handleStem(email);
        if (stem) {
            const siblings = await db.collection('users').where('handleStem', '==', stem).limit(20).get();
            evidence.siblings = siblings.docs.map(doc => doc.id).filter(id => id !== email && !isGuestEmail(id));
        }

        // Only accounts that were there BEFORE this one are evidence (two accounts must not
        // deny each other), and a sibling name only while both are new.
        const mine = millisOf(user.created_at) ?? now;
        const candidates = [...new Set([...evidence.sameDevice, ...evidence.sameMachine, ...evidence.sameIp, ...evidence.siblings])];
        const createdAt = new Map<string, number>();
        if (candidates.length > 0) {
            const snaps = await db.getAll(...candidates.map(c => db!.collection('users').doc(c)));
            for (const snap of snaps) {
                const created = snap.exists ? millisOf(snap.data()?.created_at) : undefined;
                // An account with no creation time is an old one: it was there before.
                if (snap.exists) createdAt.set(snap.id, created ?? 0);
            }
        }
        const earlier = (list: string[]) => [...new Set(list)].filter(e => createdAt.has(e) && createdAt.get(e)! < mine);
        evidence.sameDevice = earlier(evidence.sameDevice);
        evidence.sameMachine = earlier(evidence.sameMachine).filter(e => !evidence.sameDevice.includes(e));
        evidence.sameIp = earlier(evidence.sameIp).filter(e => !evidence.sameDevice.includes(e));
        evidence.siblings = earlier(evidence.siblings).filter(e => mine - createdAt.get(e)! <= SIBLING_WINDOW_MS);
        if (evidence.sameMachine.length === 0) delete evidence.machineSeenAt;
    } catch (error: any) {
        logger.error(`gatherCreditEvidence failed for a new account, treating as nothing found: ${error?.message ?? error}`, {userEmail: email});
        return {sameDevice: [], sameMachine: [], machineGeneric: true, sameIp: [], siblings: [], marks: [], deviceId, ip, city: evidence.city, ...(network ? {network} : {})};
    }
    return evidence;
}

/** What the trial games of the guests this account took over cost, for those not charged yet. */
async function unchargedGuestSpend(user: Record<string, any>): Promise<{spendUSD: number; guests: string[]}> {
    const claimed: string[] = Array.isArray(user.claimedGuests) ? user.claimedGuests : [];
    const charged: string[] = Array.isArray(user.guestSpendCharged) ? user.guestSpendCharged : [];
    const guests = claimed.filter(g => isGuestEmail(g) && !charged.includes(g));
    if (!db || guests.length === 0) return {spendUSD: 0, guests: []};
    const snaps = await db.getAll(...guests.map(g => db!.collection('users').doc(g)));
    const spendUSD = snaps.reduce((sum, snap) => sum + (snap.exists ? guestTotalSpend(snap.data()?.spendings) : 0), 0);
    return {spendUSD: round6(spendUSD), guests};
}

// ─── The check for a repeat person ───────────────────────────────────────────

/** `users.duplicateCheck`: what the check found, and what was found later. */
export interface DuplicateCheckRecord {
    at: number;
    verdict: DuplicateVerdict;
    rules: string[];
    /** The other accounts the evidence points at. */
    linked: string[];
    marks: string[];
    network?: string;
    deviceId?: string;
    /** The link was found after the first check (a later sign-in on a known browser). */
    late?: boolean;
    linkedAt?: number;
    /** An unverifiable account was seen plainly and checked again. */
    verifiedAt?: number;
}

/** A browser's record names at most this many other accounts for the check at sign-in. */
const DEVICE_LINK_ACCOUNT_CAP = 6;

const union = (a: unknown, b: string[]): string[] => [...new Set([...(Array.isArray(a) ? a.filter((v): v is string => typeof v === 'string') : []), ...b])];

/**
 * The account a duplicate shares its credit with: the OLDEST of the accounts the evidence
 * points at, or the account that one already shares with. Undefined when none of them exists.
 */
async function pickCreditOwner(candidates: string[], self: string): Promise<string | undefined> {
    const emails = [...new Set(candidates)].filter(e => e !== self && !isGuestEmail(e));
    if (!db || emails.length === 0) return undefined;
    const snaps = await db.getAll(...emails.map(e => db!.collection('users').doc(e)));
    const oldest = snaps
        .filter(snap => snap.exists)
        .map(snap => ({email: snap.id, data: snap.data() || {}}))
        .sort((a, b) => (millisOf(a.data.created_at) ?? 0) - (millisOf(b.data.created_at) ?? 0) || a.email.localeCompare(b.email))[0];
    if (!oldest) return undefined;
    const owner = typeof oldest.data.creditOwner === 'string' && oldest.data.creditOwner !== self ? oldest.data.creditOwner : oldest.email;
    return owner;
}

/**
 * Make `email` share `owner`'s credit, found AFTER its own check or its own credit: its own
 * remaining credits are set aside (`creditsBeforeLink`, so a mistake can be undone by hand),
 * the older account is never touched, and accounts that shared with `email` follow it.
 */
async function linkAccountLate(email: string, owner: string, info: {rules: string[]; deviceId?: string}): Promise<boolean> {
    if (!db || email === owner) return false;
    const userRef = db.collection('users').doc(email);
    const now = Date.now();
    const result = await db.runTransaction(async (transaction) => {
        const snap = await transaction.get(userRef);
        const user = snap.data() || {};
        if (!snap.exists || user.guest === true || user.creditOwner === owner) return undefined;
        const previous: Partial<DuplicateCheckRecord> = user.duplicateCheck ?? {};
        const check: DuplicateCheckRecord = {
            ...previous,
            at: previous.at ?? now,
            verdict: 'linked',
            rules: union(previous.rules, info.rules),
            linked: union(previous.linked, [owner]),
            marks: Array.isArray(previous.marks) ? previous.marks : [],
            late: true,
            linkedAt: now,
            ...(info.deviceId ? {deviceId: info.deviceId} : {}),
        };
        const setAside = typeof user.credits === 'number' ? user.credits : undefined;
        transaction.update(userRef, {
            creditOwner: owner,
            duplicateCheck: check,
            ...(setAside !== undefined ? {credits: 0, creditsBeforeLink: setAside, signupCreditStatus: 'linked'} : {}),
        });
        return {setAside: setAside ?? 0};
    });
    if (!result) return false;
    // Accounts that shared with this one now share with its owner: the chain stays one step.
    try {
        const followers = await db.collection('users').where('creditOwner', '==', email).limit(20).get();
        await Promise.all(followers.docs.filter(doc => doc.id !== owner).map(doc => db!.collection('users').doc(doc.id).update({creditOwner: owner})));
    } catch (error: any) {
        logger.error(`linkAccountLate: followers of ${email} not moved: ${error?.message ?? error}`, {userEmail: email});
    }
    await writeCreditEvent({
        email, kind: 'linked_late', amountUSD: -result.setAside, creditsAfter: 0, rules: info.rules, linked: [owner], deviceId: info.deviceId,
    });
    logger.warn(`ACCOUNT_LINKED: ${email} shares the credit of ${owner} (${info.rules.join(', ')}, found later)`, {
        userEmail: email, owner, rules: info.rules, deviceId: info.deviceId ?? null,
    });
    return true;
}

/**
 * THE STRONG SIGN, RE-CHECKED AT SIGN-IN: every account on this account's browser is one
 * person, so all of them share the credit of the oldest (or of the account that one already
 * shares with). Covers the person who registered on a VPN in a private window and later
 * signs in from their usual browser, and accounts from before the check existed.
 */
async function linkByDevice(email: string, user: Record<string, any>): Promise<void> {
    if (!db || typeof user.lastDeviceId !== 'string') return;
    const deviceId: string = user.lastDeviceId;
    const device = (await db.collection('devices').doc(deviceId).get()).data();
    const others = accountsOn(device, email).slice(-DEVICE_LINK_ACCOUNT_CAP);
    if (others.length === 0) return;
    const snaps = await db.getAll(...others.map(e => db!.collection('users').doc(e)));
    const members = [
        {email, data: user},
        ...snaps.filter(snap => snap.exists && snap.data()?.guest !== true).map(snap => ({email: snap.id, data: snap.data() || {}})),
    ].sort((a, b) => (millisOf(a.data.created_at) ?? 0) - (millisOf(b.data.created_at) ?? 0) || a.email.localeCompare(b.email));
    if (members.length < 2) return;
    const oldest = members[0];
    const owner: string = typeof oldest.data.creditOwner === 'string' ? oldest.data.creditOwner : oldest.email;
    const group = new Set([owner, ...members.map(m => m.email)]);
    for (const member of members) {
        if (member.email === owner || member.data.creditOwner === owner) continue;
        // A link undone by hand stays undone.
        const never: unknown[] = Array.isArray(member.data.creditUnlinked) ? member.data.creditUnlinked : [];
        if (never.some(e => typeof e === 'string' && e !== member.email && group.has(e))) continue;
        await linkAccountLate(member.email, owner, {rules: ['device'], deviceId});
    }
}

/**
 * An unverifiable account seen on a browser that hides less is checked again: a duplicate
 * is linked, anybody else gets the rest of their start.
 */
async function verifyIfSeenPlainly(email: string): Promise<void> {
    if (!db) return;
    const userRef = db.collection('users').doc(email);
    const user = (await userRef.get()).data() || {};
    if (user.duplicateCheck?.verdict !== 'unverifiable' || typeof user.creditOwner === 'string') return;
    const evidence = await gatherCreditEvidence(email, user);
    // No browser on record means nothing was seen, plainly or otherwise.
    if (!evidence.deviceId || evidence.marks.length >= UNVERIFIABLE_MARKS_NEEDED) return;
    const decision = decideSignupCredit(evidence);
    const verdict = duplicateVerdict(decision, evidence.marks);
    if (verdict === 'linked') {
        const owner = await pickCreditOwner(decision.linked, email);
        if (owner) {
            await linkAccountLate(email, owner, {rules: decision.rules, deviceId: evidence.deviceId});
            return;
        }
    }
    const now = Date.now();
    const result = await db.runTransaction(async (transaction) => {
        const fresh = (await transaction.get(userRef)).data() || {};
        if (fresh.duplicateCheck?.verdict !== 'unverifiable' || typeof fresh.creditOwner === 'string') return undefined;
        const info = fresh.signupCreditInfo ?? {};
        const decided = typeof fresh.credits === 'number' && fresh.signupCreditStatus === 'unverifiable';
        const topUpUSD = decided ? Math.max(0, round6((Number(info.fullUSD) || 0) - (Number(info.amountUSD) || 0))) : 0;
        const credits = decided ? round6(fresh.credits + topUpUSD) : undefined;
        const seen: DuplicateVerdict = verdict === 'flagged' || verdict === 'linked' ? 'flagged' : 'ordinary';
        transaction.update(userRef, {
            duplicateCheck: {
                ...fresh.duplicateCheck, verdict: seen, rules: decision.rules, linked: decision.linked, marks: evidence.marks, verifiedAt: now,
                ...(evidence.network ? {network: evidence.network} : {}), deviceId: evidence.deviceId,
            },
            ...(decided ? {
                credits,
                signupCreditStatus: seen === 'flagged' ? 'flagged' : 'granted',
                signupCreditInfo: {...info, amountUSD: round6((Number(info.amountUSD) || 0) + topUpUSD), verifiedAt: now},
            } : {}),
        });
        return {topUpUSD, credits: credits ?? 0, decided, seen};
    });
    if (!result) return;
    if (result.decided) {
        await writeCreditEvent({
            email, kind: 'verified', amountUSD: result.topUpUSD, creditsAfter: result.credits, rules: decision.rules, linked: decision.linked,
            deviceId: evidence.deviceId, ip: evidence.ip, city: evidence.city, ...(evidence.network ? {network: evidence.network} : {}),
        });
    }
    logger.info(`ACCOUNT_VERIFIED: ${email} is ${result.seen}${result.decided ? `, +$${result.topUpUSD}` : ''}`, {userEmail: email, verdict: result.seen, topUpUSD: result.topUpUSD});
}

/**
 * THE CHECK FOR A REPEAT PERSON (docs/plan-duplicate-detection.md), run whether credits are
 * on or off; what is done with the result is `ensureCredits`' business.
 *   - A NEW account with no check yet (`signupCreditStatus: pending`): the full check, once,
 *     stored as `duplicateCheck`; a duplicate gets `creditOwner`.
 *   - Any other call (a later sign-in, an account from before the check): the browser id is
 *     checked again (`linkByDevice`) and an unverifiable account may be verified.
 * Never throws: a failed check costs nobody anything.
 */
export async function settleDuplicateCheck(email: string | null | undefined): Promise<DuplicateCheckRecord | undefined> {
    if (!db || !email || isGuestEmail(email)) return undefined;
    try {
        const userRef = db.collection('users').doc(email);
        const snap = await userRef.get();
        const user = snap.data() || {};
        if (!snap.exists || user.guest === true) return undefined;

        if (user.duplicateCheck || user.signupCreditStatus !== SIGNUP_CREDIT_PENDING) {
            await linkByDevice(email, user);
            await verifyIfSeenPlainly(email);
            return (await userRef.get()).data()?.duplicateCheck;
        }

        // Asked before the first page load stamped the browser on the account (a
        // server-rendered page, the spend guard): the request's own device cookie says which
        // browser this is. Outside a request (a script) there is none.
        if (typeof user.lastDeviceId !== 'string') {
            const requestDevice = await getRequestDeviceId();
            if (requestDevice) user.lastDeviceId = requestDevice;
        }
        const evidence = await gatherCreditEvidence(email, user);
        const decision = decideSignupCredit(evidence);
        let verdict = duplicateVerdict(decision, evidence.marks);
        const owner = verdict === 'linked' ? await pickCreditOwner(decision.linked, email) : undefined;
        // Nobody left to share with (the other account is gone): a weak sign, no more.
        if (verdict === 'linked' && !owner) verdict = 'flagged';
        const record: DuplicateCheckRecord = {
            at: Date.now(), verdict, rules: decision.rules, linked: decision.linked, marks: evidence.marks,
            ...(evidence.network ? {network: evidence.network} : {}),
            ...(evidence.deviceId ? {deviceId: evidence.deviceId} : {}),
        };
        const stored = await db.runTransaction(async (transaction) => {
            const fresh = (await transaction.get(userRef)).data() || {};
            if (fresh.duplicateCheck) return {record: fresh.duplicateCheck as DuplicateCheckRecord, wrote: false};
            transaction.update(userRef, {duplicateCheck: record, ...(owner ? {creditOwner: owner} : {})});
            return {record, wrote: true};
        });
        if (stored.wrote && verdict !== 'ordinary') {
            // warn, with a fixed tag: Marlow's log watch reads these as it reads FREE_SPEND_LIMIT.
            logger.warn(`ACCOUNT_CHECK_${verdict.toUpperCase()}: ${email} (${[...decision.rules, ...evidence.marks].join(', ')})`, {
                userEmail: email, verdict, rules: decision.rules, marks: evidence.marks, linked: decision.linked, owner: owner ?? null, deviceId: evidence.deviceId ?? null,
            });
        }
        return stored.record;
    } catch (error: any) {
        logger.error(`settleDuplicateCheck failed, nothing decided: ${error?.message ?? error}`, {userEmail: email});
        return undefined;
    }
}

/**
 * The account's OWN free credits, deciding its start first when it has not been decided
 * (`startingCredit`): an account from before credits gets the existing amount, a new one
 * the sign-up amount (the guest amount when it played as a guest first, the smaller start
 * when its browser cannot be matched), and a duplicate nothing of its own: it spends the
 * credit of `creditOwner` (`creditBalance`). Returns undefined for a guest, a missing
 * account, or with credits switched off.
 *
 * Safe to call from several requests at once: the write re-reads the account in a
 * transaction and only the first one decides.
 */
export async function ensureCredits(email: string | null | undefined): Promise<number | undefined> {
    if (!db || !email || isGuestEmail(email)) return undefined;
    const userRef = db.collection('users').doc(email);
    const snap = await userRef.get();
    if (!snap.exists) return undefined;
    let user = snap.data() || {};
    if (user.guest === true) return undefined;
    if (typeof user.credits === 'number') return user.credits;

    const limits = await getFreeTierLimits();
    if (!limits.creditsOn) return undefined;

    const isNew = user.signupCreditStatus === SIGNUP_CREDIT_PENDING;
    if (isNew && !user.duplicateCheck) {
        await settleDuplicateCheck(email);
        user = (await userRef.get()).data() || user;
    }
    const check: DuplicateCheckRecord | undefined = user.duplicateCheck;
    const shares = typeof user.creditOwner === 'string' && user.creditOwner !== email;
    const verdict: DuplicateVerdict = shares ? 'linked' : check?.verdict === 'linked' ? 'flagged' : check?.verdict ?? 'ordinary';
    const guest = await unchargedGuestSpend(user);
    const tookOverGuest = Array.isArray(user.claimedGuests) && user.claimedGuests.some(isGuestEmail);
    const {amountUSD, fullUSD} = startingCredit({isNew, verdict, tookOverGuest, guestSpendUSD: guest.spendUSD}, limits);
    const status = verdict === 'linked' ? 'linked' : !isNew ? 'existing' : verdict === 'unverifiable' ? 'unverifiable' : verdict === 'flagged' ? 'flagged' : 'granted';
    const rules = check?.rules ?? [];
    const linked = shares ? union(check?.linked, [user.creditOwner]) : check?.linked ?? [];

    const decided = await db.runTransaction(async (transaction) => {
        const fresh = (await transaction.get(userRef)).data() || {};
        if (typeof fresh.credits === 'number') return {credits: fresh.credits as number, wrote: false};
        transaction.update(userRef, {
            credits: amountUSD,
            signupCreditStatus: status,
            signupCreditInfo: {at: Date.now(), amountUSD, fullUSD, rules, linked, ...(check?.network ? {network: check.network} : {})},
            ...(guest.guests.length > 0 ? {guestSpendCharged: FieldValue.arrayUnion(...guest.guests)} : {}),
            ...(handleStem(email) ? {handleStem: handleStem(email)} : {}),
        });
        return {credits: amountUSD, wrote: true};
    });
    if (!decided.wrote) return decided.credits;

    const kind: CreditEventKind = status === 'linked' ? 'signup_linked' : status === 'existing' ? 'existing'
        : status === 'unverifiable' ? 'signup_unverifiable' : status === 'flagged' ? 'signup_flagged' : 'signup';
    const note = !isNew && guest.spendUSD > 0 ? `guest trial $${guest.spendUSD} taken off`
        : isNew && tookOverGuest && status !== 'linked' ? 'played as a guest first' : undefined;
    await writeCreditEvent({
        email, kind, amountUSD, creditsAfter: amountUSD, rules: [...rules, ...(check?.marks ?? [])], linked,
        deviceId: check?.deviceId ?? user.lastDeviceId, ip: user.lastIp, city: user.lastGeo?.city,
        ...(check?.network ? {network: check.network} : {}),
        ...(note ? {note} : {}),
    });
    if (status === 'linked' || status === 'flagged' || status === 'unverifiable') {
        logger.warn(`SIGNUP_CREDIT_${status.toUpperCase()}: ${email} $${amountUSD} (${[...rules, ...(check?.marks ?? [])].join(', ')})`, {
            userEmail: email, amountUSD, rules, linked, deviceId: check?.deviceId ?? null,
        });
    } else {
        logger.info(`SIGNUP_CREDIT_GRANTED: ${email} $${amountUSD} (${status})`, {userEmail: email, amountUSD, status});
    }
    return amountUSD;
}

/** What an account can spend: its own credits and, for a duplicate, the credits it shares. */
export interface CreditBalance {
    own: number;
    shared: number;
    total: number;
    /** The account the shared part belongs to. */
    owner?: string;
}

/** The credits of the account `owner`, as somebody who shares them reads them. */
export async function sharedCredits(owner: string): Promise<number> {
    return (await ensureCredits(owner)) ?? 0;
}

/** Own and shared credits, each decided first. Undefined where `ensureCredits` is. */
export async function creditBalance(email: string | null | undefined): Promise<CreditBalance | undefined> {
    const own = await ensureCredits(email);
    if (own === undefined || !db || !email) return undefined;
    const owner = (await db.collection('users').doc(email).get()).data()?.creditOwner;
    if (typeof owner !== 'string' || owner === email) return {own, shared: 0, total: own};
    const shared = await sharedCredits(owner);
    return {own, shared, total: round6(own + shared), owner};
}

/**
 * Add credits to an account by hand (scripts/credits.ts). They are the account's OWN, also
 * when it shares another's credit, and are spent first. A
 * negative amount takes credits away, never below zero. Decides the sign-up credit first,
 * so a grant never stands in for it. Returns the credits after.
 */
export async function addCredits(email: string, amountUSD: number, kind: CreditEventKind, extra: Partial<CreditEventInput> = {}): Promise<number> {
    if (!db) throw new Error('Firestore is not initialized');
    if (isGuestEmail(email)) throw new Error('A guest has no credits');
    await ensureCredits(email);
    const userRef = db.collection('users').doc(email);
    const after = await db.runTransaction(async (transaction) => {
        const snap = await transaction.get(userRef);
        if (!snap.exists) throw new Error('User not found');
        const next = Math.max(0, round6((Number(snap.data()?.credits) || 0) + amountUSD));
        transaction.update(userRef, {credits: next});
        return next;
    });
    await writeCreditEvent({...extra, email, kind, amountUSD, creditsAfter: after});
    logger.info(`CREDITS_ADDED: ${email} ${amountUSD >= 0 ? '+' : ''}${amountUSD} (${kind})`, {userEmail: email, amountUSD, kind});
    return after;
}

/**
 * A guest this account just took over (`claimGuest`): the trial's spend comes off credits
 * that were already decided. An account whose sign-up credit is still open gets it taken off
 * in `ensureCredits` instead. Best effort, once per guest.
 */
export async function chargeGuestSpend(accountEmail: string, guestEmail: string): Promise<void> {
    if (!db || isGuestEmail(accountEmail) || !isGuestEmail(guestEmail)) return;
    const userRef = db.collection('users').doc(accountEmail);
    const guestSnap = await db.collection('users').doc(guestEmail).get();
    const spendUSD = guestSnap.exists ? round6(guestTotalSpend(guestSnap.data()?.spendings)) : 0;
    await db.runTransaction(async (transaction) => {
        const user = (await transaction.get(userRef)).data() || {};
        const charged: string[] = Array.isArray(user.guestSpendCharged) ? user.guestSpendCharged : [];
        if (typeof user.credits !== 'number' || charged.includes(guestEmail)) return;
        transaction.update(userRef, {
            credits: creditsAfterSpend(user.credits, spendUSD),
            guestSpendCharged: FieldValue.arrayUnion(guestEmail),
        });
    });
}

// ─── The Discord claim ───────────────────────────────────────────────────────

/** The account's personal claim code, made on first ask. */
export async function getClaimCode(email: string): Promise<string> {
    if (!db) throw new Error('Firestore is not initialized');
    if (isGuestEmail(email)) throw new Error('Sign in to get a code');
    const userRef = db.collection('users').doc(email);
    const existing = (await userRef.get()).data()?.discordClaimCode;
    if (typeof existing === 'string' && normalizeClaimCode(existing)) return existing;
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeClaimCode(randomInt);
        try {
            // create() fails when the code is taken, which is the uniqueness check.
            await db.collection(CLAIM_CODES).doc(code).create({email, createdAt: new Date()});
        } catch {
            continue;
        }
        await userRef.set({discordClaimCode: code}, {merge: true});
        return code;
    }
    throw new Error('Could not make a claim code');
}

export type DiscordClaimResult =
    | {ok: true; amountUSD: number; credits: number}
    | {ok: false; reason: 'off' | 'bad_code' | 'account_claimed' | 'discord_claimed'};

/**
 * The one-time Discord claim: a member of the Discord server types their personal code and
 * the account behind it gets `discordCreditUSD`. Once per game account AND once per Discord
 * user, both checked in one transaction, so a second game account needs a second Discord
 * user and a second Discord user gains nothing on the same game account.
 */
export async function claimDiscordCredit(input: {code: unknown; discordUserId: string; discordUsername?: string}): Promise<DiscordClaimResult> {
    if (!db) throw new Error('Firestore is not initialized');
    const limits = await getFreeTierLimits();
    if (!limits.creditsOn || !(limits.discordCreditUSD > 0)) return {ok: false, reason: 'off'};
    const code = normalizeClaimCode(input.code);
    if (!code || !/^\d{5,25}$/.test(input.discordUserId)) return {ok: false, reason: 'bad_code'};
    const codeSnap = await db.collection(CLAIM_CODES).doc(code).get();
    const email: string | undefined = codeSnap.data()?.email;
    if (!codeSnap.exists || !email || isGuestEmail(email)) return {ok: false, reason: 'bad_code'};

    await ensureCredits(email);
    const amountUSD = limits.discordCreditUSD;
    const userRef = db.collection('users').doc(email);
    const claimRef = db.collection(DISCORD_CLAIMS).doc(input.discordUserId);
    const result = await db.runTransaction<DiscordClaimResult>(async (transaction) => {
        const [userSnap, claimSnap] = await Promise.all([transaction.get(userRef), transaction.get(claimRef)]);
        if (!userSnap.exists) return {ok: false, reason: 'bad_code'};
        const user = userSnap.data() || {};
        if (user.discordCredit) return {ok: false, reason: 'account_claimed'};
        if (claimSnap.exists) return {ok: false, reason: 'discord_claimed'};
        const credits = round6((Number(user.credits) || 0) + amountUSD);
        const stamp = {at: Date.now(), amountUSD, discordUserId: input.discordUserId, ...(input.discordUsername ? {discordUsername: input.discordUsername} : {})};
        transaction.update(userRef, {credits, discordCredit: stamp});
        transaction.set(claimRef, {email, ...stamp});
        return {ok: true, amountUSD, credits};
    });
    if (result.ok) {
        await writeCreditEvent({
            email, kind: 'discord', amountUSD, creditsAfter: result.credits,
            discordUserId: input.discordUserId, discordUsername: input.discordUsername,
        });
        logger.info(`DISCORD_CREDIT_CLAIMED: ${email} +$${amountUSD}`, {userEmail: email, amountUSD, discordUserId: input.discordUserId});
    }
    return result;
}
