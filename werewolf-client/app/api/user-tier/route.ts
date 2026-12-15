import {NextResponse} from 'next/server';
import {auth} from '@/auth';
import {getUserTier, getVoiceProvider} from '@/app/api/user-actions';
import {readFreeCustomGame} from '@/app/api/custom-game';
import {mayCreateCustomGame} from '@/app/utils/custom-game';

export async function GET() {
    const session = await auth();
    if (!session || !session.user?.email) {
        return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    try {
        const [tier, voiceProvider, freeCustomGame] = await Promise.all([
            getUserTier(session.user.email),
            getVoiceProvider(session.user.email).catch(() => undefined),
            readFreeCustomGame(session.user.email).catch(() => null),
        ]);
        // `customGame`: whether the form may still create a game for this account (the one free
        // custom game of a Free account, app/utils/custom-game.ts).
        return NextResponse.json({ tier, voiceProvider, customGame: mayCreateCustomGame(tier, freeCustomGame) });
    } catch (error: any) {
        console.error('Failed to retrieve user tier', error);
        return NextResponse.json({ tier: 'free' }, { status: 200 });
    }
}
