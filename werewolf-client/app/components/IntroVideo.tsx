'use client';

import {useState} from 'react';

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
 * A compact row that opens the player in place. Nothing is requested from YouTube until
 * the visitor presses it (the poster is our own picture): a visitor who only reads the
 * page stays unseen by third parties, as /privacy says.
 */
export default function IntroVideo({className = ''}: {className?: string}) {
    const [open, setOpen] = useState(false);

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
            </div>
        );
    }

    return (
        <button
            type="button"
            onClick={() => setOpen(true)}
            className={`group flex items-center gap-4 p-2 pr-5 text-left bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] hover:border-[var(--line-3)] transition-all duration-[120ms] ${className}`}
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
    );
}
