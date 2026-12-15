'use client';

import {ReactNode, useEffect, useRef, useState} from 'react';
import HostFigure from '@/app/components/HostFigure';

/**
 * The Host SAYS something on the game's screen: he steps in at a bottom corner over the
 * interface, the one AWAY from the element he talks about (an element in the left half of
 * the screen puts him on the right), so he and his card never cover it; on a phone, where
 * the element is the message box under him, he stands on top of it. The element is lit and
 * the rest of the screen dims, and his line is in a speech card, read in his voice (a file
 * recorded once, `public/host-voice/`) unless the game's voices are muted or his own voice
 * is switched off.
 *
 * Used by the hints (HostHint) and by the free-limit notice (HostSpendNotice); the caller
 * gives the words and the buttons. Nothing here takes clicks except the card: the player
 * can use the lit element at once.
 */

const VOICE_OFF_KEY = 'hostVoiceOff';

function readVoiceOff(): boolean {
    try { return localStorage.getItem(VOICE_OFF_KEY) === '1'; } catch { return false; }
}

export interface HostSpeechProps {
    /** The element he talks about: the one carrying `data-hint="<target>"`. None: a full dim. */
    target?: string;
    /** Room around the lit element. */
    pad?: number;
    /** The card's small heading ("Host", "Host · 2 of 6"). */
    label: string;
    line: string;
    /** Under the line, smaller; given whether the element is lit (on screen). */
    note?: (lit: boolean) => ReactNode;
    /** His recorded line; `audioFallback` is tried when that file is missing (a language's file: the English one). */
    audioSrc?: string | null;
    audioFallback?: string;
    /** The game's own mute button: nothing is played while it is on. */
    muted: boolean;
    /** A character's line is being read aloud: he waits for it to end before he speaks. */
    hold: boolean;
    /** Buttons in the card's header, after the voice switch. */
    headerExtra?: ReactNode;
    /** The card's buttons. */
    footer: ReactNode;
    /** Marks the card for tests and styles: `data-helper-hint` / `data-host-notice`. */
    cardAttrs?: Record<string, string>;
    /** Over the scene view (cinematic mode, z-50) as well: a message that must not wait for it to close. */
    overScene?: boolean;
}

export default function HostSpeech({target, pad = 6, label, line, note, audioSrc, audioFallback, muted, hold, headerExtra, footer, cardAttrs, overScene}: HostSpeechProps) {
    const [rect, setRect] = useState<DOMRect | null>(null);
    const [viewport, setViewport] = useState({width: 1280, height: 800});
    const [voiceOff, setVoiceOff] = useState(true);
    const [ready, setReady] = useState(false);
    const [speaking, setSpeaking] = useState(false);

    // The lit element moves (the input grows, the window resizes): measure it as the callouts do.
    useEffect(() => {
        const update = () => {
            const el = target ? document.querySelector<HTMLElement>(`[data-hint="${target}"]`) : null;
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
    }, [target]);

    useEffect(() => { setVoiceOff(readVoiceOff()); setReady(true); }, []);

    // His line, once, when he appears. A browser that refuses to play without a click just
    // shows the text; the card's speaker button plays it then.
    // `hold` only delays the start (asked again every 300 ms): once he is speaking, a new
    // line at the table does not cut him off.
    const holdRef = useRef(hold);
    useEffect(() => { holdRef.current = hold; }, [hold]);
    useEffect(() => {
        if (!ready || !audioSrc || muted || voiceOff) return;
        const audio = new Audio(audioSrc);
        audio.onplaying = () => setSpeaking(true);
        audio.onended = () => setSpeaking(false);
        audio.onpause = () => setSpeaking(false);
        audio.onerror = () => { if (audioFallback && !audio.src.endsWith(audioFallback)) audio.src = audioFallback; };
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
                    className={`host-hint-light fixed ${overScene ? 'z-[60]' : 'z-[38]'} pointer-events-none rounded-[var(--radius-lg)]`}
                    style={{left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2}}
                />
            ) : (
                <div aria-hidden="true" className={`host-hint-dim fixed inset-0 ${overScene ? 'z-[60]' : 'z-[38]'} pointer-events-none`} />
            )}
            <div
                className={`fixed ${overScene ? 'z-[61]' : 'z-[39]'} pointer-events-none flex items-end ${onRight ? 'host-hint-enter-right right-0 flex-row-reverse' : 'host-hint-enter left-0'}`}
                style={{bottom: lift}}
            >
                {/* The side view faces left: turned round when he stands on the left. */}
                <div className={onRight ? 'mr-2 sm:mr-6' : '[transform:scaleX(-1)] ml-2 sm:ml-6'}>
                    <HostFigure pose="side" className={`host-hint-figure relative h-[230px] sm:h-[min(52vh,440px)] ${speaking ? 'host-speaking' : ''}`} />
                </div>
                <div
                    role="note"
                    {...cardAttrs}
                    className={`host-hint-bubble pointer-events-auto relative mb-[150px] sm:mb-[min(34vh,290px)] w-[min(300px,calc(100vw-150px))] sm:w-[340px] rounded-[var(--radius-xl)] px-4 py-3.5 shadow-2xl ${onRight ? '-mr-3 sm:mr-1 rounded-br-[4px]' : '-ml-3 sm:ml-1 rounded-bl-[4px]'}`}
                >
                    <div className="flex items-center justify-between mb-1.5">
                        <span className="font-mono text-[10px] tracking-[0.16em] uppercase opacity-60">{label}</span>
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
                        {headerExtra}
                        </span>
                    </div>
                    <p className="m-0 text-[15px] leading-[1.5] font-medium [text-wrap:pretty]">{line}</p>
                    {note?.(!!rect)}
                    {footer}
                </div>
            </div>
        </>
    );
}
