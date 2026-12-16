import { redirect } from 'next/navigation';
import Link from 'next/link';
import { auth } from '@/auth';
import { getUserTier } from '@/app/api/user-actions';
import { isGuestEmail } from '@/app/utils/guest';
import { readPreviewInvite } from '@/app/api/preview-share-actions';
import JoinPreview from './JoinPreview';

export const metadata = { title: 'Join a game', robots: { index: false } };

/**
 * Where a host's link to a preview leads (docs/plan-multiplayer.md, "C"): the game, the
 * place offered, one button. Opening the page takes nothing: a link preview or a prefetch
 * must not sit down at somebody's table.
 */
export default async function JoinPreviewPage(props: any) {
    const params = await props.params;
    const search = await props.searchParams;
    const token = String(search?.t || '');
    const place = /^\d{1,2}$/.test(String(search?.p ?? '')) ? Number(search.p) : null;
    const here = `/games/preview/${params.id}/join?t=${encodeURIComponent(token)}${place !== null ? `&p=${place}` : ''}`;
    const session = await auth();
    const email = session?.user?.email;
    // Signed-in accounts only: a guest is asked to sign in like anybody else.
    if (!email || isGuestEmail(email)) {
        redirect(`/?login=true&callbackUrl=${encodeURIComponent(here)}`);
    }

    const result = await readPreviewInvite(params.id, token, place);
    if (result.ok && result.state === 'host') {
        redirect(`/games/newgame?draft=${params.id}`);
    }
    if (result.ok && result.state === 'joined') {
        redirect(`/games/preview/${params.id}`);
    }
    if (!result.ok) {
        return (
            <div className="max-w-[520px] mx-auto mt-16 px-4">
                <div className="bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-xl)] p-6">
                    <h1 className="text-[18px] font-semibold text-[var(--fg-0)] mb-2">This invitation cannot be used</h1>
                    <p className="text-[13px] text-[var(--fg-1)] mb-4">{result.error}</p>
                    <Link href="/games" className="text-[13px] underline text-[var(--fg-0)]">Go to your games</Link>
                </div>
            </div>
        );
    }
    const paid = await getUserTier(email).then(tier => tier === 'paid', () => false);
    return <JoinPreview draftId={params.id} token={token} place={place} invite={result.invite} paid={paid} />;
}
