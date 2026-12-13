'use client';

import {createContext, useContext, useRef, useState} from 'react';
import {LOBBY_STORIES_COOKIE} from '@/app/utils/starter-games';

/**
 * Shows or hides the ready-made stories in the lobby with no request and no remount. The
 * choice is kept in a cookie (not localStorage) so the next visit is rendered the right
 * way round from the start.
 */
const StoriesContext = createContext<{hidden: boolean; shut: boolean; setHidden: (hidden: boolean) => void}>({hidden: false, shut: false, setHidden: () => {}});

const COLLAPSE_MS = 280;

export function StoriesProvider({initialHidden, children}: {initialHidden: boolean; children: React.ReactNode}) {
    const [hidden, setState] = useState(initialHidden);
    // `shut`: hidden AND the slide is over (see StoriesBody).
    const [shut, setShut] = useState(initialHidden);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const setHidden = (next: boolean) => {
        setState(next);
        if (timer.current) clearTimeout(timer.current);
        if (next) timer.current = setTimeout(() => setShut(true), COLLAPSE_MS);
        else setShut(false);
        document.cookie = next
            ? `${LOBBY_STORIES_COOKIE}=hidden; path=/; max-age=${60 * 60 * 24 * 730}; samesite=lax`
            : `${LOBBY_STORIES_COOKIE}=; path=/; max-age=0; samesite=lax`;
    };
    return <StoriesContext.Provider value={{hidden, shut, setHidden}}>{children}</StoriesContext.Provider>;
}

/** Renders its children only while the stories are shown (`when="shown"`) or hidden. */
export function StoriesGate({when, children}: {when: 'shown' | 'hidden'; children: React.ReactNode}) {
    const {hidden} = useContext(StoriesContext);
    return hidden === (when === 'hidden') ? <>{children}</> : null;
}

/**
 * The section's heading line, which is also its switch: the title on the left, a chevron on
 * the right, the whole line clickable.
 */
export default function StoriesToggle({title}: {title: string}) {
    const {hidden, setHidden} = useContext(StoriesContext);
    return (
        <button
            type="button"
            onClick={() => setHidden(!hidden)}
            aria-expanded={!hidden}
            className="group relative z-10 w-full flex items-center justify-between gap-4 text-left"
        >
            <span className="text-[18px] font-semibold text-[var(--fg-0)]">{title}</span>
            <svg
                viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"
                className={`shrink-0 text-[var(--fg-2)] group-hover:text-[var(--fg-0)] transition-transform duration-[240ms] ${hidden ? '' : 'rotate-180'}`}
            >
                <path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="sr-only">{hidden ? 'Show the stories' : 'Hide the stories'}</span>
        </button>
    );
}

/**
 * The section's body, which slides shut and open (its height animates, nothing is
 * unmounted, so the cards keep their state and nothing is asked of the server).
 *
 * The Host stands on the cards and rises ABOVE this box, so the box cannot simply hide its
 * overflow: while open or moving it is cut by a clip-path that leaves room above, the
 * content fades with the slide, and only once shut is the overflow hidden for real.
 */
export function StoriesBody({children}: {children: React.ReactNode}) {
    const {hidden, shut} = useContext(StoriesContext);
    return (
        <div
            className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows] ease-out motion-reduce:transition-none"
            style={{gridTemplateRows: hidden ? '0fr' : '1fr', transitionDuration: `${COLLAPSE_MS}ms`, clipPath: 'inset(-360px -24px 0 -24px)'}}
        >
            <div
                inert={hidden}
                className={`min-h-0 min-w-0 transition-opacity motion-reduce:transition-none ${hidden ? 'opacity-0' : 'opacity-100'} ${shut ? 'overflow-hidden' : ''}`}
                style={{transitionDuration: `${COLLAPSE_MS}ms`}}
            >
                {children}
            </div>
        </div>
    );
}
