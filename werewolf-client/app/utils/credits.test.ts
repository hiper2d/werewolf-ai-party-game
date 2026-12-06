import {
    CREDITS_SPENT_MESSAGE, CreditEvidence, creditsAfterSpend, decideSignupCredit, EMPTY_CREDIT_EVIDENCE, handleStem,
    duplicateVerdict, ipSignVetoed, isCreditsSpentError, isGenericMachine, MACHINE_ONLY_WINDOW_MS, makeClaimCode, normalizeClaimCode,
    splitCreditSpend, startingCredit, timezoneOffsetMinutes, timezonesDiffer, unverifiableMarks,
} from './credits';
import {freeSpendLimitMessage, freeSpendLimitScope, isFreeSpendLimitError} from '@/app/api/errors';
import {canOpenGameOnTier} from './tier-access';

const NOW = Date.UTC(2026, 10, 25, 12);
const evidence = (over: Partial<CreditEvidence>): CreditEvidence => ({...EMPTY_CREDIT_EVIDENCE, ...over});

describe('decideSignupCredit', () => {
    it('grants when nothing points at another account', () => {
        expect(decideSignupCredit(EMPTY_CREDIT_EVIDENCE, NOW)).toEqual({action: 'grant', rules: [], linked: []});
    });

    it('denies a second account on the same browser', () => {
        const decision = decideSignupCredit(evidence({sameDevice: ['first@example.com']}), NOW);
        expect(decision).toEqual({action: 'deny', rules: ['device'], linked: ['first@example.com']});
    });

    it('denies when the machine and the IP both match (a private window at home)', () => {
        const decision = decideSignupCredit(evidence({sameMachine: ['a@example.com'], machineSeenAt: NOW - 30 * 86_400_000, sameIp: ['a@example.com']}), NOW);
        expect(decision.action).toBe('deny');
        expect(decision.rules).toEqual(['machine+ip']);
        expect(decision.linked).toEqual(['a@example.com']);
    });

    it('denies a numbered sibling name together with a second sign', () => {
        expect(decideSignupCredit(evidence({siblings: ['reqaccv4@gmail.com'], sameIp: ['reqaccv4@gmail.com']}), NOW).rules).toEqual(['ip+handle']);
        expect(decideSignupCredit(evidence({siblings: ['reqaccv4@gmail.com'], sameMachine: ['x@example.com'], machineSeenAt: NOW}), NOW).rules).toEqual(['machine+handle']);
    });

    it('records a machine-only match on a specific machine seen within 72 hours, and links on it only when told to', () => {
        const recent = evidence({sameMachine: ['a@example.com'], machineGeneric: false, machineSeenAt: NOW - MACHINE_ONLY_WINDOW_MS + 1000});
        expect(decideSignupCredit(recent, NOW)).toEqual({action: 'flag', rules: ['machine'], linked: ['a@example.com']});
        expect(decideSignupCredit(recent, NOW, true)).toEqual({action: 'deny', rules: ['machine'], linked: ['a@example.com']});
    });

    it('only flags a machine-only match that is old, or on a machine many people share', () => {
        const old = evidence({sameMachine: ['a@example.com'], machineGeneric: false, machineSeenAt: NOW - MACHINE_ONLY_WINDOW_MS - 1000});
        expect(decideSignupCredit(old, NOW).action).toBe('flag');
        const macbook = evidence({sameMachine: ['a@example.com'], machineGeneric: true, machineSeenAt: NOW});
        expect(decideSignupCredit(macbook, NOW)).toEqual({action: 'flag', rules: ['machine'], linked: ['a@example.com']});
    });

    it('only flags one weak sign alone: a shared IP, a sibling name', () => {
        expect(decideSignupCredit(evidence({sameIp: ['roommate@example.com']}), NOW)).toEqual({action: 'flag', rules: ['ip'], linked: ['roommate@example.com']});
        expect(decideSignupCredit(evidence({siblings: ['maria1987@example.com']}), NOW)).toEqual({action: 'flag', rules: ['handle'], linked: ['maria1987@example.com']});
    });
});

