import {awayPayer, billBlockCharacter, billBlockMessage, billOf, joinCostLine, isBillBlockError, isTableSpend, PAYER_AWAY_AFTER_MS, payersOf, splitShares} from './bill';

const NOW = 1_800_000_000_000;
const game = (over: Record<string, any> = {}): any => ({
    ownerEmail: 'host@example.com',
    humanPlayerName: 'Ann',
    humanPlayerRole: 'villager',
    humanPlayerIsAlive: true,
    bots: [
        {name: 'Bo', role: 'villager', isAlive: true},
        {name: 'Cy', role: 'werewolf', isAlive: true},
        {name: 'Dee', role: 'villager', isAlive: true},
    ],
    seats: {
        u1: {email: 'host@example.com', character: 'Ann', payer: true, joinedAt: 10},
        u2: {email: 'bo@example.com', character: 'Bo', payer: true, joinedAt: 20},
        u3: {email: 'cy@example.com', character: 'Cy', payer: true, joinedAt: 30},
    },
    ...over,
});

describe('who pays', () => {
    it('is nobody in particular in a solo game: the one account pays as before', () => {
        expect(payersOf(game({seats: undefined}))).toEqual([]);
        expect(payersOf(game({seats: {u1: {email: 'host@example.com', character: 'Ann', payer: true, joinedAt: 10}}}))).toEqual([]);
    });

    it('is every checked, living player, the host first', () => {
        expect(payersOf(game()).map(p => p.character)).toEqual(['Ann', 'Bo', 'Cy']);
        expect(payersOf(game())[0]).toMatchObject({host: true, email: 'host@example.com', uid: 'u1'});
    });

    it('leaves out a player the host unchecked and a dead one', () => {
        const g = game();
        g.seats.u2.payer = false;
        g.bots[1].isAlive = false;
        expect(payersOf(g).map(p => p.character)).toEqual(['Ann']);
        expect(billOf(g)).toEqual({payers: ['Ann'], off: ['Bo'], covered: [], paid: false});
    });

    it('keeps the host on the bill dead or unchecked, and follows a takeover', () => {
        const g = game({humanPlayerIsAlive: false});
        g.seats.u1.payer = false;
        expect(payersOf(g).map(p => p.character)).toEqual(['Ann', 'Bo', 'Cy']);
        const taken = game({hostEmail: 'cy@example.com', humanPlayerIsAlive: false});
        expect(payersOf(taken).map(p => p.character)).toEqual(['Cy', 'Bo']);
    });

    it('lets a Paid player cover the table: the Paid ones pay, everybody on Free plays free', () => {
        // A Paid friend at a Free host's table is the sponsor; the host pays nothing.
        const g = game();
        g.seats.u2.paid = true;
        expect(payersOf(g).map(p => p.character)).toEqual(['Bo']);
        expect(billOf(g)).toEqual({payers: ['Bo'], off: [], covered: ['Ann', 'Cy'], paid: true});
        // Two Paid players split it, the host first when the host is one of them.
        g.seats.u1.paid = true;
        expect(payersOf(g).map(p => p.character)).toEqual(['Ann', 'Bo']);
        expect(billOf(g).covered).toEqual(['Cy']);
    });

    it('goes back to everybody on Free when the Paid player is taken off the bill or dies', () => {
        const g = game();
        g.seats.u2.paid = true;
        g.seats.u2.payer = false;
        expect(payersOf(g).map(p => p.character)).toEqual(['Ann', 'Cy']);
        expect(billOf(g)).toEqual({payers: ['Ann', 'Cy'], off: ['Bo'], covered: [], paid: false});
        g.seats.u2.payer = true;
        g.bots[0].isAlive = false;
        expect(payersOf(g).map(p => p.character)).toEqual(['Ann', 'Cy']);
    });

    it('tells a joiner what joining costs, by their own tier', () => {
        expect(joinCostLine(true)).toContain('you pay all of it');
        expect(joinCostLine(false)).toContain('you play free');
    });

    it('splits only what the table does', () => {
        expect(['bot', 'gm', 'router'].every(isTableSpend)).toBe(true);
        expect(['screen', 'tts', 'stt', 'image', 'preview'].some(isTableSpend)).toBe(false);
    });
});

describe('the shares', () => {
    it('are equal, and the first takes what rounding leaves', () => {
        expect(splitShares(0.3, 1)).toEqual([0.3]);
        expect(splitShares(0.3, 3)).toEqual([0.1, 0.1, 0.1]);
        const shares = splitShares(0.01, 3);
        expect(shares).toEqual([0.003334, 0.003333, 0.003333]);
        expect(parseFloat(shares.reduce((a, b) => a + b, 0).toFixed(6))).toBe(0.01);
        expect(splitShares(0.000001, 2)).toEqual([0.000001, 0]);
    });
});

describe('a payer who is away', () => {
    const payers = payersOf(game());
    const here = (at: number) => ({at, state: 'here' as const});

    it('holds the game up after ten minutes, never the host', () => {
        expect(awayPayer(payers, {s: {u2: here(NOW - 1000), u3: here(NOW - 1000)}}, NOW)).toBeUndefined();
        expect(awayPayer(payers, {s: {u2: {at: NOW - 300_000, state: 'away'}, u3: here(NOW)}}, NOW)).toBeUndefined();
        expect(awayPayer(payers, {s: {u2: {at: NOW - PAYER_AWAY_AFTER_MS, state: 'away'}, u3: here(NOW)}}, NOW)?.character).toBe('Bo');
        // a page that stopped reporting
        expect(awayPayer(payers, {s: {u2: here(NOW - 700_000), u3: here(NOW)}}, NOW)?.character).toBe('Bo');
        // the host's entry is never read
        expect(awayPayer(payers, {s: {u1: {at: NOW - 900_000, state: 'away'}, u2: here(NOW), u3: here(NOW)}}, NOW)).toBeUndefined();
    });

    it('gives a player who has not opened the game ten minutes from joining', () => {
        const fresh = payersOf(game({seats: {...game().seats, u3: {email: 'cy@example.com', character: 'Cy', payer: true, joinedAt: NOW - 5000}}}));
        expect(awayPayer(fresh, {s: {u2: here(NOW)}}, NOW)).toBeUndefined();
        expect(awayPayer(fresh, {s: {u2: here(NOW + PAYER_AWAY_AFTER_MS)}}, NOW + PAYER_AWAY_AFTER_MS)?.character).toBe('Cy');
    });

    it('has a message every seat may read', () => {
        expect(isBillBlockError(billBlockMessage('Bo', 'away'))).toBe(true);
        expect(isBillBlockError(billBlockMessage('Bo', 'funds'))).toBe(true);
        expect(isBillBlockError('The game has stopped on an error. The host can retry.')).toBe(false);
    });

    it('gives the name back for the host\'s button', () => {
        expect(billBlockCharacter(billBlockMessage('Лоэн', 'away'))).toBe('Лоэн');
        expect(billBlockCharacter(`Router failed: ${billBlockMessage('Bo', 'funds')}`)).toBe('Bo');
        expect(billBlockCharacter('Some other error')).toBeNull();
        expect(billBlockCharacter(undefined)).toBeNull();
    });
});
