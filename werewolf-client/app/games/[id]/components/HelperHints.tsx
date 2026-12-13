'use client';

import {useEffect, useLayoutEffect, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import HostHint from './HostHint';
import {hintLine, hintUi, hintWhen} from '@/app/games/[id]/helper-hints-locales';
import {HELPER_HINTS, HINTS_OFF_HINT, HelperHint, HelperHintState, HelperHintTarget, helperHintsFor, replayHelperHints, visibleHelperHints} from '@/app/games/[id]/helper-hints';
import {
    addReachedHints, onRetiredHintsChange, readHintsOff, readReachedHints, readRetiredHints, retireHelperHint, retireHelperHints, writeHintsOffTold,
} from '@/app/games/[id]/helper-hint-storage';

/**
 * The helper hints on screen (app/games/[id]/helper-hints.ts). A hint is a CALLOUT: a small
 * bubble with an arrow, placed next to the element that carries `data-hint="<target>"`.
 *
 * Two modes:
 *  - as the player plays (`auto`, games in helper mode): each hint pops up at its moment.
 *    "Got it" retires it for this game; "Hide hints" (or the "?" button) turns them all off
 *    in this browser (`off`, owned by the chat, which draws the button), and the first time
 *    "Hide hints" is pressed one last callout points at the "?" button.
 *  - the tour (`tourOpen`): one hint at a time. With `tourReplay` (the hints were just
 *    turned back on) it is the hints this game has reached so far, which are then retired;
 *    otherwise the whole catalog. A hint whose element is not on screen is a card in the
 *    middle of the screen with its `when` line.
 *
 * Choices are remembered in localStorage; with storage unavailable the hints just show.
 */

const CALLOUT_WIDTH = 260;
const TOUR_WIDTH = 300;
const GAP = 10;

/** `side`: the callout sits to the right of the element, arrow on its left edge (rows of a list). */
interface Placement { left: number; top: number; arrowLeft: number; above: boolean; side?: boolean }

/** Where a callout of `width` goes for this hint's element; null when the element is missing or hidden. */
function place(hint: HelperHint, width: number): Placement | null {
    const el = document.querySelector<HTMLElement>(`[data-hint="${hint.target}"]`);
    const rect = el?.getBoundingClientRect();
    if (!el || !rect || rect.width === 0 || rect.height === 0) return null;
    // Laid out but not shown: the input's toolbar keeps its size inside a collapsed,
    // fully transparent row.
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        if (getComputedStyle(node).opacity === '0') return null;
    }
    if (hint.target === 'player' && rect.right + GAP + width + 8 <= window.innerWidth) {
        return {left: rect.right + GAP, top: rect.top + rect.height / 2, arrowLeft: 0, above: false, side: true};
    }
    const centre = rect.left + rect.width / 2;
    const left = Math.min(Math.max(8, centre - width / 2), window.innerWidth - width - 8);
    // Above an element in the lower half of the screen, below one in the upper half.
    const above = rect.top > window.innerHeight / 2;
    return {
        left,
        top: above ? rect.top - GAP : rect.bottom + GAP,
        arrowLeft: Math.min(Math.max(14, centre - left), width - 14),
        above,
    };
}

/** A callout's box on the screen, for the overlap test. The height is an estimate (two to four lines). */
const CALLOUT_HEIGHT = 120;
function boxOf(p: Placement): {left: number; top: number; right: number; bottom: number} {
    const top = p.side ? p.top - CALLOUT_HEIGHT / 2 : p.above ? p.top - CALLOUT_HEIGHT : p.top;
    return {left: p.left, top, right: p.left + CALLOUT_WIDTH, bottom: top + CALLOUT_HEIGHT};
}

/**
 * Placements for the hints shown as the player plays. A callout that would cover an
 * earlier one is left out until that one is retired (the catalog is ordered, the earlier
 * hint wins), and so is one whose element is not on screen.
 */
function layOut(hints: HelperHint[]): Record<string, Placement> {
    const placed: Record<string, Placement> = {};
    for (const hint of hints) {
        const p = place(hint, CALLOUT_WIDTH);
        if (!p) continue;
        const box = boxOf(p);
        const covers = Object.values(placed).map(boxOf).some(other =>
            box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom);
        if (!covers) placed[hint.id] = p;
    }
    return placed;
}

function Bubble({placement, width, children}: {placement: Placement | null; width: number; children: React.ReactNode}) {
    // No element to point at: a card in the middle of the screen.
    const style: React.CSSProperties = placement
        ? {left: placement.left, top: placement.top, width, transform: placement.side ? 'translateY(-50%)' : placement.above ? 'translateY(-100%)' : undefined}
        : {left: '50%', top: '50%', width, transform: 'translate(-50%, -50%)'};
    return (
        <div role="note" className="fixed z-40 rounded-[var(--radius-lg)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-2xl px-3.5 py-3" style={style}>
            {placement && (
                <span
                    aria-hidden="true"
                    className="absolute w-3 h-3 rotate-45 bg-[var(--accent)]"
                    style={placement.side ? {left: -5, top: 'calc(50% - 6px)'} : {left: placement.arrowLeft - 6, ...(placement.above ? {bottom: -5} : {top: -5})}}
                />
            )}
            <div className="relative">{children}</div>
        </div>
    );
}

