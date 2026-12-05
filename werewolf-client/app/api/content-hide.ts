import {db} from '@/firebase/server';
import {RECIPIENT_ALL} from '@/app/api/game-models';
import {isSuspectVerdict, SuspectMessage} from '@/app/utils/content-hide';

/**
 * Today's messages our own content screen disliked when they were sent: what the refusal
 * banner marks as the likely cause (app/utils/content-hide.ts). Only humans' words carry a
 * verdict; a bot's reply is never screened, so it is never marked (the host can still hide it).
 *
 * Server only, NOT a 'use server' file: it reads a game's messages without a session check.
 */
export async function findSuspectMessages(gameId: string, day: number): Promise<SuspectMessage[]> {
    if (!db) return [];
    const snapshot = await db.collection('games').doc(gameId).collection('messages').where('day', '==', day).get();
    return snapshot.docs
        .map(doc => ({id: doc.id, data: doc.data()}))
        .filter(({data}) => isSuspectVerdict(data.contentVerdict) && !data.hidden && data.recipientName === RECIPIENT_ALL)
        .sort((a, b) => (a.data.timestamp ?? 0) - (b.data.timestamp ?? 0))
        .map(({id, data}) => ({id, author: data.authorName as string}));
}
