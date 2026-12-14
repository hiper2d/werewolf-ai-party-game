import {NextRequest, NextResponse} from 'next/server';
import {db} from '@/firebase/server';
import {SCENE_WELCOME_KEY} from '@/app/api/game-models';
import {isStarterTemplateVisible, STARTER_GAMES_COLLECTION, starterPictureDocId} from '@/app/utils/starter-games';

/**
 * The card picture of a starter game: its welcome scene (base64 JPEG in
 * starterGames/{id}/avatars/scene-welcome). Public on purpose: a live template is shown on
 * the start screen and holds nothing secret. Draft templates are served outside production only.
 */
export async function GET(request: NextRequest, {params}: {params: Promise<{id: string}>}) {
    if (!db) {
        return NextResponse.json({error: 'Firestore is not initialized'}, {status: 500});
    }
    const {id} = await params;
    if (!/^[a-z0-9-]{1,40}$/.test(id)) {
        return NextResponse.json({error: 'Not found'}, {status: 404});
    }
    const templateRef = db.collection(STARTER_GAMES_COLLECTION).doc(id);
    // `?p=n`: story picture n (a card shows one of them at random); else the card picture.
    const picture = Number(request.nextUrl.searchParams.get('p'));
    const wanted = Number.isInteger(picture) && picture >= 1 && picture <= 50 ? picture : 0;
    const avatars = templateRef.collection('avatars');
    const [template, scene, chosen] = await Promise.all([
        templateRef.get(),
        avatars.doc(SCENE_WELCOME_KEY).get(),
        wanted ? avatars.doc(starterPictureDocId(SCENE_WELCOME_KEY, wanted)).get() : Promise.resolve(undefined),
    ]);
    const image = (chosen?.data()?.data ? chosen.data() : scene.data()) as {data?: string; mime?: string} | undefined;
    if (!template.exists || !isStarterTemplateVisible(template.data()?.status, process.env.NODE_ENV === 'production') || !image?.data) {
        return NextResponse.json({error: 'Not found'}, {status: 404});
    }
    return new NextResponse(Buffer.from(image.data, 'base64'), {
        headers: {
            'Content-Type': image.mime || 'image/jpeg',
            'Cache-Control': 'public, max-age=3600',
        },
    });
}
