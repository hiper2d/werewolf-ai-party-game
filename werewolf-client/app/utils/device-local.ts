/**
 * The browser's copy of its device id (localStorage), next to the server's httpOnly cookie.
 * Client only. Every access is wrapped: Safari private mode throws on localStorage rather
 * than returning null, and a device id is always optional.
 */

const DEVICE_KEY = 'ww_device_id';

export function readLocalDeviceId(): string | undefined {
    try {
        return window.localStorage.getItem(DEVICE_KEY) || undefined;
    } catch {
        return undefined;
    }
}

export function writeLocalDeviceId(id: string): void {
    try {
        window.localStorage.setItem(DEVICE_KEY, id);
    } catch {
        /* private mode: the cookie alone carries the id */
    }
}

/**
 * Whether this browser has already sent its signals for `email` today (UTC). A signed-in
 * page load re-reads them at most once a day: enough to keep the device record current,
 * without a read on every page view.
 */
const CHECKED_KEY = 'ww_device_checked';

function checkStamp(email: string, now: number): string {
    return `${email}|${new Date(now).toISOString().slice(0, 10)}`;
}

export function deviceCheckedToday(email: string, now: number = Date.now()): boolean {
    try {
        return window.localStorage.getItem(CHECKED_KEY) === checkStamp(email, now);
    } catch {
        return false;
    }
}

export function markDeviceChecked(email: string, now: number = Date.now()): void {
    try {
        window.localStorage.setItem(CHECKED_KEY, checkStamp(email, now));
    } catch {
        /* private mode: checked again on the next page load */
    }
}
