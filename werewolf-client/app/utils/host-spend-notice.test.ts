import {existsSync} from 'fs';
import {join} from 'path';
import {freeSpendLimitMessage, insufficientBalanceMessage} from '@/app/api/errors';
import {CREDITS_SPENT_MESSAGE} from '@/app/utils/credits';
import {GUEST_BUDGET_MESSAGE, GUEST_PAUSED_MESSAGE} from '@/app/utils/guest';
import {HOST_SPEND_VOICE, hostSpendNotice, spendNoticeKey, untilMidnightUTC} from './host-spend-notice';

const at = (iso: string) => Date.parse(iso);

describe('hostSpendNotice', () => {
    it('says the daily amount, that the game is saved and when it resets', () => {
        const notice = hostSpendNotice(freeSpendLimitMessage({window: 'day', limitUSD: 3}), at('2026-12-14T21:00:00Z'));
        expect(notice?.kind).toBe('day');
        expect(notice?.action).toBe('funds');
        expect(notice?.line).toContain('$3 daily free limit');
        expect(notice?.line).toContain('your game is saved');
        expect(notice?.line).toContain('in about 3 hours');
        expect(notice?.audio).toBe(HOST_SPEND_VOICE.day.audio);
    });

    it('reads the message wrapped in another error', () => {
        const wrapped = `Error in talkToAll: ${freeSpendLimitMessage({window: 'day', limitUSD: 2.5})}`;
        expect(hostSpendNotice(wrapped, at('2026-12-14T10:00:00Z'))?.line).toContain('$2.50 daily free limit');
    });

    it('has a monthly line', () => {
        const notice = hostSpendNotice(freeSpendLimitMessage({window: 'month', limitUSD: 12}), at('2026-12-14T10:00:00Z'));
        expect(notice?.kind).toBe('month');
        expect(notice?.line).toContain("this month's $12 of free play");
    });

    it('tells the shared pool apart from the player\'s own limit', () => {
        const notice = hostSpendNotice(freeSpendLimitMessage({window: 'day', limitUSD: 40}, 'global'), at('2026-12-14T10:00:00Z'));
        expect(notice?.kind).toBe('global');
        expect(notice?.line).toContain('not just yours');
        expect(notice?.line).not.toContain('$40');
    });

    it('sends a guest to sign in', () => {
        expect(hostSpendNotice(GUEST_BUDGET_MESSAGE, 0)).toMatchObject({kind: 'guest', action: 'signin'});
        expect(hostSpendNotice(GUEST_PAUSED_MESSAGE, 0)).toMatchObject({kind: 'guest-paused', action: 'signin'});
    });

    it('leaves the credits and an empty balance to the popup', () => {
        expect(hostSpendNotice(CREDITS_SPENT_MESSAGE, 0)).toBeNull();
        expect(hostSpendNotice(insufficientBalanceMessage('this turn'), 0)).toBeNull();
        expect(hostSpendNotice('Provider timeout', 0)).toBeNull();
        expect(hostSpendNotice(undefined, 0)).toBeNull();
    });

    it('has every recording', () => {
        for (const {audio} of Object.values(HOST_SPEND_VOICE)) {
            expect(existsSync(join(__dirname, '..', '..', 'public', audio.split('?')[0]))).toBe(true);
        }
    });
});

describe('untilMidnightUTC', () => {
    it('rounds to hours, or to five minutes in the last hour', () => {
        expect(untilMidnightUTC(at('2026-12-14T10:01:00Z'))).toBe('in about 14 hours');
        expect(untilMidnightUTC(at('2026-12-14T22:50:00Z'))).toBe('in about an hour');
        expect(untilMidnightUTC(at('2026-12-14T23:22:00Z'))).toBe('in about 40 minutes');
        expect(untilMidnightUTC(at('2026-12-14T23:59:30Z'))).toBe('in about 5 minutes');
    });
});

describe('spendNoticeKey', () => {
    it('is the same for a refused turn and a refused line read aloud', () => {
        const day = freeSpendLimitMessage({window: 'day', limitUSD: 3});
        expect(spendNoticeKey(day)).toBe(spendNoticeKey(`Failed to generate speech: ${day}`));
        expect(spendNoticeKey(day)).not.toBe(spendNoticeKey(freeSpendLimitMessage({window: 'month', limitUSD: 12})));
        expect(spendNoticeKey(undefined)).toBeUndefined();
    });
});
