import Link from 'next/link';
import Image from 'next/image';
import { auth } from "@/auth";
import PlayNowButton from "@/app/components/PlayNowButton";
import LoginCta from "@/app/components/LoginCta";
import BuyMeACoffee from "@/app/components/BuyMeACoffee";
import { CheckIcon, DiscordIcon } from "@/app/components/ui-icons";
import { DISCORD_URL } from "@/app/config/external-links";
import { getFreeTierLimits } from "@/app/api/limits-actions";
import { formatLimitUSD } from "@/app/api/errors";
import type { FreeTierLimits } from "@/app/api/game-models";
import type { Metadata } from "next";
import { listStarterGames } from "@/app/api/starter-game-actions";
import StarterGames from "@/app/games/components/StarterGames";
import IntroVideo from "@/app/components/IntroVideo";
import HostFigure from "@/app/components/HostFigure";
import { isGuestEmail, GUEST_DEFAULT_PLAYER_NAME } from "@/app/utils/guest";

// Title/description come from the root layout; only the canonical is per-route.
export const metadata: Metadata = {
    alternates: { canonical: "/" },
};

// The model families, by name only (versions change monthly), in the order of the intro line.
const MODELS = ['Claude', 'GPT', 'Gemini', 'Meta Muse', 'Grok', 'DeepSeek', 'GLM', 'MiniMax', 'Qwen', 'Mistral', 'Kimi', 'Fugu'];

// Real plans: Free (platform-paid, capped) vs Paid (pay-as-you-go, no subscription).
// The free caps come from config, so the copy is built per render.
function tiersFor(limits: FreeTierLimits) {
  const daily = formatLimitUSD(limits.dailySpendUSD);
  const monthly = formatLimitUSD(limits.monthlySpendUSD);
  return [
    {
      name: 'Free',
      amt: '$0',
      amtSmall: false,
      per: 'forever',
      billed: 'No card — the platform pays',
      blurb: 'Everything you need to start outsmarting the bots — on the house.',
      cta: 'Start playing free',
      ctaUrl: '/games',
      featured: false,
      badge: undefined as string | undefined,
      features: [
        ...(limits.creditsOn
          ? [
              `${formatLimitUSD(limits.signupCreditUSD)} of AI on us when you sign up`,
              ...(limits.discordCreditUSD > 0 ? [`${formatLimitUSD(limits.discordCreditUSD)} more for joining our Discord`] : []),
            ]
          : [`${daily} of AI a day on us — up to ${monthly} a month`]),
        'The ready-made stories, at 8, 10 or 12 players',
        'One game of your own, with your setting and cast',
        'The fast, low-cost models, any number of bots',
        'Play with friends: invite them into your game',
        'Voice acting and illustrations included',
        'No card, never charged',
      ],
    },
    {
      name: 'Paid',
      amt: 'Pay as you go',
      amtSmall: true,
      per: '',
      billed: 'Prepaid balance · only pay for what you use',
      blurb: 'The whole table — every model, and as many games of your own as you like.',
      cta: 'Add a balance',
      ctaUrl: '/profile#add-balance',
      featured: true,
      badge: 'No subscription' as string | undefined,
      features: [
        'The full catalog — every model, including Fable 5.2 and GPT-6.3 Astra',
        'As many games of your own as you like, 8 to 16 players',
        limits.creditsOn ? 'No game limit' : 'No daily or monthly cap, no game limit',
        'Unlimited portrait rerolls and night replays',
        'Prepaid balance — top up anytime',
        'Pay only for what you use, base price + 15%',
      ],
    },
  ];
}

function PlayersIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 6.2a3 3 0 0 1 0 5.6M17.5 19a5.5 5.5 0 0 0-3.2-5" />
    </svg>
  );
}

function StackIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M12 3 21 8l-9 5-9-5 9-5Z" />
      <path d="M3 13l9 5 9-5" />
      <path d="M3 18l9 5 9-5" opacity="0.55" />
    </svg>
  );
}

function GaugeIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" opacity="0.7" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default async function Home() {
  const session = await auth();
  // A guest (app/utils/guest.ts) has a session but no account: this page treats them as a
  // visitor, and shows the ready-made stories either of them can play without signing in.
  const hasAccount = !!session?.user?.email && !isGuestEmail(session.user.email);
  const starterCards = hasAccount ? [] : await listStarterGames().catch(() => []);
  // A visitor who can play right here gets a shorter hero, so the stories (and the Host
  // behind them) start on the first screen instead of a full screen down.
  const compact = !hasAccount && starterCards.length > 0;
  const limits = await getFreeTierLimits();
  const tiers = tiersFor(limits);

  return (
    <div className="w-full max-w-[1040px] mx-auto px-4 sm:px-7 flex flex-col">
      {/* Hero */}
      <section className={compact ? 'pt-8 pb-16 sm:pt-9 sm:pb-[84px]' : starterCards.length === 0 ? 'pt-14 pb-[140px] sm:pt-[92px] sm:pb-[190px] lg:pb-[84px]' : 'pt-14 pb-16 sm:pt-[92px] sm:pb-[84px]'}>
        <div className={`flex flex-col items-center text-center ${compact ? 'gap-5' : 'gap-[30px]'}`}>
          <div className={`logo-backdrop relative rounded-full flex-shrink-0 ${compact ? 'w-[104px] h-[104px]' : 'w-[200px] h-[200px]'}`}>
            <Image
              src="/werewolf-ai-logo-2.png"
              alt="Werewolf AI"
              fill
              priority
              className="object-contain drop-shadow-2xl"
            />
          </div>

          <div className={`flex flex-col items-center ${compact ? 'gap-4' : 'gap-[22px]'}`}>
            <span className="font-mono text-[11px] tracking-[0.16em] uppercase text-[var(--fg-2)] inline-flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent-line)]" />
              Social deduction · vs. AI
            </span>

            <h1 className={`m-0 font-bold tracking-[-0.035em] leading-none text-[var(--fg-0)] ${compact ? 'text-[clamp(44px,6vw,64px)]' : 'text-[clamp(52px,8vw,92px)]'}`}>
              Werewolf <span className="text-[var(--fg-3)]">AI</span>
            </h1>

            <p className={`m-0 font-normal text-[var(--fg-1)] leading-[1.4] tracking-[-0.01em] [text-wrap:balance] ${compact ? 'text-[clamp(17px,2vw,20px)] max-w-[30ch] md:max-w-none' : 'text-[clamp(19px,2.4vw,24px)] max-w-[30ch]'}`}>
              The ultimate social deduction game where you play against the world&apos;s best AI models.
            </p>

            <p className={`m-0 text-[var(--fg-2)] [text-wrap:pretty] ${compact ? 'text-[14px] leading-[1.6] max-w-[92ch]' : 'text-[15px] leading-[1.65] max-w-[62ch]'}`}>
              Put <strong className="text-[var(--fg-1)] font-medium">Claude</strong>, <strong className="text-[var(--fg-1)] font-medium">GPT</strong>, <strong className="text-[var(--fg-1)] font-medium">Gemini</strong>, <strong className="text-[var(--fg-1)] font-medium">Meta Muse</strong>, <strong className="text-[var(--fg-1)] font-medium">Grok</strong>, <strong className="text-[var(--fg-1)] font-medium">DeepSeek</strong>, <strong className="text-[var(--fg-1)] font-medium">GLM</strong>, <strong className="text-[var(--fg-1)] font-medium">MiniMax</strong>, <strong className="text-[var(--fg-1)] font-medium">Qwen</strong>, <strong className="text-[var(--fg-1)] font-medium">Mistral</strong>, <strong className="text-[var(--fg-1)] font-medium">Kimi</strong>, and <strong className="text-[var(--fg-1)] font-medium">Fugu</strong> at the same table. Each bot has its own personality, goals, and strategy. You&apos;re the only human — can you outsmart them all?
            </p>

            {/* Phones: two buttons side by side and the Discord button under them, as wide as both. */}
            <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:justify-center">
              {hasAccount ? (
                <Link
                  href="/games"
                  className="inline-flex items-center justify-center whitespace-nowrap font-semibold text-[15px] px-3 sm:px-6 py-[13px] rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent shadow-[var(--shadow-1)] hover:bg-[var(--accent-strong)] transition-all duration-[120ms]"
                >
                  Go to Game Lobby
                </Link>
              ) : starterCards.length > 0 ? (
                <a
                  href="#stories"
                  className="inline-flex items-center justify-center font-semibold text-[15px] px-6 py-[13px] rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent shadow-[var(--shadow-1)] hover:bg-[var(--accent-strong)] transition-all duration-[120ms]"
                >
                  Play Now
                </a>
              ) : (
                <PlayNowButton />
              )}
              <Link
                href="/rules"
                className="inline-flex items-center justify-center font-semibold text-[15px] px-6 py-[13px] rounded-[var(--radius-md)] bg-transparent text-[var(--fg-1)] border border-[var(--line-2)] hover:bg-[var(--bg-1)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)] transition-all duration-[120ms]"
              >
                How to Play
              </Link>
              <a
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="col-span-2 inline-flex items-center justify-center gap-[9px] whitespace-nowrap font-semibold text-[15px] px-6 py-[13px] rounded-[var(--radius-md)] bg-transparent text-[var(--fg-1)] border border-[var(--line-2)] hover:bg-[var(--bg-1)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)] transition-all duration-[120ms]"
              >
                <DiscordIcon className="w-[18px] h-[18px]" />
                Join the Discord
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Ready-made stories: playable right here, with no account */}
      {starterCards.length > 0 && (
        <section id="stories" className="pb-16 sm:pb-[84px] scroll-mt-20">
          <div className="relative z-10 flex flex-col gap-2 mb-6">
            {/* Below wide screens the Host sits here, behind the heading's rule (behind the cards he
                would cover the name and language fields). */}
            <div className="relative isolate flex flex-col gap-2 pb-3 border-b border-[var(--line-2)] lg:pb-0 lg:border-0">
              <HostFigure className="host-glow-sm absolute -z-10 lg:hidden w-[136px] sm:w-[168px] right-2 bottom-0 translate-y-[14%]" />
              <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[var(--fg-2)] mb-1">Your host is waiting</div>
              <h2 className="m-0 text-[clamp(26px,3.4vw,34px)] font-bold tracking-[-0.025em] text-[var(--fg-0)]">Play right now</h2>
            </div>
            <p className="m-0 text-[15px] text-[var(--fg-2)] leading-[1.6] max-w-[62ch] md:max-w-[52ch]">
              Pick a story and you&apos;re at the table in seconds. No account needed to try them: the cast is waiting, voiced and illustrated.
            </p>
          </div>
          <StarterGames
            cards={starterCards}
            defaultName={GUEST_DEFAULT_PLAYER_NAME}
            guest
            backdrop={<HostFigure className="absolute right-0 bottom-0 translate-y-[14%] hidden lg:block w-[360px] right-4" />}
          />
          <IntroVideo className="mt-6" />
        </section>
      )}

      {/* With no story cards (a signed-in account) the Host sits behind the next panel's top edge:
          right of the buttons on wide screens, centred under them where there is no room. */}
      {starterCards.length === 0 && (
        <div className="relative h-0">
          <HostFigure className="host-glow-sm absolute w-[132px] sm:w-[180px] lg:w-[200px] left-1/2 -translate-x-1/2 lg:left-auto lg:translate-x-0 lg:right-0 bottom-0 translate-y-[14%]" />
        </div>
      )}

      {/* Why Play */}
      <section className="relative bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-2xl)] pt-10 px-5 pb-10 sm:pt-16 sm:px-12 sm:pb-14 mb-14 sm:mb-[72px]">
        <div className="text-center max-w-[56ch] mx-auto mb-8 sm:mb-11">
          <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[var(--fg-2)] mb-3">Why play</div>
          <h2 className="m-0 text-[clamp(28px,4vw,38px)] font-bold tracking-[-0.025em] text-[var(--fg-0)]">
            Why Play Werewolf AI?
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
          <article className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-[26px] pt-7 pb-[30px] flex flex-col gap-3.5 transition-[border-color,transform,box-shadow] duration-[140ms] hover:border-[var(--line-3)] hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]">
            <div className="w-11 h-11 rounded-[var(--radius-lg)] bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent-text)] grid place-items-center">
              <PlayersIcon className="w-[22px] h-[22px]" />
            </div>
            <h3 className="mt-0.5 m-0 text-[17px] font-semibold tracking-[-0.01em] text-[var(--fg-0)]">Immersive Werewolf Experience</h3>
            <p className="m-0 text-[14px] text-[var(--fg-2)] leading-[1.6] [text-wrap:pretty]">
              Custom themes, unique characters, voice acting, and full role-playing. Every game feels different — from a haunted manor to a submarine crew.
            </p>
          </article>

          <article className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-[26px] pt-7 pb-[30px] flex flex-col gap-3.5 transition-[border-color,transform,box-shadow] duration-[140ms] hover:border-[var(--line-3)] hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]">
            <div className="w-11 h-11 rounded-[var(--radius-lg)] bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent-text)] grid place-items-center">
              <StackIcon className="w-[22px] h-[22px]" />
            </div>
            <h3 className="mt-0.5 m-0 text-[17px] font-semibold tracking-[-0.01em] text-[var(--fg-0)]">All Top AI Models Together</h3>
            <p className="m-0 text-[14px] text-[var(--fg-2)] leading-[1.6] [text-wrap:pretty]">
              Mix models from 12 providers in the same game. Watch them argue, deceive, and form alliances against each other — and you.
            </p>
            <div className="flex flex-wrap gap-[7px] mt-1">
              {MODELS.map((m) => (
                <span
                  key={m}
                  className="font-mono text-[11.5px] tracking-[0.01em] px-2.5 py-1 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent-text)] whitespace-nowrap"
                >
                  {m}
                </span>
              ))}
            </div>
          </article>

          <article className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-[26px] pt-7 pb-[30px] flex flex-col gap-3.5 transition-[border-color,transform,box-shadow] duration-[140ms] hover:border-[var(--line-3)] hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]">
            <div className="w-11 h-11 rounded-[var(--radius-lg)] bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent-text)] grid place-items-center">
              <GaugeIcon className="w-[22px] h-[22px]" />
            </div>
            <h3 className="mt-0.5 m-0 text-[17px] font-semibold tracking-[-0.01em] text-[var(--fg-0)]">AI Intelligence Benchmark</h3>
            <p className="m-0 text-[14px] text-[var(--fg-2)] leading-[1.6] [text-wrap:pretty]">
              Test how well the latest models handle deduction, bluffing, and social reasoning. See which AI is the best liar — and which one you can fool.
            </p>
          </article>
        </div>

      </section>

      {/* About */}
      <section className="mb-14 sm:mb-[72px]">
        <div className="text-center max-w-[56ch] mx-auto mb-8 sm:mb-10">
          <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[var(--fg-2)] mb-3">About</div>
          <h2 className="m-0 text-[clamp(28px,4vw,38px)] font-bold tracking-[-0.025em] text-[var(--fg-0)]">
            Can AI actually play Werewolf?
          </h2>
        </div>

        <div className="max-w-[68ch] mx-auto flex flex-col gap-5">
          <p className="m-0 text-[15px] text-[var(--fg-2)] leading-[1.7] [text-wrap:pretty]">
            Werewolf AI started with one question: can large language models play a social deduction
            game for real - not just follow the rules, but bluff, read the table, build trust, and
            break it at the right moment?
          </p>
          <p className="m-0 text-[15px] text-[var(--fg-2)] leading-[1.7] [text-wrap:pretty]">
            Werewolf is a hard test for a model. It rewards everything that does not come naturally
            to an LLM: reading between the lines, keeping a secret across a long game, lying
            convincingly, and adapting when the room turns against you. Getting bots to hold their
            role, stay in character, and still be fun to play against took real engineering.
          </p>
          <p className="m-0 text-[15px] text-[var(--fg-2)] leading-[1.7] [text-wrap:pretty]">
            After a lot of games, the answer is yes. The best models from all twelve providers form
            alliances, make strategic accusations, defend themselves under pressure, and sometimes
            pull off a bluff good enough to win. Mixing providers at one table is the most
            interesting part, because each has its own temperament: some aggressive, some cautious,
            some far better at deduction than at deception.
          </p>
          <div className="text-center mt-1">
            <Link
              href="/about"
              className="font-mono text-[13px] tracking-[0.01em] text-[var(--accent-text)] hover:underline"
            >
              Read the full story
            </Link>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section className="mb-14 sm:mb-[72px]">
        <div className="text-center max-w-[54ch] mx-auto mb-[34px]">
          <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[var(--fg-2)] mb-3">Pricing</div>
          <h2 className="m-0 mb-3 text-[clamp(28px,4vw,38px)] font-bold tracking-[-0.025em] text-[var(--fg-0)]">
            Play free. Go Paid for the whole table.
          </h2>
          <p className="m-0 text-[15px] text-[var(--fg-2)] leading-[1.6] [text-wrap:pretty]">
            Start with {limits.creditsOn ? `${formatLimitUSD(limits.signupCreditUSD)} of free AI` : `${formatLimitUSD(limits.dailySpendUSD)} of AI a day`} on the ready-made stories and one game of your own — no card, never charged. Switch to pay-as-you-go for the
            full catalog and as many games of your own as you like. No subscription: pre-load a balance and pay only for what you use.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-[18px] max-w-[760px] mx-auto items-start">
          {tiers.map((tier) => {
            const btnClass = `inline-flex items-center justify-center gap-2 w-full font-semibold text-[15px] px-6 py-[13px] rounded-[var(--radius-md)] transition-all duration-[120ms] ${
              tier.featured
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent shadow-[var(--shadow-1)] hover:bg-[var(--accent-strong)]'
                : 'bg-transparent text-[var(--fg-1)] border border-[var(--line-2)] hover:bg-[var(--bg-1)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)]'
            }`;
            return (
              <article
                key={tier.name}
                className={`relative flex flex-col gap-[18px] border rounded-[var(--radius-xl)] pt-[30px] px-7 pb-8 ${
                  tier.featured
                    ? 'border-[var(--accent-line)] shadow-[var(--shadow-2)] bg-[linear-gradient(168deg,color-mix(in_oklch,var(--accent-soft)_60%,var(--bg-1))_0%,var(--bg-1)_46%)]'
                    : 'border-[var(--line-1)] bg-[var(--bg-1)]'
                }`}
              >
                {tier.badge && (
                  <span className="absolute -top-[11px] left-7 font-mono text-[10px] tracking-[0.08em] uppercase px-[11px] py-1 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] shadow-[var(--shadow-1)] whitespace-nowrap">
                    {tier.badge}
                  </span>
                )}
                <div className="font-mono text-[13px] font-semibold tracking-[0.02em] uppercase text-[var(--fg-1)]">{tier.name}</div>
                <div>
                  <div className="flex items-baseline gap-1.5 flex-wrap">
                    <span className={`${tier.amtSmall ? 'text-[30px]' : 'text-[48px]'} font-bold tracking-[-0.03em] leading-none text-[var(--fg-0)]`}>{tier.amt}</span>
                    {tier.per && <span className="text-[14px] text-[var(--fg-2)]">{tier.per}</span>}
                  </div>
                  <div className="text-[12px] text-[var(--fg-3)] mt-1.5">{tier.billed}</div>
                </div>
                <p className="m-0 text-[13.5px] text-[var(--fg-2)] leading-[1.55] [text-wrap:pretty]">{tier.blurb}</p>
                {hasAccount ? (
                  <Link href={tier.ctaUrl} className={btnClass}>{tier.cta}</Link>
                ) : (
                  <LoginCta label={tier.cta} callbackUrl={tier.ctaUrl} className={btnClass} />
                )}
                <div className="h-px bg-[var(--line-1)] my-0.5" />
                <ul className="list-none m-0 p-0 flex flex-col gap-[11px]">
                  {tier.features.map((f) => (
                    <li key={f} className="flex items-start gap-2.5 text-[13.5px] text-[var(--fg-1)] leading-[1.45]">
                      <span className="flex-shrink-0 w-[18px] h-[18px] mt-px rounded-full grid place-items-center bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent-text)]">
                        <CheckIcon className="w-[11px] h-[11px]" />
                      </span>
                      {f}
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </section>

      {/* Community band — Join the Discord */}
      <section className="community-cta bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-2xl)] px-6 py-9 sm:px-12 sm:py-11 mb-14 sm:mb-[72px] flex flex-col gap-7 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-5">
          <span className="flex-shrink-0 grid place-items-center w-16 h-16 rounded-[var(--radius-xl)] bg-[var(--accent-soft)] border border-[var(--accent-line)] text-[var(--accent)]">
            <DiscordIcon className="w-8 h-8" />
          </span>
          <div>
            <div className="font-mono text-[11px] tracking-[0.14em] uppercase text-[var(--fg-2)] mb-2">Community</div>
            <h2 className="m-0 text-[clamp(22px,3vw,30px)] font-bold tracking-[-0.02em] text-[var(--fg-0)]">
              Join the Werewolf AI Discord
            </h2>
            <p className="m-0 mt-2 text-[15px] text-[var(--fg-2)] leading-[1.6] max-w-[52ch]">
              Share feedback, swap stories from your best games, and follow the news as the project grows. Come meet the other humans at the table.
            </p>
          </div>
        </div>
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-discord inline-flex items-center justify-center gap-[9px] whitespace-nowrap flex-shrink-0 w-full sm:w-auto font-semibold text-[15px] px-6 py-[13px] rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent shadow-[var(--shadow-1)] hover:bg-[var(--accent-strong)] transition-all duration-[120ms]"
        >
          <DiscordIcon className="w-[18px] h-[18px]" />
          Join the Discord
        </a>
      </section>

      {/* Footer */}
      <footer className="border-t border-[var(--line-1)] pt-9 pb-12 flex flex-col items-center gap-[18px]">
        <BuyMeACoffee />
        <div className="flex flex-wrap justify-center gap-7">
          <Link href="/about" className="text-[13px] text-[var(--fg-1)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]">About the Project</Link>
          <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="text-[13px] text-[var(--fg-1)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]">Discord</a>
          <Link href="/privacy" className="text-[13px] text-[var(--fg-1)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]">Privacy Policy</Link>
          <Link href="/terms" className="text-[13px] text-[var(--fg-1)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]">Terms of Service</Link>
          <Link href="https://github.com/hiper2d/werewolf-ai-party-game" className="text-[13px] text-[var(--fg-1)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]">GitHub</Link>
        </div>
        <p className="m-0 max-w-[60ch] text-center text-[12px] text-[var(--fg-3)] leading-[1.55]">
          Every character, portrait and voice here is generated by AI as you play. No third-party
          copyrighted assets are used — see the{" "}
          <Link href="/terms" className="underline underline-offset-2 hover:text-[var(--fg-1)] transition-colors duration-[120ms]">Terms</Link>.
        </p>
        <p className="m-0 font-mono text-[11px] text-[var(--fg-3)] tracking-[0.04em]">
          © {new Date().getFullYear()} AIWerewolf.net
        </p>
      </footer>
    </div>
  );
}
