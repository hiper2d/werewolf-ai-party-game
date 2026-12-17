/**
 * What the Host says to a player about the BILL of a shared game (app/utils/bill.ts), the
 * first time their screen shows one. Pure; shown by `HostBillNotice`, once per kind per
 * browser. Three kinds, by who the player is at the table:
 *
 *  - `host-paid`: the host on a Paid account. They pay (alone, or with other Paid players)
 *    and they are the one who can change the split.
 *  - `host-free`: the host on a Free account. They pay nothing while a Paid friend is on
 *    the bill, and they still decide who is on it.
 *  - `sponsor`: a JOINED player on Paid who pays while somebody on Free plays free.
 *
 * A joined player on Free, and a joined Paid player in a plain split, hear nothing. The
 * wording is Claude's draft (2026-12-17), English in every game, with no recording.
 */

export type BillNoticeKind = 'host-paid' | 'host-free' | 'sponsor';

export interface BillNotice {
    kind: BillNoticeKind;
    line: string;
    /** The element he lights: the crown on the host's own row, or the coin on the sponsor's. */
    target: 'host-bill' | 'sponsor';
}

export const BILL_NOTICE_LINES: Record<BillNoticeKind, string> = {
    'host-paid': 'You host this table, and you are on Paid: the game\'s AI is paid from your balance. Friends on Free play free, and a friend on Paid shares the cost with you. Click the crown to see the split, or to take a player off it.',
    'host-free': 'You host this table. If a friend on Paid joins, they pay for the game\'s AI and everybody on Free plays free. Until then the cost is split between all of you, each from their own free play. Click the crown to change who shares it.',
    'sponsor': 'You are on Paid, so you are this table\'s sponsor: the game\'s AI is paid from your balance, and your friends on Free play free. Click the coin to see who shares the cost.',
};

const TARGETS: Record<BillNoticeKind, BillNotice['target']> = {'host-paid': 'host-bill', 'host-free': 'host-bill', 'sponsor': 'sponsor'};

export function billNotice(kind: BillNoticeKind): BillNotice {
    return {kind, line: BILL_NOTICE_LINES[kind], target: TARGETS[kind]};
}

interface TableView {
    shared: boolean;
    host: boolean;
    bill?: {payers: string[]; covered: string[]; paid?: boolean};
}

/** The notice for the player `me` at this table, or none. */
export function billNoticeFor(table: TableView | undefined, me: string): BillNotice | null {
    if (!table?.shared || !table.bill) return null;
    const {payers, covered, paid} = table.bill;
    const pays = payers.includes(me);
    if (table.host) return billNotice(pays && paid === true ? 'host-paid' : 'host-free');
    return pays && paid === true && covered.length > 0 ? billNotice('sponsor') : null;
}

/** localStorage: the kinds this browser has been told. */
export const BILL_NOTICE_TOLD_KEY = 'hostBillTold';