const quietButton = 'opacity-70 hover:opacity-100 transition-opacity disabled:opacity-30 disabled:cursor-default';
const solidButton = 'font-semibold px-2.5 py-1 rounded-[var(--radius-md)] bg-black/15 hover:bg-black/25 transition-colors';

interface HelperHintsProps {
    gameId: string;
    state: HelperHintState;
    /** Hints pop up as the player plays (a game in helper mode, on the current day, outside the scene view). */
    auto: boolean;
    /** The player has turned the hints off (per browser; the chat owns the switch). */
    off: boolean;
    /** "Hide hints" on a callout. */
    onHide: () => void;
    /** The "?" button's tour is running. */
    tourOpen: boolean;
    /** The tour replays the hints reached so far (the hints were just turned back on), not the whole catalog. */
    tourReplay: boolean;
    onTourClose: () => void;
    /** The game's voices are muted: the Host's hints are shown without his voice. */
    voiceMuted?: boolean;
    /** A character's line is being read aloud: the Host waits for it before he speaks. */
    voiceBusy?: boolean;
    /**
     * The walkthrough's current step points at this element (null: none, or the walkthrough
     * is closed). The chat opens the message input for the hint about its icons, which are
     * not on screen while the input is collapsed.
     */
    onTourTarget?: (target: HelperHintTarget | null) => void;
    /** The game's language: the hints' words are shown in it. */
    language?: string;
}

