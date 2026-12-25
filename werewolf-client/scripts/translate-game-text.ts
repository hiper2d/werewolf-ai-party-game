/**
 * Fills the locales of the two text sets from their English source with a strong model:
 *   game  app/ai/game-text  the Game Master's fixed lines in the chat
 *   ui    app/i18n          the new-game form and preview, the role cards, the rules page
 * then validates every line the way the
 * locale test does. Run it after adding or editing an English line; the test tells you to.
 *
 * By default it translates only what the test would flag: keys missing from a file, and keys
 * whose stored source hash no longer matches the English line. Existing good lines are kept,
 * so a hand edit of a JSON survives a re-run.
 *
 *   npx tsx --env-file=.env scripts/translate-game-text.ts                 # both sets, all languages, missing + stale keys
 *   npx tsx --env-file=.env scripts/translate-game-text.ts --set ui        # one set
 *   npx tsx --env-file=.env scripts/translate-game-text.ts --language zh,ja
 *   npx tsx --env-file=.env scripts/translate-game-text.ts --force         # re-translate everything
 *   npx tsx --env-file=.env scripts/translate-game-text.ts --dry-run       # print, write nothing
 *   npx tsx --env-file=.env scripts/translate-game-text.ts --model CLAUDE_SONNET
 *
 * Cost: a whole language is one call of ~3k output tokens for `game`; all 13 on Opus is under
 * a dollar. `ui` is several times longer and goes in batches.
 * The platform keys come from Firestore (config/freeTierApiKeys), so the sandbox must be off.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import { getFreeTierApiKeys } from '../app/api/free-tier-actions';
import { AgentFactory } from '../app/ai/agent-factory';
import { configureStoryAgent, LLM_CONSTANTS } from '../app/ai/ai-models';
import { GAME_LANGUAGES, gameLanguageName } from '../app/ai/game-language';
import { GAME_TEXT_EN, GAME_TEXT_KEYS, lineHash, placeholdersOf } from '../app/ai/game-text/en';
import { UI_TEXT_EN } from '../app/i18n/en';

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i > -1 ? args[i + 1] : undefined; };
const FORCE = args.includes('--force');
const DRY = args.includes('--dry-run');
const MODEL_KEY = flag('--model') ?? 'CLAUDE_OPUS';
const LANGUAGES = (flag('--language')?.split(',').map(s => s.trim()).filter(Boolean))
    ?? GAME_LANGUAGES.map(l => l.code).filter(code => code !== 'en');
/** Keys per model call. */
const BATCH = 30;

interface Locale { language: string; lines: Record<string, string>; sources: Record<string, string> }
interface TextSet { name: string; dir: string; english: Record<string, string>; prompt: string }

const GAME_PROMPT = `\
You translate the fixed lines a Werewolf party game's Game Master posts in the chat: phase headers, vote results, role reveals, rule reminders. Players read your lines as the game's own voice, so they must read as if written by a native game master, not translated.

Rules:
- Natural, idiomatic, the register of a game master addressing players. Not a word-for-word gloss.
- Keep every {placeholder} exactly as it is (same spelling, same braces). It is filled at runtime with a player's name, a number or a role name. Every placeholder of the English line must appear exactly once in yours.
- vote_line_one and vote_line_many differ only in grammatical number. In a language where a count takes no plural form (Chinese, Japanese, Korean, Turkish after a numeral) translate both to the same text — and keep {count} in both; never replace it with a numeral or a word.
- Keep the emoji and the markdown markers (**bold**, *italics*, • bullets, line breaks) in place.
- Role names: use the term that language's own edition of the Werewolf game uses for the werewolf, the doctor, the detective, the maniac and the villager, and use the same term for a role in every line. Be careful with neighbouring languages: the Chinese term is 狼人 and the Japanese is 人狼 — never mix them.
- Return a JSON object with exactly the requested keys, each value the translated line. No extra keys, no commentary.`;

const UI_PROMPT = `\
You translate the interface of a website where one person plays the party game Werewolf with AI characters: the form that creates a game, the preview of its cast, the role cards and the rules page. Your text must read as if a native product writer wrote it, not translated.

Rules:
- Natural and idiomatic. Address the player the way games in that language usually do (informal where that is usual), the same way in every line.
- Keep labels, buttons and tab names as short as the English: they sit in narrow places. Keep placeholders of input fields as examples a native speaker would write.
- Keep every {placeholder} exactly as it is, each exactly once. {count} and the other numbers can be ANY number: where the noun's form depends on it (Russian, Ukrainian, Polish and others), word the line so it is right for every number, such as "Игроков: {count}" for "{count} players". This applies to keys ending in _many too.
- {name} is a character's name in any script: never inflect it or attach an ending or a particle to it that depends on it; word the line around it.
- Where one line quotes a button or a label of the same set (Invite friends, Free, Paid), use the same words you use for that button. Free and Paid are the two plans' names: translate them in the way that reads as a plan's name and use it everywhere.
- Role names, the day, the night and the Game Master: use the terms in the glossary, capitalised as the language does in a title or a sentence.
- Keep emoji, symbols (·, ✓, …) and dashes where they are. No markdown.
- Return a JSON object with exactly the requested keys, each value the translated line. No extra keys, no commentary.`;

const SETS: TextSet[] = [
    { name: 'game', dir: join(__dirname, '..', 'app', 'ai', 'game-text', 'locales'), english: GAME_TEXT_EN, prompt: GAME_PROMPT },
    { name: 'ui', dir: join(__dirname, '..', 'app', 'i18n', 'locales'), english: UI_TEXT_EN, prompt: UI_PROMPT },
].filter(set => !flag('--set') || set.name === flag('--set'));

