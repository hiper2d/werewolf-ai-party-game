import {getSharedPreview, joinPreviewDraft, leavePreviewDraft, readPreviewInvite, sharePreviewDraft, updatePreviewClaim} from './preview-share-actions';
import {claimsForCreate, publishPreview} from './preview-share';
import {db} from '@/firebase/server';
import {auth} from '@/auth';
import {firebaseUidForEmail} from '@/app/utils/firebase-uid';

jest.mock('@/firebase/server', () => ({db: {collection: jest.fn(), runTransaction: jest.fn()}}));
jest.mock('firebase-admin', () => ({firestore: {
    FieldValue: {arrayUnion: (value: string) => ({__union: value}), increment: () => 1},
    Timestamp: {fromMillis: (ms: number) => ms},
}}));
jest.mock('@/auth', () => ({auth: jest.fn()}));
jest.mock('@/app/utils/logger', () => ({logger: {info: jest.fn(), warn: jest.fn(), error: jest.fn()}}));
const mockTiers: Record<string, string> = {};
jest.mock('@/app/api/user-actions', () => ({getUserTier: jest.fn(async (email: string) => mockTiers[email] ?? 'paid')}));
jest.mock('./preview-share', () => ({
    ...jest.requireActual('./preview-share'),
    publishPreview: jest.fn(),
}));

const HOST = 'host@example.com';
const ANN = 'ann@example.com';
const BEN = 'ben@example.com';
const DRAFT = 'draft0000000001';
const uid = firebaseUidForEmail;

const bot = (name: string, story: string) => ({name, story, playerAiType: 'm', gender: 'female', voice: 'Kore', voiceStyle: 'calm', playStyle: 'p'});
let stored: any;
const signIn = (email: string | null) => (auth as jest.Mock).mockResolvedValue(email ? {user: {email}} : null);
const apply = (data: any) => {
    const next = {...stored};
    for (const [key, value] of Object.entries<any>(data)) {
        next[key] = value?.__union ? [...(next[key] ?? []), value.__union] : value;
    }
    stored = next;
};

beforeEach(() => {
    jest.clearAllMocks();
    stored = {
        ownerEmail: HOST,
        data: JSON.stringify({
            form: {name: 'Host', theme: 'Castle'},
            preview: {name: 'Host', theme: 'Castle', language: 'en', voiceProvider: 'google', scene: 'Mira greets Tobin.',
                bots: [bot('Mira', 'Mira is a smith.'), bot('Tobin', 'Tobin owes Mira money.')]},
            baseline: null,
        }),
    };
    const ref = {get: async () => ({exists: !!stored, data: () => stored}), update: async (data: any) => apply(data)};
    (db!.collection as jest.Mock).mockImplementation(() => ({doc: () => ref}));
    (db!.runTransaction as jest.Mock).mockImplementation(async (run: any) => run({
        get: async () => ({exists: !!stored, data: () => stored}),
        update: (_ref: unknown, data: any) => apply(data),
    }));
});

async function share(): Promise<string> {
    signIn(HOST);
    const made = await sharePreviewDraft(DRAFT);
    if (!made.ok) throw new Error(made.error);
    return made.token;
}

describe('sharing a preview', () => {
    it('gives the host one link, a new one on request, and nobody else any', async () => {
        const token = await share();
        expect(await share()).toBe(token);
        const renewed = await sharePreviewDraft(DRAFT, true);
        expect(renewed.ok && renewed.token !== token).toBe(true);
        signIn(ANN);
        expect((await sharePreviewDraft(DRAFT)).ok).toBe(false);
        signIn('guest-11111111-1111-4111-8111-111111111111@guest.aiwerewolf.net');
        expect((await sharePreviewDraft(DRAFT)).ok).toBe(false);
    });
});

