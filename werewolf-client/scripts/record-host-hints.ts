/**
 * Records the Host's hint lines (app/games/[id]/helper-hints.ts) in his voice, once, into
 * `public/host-voice/`: English as `<hintId>.mp3`, every other game language as
 * `<code>/<hintId>.mp3` from the translated lines (helper-hints-locales.ts).
 *
 * The voice is the one of the videos: ElevenLabs "George", pitched down 15% with a hall
 * echo (ffmpeg, which must be installed). The key is `EL_K`; it lives in the video
 * project's .env, not in this one:
 *
 *   npx tsx --env-file=../../simona-ai-computer-operator/.env scripts/record-host-hints.ts
 *       [--language ja | all] [--hint introduce] [--force] [--dry-run]
 *
 * Without --language it records English only. A file that exists is kept unless --force.
 * `--notices` records his free-limit lines and warnings instead (HOST_SPEND_VOICE and
 * HOST_SPEND_WARNING_VOICE in
 * app/utils/host-spend-notice.ts, English only, `public/host-voice/limit-*.mp3`).
 * A reworded line needs --force for that hint, and the catalog's `audio` address a new
 * `?v=` so browsers drop the old file.
 */
import {execFileSync} from 'child_process';
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {HELPER_HINTS} from '../app/games/[id]/helper-hints';
import {HINT_LOCALES} from '../app/games/[id]/helper-hints-locales';
import {HOST_SPEND_VOICE, HOST_SPEND_WARNING_VOICE} from '../app/utils/host-spend-notice';

const VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb'; // George
const MODEL = 'eleven_turbo_v2_5'; // multilingual: takes a language code
const TREATMENT = 'asetrate=44100*0.85,aresample=44100,aecho=0.8:0.7:40:0.3,apad=pad_dur=0.6';
const OUT = join(__dirname, '..', 'public', 'host-voice');

const arg = (name: string): string | undefined => {
    const at = process.argv.indexOf(`--${name}`);
    return at > 0 ? process.argv[at + 1] : undefined;
};

async function record(text: string, language: string, file: string): Promise<void> {
    const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: {'xi-api-key': process.env.EL_K!, 'Content-Type': 'application/json'},
        body: JSON.stringify({
            text, model_id: MODEL, language_code: language,
            voice_settings: {stability: 0.4, similarity_boost: 0.75, style: 0.5},
        }),
    });
    if (!response.ok) throw new Error(`ElevenLabs ${response.status}: ${(await response.text()).slice(0, 200)}`);
    const raw = join(mkdtempSync(join(tmpdir(), 'host-voice-')), 'raw.mp3');
    writeFileSync(raw, Buffer.from(await response.arrayBuffer()));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-af', TREATMENT, '-ac', '1', '-b:a', '64k', file]);
}

async function main() {
    if (!process.env.EL_K) throw new Error('EL_K is not set (see the header of this script)');
    const force = process.argv.includes('--force');
    const dryRun = process.argv.includes('--dry-run');
    const only = arg('hint');
    if (process.argv.includes('--notices')) {
        let made = 0;
        for (const {line, audio} of [...Object.values(HOST_SPEND_VOICE), ...Object.values(HOST_SPEND_WARNING_VOICE)]) {
            const file = join(__dirname, '..', 'public', audio.split('?')[0]);
            if (existsSync(file) && !force) continue;
            console.log(`${audio}: ${line}`);
            if (dryRun) continue;
            await record(line, 'en', file);
            made += 1;
        }
        console.log(dryRun ? 'dry run: nothing recorded' : `recorded ${made} file(s)`);
        return;
    }
    const wanted = arg('language') ?? 'en';
    const languages = wanted === 'all' ? ['en', ...Object.keys(HINT_LOCALES)] : [wanted];
    let made = 0;
    for (const language of languages) {
        if (language !== 'en' && !HINT_LOCALES[language]) throw new Error(`No hint lines for language "${language}"`);
        const dir = language === 'en' ? OUT : join(OUT, language);
        mkdirSync(dir, {recursive: true});
        for (const hint of HELPER_HINTS) {
            if (!hint.host || (only && hint.id !== only)) continue;
            const text = language === 'en' ? hint.host.line : HINT_LOCALES[language].lines[hint.id];
            const file = join(dir, `${hint.id}.mp3`);
            if (existsSync(file) && !force) continue;
            console.log(`${language}/${hint.id}: ${text}`);
            if (dryRun) continue;
            await record(text, language, file);
            made += 1;
        }
    }
    console.log(dryRun ? 'dry run: nothing recorded' : `recorded ${made} file(s)`);
}

main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
