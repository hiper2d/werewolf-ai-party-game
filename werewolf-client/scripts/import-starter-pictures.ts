import {existsSync, readdirSync, readFileSync} from "fs";
import {join} from "path";
import sharp from "sharp";
import {generateImage} from "@hiper2d/ai-agents/images";
import {db} from "../firebase/server";
import {SCENE_NIGHT_KEY, SCENE_WELCOME_KEY} from "../app/api/game-models";
import {IMAGE_THINKING_LEVEL} from "../app/ai/ai-models";
import {STARTER_GAMES_COLLECTION, starterPictureDocId, StarterTemplate} from "../app/utils/starter-games";

/**
 * Brings a starter template's STORY PICTURES in from files made outside the app (the prompts
 * are in scripts/starter-sources/art-prompts.json). A template may have several: a new game
 * gets one at random as its welcome and night scene (`pickStarterPicture`), and picture 1 is
 * the card picture on the start screen.
 *
 * Files, in one folder: `<templateId>.png` (one picture) or `<templateId>-1.png`,
 * `<templateId>-2.png`, ... (png, jpg, jpeg or webp). Each is cut to 3:2 around its centre
 * and stored as a JPEG. An import REPLACES the template's earlier story pictures. A night
 * version made outside the app is the same name with `-night` (`<templateId>-2-night.png`);
 * a folder with only night files adds them to the stored pictures.
 *
 * Usage (from werewolf-client/, sandbox off):
 *   npx tsx --env-file=.env scripts/import-starter-pictures.ts <templateId> --dir <folder>
 *   npx tsx --env-file=.env scripts/import-starter-pictures.ts <templateId> --nights [n]
 *   npx tsx --env-file=.env scripts/import-starter-pictures.ts <templateId> --list
 *
 * `--nights` draws the night version of every picture that has none (or of picture n only,
 * again when it already has one): one image call each on the platform Google key, with the
 * day picture as the reference; the cost is printed. Until a picture has its night version
 * a game dealt that picture shows picture 1's night, or the template's old night scene.
 *
 * A LIVE template is shown in production the moment this writes: it is refused without
 * `--live`.
 */

const WIDTH = 1280;
const HEIGHT = Math.round(WIDTH * 2 / 3);
/** A Firestore document holds 1 MiB; the picture is stored as base64 in one field. */
const MAX_BASE64 = 900_000;

