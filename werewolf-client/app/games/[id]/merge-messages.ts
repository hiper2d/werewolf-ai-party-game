import type {GameMessage} from '@/app/api/game-models';

/**
 * The chat with newly arrived messages added: each id once, only what this player may read.
 * A message can reach the page twice, in its own action's answer and with the live view of
 * the same change, and both copies can come in ONE batch (seen 2026-12-24: introductions
 * shown twice), so the batch is checked against itself as well as against the chat.
 * A message hidden on another screen arrives again under its id, with the placeholder in
 * place of its words: it replaces the one already shown.
 */
export function mergeMessages(shown: GameMessage[], arrived: GameMessage[], allowedRecipients: ReadonlySet<string>): GameMessage[] {
    const shownIds = new Set(shown.map(m => m.id));
    const hiddenById = new Map(arrived.filter(m => m.id && m.hidden && shownIds.has(m.id)).map(m => [m.id, m]));
    const added = new Map<string, GameMessage>();
    for (const m of arrived) {
        if (!m.id || shownIds.has(m.id) || !allowedRecipients.has(m.recipientName)) continue;
        if (!added.has(m.id) || m.hidden) added.set(m.id, m);
    }
    if (added.size === 0 && hiddenById.size === 0) return shown;
    const kept = hiddenById.size > 0 ? shown.map(m => (m.hidden ? m : hiddenById.get(m.id) ?? m)) : shown;
    return [...kept, ...added.values()];
}
