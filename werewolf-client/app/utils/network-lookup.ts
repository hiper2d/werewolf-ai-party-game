import {NETWORK_TABLE} from '@/app/utils/network-table.generated';
import {NetworkInfo, NetworkType, OTHER_NETWORK, parseIp} from '@/app/utils/network-type';

/**
 * The type of network an IP address belongs to, read from the table shipped with the app
 * (`network-table.generated.ts`, built by `scripts/build-network-table.ts`). No request
 * leaves the server: the address is looked up in memory. SERVER ONLY: the table is 1.5 MB
 * of text, never import this from a client component.
 *
 * The table lists only mobile-carrier and datacenter ranges, so an address in none of them
 * is `other` (a home line, an office, or a network nobody has typed). Decoded once, on the
 * first lookup.
 */
const TYPES: NetworkType[] = ['other', 'mobile', 'datacenter'];

interface Decoded {
    start4: Uint32Array; end4: Uint32Array; asn4: Uint32Array; type4: Uint8Array;
    start6: BigUint64Array; end6: BigUint64Array; asn6: Uint32Array; type6: Uint8Array;
}

let decoded: Decoded | undefined;

function table(): Decoded {
    if (decoded) return decoded;
    const b4 = Buffer.from(NETWORK_TABLE.v4, 'base64');
    const b6 = Buffer.from(NETWORK_TABLE.v6, 'base64');
    const n4 = Math.floor(b4.length / 13);
    const n6 = Math.floor(b6.length / 21);
    const out: Decoded = {
        start4: new Uint32Array(n4), end4: new Uint32Array(n4), asn4: new Uint32Array(n4), type4: new Uint8Array(n4),
        start6: new BigUint64Array(n6), end6: new BigUint64Array(n6), asn6: new Uint32Array(n6), type6: new Uint8Array(n6),
    };
    for (let i = 0; i < n4; i++) {
        out.start4[i] = b4.readUInt32LE(i * 13);
        out.end4[i] = b4.readUInt32LE(i * 13 + 4);
        out.asn4[i] = b4.readUInt32LE(i * 13 + 8);
        out.type4[i] = b4.readUInt8(i * 13 + 12);
    }
    for (let i = 0; i < n6; i++) {
        out.start6[i] = b6.readBigUInt64LE(i * 21);
        out.end6[i] = b6.readBigUInt64LE(i * 21 + 8);
        out.asn6[i] = b6.readUInt32LE(i * 21 + 16);
        out.type6[i] = b6.readUInt8(i * 21 + 20);
    }
    decoded = out;
    return out;
}

/** The last range that starts at or before `value`, or -1. */
function rangeAt<T extends number | bigint>(starts: ArrayLike<T>, value: T): number {
    let low = 0;
    let high = starts.length - 1;
    let found = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (starts[mid] <= value) {
            found = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return found;
}

/** Never throws: anything that is not an address, or any failure, is `other`. */
export function lookupNetwork(ip: string | undefined | null): NetworkInfo {
    try {
        const parsed = parseIp(ip);
        if (!parsed) return OTHER_NETWORK;
        const t = table();
        if ('v4' in parsed) {
            const i = rangeAt(t.start4, parsed.v4);
            return i >= 0 && parsed.v4 <= t.end4[i] ? {type: TYPES[t.type4[i]] ?? 'other', asn: t.asn4[i]} : OTHER_NETWORK;
        }
        const i = rangeAt(t.start6, parsed.v6);
        return i >= 0 && parsed.v6 <= t.end6[i] ? {type: TYPES[t.type6[i]] ?? 'other', asn: t.asn6[i]} : OTHER_NETWORK;
    } catch {
        return OTHER_NETWORK;
    }
}
