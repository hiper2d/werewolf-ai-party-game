/**
 * What the Host says about the BILL of a shared game (app/utils/bill.ts), the first time the
 * host's screen shows one. Pure; shown by `HostBillNotice`, once per browser. Only the host
 * hears it, because only they can change who shares the cost: a joined player has read the
 * rule on the invite page, and the crown opens the same list for everybody. The wording is
 * Claude's draft, English in every game, with no recording.
 */

export type BillNoticeKind = 'host';

export interface BillNotice {
    kind: BillNoticeKind;
    line: string;
    /** The element he lights: the crown on the host's own row. */
    target: 'host-bill';
}

export const BILL_NOTICE_LINES: Record<BillNoticeKind, string> = {
    host: 'You host this table. What the game\'s AI costs is split equally between all of you. Whoever runs out plays on, and the others cover it. Click the crown to see the split, or to take a player off it.',
};

export function billNotice(kind: BillNoticeKind): BillNotice {
    return {kind, line: BILL_NOTICE_LINES[kind], target: 'host-bill'};
}

/** The notice for the player whose screen this is, or none. */
export function billNoticeFor(table: {shared: boolean; host: boolean; bill?: unknown} | undefined): BillNotice | null {
    return table?.shared && table.host && table.bill ? billNotice('host') : null;
}

/** localStorage: the kinds this browser has been told. */
export const BILL_NOTICE_TOLD_KEY = 'hostBillTold';
