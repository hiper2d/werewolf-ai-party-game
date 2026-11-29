'use client';

import {useEffect, useState} from 'react';
import {getFirebaseClient} from '@/firebase/client';
import {awayCharacters, hostAwayLongEnough, PRESENCE_BEAT_MS, PresenceDoc, PresenceEntry} from './presence';

/** The same name as on the server (app/api/game-live.ts), which the browser cannot import. */
const GAME_PRESENCE_COLLECTION = 'gamePresence';

/**
 * Presence in a shared game: this page says "here" or "away" straight to Firestore (no
 * server call: docs/plan-multiplayer.md, decision 1) and listens to everybody else's.
 * Written when the tab is shown or hidden, when the page is left, and once a minute while
 * it is shown. Returns the characters whose players are away, and whether the host has
 * been away long enough for a takeover (presence.ts). Off (`enabled`
 * false) in a solo game: nothing is written or read.
 *
 * Best effort throughout: with no Firebase sign-in, or a write the rules refuse, nobody
 * is marked and the game plays as before.
 */
export function usePresence(gameId: string, enabled: boolean, hostCharacter?: string): {away: string[]; hostGone: boolean} {
    const [away, setAway] = useState<string[]>([]);
    // The host has been away long enough for another player to take the table over.
    const [hostGone, setHostGone] = useState(false);

    useEffect(() => {
        if (!enabled) return;
        let cancelled = false;
        let stop: (() => void) | null = null;
        (async () => {
            const client = await getFirebaseClient();
            if (!client || cancelled) return;
            const {doc, onSnapshot, updateDoc, serverTimestamp, Timestamp} = await import('firebase/firestore');
            if (cancelled) return;
            const ref = doc(client.db, GAME_PRESENCE_COLLECTION, gameId);

            let latest: PresenceDoc | null = null;
            const recompute = () => {
                if (cancelled) return;
                setAway(awayCharacters(latest, client.uid, Date.now()));
                setHostGone(!!hostCharacter && hostAwayLongEnough(latest, hostCharacter, Date.now()));
            };
            const say = (state: PresenceEntry['state']) =>
                updateDoc(ref, {[`s.${client.uid}`]: {at: serverTimestamp(), state}})
                    .catch(error => console.warn('Presence not written', error?.code ?? error));
            const sayCurrent = () => say(document.visibilityState === 'visible' ? 'here' : 'away');
            // Leaving the page (tab closed, another address): the SDK's write would die with
            // the page, so "away" goes as one plain request the browser finishes on its own
            // (`keepalive`), with a token fetched while the page was alive. Without it the
            // others would only notice when the entry goes stale.
            let idToken: string | null = null;
            const refreshToken = () => client.auth.currentUser?.getIdToken()
                .then(token => { idToken = token; }).catch(() => {});
            refreshToken();
            const sayAway = () => {
                if (!idToken) return;
                const database = `projects/${client.app.options.projectId}/databases/(default)`;
                fetch(`https://firestore.googleapis.com/v1/${database}/documents:commit`, {
                    method: 'POST',
                    keepalive: true,
                    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`},
                    body: JSON.stringify({writes: [{
                        update: {
                            name: `${database}/documents/${GAME_PRESENCE_COLLECTION}/${gameId}`,
                            fields: {s: {mapValue: {fields: {[client.uid]: {mapValue: {fields: {state: {stringValue: 'away'}}}}}}}},
                        },
                        updateMask: {fieldPaths: [`s.${client.uid}`]},
                        currentDocument: {exists: true},
                        updateTransforms: [{fieldPath: `s.${client.uid}.at`, setToServerValue: 'REQUEST_TIME'}],
                    }]}),
                }).catch(() => {});
            };

            const unsubscribe = onSnapshot(ref, snapshot => {
                const data = snapshot.data();
                if (!data?.members) { latest = null; recompute(); return; }
                const s: PresenceDoc['s'] = {};
                for (const [uid, entry] of Object.entries<any>(data.s ?? {})) {
                    s[uid] = {
                        // A pending server timestamp reads as null until the write is acknowledged.
                        at: entry?.at instanceof Timestamp ? entry.at.toMillis() : null,
                        state: entry?.state === 'here' ? 'here' : 'away',
                    };
                }
                latest = {members: data.members, s};
                recompute();
            }, error => console.warn('Presence listener stopped', error?.code ?? error));

            sayCurrent();
            document.addEventListener('visibilitychange', sayCurrent);
            window.addEventListener('pagehide', sayAway);
            // The beat: "still here" while the tab is shown. A hidden tab has said "away"
            // once and stays silent. The same timer re-reads the others' entries, so one
            // that has gone stale is noticed without a new snapshot.
            const beat = setInterval(() => {
                if (document.visibilityState === 'visible') say('here');
                refreshToken(); // a token lasts an hour; the SDK hands back the cached one until it is near its end
            }, PRESENCE_BEAT_MS);
            const staleCheck = setInterval(recompute, 15_000);

            stop = () => {
                unsubscribe();
                document.removeEventListener('visibilitychange', sayCurrent);
                window.removeEventListener('pagehide', sayAway);
                clearInterval(beat);
                clearInterval(staleCheck);
                say('away');
            };
        })();
        return () => {
            cancelled = true;
            stop?.();
            setAway([]);
            setHostGone(false);
        };
    }, [gameId, enabled, hostCharacter]);

    return {away, hostGone};
}