function readLocale(set: TextSet, code: string): Locale {
    const file = join(set.dir, `${code}.json`);
    if (!existsSync(file)) return { language: code, lines: {}, sources: {} };
    return JSON.parse(readFileSync(file, 'utf8')) as Locale;
}

function writeLocale(set: TextSet, locale: Locale): void {
    // Keys in English-source order so diffs read top to bottom.
    const ordered = (map: Record<string, string>) =>
        Object.fromEntries(Object.keys(set.english).filter(key => key in map).map(key => [key, map[key]]));
    const body = { language: locale.language, lines: ordered(locale.lines), sources: ordered(locale.sources) };
    mkdirSync(set.dir, { recursive: true });
    writeFileSync(join(set.dir, `${locale.language}.json`), JSON.stringify(body, null, 2) + '\n');
}

const fits = (line: unknown, english: string): line is string =>
    typeof line === 'string' && line.trim() !== '' && placeholdersOf(line).join(',') === placeholdersOf(english).join(',');

function keysToTranslate(set: TextSet, locale: Locale): string[] {
    return Object.keys(set.english).filter(key =>
        FORCE || !fits(locale.lines[key], set.english[key]) || locale.sources[key] !== lineHash(set.english[key]));
}

/** The Game Master's own words for the roles, so the form and the rules use the same ones. */
function glossary(code: string): string {
    const lines = readLocale({ name: 'game', dir: join(__dirname, '..', 'app', 'ai', 'game-text', 'locales'), english: GAME_TEXT_EN, prompt: '' }, code).lines;
    return JSON.stringify(Object.fromEntries(GAME_TEXT_KEYS.filter(key => key.startsWith('role_') || key === 'night_intro' || key === 'night_briefing').map(key => [GAME_TEXT_EN[key], lines[key]])), null, 2);
}

async function translate(set: TextSet, code: string, keys: string[], locale: Locale, apiKeys: Record<string, string>): Promise<Record<string, string>> {
    const model = (LLM_CONSTANTS as Record<string, string>)[MODEL_KEY];
    if (!model) throw new Error(`Unknown model constant ${MODEL_KEY}`);
    const agent = AgentFactory.createAgent('Game Master', set.prompt, model, apiKeys, false);
    agent.userId = 'hiper2d@gmail.com';
    configureStoryAgent(agent);
    const schema = z.object(Object.fromEntries(keys.map(key => [key, z.string()])) as Record<string, z.ZodString>);
    const requested = Object.fromEntries(keys.map(key => [key, set.english[key]]));
    const context = Object.fromEntries(Object.keys(set.english).filter(key => !keys.includes(key))
        // The translation where there is one: it is what the new lines must agree with.
        .map(key => [key, set.name === 'ui' && locale.lines[key] ? `${set.english[key]} => ${locale.lines[key]}` : set.english[key]]));
    const [raw, , usage] = await agent.askWithZodSchema(schema, [{
        role: 'user',
        content: `Translate into ${gameLanguageName(code)}.${set.name === 'ui' ? `\n\nGlossary (the game's own terms):\n${glossary(code)}` : ''}\n\nLines to translate (English):\n${JSON.stringify(requested, null, 2)}` +
            (Object.keys(context).length ? `\n\nThe other lines of the same set, for consistency of terms (do NOT return these):\n${JSON.stringify(context, null, 2)}` : ''),
    }]);
    console.log(`  ${set.name} ${code}: ${keys.length} lines, $${usage?.costUSD?.toFixed(4) ?? '?'}, ${usage?.outputTokens ?? '?'} out`);
    return raw as Record<string, string>;
}

async function main() {
    const unknown = LANGUAGES.filter(code => !GAME_LANGUAGES.some(l => l.code === code) || code === 'en');
    if (unknown.length) throw new Error(`Not a non-English game language: ${unknown.join(', ')}`);
    if (!SETS.length) throw new Error(`Unknown set ${flag('--set')} (game or ui)`);
    const apiKeys = await getFreeTierApiKeys();
    let problems = 0;

    const run = async (set: TextSet, code: string) => {
        const locale = readLocale(set, code);
        const all = keysToTranslate(set, locale);
        if (all.length === 0) {
            console.log(`  ${set.name} ${code}: up to date`);
            return;
        }
        for (let from = 0; from < all.length; from += BATCH) {
            const keys = all.slice(from, from + BATCH);
            const translated = await translate(set, code, keys, locale, apiKeys);
            for (const key of keys) {
                const line = translated[key];
                if (!fits(line, set.english[key])) {
                    problems++;
                    console.log(`  ${set.name} ${code}: REJECTED ${key} -> ${JSON.stringify(line)} (placeholders ${placeholdersOf(set.english[key]).join(',') || 'none'} expected)`);
                    continue;
                }
                locale.lines[key] = line.trim();
                locale.sources[key] = lineHash(set.english[key]);
            }
            if (DRY) {
                for (const key of keys) console.log(`    ${key}: ${locale.lines[key]}`);
            } else {
                writeLocale(set, locale);
            }
        }
    };
    // The languages are independent files; the batches of one language follow each other.
    for (const set of SETS) {
        const results = await Promise.allSettled(LANGUAGES.map(code => run(set, code)));
        results.forEach((result, index) => {
            if (result.status === 'rejected') {
                problems++;
                console.error(`  ${set.name} ${LANGUAGES[index]}: FAILED`, result.reason?.message ?? result.reason);
            }
        });
    }
    if (problems) {
        console.log(`\n${problems} problem(s) — run again for those keys (they are still missing) or edit the JSON by hand.`);
        process.exit(1);
    }
    console.log(DRY ? '\n(dry run, nothing written)' : '\nDone. Run `npx jest app/ai/game-text app/i18n` to confirm every locale is complete.');
}

main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
