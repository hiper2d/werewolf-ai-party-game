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

/**
 * The section's heading line, which is also its switch: the title on the left, a chevron on
 * the right, the whole line clickable. Collapsed, it is a bar above the game list.
 */
export default function StoriesToggle({title}: {title: string}) {
    const {hidden, setHidden} = useContext(StoriesContext);
    return (
        <button
            type="button"
            onClick={() => setHidden(!hidden)}
            aria-expanded={!hidden}
            className={`group relative z-10 w-full flex items-center justify-between gap-4 text-left ${hidden
                ? 'mb-3 px-4 py-2.5 rounded-[var(--radius-lg)] bg-[var(--bg-1)] border border-[var(--line-1)] hover:border-[var(--line-3)] transition-colors duration-[120ms]'
                : 'mb-1'}`}
        >
            <span className={`font-semibold text-[var(--fg-0)] ${hidden ? 'text-[14px]' : 'text-[18px]'}`}>{title}</span>
            <svg
                viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"
                className={`shrink-0 text-[var(--fg-2)] group-hover:text-[var(--fg-0)] transition-transform duration-[160ms] ${hidden ? '' : 'rotate-180'}`}
            >
                <path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="sr-only">{hidden ? 'Show the stories' : 'Hide the stories'}</span>
        </button>
    );
}