export default function HelperHints({gameId, state, auto, off, onHide, tourOpen, tourReplay, onTourClose, voiceMuted = false, voiceBusy = false, onTourTarget, language}: HelperHintsProps) {
    const ui = hintUi(language);
    const [retired, setRetired] = useState<string[]>([]);
    const [offTold, setOffTold] = useState(true);
    // Storage is read after mount: the server render and the first paint show no hint.
    const [ready, setReady] = useState(false);
    useEffect(() => {
        setRetired(readRetiredHints(gameId));
        setOffTold(readHintsOff().told);
        setReady(true);
        // A hint can be retired by the button it explains (helper-hint-storage.ts).
        return onRetiredHintsChange(gameId, () => setRetired(readRetiredHints(gameId)));
    }, [gameId]);

    // Every hint whose moment has come is remembered, shown or not: the replay's list.
    const dueKey = auto ? helperHintsFor(state).map(hint => hint.id).join(',') : '';
    useEffect(() => {
        if (ready && dueKey) addReachedHints(gameId, dueKey.split(','));
    }, [ready, dueKey, gameId]);

    // Turned off from the "?" button itself: the note that points at it is not needed.
    useEffect(() => { if (off) setOffTold(readHintsOff().told); }, [off]);

    const [step, setStep] = useState(0);
    // The tour's list is fixed when it opens.
    const [tourHints, setTourHints] = useState<readonly HelperHint[]>(HELPER_HINTS);
    useEffect(() => {
        if (!tourOpen) return;
        setStep(0);
        const list = tourReplay ? replayHelperHints(readReachedHints(gameId)) : HELPER_HINTS;
        setTourHints(list);
        // Nothing reached yet: the hints are simply on again.
        if (list.length === 0) onTourClose();
    }, [tourOpen, tourReplay, gameId, onTourClose]);
    // The replay has shown these: they do not pop up again.
    const closeTour = () => {
        if (tourReplay) retireHelperHints(gameId, tourHints.map(hint => hint.id));
        onTourClose();
    };
    useEffect(() => {
        if (!tourOpen) return;
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeTour(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tourOpen, tourReplay, tourHints]);

    // What is on screen: the tour's one step, or the hints of the moment, or (hints just
    // turned off for the first time) the note that points at the "?" button.
    const shown: HelperHint[] = useMemo(() => {
        if (tourOpen) return tourHints.length > 0 ? [tourHints[Math.min(step, tourHints.length - 1)]] : [];
        if (!auto) return [];
        if (off) return offTold ? [] : [HINTS_OFF_HINT];
        return visibleHelperHints(state, new Set(retired));
    }, [tourOpen, tourHints, step, auto, off, offTold, state, retired]);
    const shownKey = shown.map(hint => hint.id).join(',');
    const tourTarget = tourOpen && shown.length > 0 ? shown[0].target : null;
    useEffect(() => { onTourTarget?.(tourTarget); }, [tourTarget, onTourTarget]);

    // The targets move (the input grows, the window resizes, a panel scrolls): measure now,
    // on resize and scroll, and on a slow timer for everything else.
    const [placements, setPlacements] = useState<Record<string, Placement>>({});
    useLayoutEffect(() => {
        if (!ready || shown.length === 0) return;
        const update = () => setPlacements(previous => {
            const next = tourOpen
                ? Object.fromEntries(shown.map(hint => [hint.id, place(hint, TOUR_WIDTH)]).filter(([, p]) => p)) as Record<string, Placement>
                : layOut(shown);
            return JSON.stringify(next) === JSON.stringify(previous) ? previous : next;
        });
        update();
        window.addEventListener('resize', update);
        window.addEventListener('scroll', update, true);
        const timer = window.setInterval(update, 400);
        return () => {
            window.removeEventListener('resize', update);
            window.removeEventListener('scroll', update, true);
            window.clearInterval(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, shownKey, tourOpen]);

    if (!ready || shown.length === 0) return null;

    if (tourOpen) {
        const hint = shown[0];
        const index = Math.min(step, tourHints.length - 1);
        const last = index === tourHints.length - 1;
        const placement = placements[hint.id] ?? null;
        // The Host says it, here as when it pops up in play.
        if (hint.host) {
            return createPortal(
                <HostHint
                    key={hint.id}
                    hint={hint}
                    muted={voiceMuted}
                    hold={voiceBusy} language={language}
                    onGotIt={closeTour}
                    onHide={closeTour}
                    tour={{index, total: tourHints.length, onBack: () => setStep(index - 1), onNext: () => (last ? closeTour() : setStep(index + 1)), onClose: closeTour}}
                />,
                document.body,
            );
        }
        return createPortal(
            <Bubble placement={placement} width={TOUR_WIDTH}>
                <div data-helper-hint={hint.id} data-helper-tour="1">
                    <div className="flex items-center justify-between text-[11px] font-mono tracking-[0.1em] uppercase opacity-70">
                        <span>{ui.of.replace('{n}', String(index + 1)).replace('{total}', String(tourHints.length))}</span>
                        <button type="button" onClick={closeTour} aria-label={ui.closeLabel} className="w-5 h-5 grid place-items-center rounded-full hover:bg-black/15">
                            <svg width="9" height="9" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M2 2l10 10M12 2L2 12" /></svg>
                        </button>
                    </div>
                    <p className="m-0 mt-1.5 text-[13px] leading-[1.45] font-medium">{hintLine(hint, language)}</p>
                    {/* Nothing to point at right now: say when the player will meet it. */}
                    {!placement && <p className="m-0 mt-1.5 text-[12px] leading-[1.4] opacity-75">{hintWhen(hint, language)}.</p>}
                    <div className="mt-2.5 flex items-center justify-between text-[12px]">
                        <button type="button" onClick={() => setStep(index - 1)} disabled={index === 0} className={quietButton}>{ui.back}</button>
                        <button type="button" onClick={() => (last ? closeTour() : setStep(index + 1))} className={solidButton}>{last ? ui.done : ui.next}</button>
                    </div>
                </div>
            </Bubble>,
            document.body,
        );
    }

    const retire = (id: string) => {
        if (id === HINTS_OFF_HINT.id) {
            writeHintsOffTold();
            setOffTold(true);
            return;
        }
        setRetired([...retired, id]);
        retireHelperHint(gameId, id);
    };

    // A hint the Host says himself takes the screen alone, one at a time in catalog order
    // (the next one steps in when this one is retired); the callouts wait for him. A hint
    // whose element is not on screen waits too, unless nothing else can be shown.
    const onScreen = (hint: HelperHint) => {
        const el = document.querySelector<HTMLElement>(`[data-hint="${hint.target}"]`);
        const box = el?.getBoundingClientRect();
        if (!el || !box || box.width === 0 || box.height === 0) return false;
        for (let node: HTMLElement | null = el; node; node = node.parentElement) {
            if (getComputedStyle(node).opacity === '0') return false;
        }
        return true;
    };
    const hostHint = shown.find(hint => hint.host && onScreen(hint));
    if (hostHint) {
        return createPortal(
            <HostHint key={hostHint.id} hint={hostHint} muted={voiceMuted} hold={voiceBusy} language={language} onGotIt={() => retire(hostHint.id)} onHide={onHide} />,
            document.body,
        );
    }

    const callouts = shown.filter(hint => placements[hint.id]);
    if (callouts.length === 0) return null;
    return createPortal(
        callouts.map(hint => (
            <Bubble key={hint.id} placement={placements[hint.id]} width={CALLOUT_WIDTH}>
                <div data-helper-hint={hint.id}>
                    <p className="m-0 text-[13px] leading-[1.45] font-medium">{hintLine(hint, language)}</p>
                    <div className="mt-2 flex items-center justify-between text-[12px]">
                        {hint.id === HINTS_OFF_HINT.id ? <span /> : <button type="button" onClick={onHide} className={quietButton}>{ui.hideHints}</button>}
                        <button type="button" onClick={() => retire(hint.id)} className={solidButton}>{ui.gotIt}</button>
                    </div>
                </div>
            </Bubble>
        )),
        document.body,
    );
}
