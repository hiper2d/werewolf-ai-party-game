'use client';

import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import Link from 'next/link';
import HostSpeech from './HostSpeech';
import {hostSpendNotice, HostSpendNoticeCopy} from '@/app/utils/host-spend-notice';
import {useLoginDialog} from '@/app/providers/LoginDialogProvider';

/**
 * The Host tells the player the game stopped on a free-play limit (the words are
 * `hostSpendNotice`): he steps in, the banner's Add funds / Retry buttons are lit, and he
 * says that nothing is broken and when the game goes on. Closing him leaves the banner.
 * For a refusal he has no line for (credits, an empty balance) the page keeps the popup.
 */

interface HostSpendNoticeProps {
    message: string;
    muted: boolean;
    hold: boolean;
    onClose: () => void;
}

export default function HostSpendNotice({message, muted, hold, onClose}: HostSpendNoticeProps) {
    const {openLoginDialog} = useLoginDialog();
    // The time to the reset is read once, when he appears (and only in the browser).
    const [notice, setNotice] = useState<HostSpendNoticeCopy | null>(null);
    useEffect(() => setNotice(hostSpendNotice(message, Date.now())), [message]);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);
    if (!notice) return null;

    const secondary = 'opacity-70 hover:opacity-100 transition-opacity underline underline-offset-2';
    return createPortal(
        <HostSpeech
            target="spend-limit"
            label="Host"
            line={notice.line}
            audioSrc={notice.audio}
            muted={muted}
            hold={hold}
            cardAttrs={{'data-host-notice': notice.kind}}
            footer={(
                <div className="mt-3 flex items-center justify-between text-[12px]">
                    {notice.action === 'signin' ? (
                        <button type="button" className={secondary} onClick={() => { onClose(); openLoginDialog(globalThis.location.pathname); }}>
                            Sign in
                        </button>
                    ) : (
                        <Link href="/profile#add-balance" className={secondary}>Add funds</Link>
                    )}
                    <button type="button" onClick={onClose} className="host-hint-ok font-semibold px-3 py-1.5 rounded-[var(--radius-md)] transition-colors">
                        Got it
                    </button>
                </div>
            )}
        />,
        document.body,
    );
}
