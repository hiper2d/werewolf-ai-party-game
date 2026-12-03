'use client';

import {useState} from 'react';
import Link from 'next/link';

/**
 * The video a newcomer is offered next to the story cards (the landing page and the start
 * screen). ONE place to change when a better explainer is recorded: the id and the two
 * lines of copy.
 */
export const INTRO_VIDEO = {
    youtubeId: '6x5awI8HRK0',
    title: 'New here? See how the game works',
    detail: 'The rules in 2 minutes',
};

/**
 * Two cards side by side under the story cards: the video (opens the player in place) and
 * a link to the rules page. With the player open, the rules link sits under it. Nothing is requested from YouTube until
 * the visitor presses it (the poster is our own picture): a visitor who only reads the
 * page stays unseen by third parties, as /privacy says.
 */
export default function IntroVideo({className = ''}: {className?: string}) {
    const [open, setOpen] = useState(false);

    const rulesLink = (
        <Link
            href="/rules"
            className="group flex items-center gap-4 p-2 pr-5 h-full text-left bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] hover:border-[var(--line-3)] transition-all duration-[120ms]"
        >
            <span className="w-[128px] aspect-video flex-shrink-0 grid place-items-center rounded-[var(--radius-md)] bg-[var(--bg-2)] text-[var(--fg-1)] group-hover:text-[var(--fg-0)] transition-colors duration-[120ms]">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-7 h-7" aria-hidden="true">
                    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
                </svg>
            </span>
            <span className="flex flex-col gap-0.5">
                <span className="text-[14px] font-semibold text-[var(--fg-0)]">Read the rules</span>
                <span className="text-[12.5px] text-[var(--fg-2)]">Roles, days and nights, how a game is won</span>
            </span>
        </Link>
    );

    if (open) {
        return (
            <div className={`w-full max-w-[720px] ${className}`}>
                <div className="relative w-full aspect-video rounded-[var(--radius-lg)] overflow-hidden border border-[var(--line-2)] bg-black">
                    <iframe
                        className="absolute inset-0 w-full h-full"
                        src={`https://www.youtube-nocookie.com/embed/${INTRO_VIDEO.youtubeId}?autoplay=1`}
                        title={INTRO_VIDEO.detail}
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                        allowFullScreen
                    />
                </div>
                <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="mt-2 text-[12px] text-[var(--fg-2)] underline underline-offset-2 hover:text-[var(--fg-0)] transition-colors duration-[120ms]"
                >
                    Close video
                </button>
                <div className="mt-3">{rulesLink}</div>
            </div>
        );
    }

    return (
        <div className={`grid gap-4 grid-cols-1 sm:grid-cols-2 w-full ${className}`}>
        <button
            type="button"
            onClick={() => setOpen(true)}
            className="group flex items-center gap-4 p-2 pr-5 text-left bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] hover:border-[var(--line-3)] transition-all duration-[120ms]"
        >
            <span className="relative w-[128px] aspect-video flex-shrink-0 overflow-hidden rounded-[var(--radius-md)] bg-[var(--bg-2)]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/og-image.jpg" alt="" className="w-full h-full object-cover brightness-[0.8] group-hover:brightness-95 transition-all duration-[120ms]" loading="lazy" />
                <span className="absolute inset-0 grid place-items-center">
                    <span className="w-8 h-8 rounded-full grid place-items-center bg-[var(--accent)] text-[var(--accent-fg)]">
                        <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4 ml-0.5" aria-hidden="true">
                            <path d="M8 5.14v13.72a1 1 0 0 0 1.54.84l10.3-6.86a1 1 0 0 0 0-1.68L9.54 4.3A1 1 0 0 0 8 5.14Z" />
                        </svg>
                    </span>
                </span>
            </span>
            <span className="flex flex-col gap-0.5">
                <span className="text-[14px] font-semibold text-[var(--fg-0)]">{INTRO_VIDEO.title}</span>
                <span className="text-[12.5px] text-[var(--fg-2)]">{INTRO_VIDEO.detail}</span>
            </span>
        </button>
        {rulesLink}
        </div>
    );
}
