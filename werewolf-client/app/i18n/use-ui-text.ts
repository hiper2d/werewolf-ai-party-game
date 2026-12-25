'use client';

import {useCallback, useEffect, useState} from 'react';
import {fillPlaceholders} from '@/app/ai/game-text/en';
import {DEFAULT_GAME_LANGUAGE} from '@/app/ai/game-language';
import {UI_TEXT_EN, type UiTextKey, type UiTextLocale} from './en';

type Lines = UiTextLocale['lines'];

/** One chunk per language: a page downloads only the language it shows. */
const LOADERS: Record<string, () => Promise<{default: unknown}>> = {
    de: () => import('./locales/de.json'),
    es: () => import('./locales/es.json'),
    fr: () => import('./locales/fr.json'),
    it: () => import('./locales/it.json'),
    ja: () => import('./locales/ja.json'),
    ko: () => import('./locales/ko.json'),
    nl: () => import('./locales/nl.json'),
    pl: () => import('./locales/pl.json'),
    pt: () => import('./locales/pt.json'),
    ru: () => import('./locales/ru.json'),
    tr: () => import('./locales/tr.json'),
    uk: () => import('./locales/uk.json'),
    zh: () => import('./locales/zh.json'),
};

const loaded: Record<string, Lines> = {[DEFAULT_GAME_LANGUAGE]: {}};

export type UiText = (key: UiTextKey, params?: Record<string, string | number>) => string;

/**
 * The interface text in `language`. While a language is being fetched the previous one stays
 * on screen (`ready` is false); a fetch that fails, or an unknown code, leaves English.
 * `lang` is the language actually shown, for the element's `lang` attribute.
 */
export function useUiText(language: string | null | undefined): {t: UiText; ready: boolean; lang: string} {
    const wanted = language && (language in LOADERS) ? language : DEFAULT_GAME_LANGUAGE;
    const [shown, setShown] = useState(wanted in loaded ? wanted : DEFAULT_GAME_LANGUAGE);
    const [failed, setFailed] = useState<string | null>(null);

    useEffect(() => {
        if (wanted in loaded) {
            setShown(wanted);
            return;
        }
        let cancelled = false;
        LOADERS[wanted]().then(module => {
            loaded[wanted] = (module.default as UiTextLocale).lines;
            if (!cancelled) setShown(wanted);
        }).catch(error => {
            console.error(`Could not load the ${wanted} interface text`, error);
            if (!cancelled) {
                setShown(DEFAULT_GAME_LANGUAGE);
                setFailed(wanted);
            }
        });
        return () => { cancelled = true; };
    }, [wanted]);

    // A language already fetched is used in this very render, before the effect runs.
    const lang = wanted in loaded ? wanted : shown;
    const t = useCallback<UiText>(
        (key, params = {}) => fillPlaceholders(loaded[lang]?.[key] || UI_TEXT_EN[key], params),
        [lang],
    );
    return {t, ready: lang === wanted || failed === wanted, lang};
}
