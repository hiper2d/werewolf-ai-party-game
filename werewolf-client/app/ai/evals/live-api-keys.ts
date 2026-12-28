import { API_KEY_CONSTANTS } from '@/app/ai/ai-models';
import { ApiKeyMap } from '@/app/api/game-models';

/** The .env variable that holds each provider's key, for the live suites and scripts. */
export const ENV_KEY_MAP: Record<string, string> = {
    [API_KEY_CONSTANTS.OPENAI]: 'OPENAI_K',
    [API_KEY_CONSTANTS.ANTHROPIC]: 'ANTHROPIC_K',
    [API_KEY_CONSTANTS.GOOGLE]: 'GOOGLE_K',
    [API_KEY_CONSTANTS.MISTRAL]: 'MISTRAL_K',
    [API_KEY_CONSTANTS.DEEPSEEK]: 'DEEP_SEEK_K',
    [API_KEY_CONSTANTS.GROK]: 'GROK_K',
    [API_KEY_CONSTANTS.MOONSHOT]: 'MOONSHOT_K',
    [API_KEY_CONSTANTS.Z_AI]: 'Z_K',
    [API_KEY_CONSTANTS.FUGU]: 'FUGU_K',
    [API_KEY_CONSTANTS.QWEN]: 'GW_K',
    [API_KEY_CONSTANTS.MINIMAX]: 'MX_K',
    [API_KEY_CONSTANTS.META]: 'M_K',
};

export function buildLiveApiKeys(): ApiKeyMap {
    const keys: ApiKeyMap = {};
    for (const [constant, env] of Object.entries(ENV_KEY_MAP)) {
        const value = process.env[env];
        if (value) keys[constant] = value;
    }
    return keys;
}
