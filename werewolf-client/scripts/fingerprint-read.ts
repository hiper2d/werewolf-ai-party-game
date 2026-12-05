/**
 * READ-ONLY look at the browser fingerprints stored since 2026-11-26, to set the thresholds
 * of docs/plan-duplicate-detection.md before the soft key, the unverifiable class and the
 * setup key are built: how many accounts share a machine key per device class, how many
 * share each soft key, how many new accounts carry the "unverifiable" marks.
 * Since 2026-12-05 also the type of network (app/utils/network-type.ts) of each browser's
 * address, and how many ids the same-IP rule handed out from shared addresses.
 *
 *   npx tsx --env-file=.env scripts/fingerprint-read.ts [--own <email>]
 *
 * Writes nothing. Prints counts only, never an email (accounts are numbered).
 */
import {createHash} from 'crypto';
import {db} from '../firebase/server';
import {BrowserSignals, StoredFingerprint} from '../app/utils/browser-signals';
import {isGenericMachine} from '../app/utils/credits';
import {isGuestEmail} from '../app/utils/guest';
import {lookupNetwork} from '../app/utils/network-lookup';
import {ipIsShared} from '../app/utils/network-type';

// Collection was written on 2026-11-21 and reached production with the 2026-11-26 deploy.
const SINCE = Date.UTC(2026, 10, 26);
const ownIndex = process.argv.indexOf('--own');
const OWN = ownIndex > 0 ? String(process.argv[ownIndex + 1]).toLowerCase() : '';

type DeviceClass = 'pc' | 'mac' | 'phone' | 'brave' | 'other';

function osFamily(signals: BrowserSignals): string {
    const p = (signals.platform ?? '').toLowerCase();
    if (/android/.test(p)) return 'android';
    if (/iphone|ipad|ios/.test(p)) return 'ios';
    if (/mac/.test(p)) return (signals.touchPoints ?? 0) > 1 ? 'ios' : 'mac'; // an iPad says MacIntel
    if (/win/.test(p)) return 'windows';
    if (/linux|x11|cros|chrome os/.test(p)) return signals.mobile ? 'android' : 'linux';
    return p || 'unknown';
}

function isBrave(signals: BrowserSignals): boolean {
    return /brave/i.test(signals.glRenderer ?? '') || /brave/i.test(signals.glVendor ?? '') || /brave/i.test(signals.browser ?? '');
}

function classOf(signals: BrowserSignals): DeviceClass {
    if (isBrave(signals)) return 'brave';
    const os = osFamily(signals);
    if (signals.mobile === true || os === 'android' || os === 'ios') return 'phone';
    if (os === 'mac') return 'mac';
    if (!isGenericMachine(signals)) return 'pc';
    return 'other';
}

/** The soft key of the plan: OS family, system timezone, first language, phone or desktop, touch points. */
function softKey(signals: BrowserSignals): string {
    return [osFamily(signals), signals.timezone ?? '', (signals.languages ?? [])[0] ?? '', signals.mobile ? 'm' : 'd', signals.touchPoints ?? 0].join('|');
}

function offsetOf(zone: string | undefined): number | null {
    if (!zone) return null;
    try {
        const part = new Intl.DateTimeFormat('en-US', {timeZone: zone, timeZoneName: 'shortOffset'}).formatToParts(new Date()).find(p => p.type === 'timeZoneName')?.value ?? '';
        const m = /GMT([+-]\d{1,2})?(?::(\d{2}))?/.exec(part);
        if (!m) return null;
        const hours = Number(m[1] ?? 0);
        return hours * 60 + Math.sign(hours || 1) * Number(m[2] ?? 0);
    } catch {
        return null;
    }
}

const bucket = (n: number) => n === 1 ? '1' : n === 2 ? '2' : n <= 5 ? '3-5' : n <= 10 ? '6-10' : n <= 25 ? '11-25' : '26+';
const BUCKETS = ['1', '2', '3-5', '6-10', '11-25', '26+'];
const table = (rows: Record<string, number>, order: string[] = Object.keys(rows)) =>
    order.filter(key => rows[key]).map(key => `${key}: ${rows[key]}`).join('   ') || '(none)';
const count = <T>(items: T[], keyOf: (item: T) => string) =>
    items.reduce<Record<string, number>>((acc, item) => { const key = keyOf(item); acc[key] = (acc[key] ?? 0) + 1; return acc; }, {});
const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 6);

