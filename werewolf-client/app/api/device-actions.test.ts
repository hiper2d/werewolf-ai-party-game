/**
 * `registerDevice` against a small in-memory Firestore: which id a browser with NO id of
 * its own gets, by the type of network it arrives from (app/utils/network-type.ts), and
 * what is recorded about that network.
 */
const store = new Map<string, Record<string, any>>();

function docRef(collection: string, id: string) {
    const path = `${collection}/${id}`;
    return {
        id,
        get: async () => ({id, exists: store.has(path), data: () => store.get(path)}),
        set: async (data: Record<string, any>) => {
            const next: Record<string, any> = {...(store.get(path) ?? {})};
            for (const [key, value] of Object.entries(data)) {
                next[key] = value && typeof value === 'object' && Array.isArray((value as any).__union)
                    ? [...new Set([...(Array.isArray(next[key]) ? next[key] : []), ...(value as any).__union])]
                    : value;
            }
            store.set(path, next);
        },
    };
}

jest.mock('@/firebase/server', () => ({db: {collection: (name: string) => ({doc: (id: string) => docRef(name, id)})}}));
jest.mock('firebase-admin/firestore', () => ({
    FieldValue: {arrayUnion: (...values: any[]) => ({__union: values}), serverTimestamp: () => Date.now()},
}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn()}}));
const request = {ip: '', cookies: new Map<string, string>()};
jest.mock('next/headers', () => ({
    headers: async () => ({get: (name: string) => name === 'x-forwarded-for' ? request.ip : null}),
    cookies: async () => ({
        get: (name: string) => request.cookies.has(name) ? {value: request.cookies.get(name)} : undefined,
        set: (name: string, value: string) => { request.cookies.set(name, value); },
    }),
}));

import {registerDevice} from './device-actions';

const SEEN = '11111111-2222-4333-8444-555555555555';
const HOME = '73.162.10.10';      // Comcast: not a typed network
const CARRIER = '172.56.10.10';   // T-Mobile USA, IPv4
const RELAY = '1.1.1.1';          // Cloudflare: a datacenter

/** A device seen from `ip` an hour ago, as the IP's record holds it. */
const seenFrom = (ip: string) => store.set(`ips/${ip}`, {ip, devices: [{deviceId: SEEN, at: Date.now() - 3_600_000}]});

beforeEach(() => {
    store.clear();
    request.cookies.clear();
});

describe('a browser with no id of its own', () => {
    it('inherits the device seen from the same home address', async () => {
        request.ip = HOME;
        seenFrom(HOME);
        await expect(registerDevice(undefined, 'new@example.com')).resolves.toBe(SEEN);
        expect(store.get('users/new@example.com')).toMatchObject({lastDeviceId: SEEN, linkedVia: {via: 'ip', ip: HOME}, lastNetwork: {type: 'other'}});
    });

    it.each([['a mobile carrier\'s IPv4 address', CARRIER, 'mobile'], ['a datacenter address (a VPN exit, a relay)', RELAY, 'datacenter']])(
        'gets a new id on %s, whoever was seen there', async (_what, ip, type) => {
            request.ip = ip;
            seenFrom(ip);
            const id = await registerDevice(undefined, 'new@example.com');
            expect(id).toBeDefined();
            expect(id).not.toBe(SEEN);
            const account = store.get('users/new@example.com')!;
            expect(account.linkedVia).toBeUndefined();
            expect(account.lastNetwork).toMatchObject({type});
            expect(store.get(`devices/${id}`)).toMatchObject({network: {type}, ips: [ip]});
            expect(store.get(`ips/${ip}`)!.network).toMatchObject({type});
        });

    it('keeps the id it brings, on any network', async () => {
        request.ip = RELAY;
        seenFrom(RELAY);
        const own = '99999999-2222-4333-8444-555555555555';
        await expect(registerDevice(own)).resolves.toBe(own);
    });
});
