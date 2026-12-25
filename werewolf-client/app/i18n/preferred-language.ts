import {DEFAULT_GAME_LANGUAGE, GAME_LANGUAGES} from '@/app/ai/game-language';

/**
 * The language a person last picked anywhere (the story cards, the new-game form, the rules
 * page), kept in this browser only. The key's name is from its first user, the story cards.
 */
const LANGUAGE_STORAGE_KEY = 'starterLanguage';

/** The first of `candidates` (codes or browser tags like "pt-BR") that is on offer. */
export function pickLanguage(candidates: readonly (string | null | undefined)[], offered: readonly string[]): string | undefined {
    return candidates
        .map(code => (code ?? '').toLowerCase().split('-')[0])
        .find(code => offered.includes(code));
}

/** The last pick, else the browser's language, else English. Browser only: call it in an effect. */
export function preferredLanguage(offered: readonly string[] = GAME_LANGUAGES.map(l => l.code)): string {
    let saved: string | null = null;
    try { saved = localStorage.getItem(LANGUAGE_STORAGE_KEY); } catch { /* private mode */ }
    return pickLanguage([saved, ...(navigator.languages ?? [navigator.language])], offered) ?? DEFAULT_GAME_LANGUAGE;
}

export function rememberLanguage(code: string): void {
    try { localStorage.setItem(LANGUAGE_STORAGE_KEY, code); } catch { /* private mode */ }
}
