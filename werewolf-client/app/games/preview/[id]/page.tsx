import { redirect } from 'next/navigation';
import Link from 'next/link';
import { auth } from '@/auth';
import { isGuestEmail } from '@/app/utils/guest';
import { getSharedPreview } from '@/app/api/preview-share-actions';
import SharedPreview from './SharedPreview';

export const metadata = { title: 'Game preview', robots: { index: false } };

/**
 * A friend's page of a shared preview (docs/plan-multiplayer.md, "C"): the cast, and their
 * own character to write. The host's page is the new-game form.
 */
export default async function SharedPreviewPage(props: any) {
    const params = await props.params;
    const session = await auth();
    const email = session?.user?.email;
    if (!email || isGuestEmail(email)) {
        redirect(`/?login=true&callbackUrl=${encodeURIComponent(`/games/preview/${params.id}`)}`);
    }
    const result = await getSharedPreview(params.id);
    if (result.ok && result.view.host) {
        redirect(`/games/newgame?draft=${params.id}`);
    }
    if (!result.ok) {
        return (
            <div className="max-w-[520px] mx-auto mt-16 px-4">
                <div className="bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-xl)] p-6">
                    <h1 className="text-[18px] font-semibold text-[var(--fg-0)] mb-2">This game cannot be opened</h1>
                    <p className="text-[13px] text-[var(--fg-1)] mb-4">{result.error}</p>
                    <Link href="/games" className="text-[13px] underline text-[var(--fg-0)]">Go to your games</Link>
                </div>
            </div>
        );
    }
    return <SharedPreview initial={result.view} />;
}
