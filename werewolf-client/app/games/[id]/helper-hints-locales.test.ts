import {GAME_LANGUAGES} from '@/app/ai/game-language';
import {HELPER_HINTS, HINTS_OFF_HINT} from '@/app/games/[id]/helper-hints';
import {existsSync} from 'fs';
import {join} from 'path';
import {HINT_IDS, HINT_LOCALES, hintAudio, hintLine, hintUi, hintWhen} from '@/app/games/[id]/helper-hints-locales';

const translated = GAME_LANGUAGES.map(language => language.code).filter(code => code !== 'en');

describe('helper hint locales', () => {
    it('has every game language except English, and nothing else', () => {
        expect(Object.keys(HINT_LOCALES).sort()).toEqual([...translated].sort());
    });

    it.each(translated)('%s has every line, when-line and interface word', code => {
        const locale = HINT_LOCALES[code];
        for (const id of HINT_IDS) {
            expect(locale.lines[id]?.trim()).toBeTruthy();
            expect(locale.when[id]?.trim()).toBeTruthy();
        }
        expect(Object.keys(locale.lines).sort()).toEqual([...HINT_IDS].sort());
        for (const word of Object.values(locale.ui)) expect(word.trim()).toBeTruthy();
        expect(locale.ui.of).toContain('{n}');
        expect(locale.ui.of).toContain('{total}');
    });

    it('falls back to the catalog for English and for an unknown language', () => {
        const introduce = HELPER_HINTS.find(hint => hint.id === 'introduce')!;
        expect(hintLine(introduce, undefined)).toBe(introduce.host!.line);
        expect(hintLine(introduce, 'en')).toBe(introduce.host!.line);
        expect(hintLine(introduce, 'xx')).toBe(introduce.host!.line);
        expect(hintLine(HINTS_OFF_HINT, 'en')).toBe(HINTS_OFF_HINT.text);
        expect(hintWhen(introduce, 'en')).toBe(introduce.when);
        expect(hintUi('en').gotIt).toBe('Got it');
    });

    it('gives the translation in a translated game', () => {
        const introduce = HELPER_HINTS.find(hint => hint.id === 'introduce')!;
        expect(hintLine(introduce, 'de')).toBe(HINT_LOCALES.de.lines.introduce);
        expect(hintUi('ja').gotIt).toBe(HINT_LOCALES.ja.ui.gotIt);
    });

    it('has a recording of every line the Host says, in every language', () => {
        for (const code of ['en', ...translated]) {
            for (const hint of HELPER_HINTS) {
                const address = hintAudio(hint, code);
                expect(address).toBeTruthy();
                const file = join(process.cwd(), 'public', address!.split('?')[0]);
                expect({file, exists: existsSync(file)}).toEqual({file, exists: true});
            }
        }
        expect(hintAudio(HINTS_OFF_HINT, 'de')).toBeNull();
    });
});
