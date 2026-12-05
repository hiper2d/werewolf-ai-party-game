/**
 * THE TYPE OF NETWORK an IP address belongs to (since 2026-12-05,
 * docs/plan-duplicate-detection.md): a mobile carrier, a datacenter (hosting, a VPN exit,
 * a relay such as iCloud Private Relay), or anything else (a home line, an office, a
 * university: the free data cannot tell those apart).
 *
 * WHY: the IP address is one of the signs that two browsers are one person, and on two
 * kinds of network it is not a sign at all. A carrier puts thousands of phones behind one
 * IPv4 address and moves a phone between addresses all day; a VPN exit or a relay is shared
 * by everybody who uses it. `ipIsShared` is the one rule read by the code that links by IP.
 *
 * This file is pure: the rules that sort a network owner (an AS number and its registered
 * name) into a type, and the address arithmetic. The table of address ranges is built from
 * these rules by `scripts/build-network-table.ts`; the lookup is `network-lookup.ts`.
 */

export type NetworkType = 'mobile' | 'datacenter' | 'other';

/** What is known about the network of one address. `asn` only for a typed network. */
export interface NetworkInfo {
    type: NetworkType;
    asn?: number;
}

export const OTHER_NETWORK: NetworkInfo = {type: 'other'};

/**
 * Words in an owner's registered name that mean hosting. Checked BEFORE the mobile words:
 * "Internet Data Center of Sichuan Mobile" is a datacenter.
 */
const DATACENTER_NAME = /\b(hosting|hosted|host|datacenter|datacentre|data ?cent(er|re)|idc|vps|colo|colocation|cloud|servers?|dedicated|cdn|vpn|proxy)\b/i;

/**
 * Words that mean a mobile carrier. Operators that sell both mobile and home lines under
 * one name with no such word (Vodafone, Orange, Telefonica) stay `other` on purpose: there
 * the IP sign keeps counting, which is the rule as it was.
 */
const MOBILE_NAME = /\b(mobile|mobility|cellular|cellco|movil|moviles|gprs|3g|4g|lte)\b/i;

/** Carriers whose name carries no such word. Each checked against the table's names. */
export const MOBILE_ASNS: ReadonlySet<number> = new Set([
    55836,  // Reliance Jio
    38266, 45271, 55410, // Vodafone Idea
    131445, // AIS (Advance Wireless Network)
    206067, // Three UK (Hutchison 3G)
    29975,  // Vodacom
]);

/**
 * Hosting and relay networks the public lists miss or that matter most here: the big
 * clouds, and the networks iCloud Private Relay leaves from (Akamai, Cloudflare, Fastly),
 * so an ordinary Safari user on the relay is never linked to a stranger by its address.
 */
export const DATACENTER_ASNS_EXTRA: ReadonlySet<number> = new Set([
    16509, 14618, // Amazon
    15169, 396982, // Google
    8075, // Microsoft
    13335, // Cloudflare
    20940, 36183, 63949, // Akamai, Linode
    54113, // Fastly
    14061, // DigitalOcean
    24940, // Hetzner
    16276, // OVH
    9009, // M247
    60068, 212238, // Datacamp (CDN77)
]);

/**
 * The type of the network owned by `asn`, registered as `name`. `datacenterAsns` is the
 * list the build script loads (public lists of hosting networks plus the extras above).
 */
export function classifyNetworkOwner(asn: number, name: string, datacenterAsns: ReadonlySet<number>): NetworkType {
    if (MOBILE_ASNS.has(asn)) return 'mobile';
    if (datacenterAsns.has(asn) || DATACENTER_ASNS_EXTRA.has(asn) || DATACENTER_NAME.test(name)) return 'datacenter';
    if (MOBILE_NAME.test(name)) return 'mobile';
    return 'other';
}

/** A parsed address: IPv4 as one number, IPv6 as its first 64 bits (the network part). */
export type ParsedIp = {v4: number} | {v6: bigint};

function parseV4(text: string): number | null {
    const parts = text.split('.');
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        value = value * 256 + n;
    }
    return value;
}

/** Null for anything that is not an address. An IPv4 address written inside IPv6 (`::ffff:1.2.3.4`) is IPv4. */
export function parseIp(input: unknown): ParsedIp | null {
    if (typeof input !== 'string') return null;
    const text = input.trim().replace(/^\[|\]$/g, '').split('%')[0];
    if (!text.includes(':')) {
        const v4 = parseV4(text);
        return v4 === null ? null : {v4};
    }
    let head = text;
    const lastColon = text.lastIndexOf(':');
    if (text.slice(lastColon + 1).includes('.')) {
        // A dotted IPv4 tail is the last two groups.
        const v4 = parseV4(text.slice(lastColon + 1));
        if (v4 === null) return null;
        head = `${text.slice(0, lastColon + 1)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
    }
    const halves = head.split('::');
    if (halves.length > 2) return null;
    const groupsOf = (part: string) => part === '' ? [] : part.split(':');
    const left = groupsOf(halves[0]);
    const right = halves.length === 2 ? groupsOf(halves[1]) : [];
    const missing = 8 - left.length - right.length;
    if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
    const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
    const numbers: number[] = [];
    for (const group of groups) {
        if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
        numbers.push(parseInt(group, 16));
    }
    if (numbers.slice(0, 5).every(n => n === 0) && numbers[5] === 0xffff) {
        return {v4: numbers[6] * 65536 + numbers[7]};
    }
    let v6 = BigInt(0);
    for (let i = 0; i < 4; i++) v6 = (v6 << BigInt(16)) | BigInt(numbers[i]);
    return {v6};
}

export const isIpv4 = (ip: unknown): boolean => {
    const parsed = parseIp(ip);
    return parsed !== null && 'v4' in parsed;
};

/**
 * THE RULE. True when this address says nothing about who is behind it, so no code may
 * link two browsers by it:
 *   - a datacenter address (a VPN exit, a relay, a hosted machine), IPv4 or IPv6;
 *   - a mobile carrier's IPv4 address (shared by thousands of phones at once). A carrier's
 *     IPv6 address is the phone's own, so it still counts.
 * An address of unknown type counts, as every address did before this rule.
 */
export function ipIsShared(ip: string | undefined | null, type: NetworkType | undefined | null): boolean {
    if (type === 'datacenter') return true;
    if (type === 'mobile') return isIpv4(ip);
    return false;
}
