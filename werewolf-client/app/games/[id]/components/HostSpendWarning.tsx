'use client';

import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import Link from 'next/link';
import HostSpeech from './HostSpeech';
import {FreeSpendWarning, HOST_SPEND_WARNING_VOICE, hostSpendWarningLine} from '@/app/utils/host-spend-notice';

/**
 * The Host's warning before the free limit (the words are `hostSpendWarningLine`): said
 * once per day or month, when the bots have finished their round. The game goes on, so in
 * cinematic mode he stands over the scene instead of closing it, and his voice waits for a
 * gap between the lines read aloud.
 */

interface HostSpendWarningProps {
    warning: FreeSpendWarning;
    muted: boolean;
    hold: boolean;
    overScene: boolean;
    onClose: () => void;
}

export default function HostSpendWarning({warning, muted, hold, overScene, onClose}: HostSpendWarningProps) {
    // The amounts and the time to the reset are read once, when he appears.
    const [line, setLine] = useState<string | null>(null);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => setLine(hostSpendWarningLine(warning, Date.now())), [warning]);
    if (!line) return null;
    return createPortal(
        <HostSpeech
            label="Host"
            line={line}
            audioSrc={HOST_SPEND_WARNING_VOICE[warning.window].audio}
            muted={muted}
            hold={hold}
            overScene={overScene}
            cardAttrs={{'data-host-notice': `warn-${warning.window}`}}
            footer={(
                <div className="mt-3 flex items-center justify-between text-[12px]">
                    <Link href="/profile#add-balance" className="opacity-70 hover:opacity-100 transition-opacity underline underline-offset-2">Add funds</Link>
                    <button type="button" onClick={onClose} className="host-hint-ok font-semibold px-3 py-1.5 rounded-[var(--radius-md)] transition-colors">
                        Got it
                    </button>
                </div>
            )}
        />,
        document.body,
    );
}
