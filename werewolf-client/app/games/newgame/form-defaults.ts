import {DEFAULT_GAME_LANGUAGE} from '@/app/ai/game-language';

/**
 * What the new-game form is filled with before the player types: a name and a theme, in the
 * game's language. The lists are parallel: position n is the same theme in every language,
 * so switching the language translates an untouched theme instead of drawing another one.
 * Names are ordinary first names of the language (one word, app/utils/name-utils.ts).
 */
interface FormDefaults {
    names: string[];
    themes: string[];
}

export const FORM_DEFAULTS: Record<string, FormDefaults> = {
    en: {names: ['Bob', 'John', 'Alex', 'Sam', 'Max', 'Leo', 'Kai', 'Finn'], themes: ['Dracula', 'Sherlock Holmes', 'Cthulhu Mythos', 'Treasure Island', 'Spaceship Crew', 'Wild West Town']},
    es: {names: ['Pablo', 'Juan', 'Álex', 'Diego', 'Hugo', 'Leo', 'Mateo', 'Bruno'], themes: ['Drácula', 'Sherlock Holmes', 'Los mitos de Cthulhu', 'La isla del tesoro', 'Tripulación de una nave espacial', 'Pueblo del Salvaje Oeste']},
    pt: {names: ['Pedro', 'João', 'Alex', 'Tiago', 'Hugo', 'Leo', 'Rafael', 'Bruno'], themes: ['Drácula', 'Sherlock Holmes', 'Mitos de Cthulhu', 'A Ilha do Tesouro', 'Tripulação de uma nave espacial', 'Cidade do Velho Oeste']},
    fr: {names: ['Hugo', 'Jean', 'Alex', 'Louis', 'Max', 'Léo', 'Théo', 'Lucas'], themes: ['Dracula', 'Sherlock Holmes', 'Le mythe de Cthulhu', 'L’Île au trésor', 'Équipage d’un vaisseau spatial', 'Une ville du Far West']},
    de: {names: ['Paul', 'Hans', 'Alex', 'Jonas', 'Max', 'Leo', 'Kai', 'Finn'], themes: ['Dracula', 'Sherlock Holmes', 'Cthulhu-Mythos', 'Die Schatzinsel', 'Raumschiffcrew', 'Stadt im Wilden Westen']},
    it: {names: ['Marco', 'Giovanni', 'Alex', 'Luca', 'Matteo', 'Leo', 'Paolo', 'Bruno'], themes: ['Dracula', 'Sherlock Holmes', 'I miti di Cthulhu', 'L’isola del tesoro', 'Equipaggio di un’astronave', 'Città del Far West']},
    nl: {names: ['Bas', 'Jan', 'Alex', 'Sem', 'Max', 'Leo', 'Daan', 'Finn'], themes: ['Dracula', 'Sherlock Holmes', 'De Cthulhu-mythos', 'Schateiland', 'Bemanning van een ruimteschip', 'Stadje in het Wilde Westen']},
    pl: {names: ['Piotr', 'Jan', 'Aleks', 'Kuba', 'Maks', 'Leon', 'Tomek', 'Michał'], themes: ['Drakula', 'Sherlock Holmes', 'Mitologia Cthulhu', 'Wyspa skarbów', 'Załoga statku kosmicznego', 'Miasteczko na Dzikim Zachodzie']},
    uk: {names: ['Богдан', 'Іван', 'Олекса', 'Андрій', 'Максим', 'Лев', 'Тарас', 'Данило'], themes: ['Дракула', 'Шерлок Холмс', 'Міфи Ктулху', 'Острів скарбів', 'Екіпаж космічного корабля', 'Містечко на Дикому Заході']},
    ru: {names: ['Борис', 'Иван', 'Алексей', 'Семён', 'Максим', 'Лев', 'Кирилл', 'Фёдор'], themes: ['Дракула', 'Шерлок Холмс', 'Мифы Ктулху', 'Остров сокровищ', 'Экипаж космического корабля', 'Городок на Диком Западе']},
    tr: {names: ['Burak', 'Can', 'Ali', 'Emre', 'Mert', 'Deniz', 'Kaan', 'Efe'], themes: ['Drakula', 'Sherlock Holmes', 'Cthulhu Mitosu', 'Define Adası', 'Uzay gemisi mürettebatı', 'Vahşi Batı kasabası']},
    ja: {names: ['ハルト', 'ケン', 'アオイ', 'ソラ', 'レン', 'リク', 'カイ', 'ユウト'], themes: ['ドラキュラ', 'シャーロック・ホームズ', 'クトゥルフ神話', '宝島', '宇宙船の乗組員', '西部開拓時代の町']},
    ko: {names: ['민준', '지훈', '서준', '도윤', '현우', '준호', '지호', '태민'], themes: ['드라큘라', '셜록 홈즈', '크툴루 신화', '보물섬', '우주선 승무원', '서부 개척 시대 마을']},
    zh: {names: ['子轩', '小明', '浩然', '宇航', '子墨', '乐乐', '凯文', '志强'], themes: ['德古拉', '福尔摩斯', '克苏鲁神话', '金银岛', '飞船船员', '西部荒野小镇']},
};

const defaultsFor = (language: string) => FORM_DEFAULTS[language] ?? FORM_DEFAULTS[DEFAULT_GAME_LANGUAGE];

/**
 * A field's value after the language changed: a value that is still one of the `from`
 * language's defaults becomes the same-position default of `to`; anything the player
 * wrote, or cleared, stays.
 */
export function translateDefault(field: keyof FormDefaults, value: string, from: string, to: string): string {
    const index = defaultsFor(from)[field].indexOf(value);
    return index === -1 ? value : defaultsFor(to)[field][index];
}
