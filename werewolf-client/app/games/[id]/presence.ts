/**
 * Who is away from the table, worked out from the presence document of a shared game
 * (app/api/game-live.ts, "presence"). Pure: the hook in use-presence.ts feeds it.
 *
 * A browser writes its entry when the tab is shown or hidden and once a minute while it
 * is shown. So a player is away when their entry says so, AND when it has gone stale: a
 * laptop that was closed or lost its connection could not say goodbye.
 */

/** How often a visible page repeats "here". */
export const PRESENCE_BEAT_MS = 60_000;
/** An entry older than this is a page that stopped reporting: two missed beats and some slack. */
export const PRESENCE_STALE_MS = 150_000;

export interface PresenceEntry {
    /** Milliseconds, the server's clock at the write. Null while the write is on its way. */
    at: number | null;
    state: 'here' | 'away';
}

export interface PresenceDoc {
    /** uid -> character, written by the server. */
    members: Record<string, string>;
    /** uid -> that member's own entry. */
    s: Record<string, PresenceEntry>;
}

/**
 * The stored document as the rules read it: times in milliseconds. The server reads a
 * Firestore Timestamp where the rules count in ms, and a Timestamp in arithmetic turns
 * into its SECONDS, so an entry not converted reads as written decades ago (found in the
 * first two-screen run of the split bill, 2026-12-06: a present payer was "away").
 */
export function presenceFromStored(data: Record<string, any> | null | undefined): PresenceDoc | null {
    if (!data) return null;
    const s: PresenceDoc['s'] = {};
    for (const [uid, entry] of Object.entries((data.s ?? {}) as Record<string, any>)) {
        const at = typeof entry?.at?.toMillis === 'function' ? entry.at.toMillis() : typeof entry?.at === 'number' ? entry.at : null;
        s[uid] = {at, state: entry?.state === 'here' ? 'here' : 'away'};
    }
    return {members: data.members ?? {}, s};
}

/**
 * The characters whose players are away, the viewer's own never. A member who has not
 * reported at all (has not opened the game since joining) is away.
 */
export function awayCharacters(doc: PresenceDoc | null, ownUid: string, now: number): string[] {
    if (!doc) return [];
    const away: string[] = [];
    for (const [uid, character] of Object.entries(doc.members)) {
        if (uid === ownUid) continue;
        const entry = doc.s[uid];
        const fresh = !!entry && (entry.at === null || now - entry.at < PRESENCE_STALE_MS);
        if (!entry || entry.state !== 'here' || !fresh) away.push(character);
    }
    return away.sort();
}

/**
 * HOST TAKEOVER (docs/plan-multiplayer.md, "E"): only the host's screen runs the table, so
 * a host who walked away leaves the game standing. Once the host has been away this long,
 * any other player may take the table over (`takeOverAsHost`, app/api/seat-actions.ts).
 */
export const HOST_TAKEOVER_AFTER_MS = 120_000;

/**
 * How long a character's player has been away, in ms; 0 when they are here. Somebody who
 * never reported has been away since before anybody looked (Infinity).
 */
export function awayFor(doc: PresenceDoc | null, character: string, now: number): number {
    if (!doc) return 0;
    const uid = Object.keys(doc.members).find(key => doc.members[key] === character);
    if (!uid) return 0;
    const entry = doc.s[uid];
    if (!entry) return Infinity;
    if (entry.at === null) return 0;
    const fresh = now - entry.at < PRESENCE_STALE_MS;
    return entry.state === 'here' && fresh ? 0 : Math.max(0, now - entry.at);
}

/** May the table be taken over from this host now? */
export function hostAwayLongEnough(doc: PresenceDoc | null, hostCharacter: string, now: number): boolean {
    return awayFor(doc, hostCharacter, now) >= HOST_TAKEOVER_AFTER_MS;
}
