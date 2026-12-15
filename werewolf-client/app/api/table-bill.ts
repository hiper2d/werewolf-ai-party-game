import {db} from '@/firebase/server';
import type {Game} from '@/app/api/game-models';
import {GAME_PRESENCE_COLLECTION} from '@/app/api/game-live';
import {assertFreeSpendWithinLimit} from '@/app/api/user-actions';
import {awayPayer, billBlockMessage, mayShareBill, payersOf, SHARED_GAME_NEEDS_BALANCE_MESSAGE} from '@/app/utils/bill';
import {presenceFromStored} from '@/app/games/[id]/presence';
import type {PresenceDoc} from '@/app/games/[id]/presence';
import {isFreeSpendLimitError} from '@/app/api/errors';
import {logger} from '@/app/utils/logger';

/**
 * THE CHECK BEFORE THE TABLE SPENDS (app/utils/bill.ts). NOT a 'use server' file.
 *
 * In a solo game it is the one account's own guard, exactly as before. In a shared game the
 * cost of what the table does is split among the payers, so before a model is asked EVERY
 * payer must be at the table and able to pay their share:
 *   - a payer away from their screen too long holds the game up (nobody pays for a game
 *     they are not at);
 *   - a payer must be a Paid account with a balance. A shared game runs on real money only
 *     (since 2026-12-15): a payer whose account is Free, the host included, holds the game
 *     up like an empty balance does. Nobody's free allowance is checked or spent here.
 * The host's own refusal is thrown as it is (their screen shows the usual popup). Another
 * payer's becomes a line that names the character, which every seat may read.
 */

/** A game known to be solo is not read again for this long (the check runs before every ask). */
const SOLO_CACHE_MS = 20_000;
const soloUntil = new Map<string, number>();

export async function assertTableCanPay(gameId: string | undefined, callerEmail: string, now: number = Date.now()): Promise<void> {
    if (!db || !gameId || (soloUntil.get(gameId) ?? 0) > now) {
        return assertFreeSpendWithinLimit(callerEmail);
    }
    const snap = await db.collection('games').doc(gameId).get();
    const payers = snap.exists ? payersOf(snap.data() as Game) : [];
    if (payers.length === 0) {
        if (soloUntil.size > 500) soloUntil.clear();
        soloUntil.set(gameId, now + SOLO_CACHE_MS);
        return assertFreeSpendWithinLimit(callerEmail);
    }

    if (payers.length > 1) {
        let presence: PresenceDoc | null = null;
        try {
            presence = presenceFromStored((await db.collection(GAME_PRESENCE_COLLECTION).doc(gameId).get()).data());
        } catch (error: any) {
            // Unreadable presence never stops a game: nobody is taken for away.
            logger.warn(`assertTableCanPay: presence not read: ${error?.message ?? error}`, {gameId});
        }
        const away = presence ? awayPayer(payers, presence, now) : undefined;
        if (away) {
            logger.warn(`TABLE_BILL_WAITING: ${away.character} is away`, {gameId, reason: 'away', character: away.character});
            throw new Error(billBlockMessage(away.character, 'away'));
        }
    }

    for (const payer of payers) {
        const own = payer.email.trim().toLowerCase() === callerEmail.trim().toLowerCase();
        try {
            const user = (await db.collection('users').doc(payer.email).get()).data();
            if (!mayShareBill(user?.tier)) throw new Error(SHARED_GAME_NEEDS_BALANCE_MESSAGE);
            // The paid guard is the charge itself; here only the empty balance is caught.
            if (!((Number(user?.balance) || 0) > 0)) throw new Error('Insufficient balance');
        } catch (error: any) {
            if (own) throw error;
            const funds = isFreeSpendLimitError(error?.message) || /insufficient balance/i.test(error?.message ?? '');
            if (!funds) throw error;
            logger.warn(`TABLE_BILL_WAITING: ${payer.character} cannot pay`, {gameId, reason: 'funds', character: payer.character, userEmail: payer.email});
            throw new Error(billBlockMessage(payer.character, 'funds'));
        }
    }
}

/** Test hook. */
export function resetTableBillCache(): void {
    soloUntil.clear();
}
