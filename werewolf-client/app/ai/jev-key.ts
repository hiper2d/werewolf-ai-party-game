import type { ApiKeyMap } from "@/app/api/game-models";
import { DECISION_MODELS } from "@hiper2d/ai-agents/decisions";

const JEV_API_KEY_NAME = DECISION_MODELS.jev.apiKeyName;

/**
 * The Jev key comes from the platform key doc like every other provider. In `next dev` only,
 * `TYPESAFE_API_KEY` / `J_K` from the process environment is a fallback so the feature can be
 * tried without touching Firestore (never in production or under Jest, which loads .env too).
 * No key → callers fall back to OpenAI Decisions, then the LLM Game Master router.
 */
export function getJevApiKey(apiKeys: ApiKeyMap | Record<string, string> | undefined): string | null {
    const fromDoc = apiKeys?.[JEV_API_KEY_NAME];
    if (typeof fromDoc === 'string' && fromDoc.trim()) return fromDoc.trim();
    if (process.env.NODE_ENV === 'development') {
        const fromEnv = process.env[JEV_API_KEY_NAME] || process.env.J_K;
        if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
    }
    return null;
}
