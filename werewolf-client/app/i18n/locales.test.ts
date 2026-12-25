/**
 * The contract of the interface locales, the same as the Game Master's lines have
 * (app/ai/game-text/locales.test.ts). To fix a failure run
 * `npx tsx --env-file=.env scripts/translate-game-text.ts --set ui`, or edit the JSON.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { GAME_LANGUAGES } from '@/app/ai/game-language';
import { lineHash, placeholdersOf } from '@/app/ai/game-text';
import { PLAY_STYLE_CONFIGS } from '@/app/api/game-models';
import { ROLE_DETAILS } from '@/app/rules/role-details';
import { STARTER_SIZES, starterTable, starterTableLine } from '@/app/utils/starter-games';
import { validatePlayerName } from '@/app/utils/name-utils';
import { INPUT_LIMITS } from '@/app/utils/input-limits';
import { FORM_DEFAULTS, translateDefault } from '@/app/games/newgame/form-defaults';
import { UI_TEXT_EN, UI_TEXT_KEYS, type UiTextLocale } from './en';
import { pickLanguage } from './preferred-language';

const DIR = join(__dirname, 'locales');
const CODES = GAME_LANGUAGES.map(l => l.code);
const NON_ENGLISH = CODES.filter(code => code !== 'en');

describe('interface locales', () => {
    it('one file per non-English language, each with a loader', () => {
        expect(readdirSync(DIR).sort()).toEqual(NON_ENGLISH.map(code => `${code}.json`).sort());
        const hook = readFileSync(join(__dirname, 'use-ui-text.ts'), 'utf8');
        for (const code of NON_ENGLISH) expect(hook).toContain(`${code}: () => import('./locales/${code}.json')`);
    });

    describe.each(NON_ENGLISH)('%s', code => {
        const locale = JSON.parse(readFileSync(join(DIR, `${code}.json`), 'utf8')) as UiTextLocale;

        it('has every line, no others, with its placeholders, from the current English', () => {
            expect(locale.language).toBe(code);
            expect(Object.keys(locale.lines).filter(key => !(key in UI_TEXT_EN))).toEqual([]);
            expect(UI_TEXT_KEYS.filter(key => !locale.lines[key]?.trim())).toEqual([]);
            expect(UI_TEXT_KEYS.filter(key => placeholdersOf(locale.lines[key]!).join() !== placeholdersOf(UI_TEXT_EN[key]).join())).toEqual([]);
            expect(UI_TEXT_KEYS.filter(key => locale.sources[key] !== lineHash(UI_TEXT_EN[key]))).toEqual([]);
        });

        it('is not English left in place', () => {
            expect(UI_TEXT_KEYS.filter(key => UI_TEXT_EN[key].length > 40 && locale.lines[key] === UI_TEXT_EN[key])).toEqual([]);
        });
    });
});

describe('the English source', () => {
    it('covers every role and play style', () => {
        for (const role of ROLE_DETAILS) {
            const id = role.name.toLowerCase();
            expect(UI_TEXT_EN).toMatchObject({ [`role_${id}_name`]: role.name, [`role_${id}_body`]: role.body });
            expect(`role_${id}_order` in UI_TEXT_EN).toBe(!!role.nightOrder);
            expect(`role_${id}_ability` in UI_TEXT_EN).toBe(!!role.oneTimeAbility);
            expect(UI_TEXT_EN).toHaveProperty(`card_own_${id}`);
        }
        for (const style of Object.keys(PLAY_STYLE_CONFIGS)) {
            expect(UI_TEXT_EN).toHaveProperty(`style_${style}_name`);
            expect(UI_TEXT_EN).toHaveProperty(`style_${style}_desc`);
        }
    });

    it('describes the ready-made tables as they are dealt', () => {
        for (const size of STARTER_SIZES) {
            const table = starterTable(size, { werewolfCount: 0 });
            expect(UI_TEXT_EN).toHaveProperty(`card_table_${size}`, starterTableLine(size, table.werewolfCount, table.specialRoles));
        }
    });
});

describe('form defaults', () => {
    it.each(CODES)('%s: same positions as English, valid names, themes that fit', code => {
        const { names, themes } = FORM_DEFAULTS[code];
        expect([names.length, themes.length]).toEqual([FORM_DEFAULTS.en.names.length, FORM_DEFAULTS.en.themes.length]);
        // Unique within a language, or switching back and forth would change the pick.
        expect([new Set(names).size, new Set(themes).size]).toEqual([names.length, themes.length]);
        expect(names.map(validatePlayerName)).toEqual(names.map(() => null));
        expect(themes.every(theme => theme.length <= INPUT_LIMITS.gameTitle)).toBe(true);
    });

    it('translates an untouched value and leaves what the player wrote', () => {
        expect(translateDefault('themes', 'Treasure Island', 'en', 'ru')).toBe('Остров сокровищ');
        expect(translateDefault('themes', 'Остров сокровищ', 'ru', 'ja')).toBe('宝島');
        expect(translateDefault('themes', 'Гарри Поттер', 'ru', 'ja')).toBe('Гарри Поттер');
        expect(translateDefault('names', '', 'en', 'ru')).toBe('');
    });
});

describe('pickLanguage', () => {
    it('takes the first language on offer, whatever its region', () => {
        expect(pickLanguage([null, 'sv-SE', 'pt-BR', 'en'], CODES)).toBe('pt');
        expect(pickLanguage(['ru', 'de'], ['en', 'de'])).toBe('de');
        expect(pickLanguage([undefined, 'sv'], CODES)).toBeUndefined();
    });
});
