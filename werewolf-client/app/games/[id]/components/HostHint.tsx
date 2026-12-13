'use client';

import {useEffect, useRef, useState} from 'react';
import HostFigure from '@/app/components/HostFigure';
import {HelperHint} from '@/app/games/[id]/helper-hints';
import {hintAudio, hintLine, hintUi, hintWhen} from '@/app/games/[id]/helper-hints-locales';

/**
 * A hint SAID BY THE HOST (a hint with `host` in the catalog): he steps in at a bottom
 * corner over the interface, the one AWAY from the element he talks about (an element in
 * the left half of the screen puts him on the right), so he and his bubble never cover it;
 * on a phone, where the element is the message box under him, he stands on top of it. The
 * element is lit and the rest of the screen dims, and his line is in a speech bubble, read in his voice (a file recorded once,
 * `public/host-voice/`) unless the game's voices are muted or his own voice is switched off.
 *
 * Nothing here takes clicks except the bubble: the player can use the lit element at once.
 */

const VOICE_OFF_KEY = 'hostVoiceOff';

function readVoiceOff(): boolean {
    try { return localStorage.getItem(VOICE_OFF_KEY) === '1'; } catch { return false; }
}

interface HostHintProps {
    hint: HelperHint;
    /** The game's own mute button: nothing is played while it is on. */
    muted: boolean;
    /** A character's line is being read aloud: he waits for it to end before he speaks. */
    hold: boolean;
    /** The game's language: his words are shown in it (his voice stays English). */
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
    const [rect, setRect] = useState<DOMRect | null>(null);
    const [viewport, setViewport] = useState({width: 1280, height: 800});
    const [voiceOff, setVoiceOff] = useState(true);
    const [ready, setReady] = useState(false);
    const [speaking, setSpeaking] = useState(false);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    // The lit element moves (the input grows, the window resizes): measure it as the callouts do.
    useEffect(() => {
        const update = () => {
            const el = document.querySelector<HTMLElement>(`[data-hint="${hint.target}"]`);
            const measured = el?.getBoundingClientRect() ?? null;
            // Not on screen (a side panel that is a drawer on a phone): he speaks with nothing lit.
            let shownOnScreen = !!measured && measured.width > 0 && measured.height > 0;
            // Laid out but transparent: the input's toolbar inside the collapsed input.
            for (let node: HTMLElement | null = el; shownOnScreen && node; node = node.parentElement) {
                if (getComputedStyle(node).opacity === '0') shownOnScreen = false;
            }
            const next = shownOnScreen ? measured : null;
            setViewport(previous => (previous.width === window.innerWidth && previous.height === window.innerHeight
                ? previous : {width: window.innerWidth, height: window.innerHeight}));
            setRect(previous => (!previous && !next ? previous : previous && next && previous.left === next.left && previous.top === next.top
                && previous.width === next.width && previous.height === next.height ? previous : next));
        };
        update();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        const timer = window.setInterval(update, 400);
        return () => {
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
            window.clearInterval(timer);
        };
    }, [hint.target]);

    useEffect(() => { setVoiceOff(readVoiceOff()); setReady(true); }, []);