describe('joining', () => {
    it('shows the place and takes it; the character becomes the player\'s', async () => {
        const token = await share();
        signIn(ANN);
        expect(await readPreviewInvite(DRAFT, token, 1)).toMatchObject({ok: true, state: 'open', invite: {character: 'Tobin', players: 3, freePlaces: 2}});
        expect(await joinPreviewDraft(DRAFT, token, 1)).toEqual({ok: true});
        expect(stored.claims[uid(ANN)]).toMatchObject({email: ANN, slot: 1, name: 'Tobin', story: 'Tobin owes Mira money.', voice: 'Kore', voiceStyle: 'calm'});
        expect(stored.memberEmails).toEqual([ANN]);
        expect(publishPreview).toHaveBeenCalled();
        expect(await readPreviewInvite(DRAFT, token, null)).toMatchObject({ok: true, state: 'joined'});
    });

    it('gives the second person after one place another, and refuses at a full table', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 1);
        signIn(BEN);
        expect(await joinPreviewDraft(DRAFT, token, 1)).toEqual({ok: true});
        expect(stored.claims[uid(BEN)].slot).toBe(0);
        signIn('cy@example.com');
        expect(await joinPreviewDraft(DRAFT, token, null)).toEqual({ok: false, error: 'Every place at this table is taken.'});
    });

    it('refuses a wrong or renewed link, a guest, and the unshared draft', async () => {
        signIn(ANN);
        expect((await joinPreviewDraft(DRAFT, 'anything', null)).ok).toBe(false);
        const token = await share();
        await sharePreviewDraft(DRAFT, true);
        signIn(ANN);
        expect((await joinPreviewDraft(DRAFT, token, null)).ok).toBe(false);
        signIn('guest-11111111-1111-4111-8111-111111111111@guest.aiwerewolf.net');
        expect((await joinPreviewDraft(DRAFT, stored.shareToken, null)).ok).toBe(false);
        expect(stored.claims ?? {}).toEqual({});
    });

    it('sends the host to the form and does not seat them', async () => {
        const token = await share();
        expect(await readPreviewInvite(DRAFT, token, null)).toMatchObject({ok: true, state: 'host'});
        expect(await joinPreviewDraft(DRAFT, token, null)).toEqual({ok: true});
        expect(stored.claims ?? {}).toEqual({});
    });
});

describe('writing one\'s own character', () => {
    it('saves name, story and voice, and renames the player in another player\'s story', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 0);
        signIn(BEN);
        await joinPreviewDraft(DRAFT, token, 1);
        signIn(ANN);
        expect(await updatePreviewClaim(DRAFT, {name: 'Zed', story: 'Zed forges.', voice: 'Puck', voiceStyle: 'bright'})).toEqual({ok: true});
        expect(stored.claims[uid(ANN)]).toMatchObject({name: 'Zed', story: 'Zed forges.', voice: 'Puck', voiceStyle: 'bright'});
        expect(stored.claims[uid(BEN)].story).toBe('Tobin owes Zed money.');
        const seen = await getSharedPreview(DRAFT);
        expect(seen.ok && seen.view.scene).toBe('Zed greets Tobin.');
    });

    it('refuses a taken name, a name of two words, an unknown voice, and a stranger', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 0);
        expect((await updatePreviewClaim(DRAFT, {name: 'Tobin', story: 's', voice: 'Kore'})).ok).toBe(false);
        expect((await updatePreviewClaim(DRAFT, {name: 'host', story: 's', voice: 'Kore'})).ok).toBe(false);
        expect((await updatePreviewClaim(DRAFT, {name: 'Two Words', story: 's', voice: 'Kore'})).ok).toBe(false);
        expect(await updatePreviewClaim(DRAFT, {name: 'Mira', story: 's', voice: 'NoSuchVoice'})).toEqual({ok: true});
        expect(stored.claims[uid(ANN)].voice).toBe('Kore');
        signIn(BEN);
        expect((await updatePreviewClaim(DRAFT, {name: 'Zed', story: 's', voice: 'Kore'})).ok).toBe(false);
        expect((await getSharedPreview(DRAFT)).ok).toBe(false);
    });
});

describe('leaving and being removed', () => {
    it('a player leaves: the place is free, the character keeps what they wrote', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 0);
        await updatePreviewClaim(DRAFT, {name: 'Zed', story: 'Zed forges.', voice: 'Kore'});
        expect(await leavePreviewDraft(DRAFT)).toEqual({ok: true});
        expect(stored.claims).toEqual({});
        expect(JSON.parse(stored.data).preview.bots[0]).toMatchObject({name: 'Zed', story: 'Zed forges.'});
        expect(publishPreview).toHaveBeenLastCalledWith(DRAFT, expect.anything(), {gone: [uid(ANN)]});
        // Not removed by the host: the link still works for them.
        expect(await joinPreviewDraft(DRAFT, token, null)).toEqual({ok: true});
    });

    it('the host removes a player, whose link then stops working; a player cannot remove another', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 0);
        signIn(BEN);
        await joinPreviewDraft(DRAFT, token, 1);
        expect((await leavePreviewDraft(DRAFT, 0)).ok).toBe(false);
        signIn(HOST);
        expect(await leavePreviewDraft(DRAFT, 0)).toEqual({ok: true});
        expect(Object.keys(stored.claims)).toEqual([uid(BEN)]);
        signIn(ANN);
        expect(await joinPreviewDraft(DRAFT, token, null)).toEqual({ok: false, error: 'The host removed you from this game.'});
    });
});

describe('claimsForCreate', () => {
    it('gives the claims to the owner only', async () => {
        const token = await share();
        signIn(ANN);
        await joinPreviewDraft(DRAFT, token, 1);
        expect(Object.keys(await claimsForCreate(DRAFT, HOST))).toEqual([uid(ANN)]);
        expect(await claimsForCreate(DRAFT, ANN)).toEqual({});
        expect(await claimsForCreate(undefined, HOST)).toEqual({});
    });
});
