/** The illustration brief goes through a library agent and its cost comes from the agent's usage. */
const mockAskText = jest.fn();
const mockCreateAgent = jest.fn((..._args: any[]) => ({ askText: mockAskText }));
jest.mock('@/app/ai/agent-factory', () => ({ AgentFactory: { createAgent: (...args: any[]) => mockCreateAgent(...args) } }));
jest.mock('@/firebase/server', () => ({ db: null }));
jest.mock('@/app/api/game-actions', () => ({}));
jest.mock('@/app/api/user-actions', () => ({}));
jest.mock('@/app/utils/tier-utils', () => ({}));
jest.mock('@/app/utils/avatar-generation', () => ({}));

import { writeIllustrationBrief } from '@/app/utils/illustration-generation';
import { ILLUSTRATION_BRIEF_MODEL } from '@/app/ai/ai-models';

const game: any = {
    theme: 'Harbor', description: 'A port at night', humanPlayerName: 'Alex',
    bots: [{ name: 'Mara', gender: 'female', story: 'A smuggler' }],
};

it('asks the brief model and returns the text with its cost', async () => {
    mockAskText.mockResolvedValue(['  Mara runs along the pier.  ', '', { costUSD: 0.0004 }]);
    const keys = { GOOGLE_API_KEY: 'k' };
    expect(await writeIllustrationBrief(keys, game, 'Mara fled.')).toEqual({ brief: 'Mara runs along the pier.', costUSD: 0.0004 });
    expect(mockCreateAgent.mock.calls[0].slice(2)).toEqual([ILLUSTRATION_BRIEF_MODEL, keys]);
    const [{ role, content }] = mockAskText.mock.calls[0][0];
    expect(role).toBe('user');
    expect(content).toContain('Mara (female): A smuggler');
    expect(content).toContain('Mara fled.');
});

it('returns null when the model wrote only blanks, so the narration is used instead', async () => {
    mockAskText.mockResolvedValue(['   ', '', undefined]);
    expect(await writeIllustrationBrief({}, game, 'Mara fled.')).toBeNull();
});
