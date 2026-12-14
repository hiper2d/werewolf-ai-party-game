import {existsSync, readdirSync, readFileSync} from "fs";
import {join} from "path";
import sharp from "sharp";
import {db} from "../firebase/server";
import {SCENE_NIGHT_KEY, SCENE_WELCOME_KEY} from "../app/api/game-models";
import {STARTER_GAMES_COLLECTION, starterPictureDocId, StarterTemplate} from "../app/utils/starter-games";

/**
 * Brings a starter template's STORY PICTURES in from files made outside the app (the prompts
 * are in scripts/starter-sources/art-prompts.json). A template has a set of DAY pictures and
 * a separate set of NIGHT pictures (a night picture is not a version of a day picture; the
 * counts may differ): a new game gets one of each at random as its welcome and night scene
 * (`pickStarterPicture`), and day picture 1 is the card picture on the start screen.
 *
 * Files, in one folder (png, jpg, jpeg or webp):
 *   day    `<templateId>-1.png`, `<templateId>-2.png`, ...
 *   night  `<templateId>-night-1.png`, `<templateId>-night-2.png`, ...
 * A set of one may be unnumbered (`<templateId>.png`, `<templateId>-night.png`); an
 * unnumbered file next to numbered ones of its set is a leftover and is skipped. Each
 * picture is cut to 3:2 around its centre and stored as a JPEG. An import REPLACES the set
 * it brings (a folder with no night files leaves the stored nights alone, and the reverse).
 *
 * Usage (from werewolf-client/, sandbox off):
 *   npx tsx --env-file=.env scripts/import-starter-pictures.ts <templateId>  --dir <folder> [--add] [--dry-run]
 *   npx tsx --env-file=.env scripts/import-starter-pictures.ts <templateId> --list
 *
 * `--add` keeps the scenes drawn with the template's art styles in the set (a game gets a
 * story picture or its style's scene, equally likely) and leaves the card picture alone.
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

async function loadTemplate(templateId: string, writing: boolean) {
    const ref = db!.collection(STARTER_GAMES_COLLECTION).doc(templateId);
    const doc = await ref.get();
    if (!doc.exists) throw new Error(`No starter template "${templateId}"`);
    const template = {...(doc.data() as Omit<StarterTemplate, 'id'>), id: doc.id};
    if (writing && template.status === 'live' && !flag('live')) {
        throw new Error(`"${templateId}" is LIVE: this changes what production shows at once. Add --live to do it.`);
    }
    return {ref, template};
}

/** The template's files in the folder, each set in picture order. */
function findFiles(dir: string, templateId: string): {days: string[]; nights: string[]; skipped: string[]} {
    const sets: Record<'day' | 'night', {n: number; file: string}[]> = {day: [], night: []};
    for (const file of readdirSync(dir).sort()) {
        const match = file.match(/^(.+?)(-night)?(?:-(\d+))?\.(png|jpe?g|webp)$/i);
        if (!match || match[1] !== templateId) continue;
        sets[match[2] ? 'night' : 'day'].push({n: match[3] ? Number(match[3]) : 0, file: join(dir, file)});
    }
    const skipped: string[] = [];
    const ordered = (set: {n: number; file: string}[]) => {
        const numbered = set.filter(entry => entry.n > 0);
        if (numbered.length > 0) skipped.push(...set.filter(entry => entry.n === 0).map(entry => entry.file));
        return (numbered.length > 0 ? numbered : set).sort((a, b) => a.n - b.n).map(entry => entry.file);
    };
    return {days: ordered(sets.day), nights: ordered(sets.night), skipped};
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
    const dryRun = flag('dry-run');
    // --add: the scenes drawn with the art styles stay in the set and the card is not replaced.
    const add = flag('add');
    const {ref, template} = await loadTemplate(templateId, !dryRun);
    const {days, nights, skipped} = findFiles(dir, templateId);
    if (days.length === 0 && nights.length === 0) throw new Error(`No ${templateId}-N.png or ${templateId}-night-N.png in ${dir}`);
    for (const file of skipped) console.log(`  skipped (unnumbered next to numbered ones): ${file}`);

    const avatars = ref.collection('avatars');
    const now = Date.now();
    // One picture per write: a batch of them would pass the 10 MiB request limit.
    const writes: {id: string; data: {data: string; mime: string; createdAt: number} | null}[] = [];
    const update: Record<string, number> = {};
    for (const [label, sceneKey, files, field, stored] of [
        ['day', SCENE_WELCOME_KEY, days, 'storyPictures', template.storyPictures ?? 0],
        ['night', SCENE_NIGHT_KEY, nights, 'storyNights', template.storyNights ?? 0],
    ] as [string, string, string[], 'storyPictures' | 'storyNights', number][]) {
        if (files.length === 0) continue;
        for (let index = 0; index < files.length; index++) {
            const picture = index + 1;
            const meta = await sharp(files[index]).metadata();
            const doc = {data: await toStored(readFileSync(files[index])), mime: 'image/jpeg', createdAt: now};
            writes.push({id: starterPictureDocId(sceneKey, picture), data: doc});
            if (picture === 1 && !add) writes.push({id: sceneKey, data: doc});
            const ratio = (meta.width ?? 0) / (meta.height || 1);
            console.log(`  ${label} ${picture}: ${files[index]} (${meta.width}x${meta.height}${Math.abs(ratio - 1.5) > 0.02 ? ', NOT 3:2: cut around the centre' : ''}, stored ${Math.round(doc.data.length / 1024)} KB)`);
        }
        for (let picture = files.length + 1; picture <= stored; picture++) writes.push({id: starterPictureDocId(sceneKey, picture), data: null});
        update[field] = files.length;
    }
    if (dryRun) {
        console.log(`${templateId}: dry run, nothing written (${days.length} day, ${nights.length} night).`);
        return;
    }
    for (const write of writes) {
        if (write.data) await avatars.doc(write.id).set(write.data);
        else await avatars.doc(write.id).delete();
    }
    await ref.update({...update, storyPicturesWithStyle: add, ...(add || days.length === 0 ? {} : {picturesAt: now})});
    console.log(`${templateId}: ${days.length} day and ${nights.length} night picture(s) stored${add ? '; the style scenes stay in the set, the card is unchanged' : days.length > 0 ? '; day 1 is the card' : ''}.`);
}

async function list(templateId: string) {
    const {template} = await loadTemplate(templateId, false);
    console.log(`${templateId} (${template.status}): ${template.storyPictures ?? 0} day, ${template.storyNights ?? 0} night story picture(s)`);
}

async function main() {
    if (!db) throw new Error('Firestore is not initialized');
    const templateId = process.argv[2];
    if (!templateId || templateId.startsWith('--')) throw new Error('Usage: import-starter-pictures.ts <templateId> --dir <folder> [--dry-run] | --list');
    if (flag('list')) return list(templateId);
    const dir = arg('dir');
    if (!dir) throw new Error('--dir <folder> is required');
    return importPictures(templateId, dir);
}

main().then(() => process.exit(0)).catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
