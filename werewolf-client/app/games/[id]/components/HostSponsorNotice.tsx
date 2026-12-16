'use client';

import {createPortal} from 'react-dom';
import HostSpeech from './HostSpeech';

/**
 * The Host tells a Paid player that they are the table's SPONSOR (app/utils/bill.ts: a
 * Paid player covers the table), the first time their screen shows a shared game in which
 * they pay while somebody on Free plays free. Once per browser (`SPONSOR_TOLD_KEY`). He
 * lights the coin on the player's own row (`data-hint="sponsor"`). Text only: the line has
 * no recording yet, and it is English in every game.
 */

export const SPONSOR_TOLD_KEY = 'hostSponsorTold';

export const HOST_SPONSOR_LINE = 'You are on Paid, so you are this table\'s sponsor: the game\'s AI is paid from your balance, and your friends on Free play free. Click the coin to see who shares the cost.';

export default function HostSponsorNotice({muted, hold, onClose}: {muted: boolean; hold: boolean; onClose: () => void}) {
    return createPortal(
        <HostSpeech
            target="sponsor"
            label="Host"
            line={HOST_SPONSOR_LINE}
            muted={muted}
            hold={hold}
            cardAttrs={{'data-host-notice': 'sponsor'}}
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
