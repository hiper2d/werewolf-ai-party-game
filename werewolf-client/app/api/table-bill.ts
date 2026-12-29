import {db} from '@/firebase/server';
import type {Game} from '@/app/api/game-models';
import {USER_TIERS} from '@/app/api/game-models';
import {GAME_PRESENCE_COLLECTION} from '@/app/api/game-live';
import {assertFreeSpendWithinLimit} from '@/app/api/user-actions';
import {awayPayer, billBlockMessage, billSeatsOf, TABLE_OUT_MESSAGE, waitsForPayers} from '@/app/utils/bill';
import {presenceFromStored} from '@/app/games/[id]/presence';
import type {PresenceDoc} from '@/app/games/[id]/presence';
import {isFreeSpendLimitError} from '@/app/api/errors';
import type {FreeSpendLimitError} from '@/app/api/errors';
import {logger} from '@/app/utils/logger';

/**
 * THE CHECK BEFORE THE TABLE SPENDS (app/utils/bill.ts). NOT a 'use server' file.
 *
 * In a solo game it is the one account's own guard, exactly as before. In a shared game the
 * cost of what the table does is split equally among everybody on the bill, so before a
 * model is asked every account on it is looked at:
 *   - one with nothing left (a Free account past its own limits, a Paid one with no balance)
 *     is marked `spent` on its seat, which `payersOf` reads when the money moves, and the
 *     others pay; looked at again before every ask, so a reset or a top-up brings it back;
 *   - when nobody has anything left the game stops (`TABLE_OUT_MESSAGE`, for every seat);
 *   - a payer away from their screen too long holds the game up (nobody pays for a game
 *     they are not at), except once the game is over.
 */

type FirestoreUser = FirebaseFirestore.DocumentData | undefined;

/** Why this account cannot pay now, or null when it can. Quiet: nobody is turned away by the question. */
async function refusalFor(email: string, user: FirestoreUser, now: number): Promise<Error | null> {
    if (user?.tier === USER_TIERS.PAID) {
        return (Number(user.balance) || 0) > 0 ? null : new Error('Insufficient balance');
    }
    try {
        await assertFreeSpendWithinLimit(email, now, {quiet: true});
        return null;
    } catch (error: any) {
        if (!isFreeSpendLimitError(error?.message)) throw error;
        return error;
    }
}

/** A game known to be solo is not read again for this long (the check runs before every ask). */
const SOLO_CACHE_MS = 20_000;
const soloUntil = new Map<string, number>();

export async function assertTableCanPay(gameId: string | undefined, callerEmail: string, now: number = Date.now()): Promise<void> {
    if (!db || !gameId || (soloUntil.get(gameId) ?? 0) > now) {
        return assertFreeSpendWithinLimit(callerEmail);
    }
    const snap = await db.collection('games').doc(gameId).get();
    const game = snap.data() as Game | undefined;
    const onBill = snap.exists && game ? billSeatsOf(game) : [];
    if (onBill.length === 0) {
        if (soloUntil.size > 500) soloUntil.clear();
        soloUntil.set(gameId, now + SOLO_CACHE_MS);
        return assertFreeSpendWithinLimit(callerEmail);
    }

    const refusals = await Promise.all(onBill.map(async seat =>
        refusalFor(seat.email, (await db!.collection('users').doc(seat.email).get()).data(), now)));
    const changed = onBill.filter((seat, index) => seat.spent !== (refusals[index] !== null));
    if (changed.length > 0) {
        // Not best effort: the money is charged by what the game says, so a turn whose payers
        // could not be written down is not asked.
        await db.collection('games').doc(gameId).update(Object.fromEntries(changed.map(seat => [`seats.${seat.uid}.spent`, !seat.spent])));
        for (const seat of changed) {
            logger.info(`Bill: ${seat.character} ${seat.spent ? 'pays again' : 'has nothing left, the others pay'} in ${gameId}`, {gameId, character: seat.character, spent: !seat.spent});
        }
    }
    const payers = onBill.filter((_, index) => refusals[index] === null);

    if (payers.length === 0) {
        // The platform's shared daily pool is empty: that stops everybody, in its own words.
        const pool = refusals.find(error => (error as FreeSpendLimitError | null)?.scope === 'global');
        logger.warn('TABLE_BILL_OUT: nobody on the bill can pay', {gameId, players: onBill.length, pool: !!pool});
        throw pool ?? new Error(TABLE_OUT_MESSAGE);
    }

    if (waitsForPayers(game!) && payers.some(payer => !payer.host)) {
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
            throw new Error(billBlockMessage(away.character));
        }
    }
}

/** Test hook. */
export function resetTableBillCache(): void {
    soloUntil.clear();
}
