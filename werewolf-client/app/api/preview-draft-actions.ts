'use server'

import {auth} from "@/auth";
import {db} from "@/firebase/server";
import {isGuestEmail} from "@/app/utils/guest";
import {logger} from "@/app/utils/logger";
import {getDraftState} from "@/app/utils/avatar-drafts";
import {SCENE_WELCOME_KEY} from "@/app/api/game-models";
import {
    castKeyOf,
    parsePreviewDraft,
    previewCastKey,
    PREVIEW_DRAFT_TTL_MS,
    PreviewDraftPayload,
    previewDraftsToEvict,
    PreviewDraftSummary,
    previewDraftSummaryFields,
    serializePreviewDraft,
} from "@/app/utils/preview-drafts";
import {applyClaims, fitClaims, PreviewClaim} from "@/app/utils/preview-share";
import {claimFields, deletePreviewViews, publishPreview, sharedDraftOf} from "@/app/api/preview-share";

/**
 * Saved previews (app/utils/preview-drafts.ts): the new-game form's generated preview, kept
 * in `gamePreviews/{id}` so a reload or another device finds it. Every call acts on the
 * session's own drafts only; a draft id from someone else reads as "not found". Results are
 * values, never thrown errors: a failed save must not break the form.
 */

const COLLECTION = 'gamePreviews';

async function sessionEmail(): Promise<string | null> {
    const session = await auth();
    const email = session?.user?.email;
    // A guest (app/utils/guest.ts) has no form, so no drafts.
    return email && !isGuestEmail(email) ? email : null;
}

export type SavePreviewDraftResult = { ok: true; id: string } | { ok: false; error: string };

/**
 * Save a preview: a new draft when `draftId` is null, otherwise that draft's new content.
 * An id that no longer exists (the game was created from it, or it was removed in another
 * tab) is NOT written again: the result is an error and the form stops saving.
 */
