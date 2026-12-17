'use client';

import {createPortal} from 'react-dom';
import HostSpeech from './HostSpeech';
import type {BillNotice} from '@/app/utils/bill-notice';

/**
 * The Host tells a player where they stand on the BILL of a shared game (the kinds and
 * the words are in app/utils/bill-notice.ts): the host that they can change the split, a
 * joined Paid player that they are the sponsor. Once per kind per browser. He lights the
 * crown or the coin on the player's own row. Text only: no recording yet.
 */
export default function HostBillNotice({notice, muted, hold, onClose}: {notice: BillNotice; muted: boolean; hold: boolean; onClose: () => void}) {
    return createPortal(
        <HostSpeech
            target={notice.target}
            label="Host"
            line={notice.line}
            muted={muted}
            hold={hold}
            cardAttrs={{'data-host-notice': notice.kind}}
            footer={(
                <div className="mt-3 flex items-center justify-end text-[12px]">
                    <button type="button" onClick={onClose} className="host-hint-ok font-semibold px-3 py-1.5 rounded-[var(--radius-md)] transition-colors">
                        Got it
                    </button>
                </div>
            )}
        />,
        document.body,
    );
}
