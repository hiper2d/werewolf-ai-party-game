'use client';

import HostSpeech from './HostSpeech';
import {HelperHint} from '@/app/games/[id]/helper-hints';
import {hintAudio, hintLine, hintUi, hintWhen} from '@/app/games/[id]/helper-hints-locales';

/**
 * A hint SAID BY THE HOST (a hint with `host` in the catalog). The figure, the light, the
 * voice and the card are HostSpeech; this gives it the hint's words and buttons.
 */

interface HostHintProps {
    hint: HelperHint;
    /** The game's own mute button: nothing is played while it is on. */
    muted: boolean;
    /** A character's line is being read aloud: he waits for it to end before he speaks. */
    hold: boolean;
    /** The game's language: his words are shown and said in it. */
    language?: string;
    onGotIt: () => void;
    onHide: () => void;
    /**
     * The "?" button's walkthrough: one hint at a time with Back / Next in place of
     * "Got it" / "Hide hints". A hint whose element is not on screen says when it comes up.
     */
    tour?: {index: number; total: number; onBack: () => void; onNext: () => void; onClose: () => void};
}

export default function HostHint({hint, muted, hold, language, onGotIt, onHide, tour}: HostHintProps) {
    const ui = hintUi(language);
    const label = `${ui.host}${tour ? ` · ${ui.of.replace('{n}', String(tour.index + 1)).replace('{total}', String(tour.total))}` : ''}`;
    return (
        <HostSpeech
            target={hint.target}
            // The light hugs the input's two icons; other elements get a little air.
            pad={hint.target === 'compose-tools' ? 3 : 6}
            label={label}
            line={hintLine(hint, language)}
            // Nothing to point at right now: the walkthrough says when the player will meet it.
            note={lit => tour && !lit ? <p className="m-0 mt-1.5 text-[12px] leading-[1.4] opacity-65">{hintWhen(hint, language)}.</p> : undefined}
            audioSrc={hintAudio(hint, language)}
            audioFallback={hint.host?.audio}
            muted={muted}
            hold={hold}
            cardAttrs={{'data-helper-hint': hint.id}}
            headerExtra={tour && (
                <button type="button" onClick={tour.onClose} aria-label={ui.closeLabel} className="w-6 h-6 grid place-items-center rounded-full opacity-70 hover:opacity-100 hover:bg-white/10 transition">
                    <svg width="10" height="10" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M2 2l10 10M12 2L2 12" /></svg>
                </button>
            )}
            footer={tour ? (
                <div className="mt-3 flex items-center justify-between text-[12px]">
                    <button type="button" onClick={tour.onBack} disabled={tour.index === 0} className="opacity-60 hover:opacity-100 transition-opacity disabled:opacity-25 disabled:cursor-default">{ui.back}</button>
                    <button type="button" onClick={tour.onNext} className="host-hint-ok font-semibold px-3 py-1.5 rounded-[var(--radius-md)] transition-colors">{tour.index === tour.total - 1 ? ui.done : ui.next}</button>
                </div>
            ) : (
                <div className="mt-3 flex items-center justify-between text-[12px]">
                    <button type="button" onClick={onHide} className="opacity-60 hover:opacity-100 transition-opacity">{ui.hideHints}</button>
                    <button type="button" onClick={onGotIt} className="host-hint-ok font-semibold px-3 py-1.5 rounded-[var(--radius-md)] transition-colors">{ui.gotIt}</button>
                </div>
            )}
        />
    );
}
