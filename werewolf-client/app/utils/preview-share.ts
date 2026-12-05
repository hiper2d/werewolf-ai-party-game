import type {BotPreview, GamePreviewWithGeneratedBots} from "@/app/api/game-models";
import {playerNameKey, sanitizePlayerName} from "@/app/utils/name-utils";
import {replacePlaceholderName} from "@/app/utils/starter-games";

/**
 * SHARED PREVIEW (docs/plan-multiplayer.md, "C. Joining at the preview"): friends take
 * places in a saved preview BEFORE the game exists, and each writes their own character's
 * name, story and voice. This file is the pure part: the shapes and the rules. Storage and
 * the actions are in `app/api/preview-share-actions.ts`.
 *
 * A CLAIM is one friend's place: a slot (the index of a character in the preview's cast)
 * and the name, story and voice that friend wrote. Claims are stored BESIDE the host's
 * preview, never inside it: the host's form saves its whole state every few seconds and
 * would overwrite a friend's edit. The preview everybody sees and the game that is made
 * from it are always `applyClaims(host's preview, claims)`, so a regenerated cast replaces
 * only the unclaimed characters.
 */

/** What a player writes about their own character. */
export interface ClaimedCharacter {
    slot: number;
    name: string;
    story: string;
    voice: string;
    voiceStyle?: string;
}

/** A friend's place, as stored on the draft (keyed by the account's Firebase uid). */
export interface PreviewClaim extends ClaimedCharacter {
    email: string;
    joinedAt: number;
}

/** One character as a player at the preview sees it. No models: those are the host's. */
export interface SharedCastMember {
    slot: number;
    name: string;
    story: string;
    gender: 'male' | 'female';
    voice: string;
    voiceStyle?: string;
    /** A person plays this character. */
    taken: boolean;
    /** That person is the viewer. */
    mine: boolean;
}

/** The preview as cut for one account at the table (the host included). */
export interface SharedPreviewView {
    draftId: string;
    theme: string;
    language: string;
    voiceProvider: string;
    scene: string;
    /** The host's own character. */
    hostName: string;
    cast: SharedCastMember[];
    /** The viewer runs this preview. */
    host: boolean;
    /** The game was created from the preview: every page goes there. */
    gameId?: string;
}

/**
 * The preview with every claim written over its slot. A claimed character takes the
 * player's name, story and voice; when the name differs from the one the host's preview has
 * for the slot, that name is replaced (whole words) in the opening story and in every
 * other character's story, because the stories mention each other by name.
 */
export function applyClaims<P extends Pick<GamePreviewWithGeneratedBots, 'scene' | 'bots'>>(preview: P, claims: ClaimedCharacter[]): P {
    const live = claims.filter(claim => Number.isInteger(claim.slot) && claim.slot >= 0 && claim.slot < preview.bots.length);
    if (live.length === 0) return preview;
    const bySlot = new Map(live.map(claim => [claim.slot, claim]));
    const renames = live
        .map(claim => ({from: preview.bots[claim.slot].name, to: claim.name, slot: claim.slot}))
        .filter(rename => rename.from && rename.to && rename.from !== rename.to);
    const renamed = (text: string, exceptSlot?: number) =>
        renames.reduce((out, rename) => rename.slot === exceptSlot ? out : replacePlaceholderName(out, rename.from, rename.to), text);
    const bots = preview.bots.map((bot, slot): BotPreview => {
        const claim = bySlot.get(slot);
        if (!claim) return {...bot, story: renamed(bot.story)};
        return {
            ...bot,
            name: claim.name,
            // The player's own words: only the OTHER players' renames apply to them.
            story: renamed(claim.story, slot),
            voice: claim.voice || bot.voice,
            // A provider without voice directions has none on any character.
            ...(bot.voiceStyle !== undefined ? {voiceStyle: claim.voiceStyle ?? bot.voiceStyle} : {}),
        };
    });
    return {...preview, scene: renamed(preview.scene), bots};
}

/**
 * The claims that still fit a cast of `botCount`. The host may regenerate with fewer
 * players: a claim past the end moves to the last free place, and one with no place left
 * is dropped (`dropped`, by uid).
 */
