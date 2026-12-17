import {billNoticeFor} from './bill-notice';

const table = (host: boolean, bill: {payers: string[]; covered: string[]; paid: boolean}) => ({shared: true, host, bill: {...bill, off: []}});

describe('billNoticeFor', () => {
    it('a solo game says nothing', () => {
        expect(billNoticeFor({shared: false, host: true}, 'Ann')).toBeNull();
        expect(billNoticeFor(undefined, 'Ann')).toBeNull();
    });
    it('a Paid host is told they pay and can change the split, alone or with other Paid players', () => {
        expect(billNoticeFor(table(true, {payers: ['Ann'], covered: ['Bo'], paid: true}), 'Ann')?.kind).toBe('host-paid');
        expect(billNoticeFor(table(true, {payers: ['Ann', 'Bo'], covered: [], paid: true}), 'Ann')?.kind).toBe('host-paid');
    });
    it('a Free host gets the Free line, in a plain split and while a Paid friend pays', () => {
        expect(billNoticeFor(table(true, {payers: ['Ann', 'Bo'], covered: [], paid: false}), 'Ann')?.kind).toBe('host-free');
        expect(billNoticeFor(table(true, {payers: ['Bo'], covered: ['Ann'], paid: true}), 'Ann')?.kind).toBe('host-free');
    });
    it('a joined Paid player is the sponsor only while somebody plays free', () => {
        expect(billNoticeFor(table(false, {payers: ['Bo'], covered: ['Ann'], paid: true}), 'Bo')).toMatchObject({kind: 'sponsor', target: 'sponsor'});
        expect(billNoticeFor(table(false, {payers: ['Ann', 'Bo'], covered: [], paid: true}), 'Bo')).toBeNull();
    });
    it('a joined Free player hears nothing', () => {
        expect(billNoticeFor(table(false, {payers: ['Ann'], covered: ['Bo'], paid: true}), 'Bo')).toBeNull();
        expect(billNoticeFor(table(false, {payers: ['Ann', 'Bo'], covered: [], paid: false}), 'Bo')).toBeNull();
    });
});