    // His line, once, when he appears. A browser that refuses to play without a click just
    // shows the text; the bubble's speaker button plays it then.
    const audioSrc = hintAudio(hint, language) ?? undefined;
    // `hold` only delays the start (asked again every 300 ms): once he is speaking, a new
    // line at the table does not cut him off.
    const holdRef = useRef(hold);
    useEffect(() => { holdRef.current = hold; }, [hold]);
    useEffect(() => {
        if (!ready || !audioSrc || muted || voiceOff) return;
        const audio = new Audio(audioSrc);
        audioRef.current = audio;
        audio.onplaying = () => setSpeaking(true);
        audio.onended = () => setSpeaking(false);
        audio.onpause = () => setSpeaking(false);
        // A language's file that is missing: his English line.
        const english = hint.host?.audio;
        audio.onerror = () => { if (english && !audio.src.endsWith(english)) audio.src = english; };
        let timer = 0;
        const start = () => {
            if (holdRef.current) { timer = window.setTimeout(start, 300); return; }
            audio.play().catch(() => setSpeaking(false));
        };
        // He waits a moment after stepping in.
        timer = window.setTimeout(start, 500);
        return () => {
            window.clearTimeout(timer);
            audio.pause();
            audioRef.current = null;
            setSpeaking(false);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, audioSrc, muted, voiceOff]);

    const toggleVoice = () => {
        const next = !voiceOff;
        setVoiceOff(next);
        try { localStorage.setItem(VOICE_OFF_KEY, next ? '1' : '0'); } catch { /* the switch then lasts for this page */ }
    };

    if (!ready) return null;
    // The light hugs the input's two icons; other elements get a little air.
    const pad = hint.target === 'compose-tools' ? 3 : 6;
    // The corner away from the lit element.
    const onRight = !!rect && rect.left + rect.width / 2 < viewport.width / 2 - 1;
    // A phone: the message box is under his feet, so he stands on it.
    const narrow = viewport.width < 640;
    const lift = narrow && rect && rect.top > viewport.height * 0.55 ? Math.round(viewport.height - rect.top + pad + 2) : 0;
    return (
        <>
            {/* The light on the element he talks about; its shadow is the dimmed screen. */}
            {rect ? (
                <div
                    aria-hidden="true"
                    className="host-hint-light fixed z-[38] pointer-events-none rounded-[var(--radius-lg)]"
                    style={{left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2}}
                />
            ) : (
                <div aria-hidden="true" className="host-hint-dim fixed inset-0 z-[38] pointer-events-none" />
            )}
            <div
                className={`fixed z-[39] pointer-events-none flex items-end ${onRight ? 'host-hint-enter-right right-0 flex-row-reverse' : 'host-hint-enter left-0'}`}
                style={{bottom: lift}}
            >
                {/* The side view faces left: turned round when he stands on the left. */}
                <div className={onRight ? 'mr-2 sm:mr-6' : '[transform:scaleX(-1)] ml-2 sm:ml-6'}>
                    <HostFigure pose="side" className={`host-hint-figure relative h-[230px] sm:h-[min(52vh,440px)] ${speaking ? 'host-speaking' : ''}`} />
                </div>
                <div
                    role="note"
                    data-helper-hint={hint.id}
                    className={`host-hint-bubble pointer-events-auto relative mb-[150px] sm:mb-[min(34vh,290px)] w-[min(300px,calc(100vw-150px))] sm:w-[340px] rounded-[var(--radius-xl)] px-4 py-3.5 shadow-2xl ${onRight ? '-mr-3 sm:mr-1 rounded-br-[4px]' : '-ml-3 sm:ml-1 rounded-bl-[4px]'}`}
                >
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="font-mono text-[10px] tracking-[0.16em] uppercase opacity-60">
                            {ui.host}{tour ? ` · ${ui.of.replace('{n}', String(tour.index + 1)).replace('{total}', String(tour.total))}` : ''}
                        </span>
                        <span className="flex items-center gap-1">
                        {audioSrc && (
                            <button
                                type="button"
                                onClick={toggleVoice}
                                disabled={muted}
                                aria-pressed={!voiceOff}
                                title={muted ? 'The game’s voices are muted' : voiceOff ? 'Turn the Host’s voice on' : 'Turn the Host’s voice off'}
                                className="w-6 h-6 grid place-items-center rounded-full opacity-70 hover:opacity-100 hover:bg-white/10 transition disabled:opacity-30"
                            >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M11 5 6 9H2v6h4l5 4V5z" />
                                    {voiceOff || muted
                                        ? <path d="m22 9-6 6M16 9l6 6" />
                                        : <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />}
                                </svg>
                            </button>
                        )}
                        {tour && (
                            <button type="button" onClick={tour.onClose} aria-label={ui.closeLabel} className="w-6 h-6 grid place-items-center rounded-full opacity-70 hover:opacity-100 hover:bg-white/10 transition">
                                <svg width="10" height="10" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M2 2l10 10M12 2L2 12" /></svg>
                            </button>
                        )}
                        </span>
                    </div>
                    <p className="m-0 text-[15px] leading-[1.5] font-medium [text-wrap:pretty]">{hintLine(hint, language)}</p>
                    {/* Nothing to point at right now: say when the player will meet it. */}
                    {tour && !rect && <p className="m-0 mt-1.5 text-[12px] leading-[1.4] opacity-65">{hintWhen(hint, language)}.</p>}
                    {tour ? (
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
                </div>
            </div>
        </>
    );
}
