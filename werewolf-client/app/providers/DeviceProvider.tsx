'use client';

import {useEffect} from 'react';
import {useSession} from 'next-auth/react';
import {registerDevice} from '@/app/api/device-actions';
import {settleSignupCredit} from '@/app/api/credit-actions';
import {collectBrowserSignals} from '@/app/utils/collect-browser-signals';
import {deviceCheckedToday, markDeviceChecked, readLocalDeviceId, writeLocalDeviceId} from '@/app/utils/device-local';

/**
 * The device check for a signed-in player (an account or a guest): mirrors this browser's
 * device id between localStorage and the server-owned httpOnly cookie and sends the
 * browser's signals. See device-actions.ts for why the id lives in two stores.
 *
 * WHEN (since 2026-12-03): only with a session, and then at most once a day per browser
 * and account. A visitor who only reads the landing, the rules or any other public page
 * gets no device cookie, no id in localStorage, no signal read and no IP record: the check
 * belongs to asking for free play, which is signing in or pressing Play as a guest (the
 * Play button runs it itself, see `resolveGuestForRequest`). Both buttons say so
 * (`DeviceCheckNote`) and /privacy lists what is read. Before that date this ran on every
 * page load for everybody.
 *
 * The flow: send whatever localStorage has (possibly nothing), let the server decide the
 * canonical id (cookie wins, else adopt ours, else mint), write the answer back. So a
 * cleared cookie is restored from localStorage and cleared localStorage is restored from
 * the cookie, and only losing both at once mints a new identity.
 *
 * Renders nothing and never blocks. A device id is always optional - the per-account and
 * platform caps hold on their own.
 */

// '2' since 2026-12-05: the settle call also re-checks the browser id for a repeat person,
// so every account on a browser asks once more after that change.
const CREDIT_SETTLED_KEY = 'ww_credit_settled2';

function creditSettled(email: string): boolean {
    try {
        return window.localStorage.getItem(CREDIT_SETTLED_KEY) === email;
    } catch {
        return false;
    }
}

function markCreditSettled(email: string): void {
    try {
        window.localStorage.setItem(CREDIT_SETTLED_KEY, email);
    } catch {
        /* private mode: asked again on the next page load, which is harmless */
    }
}

export default function DeviceProvider() {
    const {data: session} = useSession();
    const email = session?.user?.email ?? undefined;

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                if (!email) {
                    return; // no session: nothing is read or stored for a visitor
                }
                // Once a day per browser and account, and whenever the local id is gone
                // (the cookie restores it). A new sign-in is a new account here, so the
                // link between this browser and that account is always made at once.
                if (!deviceCheckedToday(email) || !readLocalDeviceId()) {
                    const signals = await collectBrowserSignals().catch(() => null);
                    const canonical = await registerDevice(readLocalDeviceId(), email, signals ?? undefined);
                    if (cancelled) return;
                    if (canonical) {
                        writeLocalDeviceId(canonical);
                        markDeviceChecked(email);
                    }
                }
                // A new account's sign-up credit is decided now that the server knows which
                // browser it signed up on (app/utils/credits.ts). A no-op for everyone else.
                // Asked once per account per browser: after that the answer is on the account.
                if (!creditSettled(email)) {
                    await settleSignupCredit();
                    markCreditSettled(email);
                }
            } catch {
                /* identity is best effort; never surface this to the player */
            }
        })();
        return () => {
            cancelled = true;
        };
        // Re-runs when the signed-in account changes, which is exactly the event that
        // links another email to this browser in the devices record.
    }, [email]);

    return null;
}