(async () => {
    const [deviceSnap, userSnap] = await Promise.all([db!.collection('devices').get(), db!.collection('users').get()]);
    const users = new Map<string, FirebaseFirestore.DocumentData>();
    userSnap.docs.forEach(doc => users.set(doc.id.toLowerCase(), doc.data()));
    const isAccount = (email: string) => !isGuestEmail(email) && email.toLowerCase() !== OWN && users.has(email.toLowerCase());

    interface Dev { id: string; accounts: string[]; guests: number; prints: StoredFingerprint[]; ips: string[]; links: string[] }
    const devices: Dev[] = deviceSnap.docs.map(doc => {
        const data = doc.data();
        const all: string[] = Array.isArray(data.users) ? data.users : [];
        return {
            id: doc.id,
            accounts: all.filter(isAccount).map(email => email.toLowerCase()),
            guests: all.filter(isGuestEmail).length,
            prints: Array.isArray(data.fingerprints) ? data.fingerprints.filter((f: any) => f?.signals && f.seenAt >= SINCE) : [],
            ips: Array.isArray(data.ips) ? data.ips : [],
            links: Array.isArray(data.ipLinks) ? data.ipLinks.map((l: any) => String(l?.ip ?? '')).filter(Boolean) : [],
        };
    });
    // Left out of everything: browsers seen from the owner's addresses or from this machine
    // (local development writes to the same database), and software renderers, which are
    // crawlers and headless browsers, not players.
    const ownIps = new Set<string>([...(users.get(OWN)?.knownIps ?? []), '::1', '127.0.0.1']);
    const ownDevices = new Set<string>(users.get(OWN)?.knownDeviceIds ?? []);
    const isOwn = (device: Dev) => ownDevices.has(device.id) || device.ips.some(ip => ownIps.has(ip)) || device.ips.length === 0;
    const isSoftware = (device: Dev) => /swiftshader|llvmpipe|software|mesa/i.test(device.prints[device.prints.length - 1]?.signals.glRenderer ?? '');
    const withPrints = devices.filter(device => device.prints.length > 0);
    const printed = withPrints.filter(device => !isOwn(device) && (!isSoftware(device) || device.accounts.length > 0));
    console.log(`\nLEFT OUT  own or local: ${withPrints.filter(isOwn).length}   software renderers with no account: ${withPrints.filter(d => !isOwn(d) && isSoftware(d) && d.accounts.length === 0).length}`);
    const latest = (device: Dev) => device.prints[device.prints.length - 1];

    console.log(`\nDEVICES  ${devices.length} stored, ${printed.length} with a fingerprint since 2026-11-26`);
    console.log(`  with an account: ${printed.filter(d => d.accounts.length > 0).length}   guests only: ${printed.filter(d => d.accounts.length === 0 && d.guests > 0).length}   nobody: ${printed.filter(d => d.accounts.length === 0 && d.guests === 0).length}`);
    console.log(`  class (all fingerprinted devices): ${table(count(printed, d => classOf(latest(d).signals)))}`);
    console.log(`  OS family: ${table(count(printed, d => osFamily(latest(d).signals)))}`);
    console.log(`  distinct vectors kept per device: ${table(count(printed, d => String(d.prints.length)))}`);

    // Accounts and the devices they were seen on.
    const accountDevices = new Map<string, Dev[]>();
    for (const device of printed) for (const email of device.accounts) {
        accountDevices.set(email, [...(accountDevices.get(email) ?? []), device]);
    }
    const accounts = [...accountDevices.keys()];
    const label = new Map(accounts.map((email, index) => [email, `A${index + 1}`]));
    console.log(`\nACCOUNTS with a fingerprinted device: ${accounts.length} (guests and --own left out)`);
    console.log(`  devices per account: ${table(count(accounts, email => String(accountDevices.get(email)!.length)))}`);
    console.log(`  accounts per device (same browser id): ${table(count(printed.filter(d => d.accounts.length > 0), d => String(d.accounts.length)))}`);

    const shareIp = (a: string, b: string) => {
        const ipsA = new Set<string>(users.get(a)?.knownIps ?? []);
        return (users.get(b)?.knownIps ?? []).some((ip: string) => ipsA.has(ip));
    };
    const shareDevice = (a: string, b: string) => accountDevices.get(a)!.some(d => d.accounts.includes(b));

    // MACHINE KEY: accounts per key, by class. Every vector a device kept counts.
    const machine = new Map<string, {accounts: Set<string>; cls: DeviceClass; renderer: string}>();
    for (const device of printed) for (const print of device.prints) {
        const entry = machine.get(print.machineHash) ?? {accounts: new Set<string>(), cls: classOf(print.signals), renderer: print.signals.glRenderer ?? ''};
        device.accounts.forEach(email => entry.accounts.add(email));
        machine.set(print.machineHash, entry);
    }
    const machineKeys = [...machine.values()].filter(entry => entry.accounts.size > 0);
    console.log(`\nMACHINE KEY  ${machineKeys.length} keys with an account`);
    for (const cls of ['pc', 'mac', 'phone', 'brave', 'other'] as DeviceClass[]) {
        const keys = machineKeys.filter(entry => entry.cls === cls);
        if (keys.length === 0) continue;
        console.log(`  ${cls.padEnd(6)} keys ${String(keys.length).padStart(4)}   accounts per key  ${table(count(keys, entry => bucket(entry.accounts.size)), BUCKETS)}`);
    }
    console.log(`  keys shared by 2+ accounts, and what else ties those accounts (same browser id / a common IP / nothing):`);
    for (const entry of machineKeys.filter(e => e.accounts.size >= 2).sort((a, b) => b.accounts.size - a.accounts.size)) {
        const list = [...entry.accounts];
        let sameDevice = 0, sameIp = 0, nothing = 0;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            if (shareDevice(list[i], list[j])) sameDevice++; else if (shareIp(list[i], list[j])) sameIp++; else nothing++;
        }
        console.log(`    ${entry.cls.padEnd(6)} ${String(list.length).padStart(2)} accounts  pairs: browser ${sameDevice}, ip ${sameIp}, nothing ${nothing}   ${entry.renderer.slice(0, 70)}`);
    }

    // The same two keys over ALL fingerprinted browsers (visitors, guests, accounts): how
    // often strangers collide. Two browser ids with one key and no common IP are most
    // likely two people; with a common IP, one person or one home.
    const commonIp = (a: Dev, b: Dev) => a.ips.some(ip => b.ips.includes(ip));
    const pairsOf = (devs: Dev[]) => {
        let ip = 0, none = 0;
        for (let i = 0; i < devs.length; i++) for (let j = i + 1; j < devs.length; j++) commonIp(devs[i], devs[j]) ? ip++ : none++;
        return {ip, none};
    };
    const byMachine = new Map<string, {devs: Dev[]; cls: DeviceClass}>();
    const bySoft = new Map<string, Dev[]>();
    for (const device of printed) {
        const print = latest(device);
        const m = byMachine.get(print.machineHash) ?? {devs: [], cls: classOf(print.signals)};
        m.devs.push(device);
        byMachine.set(print.machineHash, m);
        bySoft.set(softKey(print.signals), [...(bySoft.get(softKey(print.signals)) ?? []), device]);
    }
    console.log(`\nALL BROWSERS, machine key  ${byMachine.size} keys over ${printed.length} browsers`);
    for (const cls of ['pc', 'mac', 'phone', 'brave', 'other'] as DeviceClass[]) {
        const keys = [...byMachine.values()].filter(entry => entry.cls === cls);
        if (keys.length === 0) continue;
        const browsers = keys.reduce((sum, entry) => sum + entry.devs.length, 0);
        const alone = keys.filter(entry => entry.devs.length === 1).length;
        const pairs = keys.reduce((acc, entry) => { const p = pairsOf(entry.devs); return {ip: acc.ip + p.ip, none: acc.none + p.none}; }, {ip: 0, none: 0});
        console.log(`  ${cls.padEnd(6)} browsers ${String(browsers).padStart(3)}  keys ${String(keys.length).padStart(3)}  unique to one browser ${String(Math.round(100 * alone / browsers)).padStart(3)}%   browsers per key  ${table(count(keys, entry => bucket(entry.devs.length)), BUCKETS)}   colliding pairs: common IP ${pairs.ip}, no common IP ${pairs.none}`);
    }
    console.log(`  PC keys on 2+ browsers (hours between the two newest sightings):`);
    for (const entry of [...byMachine.values()].filter(e => e.cls === 'pc' && e.devs.length >= 2)) {
        const seen = entry.devs.map(d => latest(d).seenAt).sort((x, y) => y - x);
        const sig = latest(entry.devs[0]).signals;
        const p = pairsOf(entry.devs);
        console.log(`    ${entry.devs.length} browsers, ${Math.round((seen[0] - seen[1]) / 3600000)} h apart, common IP pairs ${p.ip}/${p.ip + p.none}, accounts ${entry.devs.reduce((n, d) => n + d.accounts.length, 0)}  ${sig.screenW}x${sig.screenH} ${sig.cores}c ${sig.memory}GB ${sig.timezone}  ${(sig.glRenderer ?? '').slice(0, 60)}`);
    }
    const softAll = [...bySoft.values()];
    console.log(`\nALL BROWSERS, soft key  ${softAll.length} keys over ${printed.length} browsers`);
    console.log(`  browsers per key: ${table(count(softAll, devs => bucket(devs.length)), BUCKETS)}`);
    console.log(`  browsers by the size of their key: ${table(count(softAll.flatMap(devs => devs.map(() => devs.length)), n => bucket(n)), BUCKETS)}`);
    const softPairs = softAll.filter(devs => devs.length >= 2 && devs.length <= 5).reduce((acc, devs) => { const p = pairsOf(devs); return {ip: acc.ip + p.ip, none: acc.none + p.none}; }, {ip: 0, none: 0});
    console.log(`  keys of 2-5 browsers, colliding pairs: common IP ${softPairs.ip}, no common IP ${softPairs.none}`);
    for (const [key, devs] of [...bySoft.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 8)) console.log(`    ${String(devs.length).padStart(3)} browsers  ${key}`);

    // SOFT KEY: accounts per key.
    const soft = new Map<string, Set<string>>();
    for (const device of printed) for (const print of device.prints) {
        const key = softKey(print.signals);
        const set = soft.get(key) ?? new Set<string>();
        device.accounts.forEach(email => set.add(email));
        soft.set(key, set);
    }
    const softKeys = [...soft.entries()].filter(([, set]) => set.size > 0);
    console.log(`\nSOFT KEY (OS family, timezone, first language, phone/desktop, touch)  ${softKeys.length} keys with an account`);
    console.log(`  accounts per key: ${table(count(softKeys, ([, set]) => bucket(set.size)), BUCKETS)}`);
    const sizeOfAccount = new Map<string, number>();
    for (const [, set] of softKeys) for (const email of set) sizeOfAccount.set(email, Math.max(sizeOfAccount.get(email) ?? 0, set.size));
    console.log(`  accounts by the size of their (largest) soft key: ${table(count([...sizeOfAccount.values()], n => bucket(n)), BUCKETS)}`);
    console.log(`  the ten largest keys:`);
    for (const [key, set] of softKeys.sort((a, b) => b[1].size - a[1].size).slice(0, 10)) console.log(`    ${String(set.size).padStart(3)} accounts  ${key}`);
    console.log(`  soft keys shared by exactly 2-3 accounts, and what else ties them:`);
    let softBrowser = 0, softIp = 0, softNothing = 0;
    for (const [, set] of softKeys.filter(([, s]) => s.size >= 2 && s.size <= 3)) {
        const list = [...set];
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            if (shareDevice(list[i], list[j])) softBrowser++; else if (shareIp(list[i], list[j])) softIp++; else softNothing++;
        }
    }
    console.log(`    pairs: same browser ${softBrowser}, common IP ${softIp}, nothing else ${softNothing}`);

    // UNVERIFIABLE MARKS among accounts created since collection began.
    const createdMs = (email: string) => {
        const raw = users.get(email)?.created_at;
        const n = typeof raw?.toMillis === 'function' ? raw.toMillis() : Number(raw ?? 0);
        return n < 1e11 ? n * 1000 : n;
    };
    const fresh = accounts.filter(email => createdMs(email) >= SINCE);
    const signups = [...users.entries()].filter(([email, data]) => !isGuestEmail(email) && !data.guest && email !== OWN && createdMs(email) >= SINCE).length;
    console.log(`\nSIGN-UPS since 2026-11-26: ${signups} accounts, ${fresh.length} of them with a fingerprint`);
    const marks = fresh.map(email => {
        const devs = accountDevices.get(email)!;
        const prints = devs.flatMap(d => d.prints);
        const brave = prints.some(p => isBrave(p.signals));
        const tz = prints.some(p => {
            const system = offsetOf(p.signals.timezone), ip = offsetOf(p.ipTimezone);
            return system !== null && ip !== null && system !== ip;
        });
        // A browser nobody else was seen on, with no id inherited by the same-IP rule.
        const alone = devs.every(d => d.accounts.length === 1) && !users.get(email)?.linkedVia;
        return {email, brave, tz, alone, status: String(users.get(email)?.signupCreditStatus ?? 'none')};
    });
    console.log(`\nNEW ACCOUNTS since 2026-11-26 with a fingerprint: ${fresh.length}`);
    console.log(`  Brave: ${marks.filter(m => m.brave).length}   system timezone unlike the IP's: ${marks.filter(m => m.tz).length}   both: ${marks.filter(m => m.brave && m.tz).length}`);
    console.log(`  browser seen with no other account and no inherited id: ${marks.filter(m => m.alone).length}`);
    console.log(`  two marks of (fresh browser, Brave, timezone mismatch): ${marks.filter(m => [m.alone, m.brave, m.tz].filter(Boolean).length >= 2).length}`);
    console.log(`  signup credit status: ${table(count(marks, m => m.status))}`);
    console.log(`  the accounts with Brave or a timezone mismatch:`);
    for (const m of marks.filter(x => x.brave || x.tz)) {
        const print = accountDevices.get(m.email)!.flatMap(d => d.prints).find(p => isBrave(p.signals) || offsetOf(p.signals.timezone) !== offsetOf(p.ipTimezone));
        console.log(`    ${label.get(m.email)!.padEnd(5)} ${m.brave ? 'brave ' : '      '}${m.tz ? `tz ${print?.signals.timezone} vs ip ${print?.ipTimezone}` : ''}  ${m.alone ? 'fresh browser' : 'known browser'}  stem#${short(String(users.get(m.email)?.handleStem ?? m.email))}`);
    }

    // NETWORK TYPE (app/utils/network-type.ts) of the address each browser was last seen from.
    const netOf = (ip: string) => { const net = lookupNetwork(ip); return net.type === 'mobile' ? `mobile ${ip.includes(':') ? 'v6' : 'v4'}` : net.type; };
    const lastIp = (device: Dev) => device.ips[device.ips.length - 1];
    console.log(`\nNETWORK of the last address, ${printed.length} browsers: ${table(count(printed, d => netOf(lastIp(d))))}`);
    for (const cls of ['pc', 'mac', 'phone', 'brave', 'other']) {
        const list = printed.filter(d => classOf(latest(d).signals) === cls);
        if (list.length > 0) console.log(`  ${cls.padEnd(6)} ${table(count(list, d => netOf(lastIp(d))))}`);
    }
    console.log(`  browsers with an account: ${table(count(printed.filter(d => d.accounts.length > 0), d => netOf(lastIp(d))))}`);
    const robots = withPrints.filter(d => !isOwn(d) && isSoftware(d) && d.accounts.length === 0);
    console.log(`  software renderers left out (${robots.length}): ${table(count(robots, d => netOf(lastIp(d))))}`);
    console.log(`  addresses per browser that are shared (carrier IPv4 or datacenter): ${table(count(printed, d => String(d.ips.filter(ip => ipIsShared(ip, lookupNetwork(ip).type)).length)))}`);
    const inherited = devices.filter(d => !isOwn(d)).flatMap(d => d.links);
    console.log(`  ids inherited by the same-IP rule (all time, own left out): ${inherited.length}, from ${table(count(inherited, netOf))}`);
    const pairsShared = { both: 0, one: 0, none: 0 };
    for (let i = 0; i < printed.length; i++) for (let j = i + 1; j < printed.length; j++) {
        const common = printed[i].ips.filter(ip => printed[j].ips.includes(ip));
        if (common.length === 0) continue;
        if (common.every(ip => ipIsShared(ip, lookupNetwork(ip).type))) pairsShared.both++; else pairsShared.none++;
    }
    console.log(`  pairs of browsers with a common address: ${pairsShared.both + pairsShared.none}, of them only on a shared address: ${pairsShared.both}`);
    console.log(`  new accounts seen from a datacenter address: ${fresh.filter(email => accountDevices.get(email)!.some(d => d.ips.some(ip => lookupNetwork(ip).type === 'datacenter'))).length} of ${fresh.length}`);
    console.log(`    with Brave or a timezone mismatch too: ${marks.filter(m => (m.brave || m.tz) && accountDevices.get(m.email)!.some(d => d.ips.some(ip => lookupNetwork(ip).type === 'datacenter'))).length}`);
    process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