function arg(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    const value = index >= 0 ? process.argv[index + 1] : undefined;
    return value && !value.startsWith('--') ? value : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function loadTemplate(templateId: string) {
    const ref = db!.collection(STARTER_GAMES_COLLECTION).doc(templateId);
    const doc = await ref.get();
    if (!doc.exists) throw new Error(`No starter template "${templateId}"`);
    const template = {...(doc.data() as Omit<StarterTemplate, 'id'>), id: doc.id};
    if (template.status === 'live' && !flag('live') && !flag('list')) {
        throw new Error(`"${templateId}" is LIVE: this changes what production shows at once. Add --live to do it.`);
    }
    return {ref, template};
}

/** The template's files in the folder: day pictures in order, night versions by picture number. */
function findFiles(dir: string, templateId: string): {days: string[]; nights: Map<number, string>} {
    const days: {n: number; file: string}[] = [];
    const nightFiles: {n: number; file: string}[] = [];
    for (const file of readdirSync(dir)) {
        const match = file.match(/^(.+?)(?:-(\d+))?(-night)?\.(png|jpe?g|webp)$/i);
        if (!match || match[1] !== templateId) continue;
        (match[3] ? nightFiles : days).push({n: match[2] ? Number(match[2]) : 0, file: join(dir, file)});
    }
    days.sort((a, b) => a.n - b.n);
    // A night file belongs to the day file with the same number; with no day files in the
    // folder its number is the stored picture's (no number: picture 1).
    const nights = new Map<number, string>();
    for (const night of nightFiles) {
        const index = days.findIndex(day => day.n === night.n);
        const picture = days.length > 0 ? index + 1 : Math.max(1, night.n);
        if (picture < 1) throw new Error(`${night.file} has no day picture with the same number`);
        nights.set(picture, night.file);
    }
    return {days: days.map(entry => entry.file), nights};
}

async function toStored(input: Buffer): Promise<string> {
    for (const quality of [82, 74, 66]) {
        const jpeg = await sharp(input).resize({width: WIDTH, height: HEIGHT, fit: 'cover', position: 'centre'}).jpeg({quality}).toBuffer();
        const data = jpeg.toString('base64');
        if (data.length <= MAX_BASE64) return data;
    }
    throw new Error('The picture is too large to store even at low quality');
}

async function importPictures(templateId: string, dir: string) {
    if (!existsSync(dir)) throw new Error(`No folder ${dir}`);
    const {ref, template} = await loadTemplate(templateId);
    const {days: files, nights} = findFiles(dir, templateId);
    if (files.length === 0 && nights.size === 0) throw new Error(`No ${templateId}.png or ${templateId}-N.png in ${dir}`);

    const avatars = ref.collection('avatars');
    const now = Date.now();
    const batch = db!.batch();
    const count = files.length > 0 ? files.length : (template.storyPictures ?? 0);
    for (let index = 0; index < files.length; index++) {
        const picture = index + 1;
        const meta = await sharp(files[index]).metadata();
        const data = await toStored(readFileSync(files[index]));
        const doc = {data, mime: 'image/jpeg', createdAt: now};
        batch.set(avatars.doc(starterPictureDocId(SCENE_WELCOME_KEY, picture)), doc);
        if (picture === 1) batch.set(avatars.doc(SCENE_WELCOME_KEY), doc);
        // A new day picture makes an earlier night version of that number wrong.
        if (!nights.has(picture)) batch.delete(avatars.doc(starterPictureDocId(SCENE_NIGHT_KEY, picture)));
        const ratio = (meta.width ?? 0) / (meta.height || 1);
        console.log(`  picture ${picture}: ${files[index]} (${meta.width}x${meta.height}${Math.abs(ratio - 1.5) > 0.02 ? ', NOT 3:2: cut around the centre' : ''}, stored ${Math.round(data.length / 1024)} KB)`);
    }
    for (const [picture, file] of nights) {
        if (picture > count) throw new Error(`${file}: ${templateId} has no picture ${picture}`);
        const doc = {data: await toStored(readFileSync(file)), mime: 'image/jpeg', createdAt: now};
        batch.set(avatars.doc(starterPictureDocId(SCENE_NIGHT_KEY, picture)), doc);
        if (picture === 1) batch.set(avatars.doc(SCENE_NIGHT_KEY), doc);
        console.log(`  picture ${picture} night: ${file}`);
    }
    if (files.length > 0) {
        for (let picture = files.length + 1; picture <= (template.storyPictures ?? 0); picture++) {
            batch.delete(avatars.doc(starterPictureDocId(SCENE_WELCOME_KEY, picture)));
            batch.delete(avatars.doc(starterPictureDocId(SCENE_NIGHT_KEY, picture)));
        }
        batch.update(ref, {storyPictures: files.length});
    }
    await batch.commit();
    console.log(`${templateId}: ${files.length} story picture(s) and ${nights.size} night version(s) stored${files.length > 0 ? '; picture 1 is the card' : ''}. Missing nights: run --nights.`);
}

const NIGHT_PROMPT = `Redraw the reference picture as the SAME place at night. Keep the composition, the camera, every building and object, and the art style exactly as they are; change only the time of day and the mood: deep night, cold moonlight, most lights out, long shadows, ominous, something predatory barely hinted in the dark. No people in close-up. No text anywhere in the image.`;

async function drawNights(templateId: string, only: number | undefined) {
    const {ref, template} = await loadTemplate(templateId);
    const count = template.storyPictures ?? 0;
    if (count === 0) throw new Error(`${templateId} has no story pictures: import them first`);
    if (only !== undefined && (only < 1 || only > count)) throw new Error(`${templateId} has pictures 1..${count}`);
    const keys = (await db!.collection('config').doc('freeTierApiKeys').get()).data() ?? {};
    const apiKey = keys.keys?.GOOGLE_API_KEY ?? keys['keys.GOOGLE_API_KEY'] ?? keys.GOOGLE_API_KEY;
    if (!apiKey) throw new Error('No Google API key in config/freeTierApiKeys');

    const avatars = ref.collection('avatars');
    let spent = 0;
    for (let picture = 1; picture <= count; picture++) {
        if (only !== undefined && picture !== only) continue;
        const nightRef = avatars.doc(starterPictureDocId(SCENE_NIGHT_KEY, picture));
        if (only === undefined && (await nightRef.get()).exists) {
            console.log(`  picture ${picture}: has a night version, kept`);
            continue;
        }
        const day = (await avatars.doc(starterPictureDocId(SCENE_WELCOME_KEY, picture)).get()).data();
        if (!day?.data) throw new Error(`Picture ${picture} is missing`);
        const image = await generateImage(apiKey, NIGHT_PROMPT, "3:2", {
            references: [{label: 'Reference picture, the place by day:', jpeg: Buffer.from(day.data, 'base64')}],
            imageSize: '1K',
            thinkingLevel: IMAGE_THINKING_LEVEL,
        });
        spent += image.costUSD;
        const doc = {data: await toStored(image.buffer), mime: 'image/jpeg', createdAt: Date.now()};
        await nightRef.set(doc);
        if (picture === 1) await avatars.doc(SCENE_NIGHT_KEY).set(doc);
        console.log(`  picture ${picture}: night drawn ($${image.costUSD.toFixed(3)})`);
    }
    console.log(`${templateId}: done. Cost $${spent.toFixed(3)}.`);
}

async function list(templateId: string) {
    const {ref, template} = await loadTemplate(templateId);
    const count = template.storyPictures ?? 0;
    console.log(`${templateId} (${template.status}): ${count} story picture(s)`);
    for (let picture = 1; picture <= count; picture++) {
        const night = await ref.collection('avatars').doc(starterPictureDocId(SCENE_NIGHT_KEY, picture)).get();
        console.log(`  picture ${picture}${picture === 1 ? ' (card)' : ''}: night ${night.exists ? 'yes' : 'NO'}`);
    }
}

async function main() {
    if (!db) throw new Error('Firestore is not initialized');
    const templateId = process.argv[2];
    if (!templateId || templateId.startsWith('--')) throw new Error('Usage: import-starter-pictures.ts <templateId> --dir <folder> | --nights [n] | --list');
    if (flag('list')) return list(templateId);
    if (flag('nights')) {
        const n = arg('nights');
        return drawNights(templateId, n ? Number(n) : undefined);
    }
    const dir = arg('dir');
    if (!dir) throw new Error('--dir <folder> is required');
    return importPictures(templateId, dir);
}

main().then(() => process.exit(0)).catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
