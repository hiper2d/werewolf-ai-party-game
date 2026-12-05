/**
 * Builds the table the app reads the TYPE OF NETWORK of an IP address from
 * (app/utils/network-type.ts): `app/utils/network-table.generated.ts`.
 *
 *   npx tsx scripts/build-network-table.ts            download the sources and write the table
 *   npx tsx scripts/build-network-table.ts --dir <d>  use files already in <d> (downloads what is missing)
 *   npx tsx scripts/build-network-table.ts --report   also print the biggest owners per type
 *
 * Sources, all free and fetched with no account:
 *   - iptoasn.com `ip2asn-combined.tsv.gz` (public domain): every routed range with its
 *     owner's AS number and registered name;
 *   - two public lists of hosting networks (X4BNet/lists_vpn, brianhama/bad-asn-list).
 * Only the ranges of MOBILE and DATACENTER owners are kept; an address in no range is
 * `other`. Re-run every few months and read the totals: ranges move between owners.
 * No Firestore, no keys.
 */
import {createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {gunzipSync} from 'zlib';
import {classifyNetworkOwner, DATACENTER_ASNS_EXTRA, MOBILE_ASNS, NetworkType, parseIp} from '../app/utils/network-type';

const SOURCES = {
    'ip2asn-combined.tsv.gz': 'https://iptoasn.com/data/ip2asn-combined.tsv.gz',
    'dc-asn.txt': 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/input/datacenter/ASN.txt',
    'bad-asn.csv': 'https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv',
};
const OUT = join(__dirname, '..', 'app', 'utils', 'network-table.generated.ts');
const TYPE_CODE: Record<Exclude<NetworkType, 'other'>, number> = {mobile: 1, datacenter: 2};

async function main() {
    const args = process.argv.slice(2);
    const dirArg = args.indexOf('--dir');
    const dir = dirArg >= 0 ? args[dirArg + 1] : join(tmpdir(), 'network-table');
    const report = args.includes('--report');
    mkdirSync(dir, {recursive: true});
    for (const [file, url] of Object.entries(SOURCES)) {
        const path = join(dir, file);
        if (existsSync(path)) continue;
        console.log(`downloading ${url}`);
        const response = await fetch(url);
        if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
        writeFileSync(path, Buffer.from(await response.arrayBuffer()));
    }

    const datacenterAsns = new Set<number>();
    for (const line of readFileSync(join(dir, 'dc-asn.txt'), 'utf8').split('\n')) {
        const match = /^AS(\d+)/.exec(line.trim());
        if (match) datacenterAsns.add(Number(match[1]));
    }
    for (const line of readFileSync(join(dir, 'bad-asn.csv'), 'utf8').split('\n')) {
        const match = /^(\d+),/.exec(line.trim());
        if (match) datacenterAsns.add(Number(match[1]));
    }
    // A carrier named by hand is a carrier whatever a list says.
    for (const asn of MOBILE_ASNS) datacenterAsns.delete(asn);

    type Row = {start: number | bigint; end: number | bigint; asn: number; type: number};
    const v4: Row[] = [];
    const v6: Row[] = [];
    const owners = new Map<string, {type: NetworkType; ranges: number}>();
    const seenExtra = new Set<number>();
    const lines = gunzipSync(readFileSync(join(dir, 'ip2asn-combined.tsv.gz'))).toString('utf8').split('\n');
    for (const line of lines) {
        const [startText, endText, asnText, , name = ''] = line.split('\t');
        const asn = Number(asnText);
        if (!startText || !asn) continue;
        if (DATACENTER_ASNS_EXTRA.has(asn) || MOBILE_ASNS.has(asn)) seenExtra.add(asn);
        const type = classifyNetworkOwner(asn, name, datacenterAsns);
        const key = `${asn} ${name}`;
        const owner = owners.get(key) ?? {type, ranges: 0};
        owner.ranges++;
        owners.set(key, owner);
        if (type === 'other') continue;
        const start = parseIp(startText);
        const end = parseIp(endText);
        if (!start || !end) continue;
        if ('v4' in start && 'v4' in end) v4.push({start: start.v4, end: end.v4, asn, type: TYPE_CODE[type]});
        else if ('v6' in start && 'v6' in end) v6.push({start: start.v6, end: end.v6, asn, type: TYPE_CODE[type]});
    }
    const missing = [...DATACENTER_ASNS_EXTRA, ...MOBILE_ASNS].filter(asn => !seenExtra.has(asn));
    if (missing.length > 0) console.warn(`named by hand but not in the table: ${missing.join(', ')}`);

    const merged = (rows: Row[]) => {
        rows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
        const out: Row[] = [];
        for (const row of rows) {
            const last = out[out.length - 1];
            const adjacent = last && last.asn === row.asn && (typeof row.start === 'bigint'
                ? row.start <= (last.end as bigint) + BigInt(1)
                : row.start <= (last.end as number) + 1);
            if (adjacent) {
                if (row.end > last.end) last.end = row.end;
            } else {
                out.push({...row});
            }
        }
        return out;
    };
    const rows4 = merged(v4);
    const rows6 = merged(v6);

    // IPv4: start u32, end u32, asn u32, type u8. IPv6: the first 64 bits of start and end.
    const buf4 = Buffer.alloc(rows4.length * 13);
    rows4.forEach((row, i) => {
        buf4.writeUInt32LE(row.start as number, i * 13);
        buf4.writeUInt32LE(row.end as number, i * 13 + 4);
        buf4.writeUInt32LE(row.asn, i * 13 + 8);
        buf4.writeUInt8(row.type, i * 13 + 12);
    });
    const buf6 = Buffer.alloc(rows6.length * 21);
    rows6.forEach((row, i) => {
        buf6.writeBigUInt64LE(row.start as bigint, i * 21);
        buf6.writeBigUInt64LE(row.end as bigint, i * 21 + 8);
        buf6.writeUInt32LE(row.asn, i * 21 + 16);
        buf6.writeUInt8(row.type, i * 21 + 20);
    });

    const builtAt = new Date().toISOString().slice(0, 10);
    const out = createWriteStream(OUT);
    out.write(`// GENERATED by scripts/build-network-table.ts on ${builtAt}. Do not edit: re-run the script.\n`);
    out.write(`// Ranges of mobile-carrier and datacenter networks (app/utils/network-type.ts). Source: iptoasn.com (public domain).\n`);
    out.write(`export const NETWORK_TABLE = {\n    builtAt: '${builtAt}',\n    v4: '${buf4.toString('base64')}',\n    v6: '${buf6.toString('base64')}',\n};\n`);
    await new Promise(resolve => out.end(resolve));

    const count = (rows: Row[], code: number) => rows.filter(row => row.type === code).length;
    console.log(`IPv4 ranges: ${rows4.length} (mobile ${count(rows4, 1)}, datacenter ${count(rows4, 2)}), ${(buf4.length / 1024).toFixed(0)} KB`);
    console.log(`IPv6 ranges: ${rows6.length} (mobile ${count(rows6, 1)}, datacenter ${count(rows6, 2)}), ${(buf6.length / 1024).toFixed(0)} KB`);
    console.log(`written: ${OUT}`);

    if (report) {
        for (const type of ['mobile', 'datacenter'] as const) {
            const top = [...owners.entries()].filter(([, o]) => o.type === type).sort((a, b) => b[1].ranges - a[1].ranges);
            console.log(`\n${type}: ${top.length} owners. The biggest by ranges:`);
            for (const [name, o] of top.slice(0, 40)) console.log(`  ${String(o.ranges).padStart(6)}  ${name}`);
        }
    }
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
