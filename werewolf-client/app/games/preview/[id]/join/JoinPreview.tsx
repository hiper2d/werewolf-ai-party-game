'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { joinPreviewDraft, PreviewInviteInfo } from '@/app/api/preview-share-actions';

/** The one button of a preview's join page: takes a place and opens the preview. */
export default function JoinPreview({ draftId, token, place, invite }: { draftId: string; token: string; place: number | null; invite: PreviewInviteInfo }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const join = async () => {
        setBusy(true);
        setError(null);
        const result = await joinPreviewDraft(draftId, token, place);
        if (result.ok) {
            router.push(`/games/preview/${draftId}`);
            return;
        }
        setError(result.error);
        setBusy(false);
    };

    return (
        <div className="max-w-[520px] mx-auto mt-16 px-4">
            <div className="bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-xl)] p-6 shadow-pop">
                <p className="text-[11px] font-mono uppercase tracking-[0.06em] text-[var(--fg-3)] mb-2">You are invited to a game</p>
                <h1 className="text-[20px] font-semibold text-[var(--fg-0)] capitalize mb-1">{invite.theme}</h1>
                <p className="text-[13px] text-[var(--fg-2)] mb-4">Hosted by {invite.hostName} · {invite.players} players · not started yet</p>
                {invite.character ? (
                    <>
                        <p className="text-[14px] text-[var(--fg-0)] mb-1">You will play <span className="font-semibold">{invite.character}</span>.</p>
                        {invite.story && <p className="text-[13px] text-[var(--fg-1)] leading-relaxed mb-4">{invite.story}</p>}
                    </>
                ) : (
                    <p className="text-[14px] text-[var(--fg-0)] mb-4">You will get one of the {invite.freePlaces} free places.</p>
                )}
                <p className="text-[12px] text-[var(--fg-2)] mb-5">
                    You can change your character&apos;s name, story and voice before the host starts the game. Your role is dealt when it starts.
                </p>
                <p className="text-[12px] text-[var(--fg-2)] mb-5">
                    A game with friends is paid for from balances. On a Free account you play without paying: the host and the other paying players cover the table. If you have added funds, you share the cost equally with them from your balance, and the host can take you off the bill.
                </p>
                <button
                    onClick={join}
                    disabled={busy}
                    className="w-full px-4 py-2.5 text-[14px] font-medium rounded-[var(--radius-md)] bg-[var(--fg-0)] text-[var(--bg-0)] hover:brightness-110 transition-all duration-[120ms] disabled:opacity-50"
                >
                    {busy ? 'Joining…' : invite.character ? `Join as ${invite.character}` : 'Join the game'}
                </button>
                {error && <p className="mt-3 text-[13px] text-[var(--danger)]">{error}</p>}
            </div>
        </div>
    );
}
