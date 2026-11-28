'use client';

import {useEffect} from 'react';

/** Two short rising tones. Best effort: a browser that has not been clicked in yet stays silent. */
function chime(): void {
    try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctx) return;
        const ctx: AudioContext = new Ctx();
        const tone = (frequency: number, start: number) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = frequency;
            gain.gain.setValueAtTime(0.0001, ctx.currentTime + start);
            gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + 0.28);
            osc.connect(gain).connect(ctx.destination);
            osc.start(ctx.currentTime + start);
            osc.stop(ctx.currentTime + start + 0.3);
        };
        tone(660, 0);
        tone(880, 0.18);
        setTimeout(() => ctx.close().catch(() => {}), 900);
    } catch { /* no sound, the title still flashes */ }
}

/**
 * In a game several people play, the table waits for whoever's turn it is, and a player
 * on another tab does not see the vote or night window open. When `turn` becomes set
 * (the game now waits for THIS player) the page chimes once (unless `muted`) and, while
 * the tab is hidden, alternates its title with "Your turn" until the player looks or the
 * turn is over. Off when `enabled` is false (solo games play as before).
 */
export function useTurnAlert(turn: 'vote' | 'night' | null, enabled: boolean, muted: boolean): void {
    useEffect(() => {
        if (!enabled || !turn) return;
        if (!muted) chime();

        const original = document.title;
        const label = turn === 'night' ? '● Your night turn' : '● Your vote';
        let timer: ReturnType<typeof setInterval> | null = null;
        const stopFlashing = () => {
            if (timer) clearInterval(timer);
            timer = null;
            document.title = original;
        };
        const startFlashing = () => {
            if (timer || document.visibilityState === 'visible') return;
            let on = true;
            document.title = label;
            timer = setInterval(() => { on = !on; document.title = on ? label : original; }, 1000);
        };
        const onVisibility = () => (document.visibilityState === 'visible' ? stopFlashing() : startFlashing());
        startFlashing();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            stopFlashing();
        };
        // `muted` is read when the turn arrives; toggling it mid-turn must not chime again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [turn, enabled]);
}