export async function savePreviewDraft(draftId: string | null, payload: PreviewDraftPayload): Promise<SavePreviewDraftResult> {
    try {
        const email = await sessionEmail();
        if (!email || !db) {
            return {ok: false, error: 'Not signed in'};
        }
        const data = serializePreviewDraft(payload);
        if (!data) {
            return {ok: false, error: 'This preview cannot be saved'};
        }
        const now = Date.now();
        const fields = {
            ...previewDraftSummaryFields(payload),
            data,
            updatedAt: now,
            expireAt: new Date(now + PREVIEW_DRAFT_TTL_MS),
        };
        if (draftId) {
            const ref = db.collection(COLLECTION).doc(draftId);
            const snap = await ref.get();
            if (!snap.exists || snap.data()?.ownerEmail !== email) {
                return {ok: false, error: 'Draft not found'};
            }
            // A shared preview (app/utils/preview-share.ts): the friends' places are kept as
            // they are (a regenerated cast with fewer characters moves a place past the end,
            // or drops it when there is none), and every page at the preview sees the change.
            const shared = typeof snap.data()?.shareToken === 'string';
            const fitted = shared ? fitClaims((snap.data()?.claims ?? {}) as Record<string, PreviewClaim>, payload.preview.bots.length) : null;
            await ref.update({...fields, ...(fitted?.changed ? claimFields(fitted.claims) : {})});
            if (fitted) {
                const draft = sharedDraftOf({...snap.data(), ...fields, claims: fitted.claims});
                if (draft) await publishPreview(draftId, draft, {gone: fitted.dropped});
            }
            return {ok: true, id: draftId};
        }

        const ref = db.collection(COLLECTION).doc();
        await ref.set({...fields, ownerEmail: email, createdAt: now, env: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development'});
        // Keep the newest few: the oldest go when a new one is saved.
        const mine = await db.collection(COLLECTION).where('ownerEmail', '==', email).get();
        const evict = previewDraftsToEvict(mine.docs.map(doc => ({id: doc.id, updatedAt: Number(doc.data().updatedAt) || 0})));
        await Promise.all(evict.map(id => db!.collection(COLLECTION).doc(id).delete()));
        return {ok: true, id: ref.id};
    } catch (error: any) {
        logger.error(`savePreviewDraft failed: ${error?.message ?? error}`);
        return {ok: false, error: 'Could not save the draft'};
    }
}

/** The session's drafts, newest first. Expired ones are left out (and to the TTL sweep). */
export async function listPreviewDrafts(): Promise<PreviewDraftSummary[]> {
    const email = await sessionEmail();
    if (!email || !db) {
        return [];
    }
    // One equality filter and a local sort: no composite index to deploy.
    const [snap, joined, drawn] = await Promise.all([
        db.collection(COLLECTION).where('ownerEmail', '==', email).get(),
        // Previews of friends in which this account holds a place (app/utils/preview-share.ts).
        db.collection(COLLECTION).where('memberEmails', 'array-contains', email).get(),
        // The account's one illustration set; a failed read only costs the thumbnails.
        getDraftState(email).catch(() => null),
    ]);
    const drawnCastKey = drawn ? castKeyOf(drawn.keys) : null;
    const cutoff = Date.now() - PREVIEW_DRAFT_TTL_MS;
    const joinedRows: PreviewDraftSummary[] = joined.docs.map(doc => {
        const data = doc.data();
        const mine = Object.values((data.claims ?? {}) as Record<string, PreviewClaim>).find(claim => claim.email === email);
        return {
            id: doc.id,
            theme: String(data.theme ?? ''),
            name: mine?.name ?? '',
            players: Number(data.players) || 0,
            language: String(data.language ?? 'en'),
            updatedAt: Number(data.updatedAt) || 0,
            joined: true,
        };
    });
    const own: PreviewDraftSummary[] = snap.docs
        .map(doc => {
            const data = doc.data();
            // Drafts saved before the cast key was stored: read it from the preview.
            const castKey = typeof data.castKey === 'string'
                ? data.castKey
                : (() => { const saved = parsePreviewDraft(data.data); return saved ? previewCastKey(saved.preview) : ''; })();
            const mine = !!drawn && castKey !== '' && castKey === drawnCastKey;
            return {
                id: doc.id,
                theme: String(data.theme ?? ''),
                name: String(data.name ?? ''),
                players: Number(data.players) || 0,
                language: String(data.language ?? 'en'),
                updatedAt: Number(data.updatedAt) || 0,
                ...(mine && drawn!.status === 'ready' && drawn!.hasScene
                    ? {sceneUrl: `/api/avatar-drafts/${SCENE_WELCOME_KEY}?v=${drawn!.version}`} : {}),
                ...(mine && drawn!.status === 'generating' ? {drawing: true} : {}),
            };
        });
    return [...own, ...joinedRows]
        .filter(draft => draft.updatedAt > cutoff)
        .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** One of the session's drafts, or null. */
export async function getPreviewDraft(draftId: string): Promise<PreviewDraftPayload | null> {
    const email = await sessionEmail();
    if (!email || !db || typeof draftId !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(draftId)) {
        return null;
    }
    const snap = await db.collection(COLLECTION).doc(draftId).get();
    const data = snap.data();
    if (!snap.exists || data?.ownerEmail !== email) {
        return null;
    }
    const saved = parsePreviewDraft(data?.data);
    // Friends' characters are theirs: the form opens with what they wrote.
    const claims = Object.values((data?.claims ?? {}) as Record<string, PreviewClaim>);
    return saved && claims.length > 0 ? {...saved, preview: applyClaims(saved.preview, claims)} : saved;
}

/** Remove one of the session's drafts. True when it is gone (also when it never existed). */
export async function deletePreviewDraft(draftId: string): Promise<boolean> {
    try {
        const email = await sessionEmail();
        if (!email || !db || typeof draftId !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(draftId)) {
            return false;
        }
        const ref = db.collection(COLLECTION).doc(draftId);
        const snap = await ref.get();
        if (snap.exists && snap.data()?.ownerEmail !== email) {
            return false;
        }
        await ref.delete();
        // Friends at a shared preview learn that it is gone.
        if (snap.exists && typeof snap.data()?.shareToken === 'string') await deletePreviewViews(draftId);
        return true;
    } catch (error: any) {
        logger.error(`deletePreviewDraft failed: ${error?.message ?? error}`);
        return false;
    }
}
