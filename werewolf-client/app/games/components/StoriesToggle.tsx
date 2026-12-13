'use client';

import {useState} from 'react';
import {useRouter} from 'next/navigation';
import {LOBBY_STORIES_COOKIE} from '@/app/utils/starter-games';

/**
 * Shows or hides the ready-made stories in the lobby. The choice is a cookie, not
 * localStorage, so the server renders the lobby the right way round on the first paint
 * and does not read the stories at all while they are hidden.
 */
export default function StoriesToggle({hidden, className}: {hidden: boolean; className?: string}) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const flip = () => {
        setBusy(true);
        document.cookie = hidden
            ? `${LOBBY_STORIES_COOKIE}=; path=/; max-age=0; samesite=lax`
            : `${LOBBY_STORIES_COOKIE}=hidden; path=/; max-age=${60 * 60 * 24 * 730}; samesite=lax`;
        router.refresh();
    };
    return (
        <button type="button" onClick={flip} disabled={busy} className={className}>
            {hidden ? 'Stories' : 'Hide'}
        </button>
    );
}
