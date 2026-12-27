import type {GameMessage} from '@/app/api/game-models';

/**
 * CHOOSING THE NEXT SPEAKERS FAILED (a payer away, a spent limit, a router error). Two things
 * the action wrapper has to know, whatever the error is: a Retry must run the selection again
 * (the queue was never written, so clearing the error alone would leave the table silent),
 * and the person's message that started it is already saved, so it is returned and published
 * with the error. Until 2026-12-26 it was not: the sender kept the draft, sent it again, and
 * the bots read the same message twice.
 */
interface SelectionFailure {
    savedMessages: GameMessage[];
}

const failures = new WeakMap<object, SelectionFailure>();

/** Marks the error and returns it, to be thrown on. */
export function markSelectionFailure(error: unknown, savedMessages: GameMessage[] = []): unknown {
    const marked = error !== null && typeof error === 'object' ? error : new Error(String(error));
    failures.set(marked, {savedMessages});
    return marked;
}

export function selectionFailureOf(error: unknown): SelectionFailure | undefined {
    return error !== null && typeof error === 'object' ? failures.get(error) : undefined;
}
