import {billNoticeFor} from './bill-notice';

describe('billNoticeFor', () => {
    const bill = {payers: ['Ann', 'Bo'], off: [], spent: []};
    it('tells the host of a shared game that the cost is split and where to change it', () => {
        expect(billNoticeFor({shared: true, host: true, bill})).toMatchObject({kind: 'host', target: 'host-bill'});
    });
    it('says nothing in a solo game or to a joined player', () => {
        expect(billNoticeFor({shared: false, host: true})).toBeNull();
        expect(billNoticeFor({shared: true, host: false, bill})).toBeNull();
        expect(billNoticeFor(undefined)).toBeNull();
    });
});
