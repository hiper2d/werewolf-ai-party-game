'use client';

import {createPortal} from 'react-dom';
import HostSpeech from './HostSpeech';
import type {BillNotice} from '@/app/utils/bill-notice';

/**
 * The Host tells the host of a shared game how the BILL works and that they can change the
 * split (the words are in app/utils/bill-notice.ts). Once per browser. He lights the crown
 * on their own row. Text only: no recording yet.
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
