'use client';

import {createContext, useContext, useState} from 'react';
import {LOBBY_STORIES_COOKIE} from '@/app/utils/starter-games';

/**
 * Shows or hides the ready-made stories in the lobby, at once and with no request: the
 * server renders both layouts and these gates pick one. The choice is kept in a cookie
 * (not localStorage) so the next visit is rendered the right way round from the start.
 */
const StoriesContext = createContext<{hidden: boolean; setHidden: (hidden: boolean) => void}>({hidden: false, setHidden: () => {}});

export function StoriesProvider({initialHidden, children}: {initialHidden: boolean; children: React.ReactNode}) {
    const [hidden, setState] = useState(initialHidden);
    const setHidden = (next: boolean) => {
        setState(next);
        document.cookie = next
            ? `${LOBBY_STORIES_COOKIE}=hidden; path=/; max-age=${60 * 60 * 24 * 730}; samesite=lax`
            : `${LOBBY_STORIES_COOKIE}=; path=/; max-age=0; samesite=lax`;
    };
    return <StoriesContext.Provider value={{hidden, setHidden}}>{children}</StoriesContext.Provider>;
}

/** Renders its children only while the stories are shown (`when="shown"`) or hidden. */
export function StoriesGate({when, children}: {when: 'shown' | 'hidden'; children: React.ReactNode}) {
    const {hidden} = useContext(StoriesContext);
    return hidden === (when === 'hidden') ? <>{children}</> : null;
}

export default function StoriesToggle({className}: {className?: string}) {
    const {hidden, setHidden} = useContext(StoriesContext);
    return (
        <button type="button" onClick={() => setHidden(!hidden)} className={className}>
            {hidden ? 'Stories' : 'Hide'}
        </button>
    );
}
