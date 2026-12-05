import {firestore} from 'firebase-admin';
import {db} from '@/firebase/server';
import {logger} from '@/app/utils/logger';
import {GAME_VIEWS_COLLECTION, gameViewDocId} from '@/app/api/game-live';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';
import {parsePreviewDraft, PREVIEW_DRAFT_TTL_MS} from '@/app/utils/preview-drafts';
import {fitClaims, PreviewClaim, previewViewKey, sharedPreviewView} from '@/app/utils/preview-share';
import type {GamePreviewWithGeneratedBots} from '@/app/api/game-models';

/**
 * Storage of a SHARED PREVIEW (app/utils/preview-share.ts). NOT a 'use server' file: these
 * are called by the actions (`preview-share-actions.ts`, `preview-draft-actions.ts`,
 * `createGame`), which have already decided who is asking.
 *
 * A shared draft carries, beside the host's preview: `shareToken` (the link's secret),
 * `claims` (uid -> the friend's place and words), `memberEmails` (the array the joiner's
 * game list is found by) and `removed` (uids the host removed: their link stops working).
 *
 * LIVE: every account at the preview listens to its own document, exactly as at a game's
 * table (`gameViews/preview-{draftId}__{uid}`, the same rule in firestore.rules), holding
 * the preview as cut for that account. Written on every change, read with no server call.
 */
export const PREVIEWS_COLLECTION = 'gamePreviews';

export interface SharedDraft {
    ownerEmail: string;
    preview: GamePreviewWithGeneratedBots;
    shareToken: string | null;
    claims: Record<string, PreviewClaim>;
    removed: string[];
}

/** The stored draft document as the sharing code reads it, or null when it is not a preview. */
export function sharedDraftOf(data: FirebaseFirestore.DocumentData | undefined): SharedDraft | null {
    const payload = parsePreviewDraft(data?.data);
    if (!data || !payload || typeof data.ownerEmail !== 'string') return null;
    return {
        ownerEmail: data.ownerEmail,
        preview: payload.preview,
        shareToken: typeof data.shareToken === 'string' ? data.shareToken : null,
        claims: fitClaims((data.claims ?? {}) as Record<string, PreviewClaim>, payload.preview.bots.length).claims,
        removed: Array.isArray(data.removed) ? data.removed : [],
    };
}

/** The fields that follow from the claims, for a write. */
export function claimFields(claims: Record<string, PreviewClaim>) {
    return {claims, memberEmails: Object.values(claims).map(claim => claim.email)};
}

/**
 * Every account at the preview gets its view. `gone`: uids whose view is deleted (removed
 * by the host, or left), which is how their open page learns of it. Best effort.
 */
export async function publishPreview(draftId: string, draft: SharedDraft, options: {gone?: string[]; gameId?: string} = {}): Promise<void> {
    if (!db) return;
    try {
        const v = Date.now();
        const expireAt = firestore.Timestamp.fromMillis(v + PREVIEW_DRAFT_TTL_MS);
        const key = previewViewKey(draftId);
        const hostUid = firebaseUidForEmail(draft.ownerEmail);
        const viewers = [{uid: hostUid, host: true}, ...Object.keys(draft.claims).map(uid => ({uid, host: false}))];
        await Promise.all([
            ...viewers.map(({uid, host}) => db!.collection(GAME_VIEWS_COLLECTION).doc(gameViewDocId(key, uid)).set({
                uid, gameId: key, v,
                seq: firestore.FieldValue.increment(1),
                preview: JSON.stringify(sharedPreviewView(draftId, draft.preview, draft.claims, uid, host, options.gameId)),
                expireAt,
            }, {merge: true})),
            ...(options.gone ?? []).map(uid => db!.collection(GAME_VIEWS_COLLECTION).doc(gameViewDocId(key, uid)).delete()),
        ]);
    } catch (error: any) {
        logger.warn('Could not write the live views of a preview', {draftId, error: error?.message});
    }
}

/** The draft is removed with no game made from it: nobody has anything to listen to. */
export async function deletePreviewViews(draftId: string): Promise<void> {
    try {
        const views = await db?.collection(GAME_VIEWS_COLLECTION).where('gameId', '==', previewViewKey(draftId)).get();
        await Promise.all((views?.docs ?? []).map(doc => doc.ref.delete()));
    } catch (error: any) {
        logger.warn('Could not delete the live views of a preview', {draftId, error: error?.message});
    }
}

const DRAFT_ID = /^[A-Za-z0-9]{10,40}$/;
export const isDraftId = (value: unknown): value is string => typeof value === 'string' && DRAFT_ID.test(value);

/**
 * The claims of the host's own shared draft, for `createGame`: the game is made from the
 * preview with them applied, and each becomes a seat. Empty for a draft that is not shared,
 * not the caller's, or gone.
 */
export async function claimsForCreate(draftId: string | undefined, ownerEmail: string): Promise<Record<string, PreviewClaim>> {
    if (!db || !isDraftId(draftId)) return {};
    const snap = await db.collection(PREVIEWS_COLLECTION).doc(draftId).get();
    const draft = sharedDraftOf(snap.data());
    return draft && draft.ownerEmail === ownerEmail ? draft.claims : {};
}

/**
 * The game exists: every page at the preview is sent to it, and the draft is gone. The
 * views stay (they carry the game's id) and expire on their own.
 */
export async function closeSharedPreview(draftId: string, ownerEmail: string, gameId: string): Promise<void> {
    if (!db || !isDraftId(draftId)) return;
    try {
        const ref = db.collection(PREVIEWS_COLLECTION).doc(draftId);
        const draft = sharedDraftOf((await ref.get()).data());
        if (!draft || draft.ownerEmail !== ownerEmail) return;
        await publishPreview(draftId, draft, {gameId});
        await ref.delete();
    } catch (error: any) {
        logger.warn('Could not close a shared preview', {draftId, gameId, error: error?.message});
    }
}
