import {applyClaims, claimNameError, fitClaims, freeSlot, PreviewClaim, sharedPreviewView} from './preview-share';

const bot = (name: string, story: string, extra: any = {}) => ({
    name, story, playerAiType: 'm', gender: 'female' as const, voice: 'v1', playStyle: 'p', ...extra,
});
const preview = (): any => ({
    name: 'Host', theme: 'Castle', language: 'en', voiceProvider: 'google',
    scene: 'Mira and Tobin meet Host at the gate. Mirabel watches.',
    bots: [bot('Mira', 'Mira is a smith.'), bot('Tobin', 'Tobin owes Mira money.', {voiceStyle: 'gruff'}), bot('Anya', 'Anya trusts Tobin.')],
});
const claim = (slot: number, over: Partial<PreviewClaim> = {}): PreviewClaim => ({
    email: `p${slot}@x.io`, slot, joinedAt: slot + 1, name: 'Zed', story: 'Zed is new here.', voice: 'v9', ...over,
});

describe('applyClaims', () => {
    it('writes the player over the slot and renames them in the other stories, whole words only', () => {
        const out = applyClaims(preview(), [claim(0)]);
        expect(out.bots[0]).toMatchObject({name: 'Zed', story: 'Zed is new here.', voice: 'v9', playerAiType: 'm'});
        expect(out.bots[1].story).toBe('Tobin owes Zed money.');
        expect(out.scene).toBe('Zed and Tobin meet Host at the gate. Mirabel watches.');
    });

    it('is a no-op the second time (the host form saves the applied preview back)', () => {
        const once = applyClaims(preview(), [claim(0)]);
        expect(applyClaims(once, [claim(0)])).toEqual(once);
    });

    it('keeps a voice direction only where the provider has them', () => {
        const out = applyClaims(preview(), [claim(0, {voiceStyle: 'soft'}), claim(1, {name: 'Tobin', story: 's', voiceStyle: 'soft'})]);
        expect('voiceStyle' in out.bots[0]).toBe(false);
        expect(out.bots[1].voiceStyle).toBe('soft');
    });

    it('applies another player\'s rename to a player\'s story, not their own', () => {
        const out = applyClaims(preview(), [claim(0, {story: 'Zed, once called Mira, knows Tobin.'}), claim(1, {name: 'Bo', story: 'Bo.'})]);
        expect(out.bots[0].story).toBe('Zed, once called Mira, knows Bo.');
    });

    it('ignores a claim past the end of the cast', () => {
        const base = preview();
        expect(applyClaims(base, [claim(7)])).toBe(base);
    });
});

describe('fitClaims', () => {
    it('keeps claims that fit', () => {
        const claims = {a: claim(0), b: claim(2)};
        expect(fitClaims(claims, 3)).toEqual({claims, dropped: [], changed: false});
    });

    it('moves a claim past the end to the last free place and drops one with no place', () => {
        const fitted = fitClaims({a: claim(0), b: claim(5), c: claim(6)}, 2);
        expect(fitted.claims.a.slot).toBe(0);
        expect(fitted.claims.b.slot).toBe(1);
        expect(fitted.dropped).toEqual(['c']);
        expect(fitted.changed).toBe(true);
    });
});

describe('freeSlot', () => {
    it('gives the named place only while it is free', () => {
        expect(freeSlot(3, {a: claim(1)}, 2)).toBe(2);
        expect(freeSlot(3, {a: claim(1)}, 1)).toBeNull();
        expect(freeSlot(3, {a: claim(1)}, 9)).toBeNull();
    });

    it('gives a random free place, or none at a full table', () => {
        expect(freeSlot(3, {a: claim(1)}, null, () => 0.99)).toBe(2);
        expect(freeSlot(1, {a: claim(0)}, null)).toBeNull();
    });
});

describe('claimNameError', () => {
    it('refuses a name that is not one word, the host\'s name and another character\'s', () => {
        expect(claimNameError('Two Words', 0, 'Host', ['Mira', 'Tobin'])).toMatch(/one word/);
        expect(claimNameError('host', 0, 'Host', ['Mira', 'Tobin'])).toMatch(/already called/);
        expect(claimNameError('Tobin', 0, 'Host', ['Mira', 'Tobin'])).toMatch(/already called/);
        expect(claimNameError('Mira', 0, 'Host', ['Mira', 'Tobin'])).toBeNull();
        expect(claimNameError('Zed', 0, 'Host', ['Mira', 'Tobin'])).toBeNull();
    });
});

describe('sharedPreviewView', () => {
    it('marks taken places and the viewer\'s own, and carries no models or emails', () => {
        const view = sharedPreviewView('d1', preview(), {u1: claim(0), u2: claim(2, {name: 'Ivy'})}, 'u2', false);
        expect(view.cast.map(m => [m.name, m.taken, m.mine])).toEqual([['Zed', true, false], ['Tobin', false, false], ['Ivy', true, true]]);
        expect(view.host).toBe(false);
        expect(JSON.stringify(view)).not.toMatch(/playerAiType|@x\.io|playStyle/);
    });
});
