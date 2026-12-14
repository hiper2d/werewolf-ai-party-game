import {GAME_ROLES} from "@/app/api/game-models";
import {
    dealStarterModels,
    starterSizes,
    starterSizeFor,
    starterTable,
    starterSizeLeaks,
    dealStarterRoles,
    isIllustrationDocId,
    isStarterTemplateVisible,
    pickStarterGameMaster,
    commonPortraitRounds,
    mentionsPlaceholder,
    starterClipKeyFor,
    starterClipUrl,
    STARTER_STORY_CLIP,
    parseStarterSceneDocId,
    pickStarterPortraitRound,
    pickStarterPicture,
    starterPictureFor,
    starterCardPictureUrl,
    starterPictureDocId,
    pruneStyleSets,
    starterSceneDocId,
    renameHumanAvatarKey,
    replacePlaceholderName,
    starterAvatarDocId,
    namesStarterPlayer,
    staleStarterLocalePieces,
    STARTER_PLAYER_TOKEN,
    starterAudioDocId,
    starterCardLanguages,
    StarterLocale,
    starterLocalePieces,
    starterTextFor,
    starterTextHash,
    withStarterPlayerName,
} from "@/app/utils/starter-games";
import {getStarterGameMasterModels, getStarterModels, isStarterModel, turnCostRank} from "@/app/ai/model-limit-utils";
import {isAllowedAsGameMaster, LLM_CONSTANTS, SupportedAiModels} from "@/app/ai/ai-models";
import {assertNoStarterRedraw, assertNoStarterRewind, assertStarterModels} from "@/app/utils/starter-limits";

/** A deterministic rng: cycles through the given values. */
const rngOf = (...values: number[]) => { let i = 0; return () => values[i++ % values.length]; };

describe('replacePlaceholderName', () => {
    it('replaces the placeholder as a whole word, in its exact case', () => {
        expect(replacePlaceholderName('Rowan, sit. "Rowan?" Ask Rowan.', 'Rowan', 'Mira'))
            .toBe('Mira, sit. "Mira?" Ask Mira.');
    });

    it('leaves longer words and other cases alone', () => {
        expect(replacePlaceholderName('Rowanberry wine under the rowan tree, Rowan2 and McRowan', 'Rowan', 'Mira'))
            .toBe('Rowanberry wine under the rowan tree, Rowan2 and McRowan');
    });

    it('handles possessives and non-Latin names', () => {
        expect(replacePlaceholderName("Rowan's cloak", 'Rowan', 'Иван')).toBe("Иван's cloak");
        expect(replacePlaceholderName('Привет, Рябина! Рябинами не считается.', 'Рябина', 'Mira'))
            .toBe('Привет, Mira! Рябинами не считается.');
    });

    it('does not read the new name as a replacement pattern', () => {
        expect(replacePlaceholderName('Hi Rowan', 'Rowan', '$1$&')).toBe('Hi $1$&');
    });

    it('is a no-op for an empty placeholder or the same name', () => {
        expect(replacePlaceholderName('Hi Rowan', '', 'Mira')).toBe('Hi Rowan');
        expect(replacePlaceholderName('Hi Rowan', 'Rowan', 'Rowan')).toBe('Hi Rowan');
    });
});