describe('isGenericMachine', () => {
    it('treats Apple hardware, phones and hidden graphics cards as shared by many people', () => {
        expect(isGenericMachine({glRenderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'})).toBe(true);
        expect(isGenericMachine({glRenderer: 'Apple GPU'})).toBe(true);
        expect(isGenericMachine({glRenderer: 'Adreno (TM) 740', mobile: true})).toBe(true);
        expect(isGenericMachine({glRenderer: 'NVIDIA GeForce RTX 3060', touchPoints: 5})).toBe(true);
        expect(isGenericMachine({glRenderer: 'Brave'})).toBe(true);
        expect(isGenericMachine({})).toBe(true);
        expect(isGenericMachine(null)).toBe(true);
    });

    it('treats a desktop with a named graphics card as specific', () => {
        expect(isGenericMachine({glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)', touchPoints: 0, mobile: false})).toBe(false);
        expect(isGenericMachine({glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)'})).toBe(false);
    });
});

describe('handleStem', () => {
    it('strips the trailing number, Gmail dots and +tags', () => {
        expect(handleStem('reqaccv4@gmail.com')).toBe('reqaccv');
        expect(handleStem('Req.Acc.V12+x@gmail.com')).toBe('reqaccv');
        expect(handleStem('maria.garcia1990@outlook.com')).toBe('maria.garcia');
    });

    it('is null without a trailing number or with too short a name', () => {
        expect(handleStem('alice@example.com')).toBeNull();
        expect(handleStem('john12@example.com')).toBeNull();
        expect(handleStem('12345@example.com')).toBeNull();
        expect(handleStem('not-an-email')).toBeNull();
        expect(handleStem(undefined)).toBeNull();
    });
});

describe('claim codes', () => {
    it('makes a code that normalizes to itself', () => {
        let i = 0;
        const code = makeClaimCode(max => (i++ * 7) % max);
        expect(code).toMatch(/^WOLF-[A-Z2-9]{8}$/);
        expect(normalizeClaimCode(code)).toBe(code);
    });

    it('accepts what a player types: lower case, spaces, no prefix', () => {
        expect(normalizeClaimCode(' wolf-7kq2 m9xa ')).toBe('WOLF-7KQ2M9XA');
        expect(normalizeClaimCode('7KQ2M9XA')).toBe('WOLF-7KQ2M9XA');
    });

    it('rejects anything that cannot be a code', () => {
        expect(normalizeClaimCode('WOLF-123')).toBeNull();
        expect(normalizeClaimCode('WOLF-7KQ2M9X0')).toBeNull(); // 0 is not in the alphabet
        expect(normalizeClaimCode('')).toBeNull();
        expect(normalizeClaimCode(42)).toBeNull();
        expect(normalizeClaimCode('users/someone@example.com')).toBeNull();
    });
});

describe('credits spent', () => {
    it('stops at zero and keeps six decimals', () => {
        expect(creditsAfterSpend(5, 0.123456789)).toBe(4.876543);
        expect(creditsAfterSpend(0.01, 0.5)).toBe(0);
    });

    it('is recognised as a spend refusal with its own scope', () => {
        const message = freeSpendLimitMessage({window: 'month', limitUSD: 5}, 'credits');
        expect(message).toBe(CREDITS_SPENT_MESSAGE);
        expect(isCreditsSpentError(`Failed: ${message}`)).toBe(true);
        expect(isFreeSpendLimitError(message)).toBe(true);
        expect(freeSpendLimitScope(message)).toBe('credits');
        expect(freeSpendLimitScope("You've used today's free $5 of AI. Come back after midnight UTC.")).toBe('account');
    });
});

describe('canOpenGameOnTier', () => {
    it('opens a game on its own tier, and a free game for a paid account', () => {
        expect(canOpenGameOnTier('free', 'free')).toBe(true);
        expect(canOpenGameOnTier('paid', 'paid')).toBe(true);
        expect(canOpenGameOnTier('free', 'paid')).toBe(true);
        expect(canOpenGameOnTier('api', 'paid')).toBe(true);
    });

    it('keeps a paid game closed to a free account', () => {
        expect(canOpenGameOnTier('paid', 'free')).toBe(false);
        expect(canOpenGameOnTier('paid', undefined)).toBe(false);
    });
});

describe('the verdict and the starting amount', () => {
    const AMOUNTS = {signupCreditUSD: 3, existingCreditUSD: 2, guestSignupCreditUSD: 2, unverifiableCreditUSD: 1};
    const JAN = Date.UTC(2026, 0, 15, 12);
    const start = (input: Partial<Parameters<typeof startingCredit>[0]>) =>
        startingCredit({isNew: true, verdict: 'ordinary', tookOverGuest: false, guestSpendUSD: 0, ...input}, AMOUNTS);

    it('compares clocks, not zone names', () => {
        expect(timezoneOffsetMinutes('Europe/Berlin', JAN)).toBe(60);
        expect(timezoneOffsetMinutes('America/New_York', JAN)).toBe(-300);
        expect(timezoneOffsetMinutes('Asia/Kolkata', JAN)).toBe(330);
        expect(timezoneOffsetMinutes('Not/AZone', JAN)).toBeUndefined();
        expect(timezonesDiffer('Europe/Berlin', 'Europe/Paris', JAN)).toBe(false);
        expect(timezonesDiffer('Europe/Kiev', 'Europe/Kyiv', JAN)).toBe(false);
        expect(timezonesDiffer('Europe/Berlin', 'America/New_York', JAN)).toBe(true);
        expect(timezonesDiffer('Europe/Berlin', undefined, JAN)).toBe(false);
        expect(timezonesDiffer('Not/AZone', 'Europe/Paris', JAN)).toBe(false);
    });

    it('reads the marks of a browser that cannot be matched', () => {
        expect(unverifiableMarks({signals: {glRenderer: 'Brave', timezone: 'Europe/Berlin'}, ipTimezone: 'America/New_York', network: 'datacenter'}, JAN))
            .toEqual(['brave', 'timezone', 'datacenter']);
        expect(unverifiableMarks({signals: {glRenderer: 'ANGLE (NVIDIA)', timezone: 'Europe/Berlin'}, ipTimezone: 'Europe/Paris', network: 'other'}, JAN)).toEqual([]);
        expect(unverifiableMarks({signals: null, network: 'mobile'}, JAN)).toEqual([]);
    });

    it('a link wins, then two marks, then a weak sign', () => {
        const flag = {action: 'flag' as const, rules: ['ip' as const], linked: ['a@example.com']};
        const grant = {action: 'grant' as const, rules: [], linked: []};
        expect(duplicateVerdict({action: 'deny', rules: ['device'], linked: ['a@example.com']}, ['brave', 'timezone'])).toBe('linked');
        expect(duplicateVerdict(flag, ['brave', 'datacenter'])).toBe('unverifiable');
        expect(duplicateVerdict(flag, ['brave'])).toBe('flagged');
        expect(duplicateVerdict(grant, ['datacenter'])).toBe('ordinary');
    });

    it('cancels the IP sign on another OS family or another clock', () => {
        expect(ipSignVetoed({platform: 'Windows', timezone: 'Europe/Berlin'}, {platform: 'macOS', timezone: 'Europe/Berlin'}, JAN)).toBe(true);
        expect(ipSignVetoed({platform: 'Windows', timezone: 'Europe/Berlin'}, {platform: 'windows', timezone: 'Asia/Tokyo'}, JAN)).toBe(true);
        expect(ipSignVetoed({platform: 'Windows', timezone: 'Europe/Berlin'}, {platform: 'Windows', timezone: 'Europe/Paris'}, JAN)).toBe(false);
        expect(ipSignVetoed({platform: 'Windows'}, undefined, JAN)).toBe(false);
    });

    it('cuts the start by who the account is', () => {
        expect(start({})).toEqual({amountUSD: 3, fullUSD: 3});
        expect(start({verdict: 'flagged'})).toEqual({amountUSD: 3, fullUSD: 3});
        expect(start({tookOverGuest: true, guestSpendUSD: 1.9})).toEqual({amountUSD: 2, fullUSD: 2});
        expect(start({verdict: 'unverifiable'})).toEqual({amountUSD: 1, fullUSD: 3});
        expect(start({verdict: 'unverifiable', tookOverGuest: true})).toEqual({amountUSD: 1, fullUSD: 2});
        expect(start({verdict: 'linked'})).toEqual({amountUSD: 0, fullUSD: 0});
        expect(start({isNew: false})).toEqual({amountUSD: 2, fullUSD: 2});
        expect(start({isNew: false, guestSpendUSD: 0.4})).toEqual({amountUSD: 1.6, fullUSD: 1.6});
        expect(start({isNew: false, guestSpendUSD: 5})).toEqual({amountUSD: 0, fullUSD: 0});
    });

    it('spends own credits first, then the shared ones, never below zero', () => {
        expect(splitCreditSpend(0.5, 2, 0.2)).toEqual({own: 0.3, shared: 2});
        expect(splitCreditSpend(0.5, 2, 0.8)).toEqual({own: 0, shared: 1.7});
        expect(splitCreditSpend(0, 0.1, 0.4)).toEqual({own: 0, shared: 0});
    });
});