export function fitClaims(claims: Record<string, PreviewClaim>, botCount: number): {claims: Record<string, PreviewClaim>; dropped: string[]; changed: boolean} {
    const fitted: Record<string, PreviewClaim> = {};
    const dropped: string[] = [];
    const used = new Set<number>();
    const entries = Object.entries(claims).sort(([, a], [, b]) => a.joinedAt - b.joinedAt);
    const homeless: [string, PreviewClaim][] = [];
    for (const [uid, claim] of entries) {
        if (Number.isInteger(claim.slot) && claim.slot >= 0 && claim.slot < botCount && !used.has(claim.slot)) {
            fitted[uid] = claim;
            used.add(claim.slot);
        } else {
            homeless.push([uid, claim]);
        }
    }
    for (const [uid, claim] of homeless) {
        let slot = botCount - 1;
        while (slot >= 0 && used.has(slot)) slot--;
        if (slot < 0) {
            dropped.push(uid);
            continue;
        }
        fitted[uid] = {...claim, slot};
        used.add(slot);
    }
    return {claims: fitted, dropped, changed: homeless.length > 0};
}

/** A place nobody plays, for a general link: one at random. Null when the table is full. */
export function freeSlot(botCount: number, claims: Record<string, PreviewClaim>, wanted: number | null, rng: () => number = Math.random): number | null {
    const used = new Set(Object.values(claims).map(claim => claim.slot));
    if (wanted !== null) {
        return Number.isInteger(wanted) && wanted >= 0 && wanted < botCount && !used.has(wanted) ? wanted : null;
    }
    const free = Array.from({length: botCount}, (_, slot) => slot).filter(slot => !used.has(slot));
    return free.length > 0 ? free[Math.floor(rng() * free.length)] : null;
}

/**
 * Why a player may not take this name, or null. Names are identifiers: one word of letters
 * and digits, and unique at the whole table.
 */
export function claimNameError(name: string, slot: number, hostName: string, castNames: string[]): string | null {
    const clean = sanitizePlayerName(name);
    if (!clean || clean !== name) return 'A name is one word of letters and digits.';
    const key = playerNameKey(name);
    if (key === playerNameKey(hostName) || castNames.some((other, index) => index !== slot && playerNameKey(other) === key)) {
        return `Somebody at this table is already called ${name}.`;
    }
    return null;
}

/** The preview as one account sees it. `preview` is the host's; the claims are applied here. */
export function sharedPreviewView(
    draftId: string,
    preview: GamePreviewWithGeneratedBots,
    claims: Record<string, PreviewClaim>,
    viewerUid: string,
    host: boolean,
    gameId?: string,
): SharedPreviewView {
    const applied = applyClaims(preview, Object.values(claims));
    const slotOf = new Map(Object.entries(claims).map(([uid, claim]) => [claim.slot, uid]));
    return {
        draftId,
        theme: preview.theme,
        language: preview.language ?? 'en',
        voiceProvider: preview.voiceProvider,
        scene: applied.scene,
        hostName: preview.name,
        cast: applied.bots.map((bot, slot) => ({
            slot,
            name: bot.name,
            story: bot.story,
            gender: bot.gender,
            voice: bot.voice,
            ...(bot.voiceStyle !== undefined ? {voiceStyle: bot.voiceStyle} : {}),
            taken: slotOf.has(slot),
            mine: slotOf.get(slot) === viewerUid,
        })),
        host,
        ...(gameId ? {gameId} : {}),
    };
}

/** The claimed characters of a view, as the host's form writes them over its own state. */
export function claimedCharactersOf(view: Pick<SharedPreviewView, 'cast'>): ClaimedCharacter[] {
    return view.cast.filter(member => member.taken).map(({slot, name, story, voice, voiceStyle}) => ({
        slot, name, story, voice, ...(voiceStyle !== undefined ? {voiceStyle} : {}),
    }));
}

/** The live view's document id: the same collection and id rule as a game's views. */
export const previewViewKey = (draftId: string) => `preview-${draftId}`;
