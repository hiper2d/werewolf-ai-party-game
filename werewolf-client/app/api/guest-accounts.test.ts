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
jest.mock('@/app/api/limits-actions', () => ({getFreeTierLimits: jest.fn(async () => ({guestOncePerDevice: 1}))}));
jest.mock('@/app/api/credits', () => ({chargeGuestSpend: jest.fn()}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()}}));

import {resolveGuestForRequest} from './guest-accounts';
import {registerDevice} from './device-actions';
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

    it('refuses a device an account has signed in on', async () => {
        (registerDevice as jest.Mock).mockResolvedValue(DEVICE);
        docs[`devices/${DEVICE}`] = {deviceId: DEVICE, users: ['someone@example.com']};
        await expect(resolveGuestForRequest()).rejects.toThrow(GUEST_DEVICE_LIMIT_MESSAGE);
    });
});
