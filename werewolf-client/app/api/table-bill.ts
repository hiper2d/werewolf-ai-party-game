import {db} from '@/firebase/server';
import type {Game} from '@/app/api/game-models';
import {USER_TIERS} from '@/app/api/game-models';
import {GAME_PRESENCE_COLLECTION} from '@/app/api/game-live';
import {assertFreeSpendWithinLimit} from '@/app/api/user-actions';
import {awayPayer, billBlockMessage, billSeatsOf, sponsorsAmong, waitsForPayers} from '@/app/utils/bill';
import {presenceFromStored} from '@/app/games/[id]/presence';
import type {PresenceDoc} from '@/app/games/[id]/presence';
import {isFreeSpendLimitError} from '@/app/api/errors';
import {logger} from '@/app/utils/logger';

/**
 * THE CHECK BEFORE THE TABLE SPENDS (app/utils/bill.ts). NOT a 'use server' file.
 *
 * In a solo game it is the one account's own guard, exactly as before. In a shared game the
 * cost of what the table does is split among the payers (the Paid accounts on the bill when
 * there is one, else everybody on it), so before a model is asked EVERY payer must be at
 * the table and able to pay their share. The tier of every account on the bill is read
 * here, and a seat whose stored `paid` no longer matches is rewritten, so the money and the
 * page follow a top-up or a switch back to Free within one turn:
 *   - a payer away from their screen too long holds the game up (nobody pays for a game
 *     they are not at), except once the game is over;
 *   - a Free payer must be inside their own daily and monthly limits, a Paid payer must
 *     have a balance.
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
    const game = snap.data() as Game | undefined;
    const onBill = snap.exists && game ? billSeatsOf(game) : [];
    if (onBill.length === 0) {
        if (soloUntil.size > 500) soloUntil.clear();
        soloUntil.set(gameId, now + SOLO_CACHE_MS);
        return assertFreeSpendWithinLimit(callerEmail);
    }

    const users = await Promise.all(onBill.map(async seat => (await db!.collection('users').doc(seat.email).get()).data()));
    const seats = onBill.map((seat, index) => ({...seat, paid: users[index]?.tier === USER_TIERS.PAID, user: users[index]}));
    const changed = seats.filter((seat, index) => seat.paid !== onBill[index].paid);
    if (changed.length > 0) {
        try {
            await db.collection('games').doc(gameId).update(Object.fromEntries(changed.map(seat => [`seats.${seat.uid}.paid`, seat.paid])));
        } catch (error: any) {
            logger.warn(`assertTableCanPay: seat tiers not saved: ${error?.message ?? error}`, {gameId});
        }
    }
    const payers = sponsorsAmong(seats);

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
            throw new Error(billBlockMessage(away.character, 'away'));
        }
    }

    for (const payer of payers) {
        const own = payer.email.trim().toLowerCase() === callerEmail.trim().toLowerCase();
        try {
            const user = payer.user;
            if (payer.paid) {
                // The paid guard is the charge itself; here only the empty balance is caught.
                if (!((Number(user?.balance) || 0) > 0)) throw new Error('Insufficient balance');
                continue;
            }
            await assertFreeSpendWithinLimit(payer.email);
        } catch (error: any) {
            if (own) throw error;
            const funds = isFreeSpendLimitError(error?.message) || /insufficient balance/i.test(error?.message ?? '');
            if (!funds) throw error;
            logger.warn(`TABLE_BILL_WAITING: ${payer.character} cannot pay`, {gameId, reason: 'funds', character: payer.character, userEmail: payer.email});
            throw new Error(billBlockMessage(payer.character, 'funds'));
        }
    }
}

/**
 * Writes every seat's `paid` from its account, right after the seats change (a join, a game
 * created with friends in it), so the first view of the bill is already right. Best effort:
 * the check above corrects it before the first model is asked anyway.
 */
export async function syncSeatTiers(gameId: string): Promise<void> {
    if (!db) return;
    try {
        const ref = db.collection('games').doc(gameId);
        const seats = ((await ref.get()).data()?.seats ?? {}) as NonNullable<Game['seats']>;
        const update: Record<string, boolean> = {};
        await Promise.all(Object.entries(seats).map(async ([uid, seat]) => {
            const paid = (await db!.collection('users').doc(seat.email).get()).data()?.tier === USER_TIERS.PAID;
            if (paid !== (seat.paid === true)) update[`seats.${uid}.paid`] = paid;
        }));
        if (Object.keys(update).length > 0) await ref.update(update);
    } catch (error: any) {
        logger.warn(`syncSeatTiers: not saved: ${error?.message ?? error}`, {gameId});
    }
}

/** Test hook. */
export function resetTableBillCache(): void {
    soloUntil.clear();
}
