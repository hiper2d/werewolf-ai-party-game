import type {GameMessage} from '@/app/api/game-models';
import {mergeMessages} from './merge-messages';

const msg = (id: string | null, extra: Partial<GameMessage> = {}) =>
    ({id, recipientName: 'ALL', authorName: 'Рон', msg: 'hi', day: 1, timestamp: 1, ...extra}) as GameMessage;
const all = new Set(['ALL', 'Me']);
const ids = (messages: GameMessage[]) => messages.map(m => m.id);

describe('mergeMessages', () => {
    it('adds a message once when both copies arrive in one batch', () => {
        expect(ids(mergeMessages([msg('1')], [msg('2'), msg('2'), msg('3')], all))).toEqual(['1', '2', '3']);
    });

    it('keeps the same list when nothing is new', () => {
        const shown = [msg('1')];
        expect(mergeMessages(shown, [msg('1')], all)).toBe(shown);
    });

    it('drops messages without an id and those for somebody else', () => {
        expect(ids(mergeMessages([], [msg(null), msg('1', {recipientName: 'Гарри'}), msg('2', {recipientName: 'Me'})], all))).toEqual(['2']);
    });

    it('replaces a shown message by its hidden version, in place', () => {
        const merged = mergeMessages([msg('1'), msg('2')], [msg('1', {hidden: 'host', msg: '[message removed]'})], all);
        expect(ids(merged)).toEqual(['1', '2']);
        expect(merged[0].hidden).toBe('host');
    });

    it('takes the hidden copy when a batch holds both versions', () => {
        const merged = mergeMessages([], [msg('1'), msg('1', {hidden: 'host'}), msg('1')], all);
        expect(merged).toHaveLength(1);
        expect(merged[0].hidden).toBe('host');
    });
});
