import React from 'react';
import { redirect } from 'next/navigation';
import Image from 'next/image';
import { getUser, getFreeSpendStatus } from '@/app/api/user-actions';
import { getGamesCreatedTodayCount } from '@/app/api/game-actions';
import { getFreeTierLimits, DEFAULT_FREE_TIER_LIMITS } from '@/app/api/limits-actions';
import { UserTier, USER_TIERS, FreeTierLimits } from '@/app/api/game-models';
import { formatLimitUSD } from '@/app/api/errors';
import { getFreeTierModels } from '@/app/ai/ai-models';
import LocalTime from './components/LocalTime';
import { auth } from '@/auth';
import { isGuestEmail } from '@/app/utils/guest';
import { GoogleIcon, GithubIcon } from '@/app/components/ui-icons';
import ProfileTierCards from './components/ProfileTierCards';
import BalanceTopUp from './components/BalanceTopUp';
import { getCheckoutStatus, CheckoutStatus } from '@/app/api/stripe-actions';
import { getCreditStatus, getDiscordClaimCode, CreditStatus } from '@/app/api/credit-actions';
import DiscordCredits from '@/app/components/DiscordCredits';

interface PageProps {
    searchParams: Promise<{ payment?: string; session_id?: string }>;
}

function formatCurrency(amount: number): string {
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(amount || 0);
}

