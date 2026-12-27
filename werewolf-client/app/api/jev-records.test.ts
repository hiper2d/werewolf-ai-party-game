/** Rows keep the `noul` wording they have had since September; the code reads and writes neutral names. */
const mockAdd = jest.fn(async (_row: any) => ({ id: 'row-1' }));
const mockUpdate = jest.fn(async (_patch: any) => undefined);
let mockStored: any;
jest.mock('@/firebase/server', () => ({
    db: { collection: () => ({ add: mockAdd, doc: () => ({ update: mockUpdate, get: async () => ({ exists: true, id: 'row-1', data: () => mockStored }) }) }) },
}));
jest.mock('@/app/utils/logger', () => ({ logger: { warn: jest.fn() } }));

import { getJevRouterCall, saveJevRouterCall, saveJevRouterShadow } from '@/app/api/jev-records';

const score = { score: 2, probabilities: { '0': 0, '1': 1 }, confidence: 0.9 };
const neutral = { answers: { dramatic: { probability: 0.2 }, reply_Ivo: score } };
const stored = { answers: { dramatic: { type: 'noul', noul: 0.2 }, reply_Ivo: score } };
const record: any = {
    gameId: 'g1', userId: 'u', day: 1, status: 'ok', model: 'jev-1', state: {},
    questions: { dramatic: { type: 'yesNo', instructions: 'Dramatic?' }, reply_Ivo: { type: 'score', instructions: 'Reply?', criteria: ['no', 'yes'] } },
    ...neutral, shadow: { model: 'gpt-6-luna', ...neutral, error: undefined },
};

it('stores Jev wording and reads it back as neutral names', async () => {
    await saveJevRouterCall(record);
    const row = mockAdd.mock.calls[0][0];
    expect(row).toMatchObject({ ...stored, questions: { dramatic: { type: 'noul', instructions: 'Dramatic?' }, reply_Ivo: { type: 'score' } } });
    expect(row.shadow).toEqual({ model: 'gpt-6-luna', ...stored });

    mockStored = row;
    const read = await getJevRouterCall('row-1');
    expect(read).toMatchObject({ id: 'row-1', questions: record.questions, ...neutral });
    expect(read!.shadow!.answers).toEqual(neutral.answers);

    await saveJevRouterShadow('row-1', 'g1', record.shadow);
    expect(mockUpdate.mock.calls[0][0].shadow).toEqual({ model: 'gpt-6-luna', ...stored });
});

it('stores a failed call, which has no answers', async () => {
    await saveJevRouterCall({ ...record, status: 'error', answers: undefined, shadow: undefined });
    const row = mockAdd.mock.calls[1][0];
    expect('answers' in row).toBe(false);
    expect('shadow' in row).toBe(false);
});