describe('dealStarterRoles', () => {
    it('gives every wolf and special role to a bot and fills the rest with villagers', () => {
        const roles = dealStarterRoles(6, 2, [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE]);
        expect(roles).toHaveLength(6);
        expect(roles.filter(r => r === GAME_ROLES.WEREWOLF)).toHaveLength(2);
        expect(roles.filter(r => r === GAME_ROLES.DOCTOR)).toHaveLength(1);
        expect(roles.filter(r => r === GAME_ROLES.DETECTIVE)).toHaveLength(1);
        expect(roles.filter(r => r === GAME_ROLES.VILLAGER)).toHaveLength(2);
    });

    it('shuffles: different draws give different seats', () => {
        const a = dealStarterRoles(6, 2, [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE], rngOf(0));
        const b = dealStarterRoles(6, 2, [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE], rngOf(0.99));
        expect(a).not.toEqual(b);
    });

    it('refuses a template whose roles do not fit its bots', () => {
        expect(() => dealStarterRoles(3, 2, [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE])).toThrow(/don't fit/);
    });
});

describe('dealStarterModels', () => {
    it('uses every model once before any repeats', () => {
        const dealt = dealStarterModels(6, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
        expect(new Set(dealt).size).toBe(6);
    });

    it('repeats only when there are more bots than models', () => {
        const dealt = dealStarterModels(5, ['a', 'b']);
        expect(dealt).toHaveLength(5);
        expect(new Set(dealt.slice(0, 2)).size).toBe(2);
    });

    it('throws with no models', () => {
        expect(() => dealStarterModels(3, [])).toThrow();
    });
});

describe('pickStarterGameMaster', () => {
    it("keeps the template's Game Master while it is eligible", () => {
        expect(pickStarterGameMaster('b', ['a', 'b'])).toBe('b');
    });
    it('deals one when the preferred model left the group', () => {
        expect(pickStarterGameMaster('z', ['a', 'b'], rngOf(0.6))).toBe('b');
        expect(pickStarterGameMaster(undefined, ['a', 'b'], rngOf(0))).toBe('a');
    });
});

describe('avatar keys', () => {
    it("renames only the human's docs", () => {
        expect(starterAvatarDocId('Rowan', 'Rowan', 'Mira')).toBe('Mira');
        expect(starterAvatarDocId('Rowan__2', 'Rowan', 'Mira')).toBe('Mira__2');
        expect(starterAvatarDocId('Rowanda', 'Rowan', 'Mira')).toBe('Rowanda');
        expect(starterAvatarDocId('Rowanda__0', 'Rowan', 'Mira')).toBe('Rowanda__0');
        expect(starterAvatarDocId('sheet-0', 'Rowan', 'Mira')).toBe('sheet-0');
        expect(starterAvatarDocId('scene-welcome', 'Rowan', 'Mira')).toBe('scene-welcome');
    });

    it("renames the human's key in a per-key map", () => {
        expect(renameHumanAvatarKey({Rowan: 1, Elda: 2}, 'Rowan', 'Mira')).toEqual({Mira: 1, Elda: 2});
        expect(renameHumanAvatarKey(undefined, 'Rowan', 'Mira')).toEqual({});
    });

    it('spots mid-game illustrations', () => {
        expect(isIllustrationDocId('illustration-night-1')).toBe(true);
        expect(isIllustrationDocId('illustration-day-2')).toBe(true);
        expect(isIllustrationDocId('scene-welcome')).toBe(false);
    });
});

describe('starter models', () => {
    it('are exactly the cheapest cost group', () => {
        const models = getStarterModels();
        expect(models.length).toBeGreaterThanOrEqual(6); // one distinct model per bot at a 7-player table
        for (const model of models) {
            expect(turnCostRank(model)).toBe(0);
            expect(SupportedAiModels[model].freeTier?.maxBotsPerGame).toBe(-1);
        }
        expect(isStarterModel(LLM_CONSTANTS.RANDOM)).toBe(false);
        expect(isStarterModel('no-such-model')).toBe(false);
    });

    it('include at least one that can be the Game Master', () => {
        const gms = getStarterGameMasterModels();
        expect(gms.length).toBeGreaterThan(0);
        for (const model of gms) expect(isAllowedAsGameMaster(model)).toBe(true);
    });
});

describe('starter limits', () => {
    const starter = {starterTemplateId: 'tavern'};
    const expensive = Object.keys(SupportedAiModels).find(m => m !== LLM_CONSTANTS.RANDOM && turnCostRank(m) > 0)!;

    it('hold a starter game to the cheapest group', () => {
        expect(() => assertStarterModels(starter, [getStarterModels()[0]])).not.toThrow();
        expect(() => assertStarterModels(starter, [getStarterModels()[0], expensive])).toThrow(/not available in a starter game/);
    });

    it('leave ordinary games alone', () => {
        expect(() => assertStarterModels({}, [expensive])).not.toThrow();
        expect(() => assertStarterModels(undefined, [expensive])).not.toThrow();
        expect(() => assertNoStarterRewind({})).not.toThrow();
        expect(() => assertNoStarterRedraw(null)).not.toThrow();
    });

    it('refuse rewinds and redraws in a starter game', () => {
        expect(() => assertNoStarterRewind(starter)).toThrow(/starter game/);
        expect(() => assertNoStarterRedraw(starter)).toThrow(/starter game/);
    });
});

describe('story pictures', () => {
    it('deals one of the pictures, numbered from 1', () => {
        expect(pickStarterPicture(4, () => 0)).toBe(1);
        expect(pickStarterPicture(4, () => 0.5)).toBe(3);
        expect(pickStarterPicture(4, () => 0.999)).toBe(4);
        expect(pickStarterPicture(1, () => 0.7)).toBe(1);
    });

    it('counts the style scene as one more choice when it stays in the set', () => {
        expect(pickStarterPicture(3, () => 0, true)).toBe(1);
        expect(pickStarterPicture(3, () => 0.74, true)).toBe(3);
        expect(pickStarterPicture(3, () => 0.76, true)).toBeUndefined();
        expect(pickStarterPicture(0, () => 0.5, true)).toBeUndefined();
    });

    it('gives the game the picture its card showed, when the template has it', () => {
        expect(starterPictureFor(2, {storyPictures: 3}, () => 0)).toBe(2);
        expect(starterPictureFor(9, {storyPictures: 3}, () => 0)).toBe(1);
        expect(starterPictureFor(undefined, {storyPictures: 3}, () => 0.99)).toBe(3);
        expect(starterPictureFor(0, {storyPictures: 3, storyPicturesWithStyle: true}, () => 0)).toBeUndefined();
        expect(starterPictureFor(0, {storyPictures: 3}, () => 0)).toBe(1);
        expect(starterPictureFor(1, {}, () => 0)).toBeUndefined();
    });

    it('addresses a card picture by version and number', () => {
        expect(starterCardPictureUrl({id: 'tavern', pictureVersion: 7, picture: 2})).toBe('/api/starter-games/tavern/scene?v=7&p=2');
        expect(starterCardPictureUrl({id: 'tavern', pictureVersion: 7, picture: 0})).toBe('/api/starter-games/tavern/scene?v=7');
    });

    it('deals none when the template has none', () => {
        expect(pickStarterPicture(undefined)).toBeUndefined();
        expect(pickStarterPicture(0)).toBeUndefined();
    });

    it('keeps its docs apart from the style scenes', () => {
        expect(starterPictureDocId('scene-welcome', 2)).toBe('story-scene-welcome__2');
        expect(parseStarterSceneDocId(starterPictureDocId('scene-night', 2))).toBeNull();
    });
});

describe('pickStarterPortraitRound', () => {
    it('picks one round every character has', () => {
        const variants = {A: {n: 3, sel: 2}, B: {n: 3, sel: 0}, 'game-master': {n: 3, sel: 1}};
        expect(pickStarterPortraitRound(variants, rngOf(0))).toBe(0);
        expect(pickStarterPortraitRound(variants, rngOf(0.5))).toBe(1);
        expect(pickStarterPortraitRound(variants, rngOf(0.99))).toBe(2);
    });

    it('stays inside the window of rounds still stored', () => {
        // Four draws with a cap of three: round 0 was dropped.
        const variants = {A: {n: 4, sel: 3, first: 1}, B: {n: 4, sel: 3, first: 1}};
        expect(pickStarterPortraitRound(variants, rngOf(0))).toBe(1);
        expect(pickStarterPortraitRound(variants, rngOf(0.99))).toBe(3);
    });

    it('returns undefined with no variants or no round in common', () => {
        expect(pickStarterPortraitRound(undefined)).toBeUndefined();
        expect(pickStarterPortraitRound({})).toBeUndefined();
        expect(pickStarterPortraitRound({A: {n: 1, sel: 0}, B: {n: 3, sel: 2, first: 2}})).toBeUndefined();
    });
});

describe('isStarterTemplateVisible', () => {
    it('shows only live templates in production', () => {
        expect(isStarterTemplateVisible('live', true)).toBe(true);
        expect(isStarterTemplateVisible('draft', true)).toBe(false);
        expect(isStarterTemplateVisible(undefined, true)).toBe(false);
    });
    it('shows drafts too outside production', () => {
        expect(isStarterTemplateVisible('draft', false)).toBe(true);
        expect(isStarterTemplateVisible('live', false)).toBe(true);
        expect(isStarterTemplateVisible('archived', false)).toBe(false);
    });
});

describe('style sets', () => {
    const anime = {label: 'anime', artStyle: 'cel-shaded anime'};
    const real = {label: 'realism', artStyle: 'photorealistic oil painting'};

    it('picks only among styled rounds when the template has any', () => {
        // Round 0 is the source game's own set; rounds 1 and 2 were drawn as styles.
        const variants = {A: {n: 3, sel: 2}, B: {n: 3, sel: 2}};
        const styleSets = {'1': anime, '2': real};
        expect(pickStarterPortraitRound(variants, rngOf(0), styleSets)).toBe(1);
        expect(pickStarterPortraitRound(variants, rngOf(0.99), styleSets)).toBe(2);
        // No styles: every common round is eligible, as before.
        expect(pickStarterPortraitRound(variants, rngOf(0), {})).toBe(0);
    });

    it('ignores a style whose round is outside the stored window', () => {
        const variants = {A: {n: 4, sel: 3, first: 1}, B: {n: 4, sel: 3, first: 1}};
        expect(pickStarterPortraitRound(variants, rngOf(0), {'0': anime, '3': real})).toBe(3);
        expect(pruneStyleSets({'0': anime, '3': real}, variants)).toEqual({'3': real});
        expect(pruneStyleSets({'0': anime}, undefined)).toEqual({});
    });

    it('reports the rounds the whole cast has in common', () => {
        expect(commonPortraitRounds({A: {n: 3, sel: 0}, B: {n: 2, sel: 0}})).toEqual({from: 0, to: 2});
        expect(commonPortraitRounds({A: {n: 1, sel: 0}, B: {n: 3, sel: 2, first: 2}})).toBeUndefined();
        expect(commonPortraitRounds({})).toBeUndefined();
    });

    it('names and parses per-style scene docs', () => {
        expect(starterSceneDocId('scene-welcome', 2)).toBe('scene-welcome__2');
        expect(parseStarterSceneDocId('scene-welcome__2')).toEqual({sceneKey: 'scene-welcome', round: 2});
        expect(parseStarterSceneDocId('scene-night__10')).toEqual({sceneKey: 'scene-night', round: 10});
        expect(parseStarterSceneDocId('scene-welcome')).toBeNull();
        expect(parseStarterSceneDocId('Rowan__2')).toBeNull();
        expect(parseStarterSceneDocId('sheet-2')).toBeNull();
    });
});

describe('voice clips', () => {
    it('knows whether a line names the human', () => {
        expect(mentionsPlaceholder('Welcome, Rowan.', 'Rowan')).toBe(true);
        expect(mentionsPlaceholder('Under the rowan tree, Rowanberry wine.', 'Rowan')).toBe(false);
        expect(mentionsPlaceholder('Anything', '')).toBe(false);
    });

    it('maps the opening story and the introductions to clip keys', () => {
        expect(starterClipKeyFor({messageType: 'GAME_STORY', authorName: 'Game Master', day: 1}, 'Game Master')).toBe(STARTER_STORY_CLIP);
        expect(starterClipKeyFor({messageType: 'BOT_WELCOME', authorName: 'Elda', day: 1}, 'Game Master')).toBe('Elda');
        // Later days and every other line are read live.
        expect(starterClipKeyFor({messageType: 'GAME_STORY', authorName: 'Game Master', day: 2}, 'Game Master')).toBeNull();
        expect(starterClipKeyFor({messageType: 'BOT_ANSWER', authorName: 'Elda', day: 1}, 'Game Master')).toBeNull();
        expect(starterClipKeyFor({messageType: 'NIGHT_SUMMARY', authorName: 'Game Master', day: 1}, 'Game Master')).toBeNull();
    });

    it('gives the clip URL only for a starter game, an existing clip and an unchanged voice', () => {
        const game = {starterTemplateId: 'tavern', starterClips: {Elda: {voice: 'Kore', version: 7}}};
        expect(starterClipUrl(game, 'Elda', 'Kore')).toBe('/api/starter-games/tavern/audio/Elda?v=7');
        expect(starterClipUrl(game, 'Elda', 'Puck')).toBeUndefined();      // the player changed her voice
        expect(starterClipUrl(game, 'Borin', 'Kore')).toBeUndefined();     // no clip (the line named the human)
        expect(starterClipUrl(game, null, 'Kore')).toBeUndefined();
        expect(starterClipUrl({starterClips: game.starterClips}, 'Elda', 'Kore')).toBeUndefined(); // not a starter game
        expect(starterClipUrl({starterTemplateId: 'tavern', starterClips: {'Иван': {voice: 'Kore', version: 1}}}, 'Иван', 'Kore'))
            .toBe('/api/starter-games/tavern/audio/%D0%98%D0%B2%D0%B0%D0%BD?v=1');
    });
});

describe('starter translations', () => {
    const template = {
        language: 'en',
        story: 'A storm. Kai sits by the fire.',
        clips: {story: {voice: 'Charon', version: 1}},
        bots: [
            {name: 'Elda', story: 'Elda keeps the inn.', intro: 'I am Elda.'},
            {name: 'Borin', story: 'Borin is a smith.', intro: 'Borin. Smith.'},
        ],
    };
    const localeOf = (overrides: Partial<StarterLocale> = {}): StarterLocale => ({
        language: 'ru',
        story: `Буря. ${STARTER_PLAYER_TOKEN} сидит у огня.`,
        bots: {Elda: {story: 'Elda держит трактир.', intro: 'Я Elda.'}, Borin: {story: 'Borin кузнец.', intro: 'Borin. Кузнец.'}},
        sources: Object.fromEntries(Object.entries(starterLocalePieces(template)).map(([key, text]) => [key, starterTextHash(text)])),
        clips: {story: {voice: 'Charon', version: 2, lang: 'ru'}},
        updatedAt: 1,
        ...overrides,
    });

    it('lists the pieces by key', () => {
        expect(Object.keys(starterLocalePieces(template))).toEqual(['story', 'Elda.story', 'Elda.intro', 'Borin.story', 'Borin.intro']);
    });

    it('calls a piece stale when it is missing or its English changed', () => {
        expect(staleStarterLocalePieces(template, localeOf())).toEqual([]);
        expect(staleStarterLocalePieces(template, undefined)).toHaveLength(5);
        expect(staleStarterLocalePieces({...template, story: 'A calm night.'}, localeOf())).toEqual(['story']);
        const noBorin = localeOf();
        delete noBorin.bots.Borin;
        expect(staleStarterLocalePieces(template, noBorin)).toEqual(['Borin.story', 'Borin.intro']);
    });

    it('deals a complete translation with its own clips', () => {
        const text = starterTextFor(template, 'ru', localeOf());
        expect(text.language).toBe('ru');
        expect(text.bots.map(b => b.intro)).toEqual(['Я Elda.', 'Borin. Кузнец.']);
        expect(text.clips).toEqual({story: {voice: 'Charon', version: 2, lang: 'ru'}});
    });

    it("falls back to the template's language rather than deal a partial translation", () => {
        expect(starterTextFor(template, 'ru', undefined).language).toBe('en');
        expect(starterTextFor(template, 'ru', localeOf({language: 'ja'})).language).toBe('en');
        expect(starterTextFor({...template, story: 'Edited since.'}, 'ru', localeOf()).story).toBe('Edited since.');
        expect(starterTextFor(template, 'en', localeOf()).clips).toEqual(template.clips);
        expect(starterTextFor(template, undefined, localeOf()).language).toBe('en');
    });

    it("puts the player's name on the token and on the placeholder", () => {
        expect(withStarterPlayerName(`${STARTER_PLAYER_TOKEN}さん、どうぞ。`, 'Kai', 'Мира')).toBe('Мираさん、どうぞ。');
        expect(withStarterPlayerName('Kai sits. Kaiser does not.', 'Kai', 'Mira')).toBe('Mira sits. Kaiser does not.');
        expect(namesStarterPlayer(`Привет, ${STARTER_PLAYER_TOKEN}`, 'Kai')).toBe(true);
        expect(namesStarterPlayer('Hello, Kai', 'Kai')).toBe(true);
        expect(namesStarterPlayer('Hello, all', 'Kai')).toBe(false);
    });

    it('keys audio and clip URLs by language', () => {
        expect(starterAudioDocId('story')).toBe('story');
        expect(starterAudioDocId('Elda', 'ru')).toBe('ru__Elda');
        expect(starterClipUrl({starterTemplateId: 'tavern', starterClips: {Elda: {voice: 'Kore', version: 7, lang: 'ru'}}}, 'Elda', 'Kore'))
            .toBe('/api/starter-games/tavern/audio/Elda?v=7&lang=ru');
        expect(starterCardLanguages({language: 'en', languages: ['ru', 'ja']})).toEqual(['en', 'ru', 'ja']);
        expect(starterCardLanguages({language: 'en'})).toEqual(['en']);
    });
});

describe('starterTableLine', () => {
    const {starterTableLine} = jest.requireActual('@/app/utils/starter-games');
    it('names the hidden roles in one sentence', () => {
        expect(starterTableLine(8, 2, [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE])).toBe('8 at the table. Among them: 2 werewolves, a doctor and a detective.');
    });
    it('handles one werewolf and no special roles', () => {
        expect(starterTableLine(6, 1, [])).toBe('6 at the table. Among them: a werewolf.');
    });
});

describe('starterGamesByStory', () => {
    const {starterGamesByStory} = require('./starter-games');

    it('gives the newest game of each story, finished or not, and skips form games', () => {
        const games = [
            {id: 'a1', starterTemplateId: 'tavern', createdAt: 1, gameState: 'GAME_OVER'},
            {id: 'a2', starterTemplateId: 'tavern', createdAt: 5},
            {id: 'b1', starterTemplateId: 'space', createdAt: 3, gameState: 'GAME_OVER'},
            {id: 'c1', createdAt: 9},
        ];
        const byStory = starterGamesByStory(games);
        expect(Object.keys(byStory).sort()).toEqual(['space', 'tavern']);
        expect(byStory.tavern.id).toBe('a2');
        expect(byStory.space.id).toBe('b1');
    });

    it('is empty for a guest who has not started', () => {
        expect(starterGamesByStory([])).toEqual({});
    });
});

describe('table sizes', () => {
    const own = {werewolfCount: 1, specialRoles: ['doctor']};

    it('offers the sizes a cast is big enough for', () => {
        expect(starterSizes(7)).toEqual([8]);
        expect(starterSizes(9)).toEqual([8, 10]);
        expect(starterSizes(11)).toEqual([8, 10, 12]);
        expect(starterSizes(5)).toEqual([6]);
    });

    it('deals the size asked for, the smallest for a guest or an unknown size', () => {
        expect(starterSizeFor(12, 11, false)).toBe(12);
        expect(starterSizeFor(12, 11, true)).toBe(8);
        expect(starterSizeFor(10, 7, false)).toBe(8);
        expect(starterSizeFor(undefined, 11, false)).toBe(8);
        expect(starterSizeFor('11', 11, false)).toBe(8);
    });

    it('sets the hidden roles by size', () => {
        expect(starterTable(8, own)).toEqual({werewolfCount: 2, specialRoles: ['doctor', 'detective']});
        expect(starterTable(10, own)).toEqual({werewolfCount: 3, specialRoles: ['doctor', 'detective']});
        expect(starterTable(12, own)).toEqual({werewolfCount: 3, specialRoles: ['doctor', 'detective', 'maniac']});
        expect(starterTable(6, own)).toEqual(own);
    });

    it('finds text that names a character missing from a smaller table', () => {
        const bots = Array.from({length: 11}, (_, i) => ({name: `B${i + 1}`, story: '', intro: ''}));
        expect(starterSizeLeaks({story: 'A quiet town.', bots})).toEqual([]);
        bots[2].intro = 'I came here with B9.';
        bots[8].story = 'B11 owes me money, and B110 does not.';
        expect(starterSizeLeaks({story: 'B10 rings the bell.', bots})).toEqual([
            '8 players: the opening story names B10',
            "8 players: B3's introduction names B9",
            '10 players: the opening story names B10',
            "10 players: B9's story names B11",
        ]);
    });
});