function initialsFrom(name?: string | null): string {
    if (!name) return 'WW';
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'WW';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function detectProvider(imageUrl?: string | null): 'google' | 'github' | null {
    if (!imageUrl) return null;
    if (imageUrl.includes('googleusercontent')) return 'google';
    if (imageUrl.includes('githubusercontent') || imageUrl.includes('github')) return 'github';
    return null;
}

export default async function UserProfilePage({ searchParams }: PageProps) {
    const session = await auth();
    if (!session) {
        redirect('/?login=true&callbackUrl=%2Fprofile');
    }

    const params = await searchParams;
    const email = session.user?.email!;
    // A guest (app/utils/guest.ts) has no profile yet: signing in makes one.
    if (isGuestEmail(email)) {
        redirect('/?login=true&callbackUrl=%2Fprofile');
    }
    const checkoutStatus: CheckoutStatus | null = params.payment === 'success'
        ? (params.session_id ? await getCheckoutStatus(params.session_id) : { status: 'unknown' })
        : null;

    let userTier: UserTier = USER_TIERS.FREE;
    let balance = 0;
    let spendings: { period: string; amountUSD: number; freeAmountUSD?: number; paidAmountUSD?: number }[] = [];

    try {
        const user = await getUser(email);
        userTier = user?.tier || USER_TIERS.FREE;
        balance = user?.balance || 0;
        spendings = user?.spendings ?? [];
    } catch (error) {
        console.error('Error fetching user data:', error);
    }

    const isPaid = userTier === USER_TIERS.PAID;

    // Current-month spend (logged on free, billed on paid).
    const now = new Date();
    const period = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const thisMonth = spendings.find((s) => s.period === period);
    const monthAmount = thisMonth?.amountUSD ?? 0;

    const freeModelCount = getFreeTierModels().length;

    // Free-tier allowance: the live limits (config/limits over the defaults) and the
    // spend already counted against the day / month windows. A read failure shows the
    // limits with nothing spent rather than hiding the tiles.
    let limits: FreeTierLimits = DEFAULT_FREE_TIER_LIMITS;
    let daySpent = 0;
    let monthSpent = 0;
    let dayResetsAt: number | undefined;
    let gamesToday = 0;
    if (!isPaid) {
        try {
            const status = await getFreeSpendStatus(email);
            limits = status.limits;
            daySpent = status.day.spentUSD;
            monthSpent = status.month.spentUSD;
            dayResetsAt = status.day.resetsAt;
        } catch (error) {
            console.error('Error fetching free spend status:', error);
            try {
                limits = await getFreeTierLimits();
            } catch {
                limits = DEFAULT_FREE_TIER_LIMITS;
            }
        }
        try {
            gamesToday = await getGamesCreatedTodayCount();
        } catch {
            gamesToday = 0;
        }
    }
    // Free credits (app/utils/credits.ts): what is left of the one-time amount, and the
    // personal code for the one-time Discord claim. A failed read hides the tiles' numbers,
    // never the page.
    let credit: CreditStatus | null = null;
    let claimCode: string | null = null;
    try {
        credit = await getCreditStatus();
        if (credit?.on) {
            limits = await getFreeTierLimits();
            if (!credit.discordClaimed) {
                claimCode = await getDiscordClaimCode();
            }
        }
    } catch (error) {
        console.error('Error fetching credit status:', error);
    }
    const onCredits = !!credit?.on;
    const creditsLeft = credit?.credits ?? 0;
    // What the account was ever given, so the bar has a full length.
    const creditsGiven = Math.max(creditsLeft, (credit?.signupUSD ?? 0) + (credit?.discordClaimed ? credit.discordUSD : 0));
    const creditsLow = creditsLeft < Math.max(0.5, creditsGiven * 0.2);

    const gamesPerDay = limits.gamesPerDay;
    const gamesLeft = Math.max(0, gamesPerDay - gamesToday);
    const meter = (spent: number, limit: number) => {
        const remaining = Math.max(0, limit - spent);
        return {
            remaining,
            pct: limit > 0 ? Math.min(100, (spent / limit) * 100) : 100,
            warn: remaining < limit * 0.2,
        };
    };
    const dayMeter = meter(daySpent, limits.dailySpendUSD);
    const monthMeter = meter(monthSpent, limits.monthlySpendUSD);
    // The day's free play reads like a balance: full every midnight UTC, going down with
    // play. Near the end of a month's allowance the month is what is left, not the day.
    const leftToday = Math.min(dayMeter.remaining, monthMeter.remaining);
    const monthIsShort = monthMeter.remaining < dayMeter.remaining;
    const leftLow = leftToday < limits.dailySpendUSD * 0.2;

    const provider = detectProvider(session.user?.image);
    const initials = initialsFrom(session.user?.name);

    const tierPillClass = isPaid
        ? 'text-[var(--accent-text)] border-[var(--accent-line)] bg-[var(--accent-soft)]'
        : 'text-[var(--fg-1)] border-[var(--line-2)] bg-[var(--bg-0)]';
    const tierDotClass = isPaid ? 'bg-[var(--accent)] shadow-[0_0_7px_var(--accent-line)]' : 'bg-[var(--fg-2)]';
    const tierLabel = isPaid ? 'Paid tier' : 'Free tier';

    const statCard = 'flex flex-col gap-2.5 border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-1)] px-[22px] pt-5 pb-[22px]';
    const statLabel = 'flex items-center justify-between gap-2 font-mono text-[12px] tracking-[0.06em] uppercase text-[var(--fg-2)]';
    const statValue = 'flex items-baseline gap-1.5 text-[30px] font-bold tracking-[-0.02em] leading-none text-[var(--fg-0)]';
    const statUnit = 'text-[14px] font-medium text-[var(--fg-2)] tracking-normal';
    const statSub = 'text-[12.5px] text-[var(--fg-3)] leading-[1.45] [&_b]:text-[var(--fg-1)] [&_b]:font-semibold';
    const miniBadge = 'font-mono text-[10px] tracking-[0.04em] uppercase px-[7px] py-0.5 rounded-full border';
    const miniBadgeNeutral = `${miniBadge} text-[var(--fg-2)] border-[var(--line-2)] bg-[var(--bg-0)]`;
    const miniBadgeGood = `${miniBadge} text-[var(--good-fg)] border-[var(--good-line)] bg-[var(--good-soft)]`;
    const miniBadgeWarn = `${miniBadge} text-[var(--warn-fg)] border-[var(--warn-line)] bg-[var(--warn-soft)]`;

    return (
        <div className="max-w-[1040px] mx-auto w-full text-[var(--fg-0)] pb-16">
            {checkoutStatus?.status === 'paid' && (
                <div className="mt-4 p-3 rounded-[var(--radius-lg)] border border-[var(--good-line)] bg-[var(--good-soft)] text-[var(--good-fg)] text-[13px]">
                    Payment successful! {formatCurrency(checkoutStatus.amountUSD)} is added to your balance — refresh in a few seconds if it isn&apos;t shown yet.
                </div>
            )}
            {checkoutStatus?.status === 'processing' && (
                <div className="mt-4 p-3 rounded-[var(--radius-lg)] border border-[var(--warn-line)] bg-[var(--warn-soft)] text-[var(--warn-fg)] text-[13px]">
                    Your payment of {formatCurrency(checkoutStatus.amountUSD)} is still processing. The credits are added as soon as your bank confirms it.
                </div>
            )}
            {checkoutStatus?.status === 'unknown' && (
                <div className="mt-4 p-3 rounded-[var(--radius-lg)] border border-[var(--line-2)] bg-[var(--bg-1)] text-[var(--fg-1)] text-[13px]">
                    Thanks! Your payment is being confirmed — the balance below updates once it is.
                </div>
            )}
            {params.payment === 'cancelled' && (
                <div className="mt-4 p-3 rounded-[var(--radius-lg)] border border-[var(--line-2)] bg-[var(--bg-1)] text-[var(--fg-1)] text-[13px]">
                    Checkout was cancelled — nothing was charged.
                </div>
            )}

            {/* Page header */}
            <header className="pt-10 sm:pt-14 pb-2">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.16em] uppercase text-[var(--fg-2)] mb-3.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent-line)]" />
                    Account
                </div>
                <h1 className="m-0 font-bold tracking-[-0.03em] leading-[1.02] text-[clamp(34px,5vw,50px)] text-[var(--fg-0)]">Profile</h1>
                <p className="mt-3.5 text-[clamp(15px,1.8vw,17px)] text-[var(--fg-2)] leading-[1.55] max-w-[60ch]">
                    Your account, your current tier, and what it unlocks at the table.
                </p>
            </header>

            {/* Account header card */}
            <section className="mt-7">
                <div className="flex items-center gap-[22px] flex-wrap border border-[var(--line-1)] rounded-[var(--radius-xl)] bg-[var(--bg-1)] px-7 py-[26px]">
                    {session.user?.image ? (
                        <Image
                            src={session.user.image}
                            width={64}
                            height={64}
                            alt="Profile"
                            className="w-16 h-16 rounded-full border border-[var(--line-2)] shadow-[var(--shadow-1)] flex-shrink-0 object-cover"
                        />
                    ) : (
                        <div className="w-16 h-16 rounded-full flex-shrink-0 grid place-items-center border border-[var(--line-2)] shadow-[var(--shadow-1)] bg-[linear-gradient(150deg,var(--bg-4),var(--bg-2))] font-mono text-[22px] font-semibold text-[var(--fg-1)]">
                            {initials}
                        </div>
                    )}
                    <div className="flex flex-col gap-1 min-w-0">
                        <span className="text-[21px] font-semibold tracking-[-0.01em] text-[var(--fg-0)]">{session.user?.name}</span>
                        <span className="text-[13.5px] text-[var(--fg-2)] font-mono break-all">{email}</span>
                        {provider && (
                            <div className="flex items-center gap-2.5 mt-1.5 flex-wrap">
                                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--fg-2)] pl-[7px] pr-[9px] py-[3px] rounded-full border border-[var(--line-2)] bg-[var(--bg-0)]">
                                    {provider === 'google' ? <GoogleIcon className="w-[13px] h-[13px]" /> : <GithubIcon className="w-[13px] h-[13px]" />}
                                    <span>Signed in with {provider === 'google' ? 'Google' : 'GitHub'}</span>
                                </span>
                            </div>
                        )}
                    </div>
                    <div className="flex-1 basis-6" />
                    <div className="flex flex-col items-end gap-3">
                        <span className={`inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.08em] uppercase px-[13px] py-1.5 rounded-full whitespace-nowrap border ${tierPillClass}`}>
                            <span className={`w-[7px] h-[7px] rounded-full ${tierDotClass}`} />
                            {tierLabel}
                        </span>
                    </div>
                </div>
            </section>

            {/* Live status tiles */}
            <section className="mt-11">
                <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                    <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">
                        {isPaid ? 'Balance & usage' : onCredits ? 'Your free credits' : 'Your free allowance'}
                    </h2>
                </div>

                {isPaid ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                        <div className={statCard}>
                            <div className={statLabel}><span>Balance</span><span className={miniBadgeGood}>Active</span></div>
                            <div className={statValue}>{formatCurrency(balance)}</div>
                            <div className={statSub}>Every action is billed at <b>cost + 15%</b> and deducted here. Games start while the balance stays above zero.</div>
                            {onCredits && creditsLeft > 0 && (
                                <div className={statSub}>You also have <b>{formatCurrency(creditsLeft)}</b> of free credits. They are used when you play on the Free tier.</div>
                            )}
                            <div className="mt-0.5">
                                <a href="#add-balance" className="inline-flex items-center justify-center w-full font-semibold text-[13px] px-4 py-2.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent shadow-[var(--shadow-1)] hover:bg-[var(--accent-strong)] transition-all duration-[120ms]">
                                    Top up balance
                                </a>
                            </div>
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>Spent this month</span></div>
                            <div className={statValue}>{formatCurrency(monthAmount)}</div>
                            <div className={statSub}>Across tokens and voice seconds, billed to your balance. Resets on the 1st.</div>
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>Models</span></div>
                            <div className={statValue}>Full<span className={statUnit}>catalog</span></div>
                            <div className={statSub}>Every model unlocked with <b>no per-game caps</b>. Voices billed to balance.</div>
                        </div>
                    </div>
                ) : onCredits ? (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                        <div className={statCard}>
                            <div className={statLabel}><span>Free credits</span><span className={creditsLeft <= 0 ? miniBadgeWarn : creditsLow ? miniBadgeWarn : miniBadgeGood}>{creditsLeft <= 0 ? 'Used up' : creditsLow ? 'Running low' : 'No charge'}</span></div>
                            <div className={statValue}>{formatCurrency(creditsLeft)}<span className={statUnit}>left</span></div>
                            <div className="h-[7px] rounded-full bg-[var(--bg-3)] overflow-hidden border border-[var(--line-1)]">
                                <div className={`h-full rounded-full ${creditsLow ? 'bg-[var(--warn-fg)]' : 'bg-[var(--accent)]'}`} style={{ width: `${creditsGiven > 0 ? Math.min(100, (creditsLeft / creditsGiven) * 100) : 0}%` }} />
                            </div>
                            <div className={statSub}>
                                {credit?.shared
                                    ? <>This account shares its free credits with your other account, so the two spend from one amount. <b>It does not refill</b>.</>
                                    : credit?.signupDenied
                                    ? <>This device already had an account that got the sign-up credits, so this one started without them. The Discord credits are still yours to claim.</>
                                    : credit?.unverified && credit.fullUSD > credit.signupUSD
                                    ? <>A smaller start, because this browser hides what we use to tell new players from repeat accounts (a VPN, or a browser that masks the device). Sign in once without those and it is raised to {formatCurrency(credit.fullUSD)}. <b>It does not refill</b>.</>
                                    : <>A one-time amount of AI on us. Turns, previews, portraits, illustrations and voices all count. <b>It does not refill</b>.</>}
                            </div>
                            <div className={statSub}>Games today <b>{gamesToday} / {gamesPerDay}</b> · {gamesLeft} left</div>
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>More free credits</span></div>
                            <DiscordCredits code={claimCode} amountUSD={credit?.discordUSD ?? 0} claimed={!!credit?.discordClaimed} />
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>Models available</span></div>
                            <div className={statValue}>{freeModelCount}<span className={statUnit}>on Free</span></div>
                            <div className={statSub}>A price-banded subset, each with a per-game bot cap. A top-up opens the full catalog.</div>
                            <div className="mt-0.5">
                                <a href="#add-balance" className="inline-flex items-center justify-center w-full font-semibold text-[13px] px-4 py-2.5 rounded-[var(--radius-md)] bg-transparent text-[var(--fg-0)] border border-[var(--line-2)] hover:bg-[var(--bg-2)] transition-all duration-[120ms]">
                                    Add funds
                                </a>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                        <div className={statCard}>
                            <div className={statLabel}><span>Free play today</span><span className={leftLow ? miniBadgeWarn : miniBadgeGood}>{leftToday <= 0 ? 'Used up' : leftLow ? 'Running low' : 'No charge'}</span></div>
                            <div className={statValue}>{formatCurrency(leftToday)}<span className={statUnit}>left of {formatLimitUSD(limits.dailySpendUSD)}</span></div>
                            <div className="h-[7px] rounded-full bg-[var(--bg-3)] overflow-hidden border border-[var(--line-1)]">
                                <div className={`h-full rounded-full ${leftLow ? 'bg-[var(--warn-fg)]' : 'bg-[var(--accent)]'}`} style={{ width: `${limits.dailySpendUSD > 0 ? Math.min(100, (leftToday / limits.dailySpendUSD) * 100) : 0}%` }} />
                            </div>
                            <div className={statSub}>
                                {monthIsShort
                                    ? <>This is all that is left of this month&apos;s {formatLimitUSD(limits.monthlySpendUSD)}. It is full again on <b>the 1st</b>.</>
                                    : <>Back to <b>{formatLimitUSD(limits.dailySpendUSD)}</b> every day at <b><LocalTime at={dayResetsAt ?? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)} /></b> (midnight UTC).</>}
                            </div>
                            <div className={statSub}>Games today <b>{gamesToday} / {gamesPerDay}</b> · {gamesLeft} left</div>
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>AI this month</span><span className={monthMeter.warn ? miniBadgeWarn : miniBadgeGood}>{monthMeter.warn ? `${formatCurrency(monthMeter.remaining)} left` : 'No charge'}</span></div>
                            <div className={statValue}>{formatCurrency(monthSpent)}<span className={statUnit}>of {formatLimitUSD(limits.monthlySpendUSD)} this month</span></div>
                            <div className="h-[7px] rounded-full bg-[var(--bg-3)] overflow-hidden border border-[var(--line-1)]">
                                <div className={`h-full rounded-full ${monthMeter.warn ? 'bg-[var(--warn-fg)]' : 'bg-[var(--accent)]'}`} style={{ width: `${monthMeter.pct}%` }} />
                            </div>
                            <div className={statSub}>Resets on the 1st. Turns, previews, portraits, illustrations and voices all count — <b>on the platform&apos;s keys, never charged</b>.</div>
                        </div>
                        <div className={statCard}>
                            <div className={statLabel}><span>Models available</span></div>
                            <div className={statValue}>{freeModelCount}<span className={statUnit}>on Free</span></div>
                            <div className={statSub}>A price-banded subset, each with a per-game bot cap.</div>
                        </div>
                    </div>
                )}
            </section>

            {/* Add balance (paid) — preserves the Stripe top-up flow */}
            {(
                <section id="add-balance" className="mt-11 scroll-mt-20">
                    <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                        <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">Add balance</h2>
                    </div>
                    <div className="border border-[var(--line-1)] rounded-[var(--radius-xl)] bg-[var(--bg-1)] p-6 sm:p-7">
                        <p className="m-0 mb-4 text-[13.5px] text-[var(--fg-2)] leading-[1.55]">
                            Top up your prepaid balance. Each AI call is billed at the model&apos;s base price + 15% (covers hosting and beer for devs).
                            {!isPaid && <> A top-up moves your account to the Paid tier: every model opens, and the games you have going continue.</>}
                        </p>
                        <BalanceTopUp />
                    </div>
                </section>
            )}

            {/* Free vs Paid explainer */}
            <section id="tier" className="mt-11 scroll-mt-20">
                <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                    <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">Free vs Paid</h2>
                    <span className="text-[13px] text-[var(--fg-3)]">Same platform keys — the difference is the limits and who pays.</span>
                </div>
                <ProfileTierCards currentTier={userTier} limits={limits} balance={balance} />
            </section>
        </div>
    );
}
