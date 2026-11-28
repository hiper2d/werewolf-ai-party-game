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
