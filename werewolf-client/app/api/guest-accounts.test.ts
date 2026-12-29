/**
 * The device check at the Play button (since 2026-12-03): a visitor's device is registered
 * when a guest is made, not on page load, and the once-per-device rule reads the record
 * that registration found. A browser with no cookie is checked, never waved through.
 */
const docs: Record<string, any> = {};
const sets: Array<{path: string; data: any}> = [];
const cookieJar = {get: jest.fn(() => undefined), set: jest.fn(), delete: jest.fn()};

jest.mock('next/headers', () => ({cookies: jest.fn(async () => cookieJar)}));
jest.mock('@/firebase/server', () => ({
    db: {
        collection: (name: string) => ({
            doc: (id: string) => ({
                get: async () => ({exists: `${name}/${id}` in docs, data: () => docs[`${name}/${id}`]}),
                set: async (data: any) => { sets.push({path: `${name}/${id}`, data}); },
            }),
        }),
    },
}));
jest.mock('firebase-admin/firestore', () => ({FieldValue: {serverTimestamp: () => 'now', arrayUnion: (...v: any[]) => v}}));
jest.mock('@/app/api/device-actions', () => ({
    registerDevice: jest.fn(),
    getRequestDeviceId: jest.fn(async () => undefined),
}));
jest.mock('@/app/utils/client-ip', () => ({readClientIp: jest.fn(async () => '1.2.3.4')}));
jest.mock('@/app/api/limits-actions', () => ({getFreeTierLimits: jest.fn(async () => ({guestOncePerDevice: 1}))}));
jest.mock('@/app/api/credits', () => ({chargeGuestSpend: jest.fn()}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()}}));

import {resolveGuestForRequest} from './guest-accounts';
import {registerDevice} from './device-actions';
import {readClientIp} from '@/app/utils/client-ip';
import {GUEST_DEVICE_LIMIT_MESSAGE} from '@/app/utils/guest';

const DEVICE = '11111111-1111-4111-8111-111111111111';

describe('resolveGuestForRequest', () => {
    beforeEach(() => {
        for (const key of Object.keys(docs)) delete docs[key];
        sets.length = 0;
        jest.clearAllMocks();
        delete process.env.GUEST_DEVICE_RULE;
    });

    it('registers the device with what the Play button sent, then makes the guest on it', async () => {
        (registerDevice as jest.Mock).mockResolvedValue(DEVICE);
        docs[`devices/${DEVICE}`] = {deviceId: DEVICE};
        const guest = await resolveGuestForRequest({deviceId: 'local-id', signals: {os: 'x'}});
        expect(registerDevice).toHaveBeenCalledWith('local-id', undefined, {os: 'x'});
        const user = sets.find(s => s.path === `users/${guest.email}`)!;
        expect(user.data.lastDeviceId).toBe(DEVICE);
        expect(sets.some(s => s.path === `devices/${DEVICE}` && s.data.lastGuestAt)).toBe(true);
    });

    it('refuses a browser with no cookie whose registration landed on a known device', async () => {
        // The IP rule handed this keyless browser a device that already had a guest.
        (registerDevice as jest.Mock).mockResolvedValue(DEVICE);
        docs[`devices/${DEVICE}`] = {deviceId: DEVICE, lastGuestAt: 1};
        await expect(resolveGuestForRequest()).rejects.toThrow(GUEST_DEVICE_LIMIT_MESSAGE);
        expect(sets.some(s => s.path.startsWith('users/'))).toBe(false);
    });

    describe('a guest who lost the cookie', () => {
        const signals = {canvas: 'a'.repeat(64), glVendor: 'Google Inc. (Qualcomm)', glRenderer: 'ANGLE (Qualcomm, Adreno (TM) 610, OpenGL ES 3.2)', platform: 'Android', platformVersion: '14.0.0', browser: 'Google Chrome', timezone: 'America/New_York', screenW: 412, screenH: 915, dpr: 1.75, colorDepth: 24, browserMajor: 159, cores: 8, memory: 4, touchPoints: 5, languages: ['en-US', 'en'], mobile: true};

        /** Makes a guest and stores what was written, as Firestore would. */
        async function firstVisit() {
            (registerDevice as jest.Mock).mockResolvedValue(DEVICE);
            docs[`devices/${DEVICE}`] = {deviceId: DEVICE};
            const guest = await resolveGuestForRequest({signals});
            for (const {path, data} of sets) docs[path] = {...docs[path], ...data};
            sets.length = 0;
            cookieJar.set.mockClear();
            return guest;
        }

        it('gets the same guest and its cookie back, and no new guest is made', async () => {
            const guest = await firstVisit();
            // The game page registers the guest itself on the device.
            docs[`devices/${DEVICE}`].users = [guest.email];
            expect((await resolveGuestForRequest({signals})).email).toBe(guest.email);
            expect(cookieJar.set).toHaveBeenCalledWith('ww_guest', guest.id, expect.objectContaining({httpOnly: true}));
            expect(sets.map(s => s.path)).toEqual([`users/${guest.email}`]);
        });

        it.each([
            ['another address', () => (readClientIp as jest.Mock).mockResolvedValueOnce('5.6.7.8'), signals],
            ['other signals', () => undefined, {...signals, canvas: 'b'.repeat(64)}],
            ['no signals', () => undefined, undefined],
            ['an hour later', () => { docs[`devices/${DEVICE}`].lastGuest.at -= 61 * 60 * 1000; }, signals],
            ['an account on the device', () => { docs[`devices/${DEVICE}`].users = ['someone@example.com']; }, signals],
            ['a guest already moved to an account', () => { for (const k of Object.keys(docs)) if (k.startsWith('users/')) docs[k].claimedBy = 'someone@example.com'; }, signals],
        ])('is refused as before: %s', async (_name, change, sent) => {
            await firstVisit();
            change();
            await expect(resolveGuestForRequest({signals: sent})).rejects.toThrow(GUEST_DEVICE_LIMIT_MESSAGE);
            expect(cookieJar.set).not.toHaveBeenCalled();
        });
    });

    it('refuses a device an account has signed in on', async () => {
        (registerDevice as jest.Mock).mockResolvedValue(DEVICE);
        docs[`devices/${DEVICE}`] = {deviceId: DEVICE, users: ['someone@example.com']};
        await expect(resolveGuestForRequest()).rejects.toThrow(GUEST_DEVICE_LIMIT_MESSAGE);
    });
});
