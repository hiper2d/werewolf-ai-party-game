'use client';

import {useEffect, useRef} from 'react';
import {getFirebaseClient} from '@/firebase/client';
import {previewViewKey, SharedPreviewView} from '@/app/utils/preview-share';

/**
 * Listens to this account's live view of a shared preview (app/api/preview-share.ts): the
 * same collection and rule as a game's views, so no server call is made. `onView` runs for
 * every state, the first included. `onGone` runs when the view is deleted while the page is
 * open: the host removed the player or the draft. `draftId` null listens to nothing.
 */
export function usePreviewView(draftId: string | null, onView: (view: SharedPreviewView) => void, onGone?: () => void): void {
    const handler = useRef(onView);
    const goneHandler = useRef(onGone);
    useEffect(() => { handler.current = onView; goneHandler.current = onGone; });

    useEffect(() => {
        if (!draftId) return;
        let cancelled = false;
        let unsubscribe: (() => void) | null = null;
        (async () => {
            const client = await getFirebaseClient();
            if (!client || cancelled) return;
            const {doc, onSnapshot} = await import('firebase/firestore');
            if (cancelled) return;
            let hadView = false;
            unsubscribe = onSnapshot(
                doc(client.db, 'gameViews', `${previewViewKey(draftId)}__${client.uid}`),
                snapshot => {
                    if (!snapshot.exists()) {
                        if (hadView) goneHandler.current?.();
                        hadView = false;
                        return;
                    }
                    hadView = true;
                    try {
                        handler.current(JSON.parse(snapshot.data()?.preview));
                    } catch (error) {
                        console.warn('Unreadable live view of the preview', error);
                    }
                },
                error => console.warn('Preview live view listener stopped', error?.code ?? error),
            );
        })();
        return () => {
            cancelled = true;
            unsubscribe?.();
        };
    }, [draftId]);
}
