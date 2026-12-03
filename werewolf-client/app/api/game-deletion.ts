import {db} from "@/firebase/server";
import {AVATAR_VARIANTS_COLLECTION} from "@/app/api/game-models";
import {deleteSeatViews} from "@/app/api/game-live";

/**
 * Deletes a game with everything stored under it. Checks NOTHING: the caller has already
 * decided that this game may go (the owner's own delete, a guest swapping an untouched
 * story). Server only, and NOT a 'use server' file on purpose: an export here must never
 * be callable from a browser.
 */
export async function deleteGameData(id: string): Promise<void> {
    if (!db) {
        throw new Error('Firestore is not initialized');
    }
    const gameRef = db.collection('games').doc(id);
    // Subcollections are not removed with the parent doc: the messages, the generated
    // avatars/scenes, the portrait candidates behind them and the recorded speech.
    for (const collection of ['messages', 'avatars', AVATAR_VARIANTS_COLLECTION, 'audio']) {
        const snapshot = await gameRef.collection(collection).get();
        await Promise.all(snapshot.docs.map((doc: any) => doc.ref.delete()));
    }
    await gameRef.delete();
    await deleteSeatViews(id);
}
