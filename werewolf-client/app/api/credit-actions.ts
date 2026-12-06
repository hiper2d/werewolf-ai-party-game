'use server';

import {auth} from "@/auth";
import {db} from "@/firebase/server";
import {creditBalance, getClaimCode, settleDuplicateCheck} from "@/app/api/credits";
import {USER_TIERS, UserTier} from "@/app/api/game-models";
import {getFreeTierLimits} from "@/app/api/limits-actions";
import {isGuestEmail} from "@/app/utils/guest";

/**
 * Free credits, the calls a browser may make (app/utils/credits.ts). Every one reads the
 * account from the session and takes no argument that names one.
 */

export interface CreditStatus {
    /** False with credits switched off (`config/limits.creditsOn: 0`): the old daily caps apply. */
    on: boolean;
    /** Free credits the account can spend, USD: its own plus the ones it shares. */
    credits: number;
    /** What the sign-up credit was. 0 when it was not given. */
    signupUSD: number;
    /** True when the account got no start of its own (decided before 2026-12-05: refused). */
    signupDenied: boolean;
    /** The account is a duplicate of an older one and spends that account's credit. */
    shared: boolean;
    /** The browser could not be matched, so the start was the smaller one, raised to `fullUSD` later. */
    unverified: boolean;
    fullUSD: number;
    /** What the Discord claim gives, and whether this account has used it. */
    discordUSD: number;
    discordClaimed: boolean;
}

async function sessionEmail(): Promise<string | undefined> {
    const email = (await auth())?.user?.email ?? undefined;
    return email && !isGuestEmail(email) ? email : undefined;
}

/**
 * The signed-in account's check for a repeat person, and its starting credit if that is
 * still open. Called by DeviceProvider right after `registerDevice`, which is the first
 * moment the server knows which browser the account is on: a new account gets its one full
 * check, any other the browser-id check again (the same person on a known browser). The
 * check runs whether credits are on or off. Returns nothing: the page reads `getCreditStatus`.
 */
export async function settleSignupCredit(): Promise<void> {
    const email = await sessionEmail();
    if (!email) return;
    try {
        await settleDuplicateCheck(email);
        await creditBalance(email);
    } catch (error: any) {
        console.error(`settleSignupCredit failed: ${error?.message ?? error}`);
    }
}

/** The signed-in account's credits, for the profile page and the out-of-credits popup. Null for a guest or a visitor. */
export async function getCreditStatus(): Promise<CreditStatus | null> {
    const email = await sessionEmail();
    if (!email || !db) return null;
    const limits = await getFreeTierLimits();
    const balance = limits.creditsOn ? await creditBalance(email) : undefined;
    const user = (await db.collection('users').doc(email).get()).data() || {};
    return {
        on: !!limits.creditsOn,
        credits: balance?.total ?? 0,
        signupUSD: Number(user.signupCreditInfo?.amountUSD) || 0,
        signupDenied: user.signupCreditStatus === 'denied',
        shared: !!balance?.owner,
        unverified: user.signupCreditStatus === 'unverifiable',
        fullUSD: Number(user.signupCreditInfo?.fullUSD) || 0,
        discordUSD: limits.discordCreditUSD,
        discordClaimed: !!user.discordCredit,
    };
}

/** The signed-in account's personal code for the Discord claim (made on first ask). */
export async function getDiscordClaimCode(): Promise<string | null> {
    const email = await sessionEmail();
    if (!email) return null;
    try {
        return await getClaimCode(email);
    } catch (error: any) {
        console.error(`getDiscordClaimCode failed: ${error?.message ?? error}`);
        return null;
    }
}

/**
 * The tier is not a choice: an account is Paid once it has added money. What is left to the
 * player is going back to Free (to play on free credits and the free limits) and returning
 * to Paid while there is money on the balance. Until 2026-12-05 a free "Upgrade" button
 * switched any account to Paid, which unlocked nothing playable (the balance was empty) and
 * made the tier useless as a sign of payment.
 */
export async function switchOwnTier(tier: UserTier): Promise<{ok: true} | {ok: false; reason: 'signed_out' | 'no_balance' | 'failed'}> {
    const email = await sessionEmail();
    if (!email || !db) return {ok: false, reason: 'signed_out'};
    try {
        const userRef = db.collection('users').doc(email);
        const target = tier === USER_TIERS.PAID ? USER_TIERS.PAID : USER_TIERS.FREE;
        if (target === USER_TIERS.PAID && !((Number((await userRef.get()).data()?.balance) || 0) > 0)) {
            return {ok: false, reason: 'no_balance'};
        }
        await userRef.update({tier: target});
        return {ok: true};
    } catch (error: any) {
        console.error(`switchOwnTier failed: ${error?.message ?? error}`);
        return {ok: false, reason: 'failed'};
    }
}
