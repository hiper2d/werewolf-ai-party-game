import React from 'react';
import type { Metadata } from 'next';
import ModelsCatalog from './ModelsCatalog';
import { InfoIcon } from '@/app/components/ui-icons';
import { ILLUSTRATION_BRIEF_MODEL, SupportedAiModels, IMAGE_MODEL_CONSTANTS, FREE_TIER_TURN_COST_BANDS, MEASURED_TURN_COSTS } from '@/app/ai/ai-models';
import { VOICE_MODEL_CONSTANTS, VOICE_MODEL_PRICING } from '@hiper2d/ai-agents';
import { VOICE_PROVIDER_DISPLAY_NAMES } from '@/app/ai/voice-config';

// The two voice sets a game can be cast from, with the models behind each
// (VoiceAgentFactory in @hiper2d/ai-agents). Prices read from the same table billing uses.
const P = VOICE_MODEL_PRICING;
const VOICE_SETS = [
    {
        name: VOICE_PROVIDER_DISPLAY_NAMES.openai,
        blurb: "10 voices that follow style instructions closely, read by OpenAI's realtime voice model.",
        tts: VOICE_MODEL_CONSTANTS.OPENAI_TTS,
        ttsPrice: `$${P[VOICE_MODEL_CONSTANTS.OPENAI_TTS].textInputPricePerM} per 1M text tokens in, $${P[VOICE_MODEL_CONSTANTS.OPENAI_TTS].audioOutputPricePerM} per 1M audio tokens out (about $0.025 per minute of speech)`,
        stt: VOICE_MODEL_CONSTANTS.OPENAI_STT,
        sttPrice: `$${P[VOICE_MODEL_CONSTANTS.OPENAI_STT].pricePerMinute} per audio minute`,
    },
    {
        name: VOICE_PROVIDER_DISPLAY_NAMES.google,
        blurb: '30 voices with natural, expressive speech. The default set.',
        tts: VOICE_MODEL_CONSTANTS.GOOGLE_TTS,
        ttsPrice: `$${P[VOICE_MODEL_CONSTANTS.GOOGLE_TTS].textInputPricePerM} per 1M text tokens in, $${P[VOICE_MODEL_CONSTANTS.GOOGLE_TTS].audioOutputPricePerM} per 1M audio tokens out (about $0.04 per minute of speech)`,
        stt: VOICE_MODEL_CONSTANTS.GOOGLE_STT,
        sttPrice: `$${P[VOICE_MODEL_CONSTANTS.GOOGLE_STT].audioInputPricePerM} per 1M audio tokens in, $${P[VOICE_MODEL_CONSTANTS.GOOGLE_STT].textOutputPricePerM} per 1M text tokens out (about $0.005 per audio minute)`,
    },
];

export const metadata: Metadata = {
    title: 'Models — Werewolf AI',
    description: 'Every model you can seat at the table — what it costs to run and where it is available.',
    alternates: { canonical: '/models' },
};

const cents = (usd: number): string => `${parseFloat((usd * 100).toFixed(2))}¢`;
const PRICE_BANDS: { range: string; cap: string; pill: string }[] = [
    { range: `≤ ${cents(FREE_TIER_TURN_COST_BANDS.UNLIMITED_MAX)}`, cap: 'Cheap · Free and Paid', pill: 'text-[var(--good-fg)] border-[var(--good-line)] bg-[var(--good-soft)]' },
    { range: `≤ ${cents(FREE_TIER_TURN_COST_BANDS.LIMITED_MAX)}`, cap: 'Medium · Paid', pill: 'text-[var(--accent-text)] border-[var(--accent-line)] bg-[var(--accent-soft)]' },
    { range: `≤ ${cents(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX)}`, cap: 'A Bit Expensive · Paid', pill: 'text-[var(--warn-fg)] border-[var(--warn-line)] bg-[var(--warn-soft)]' },
    { range: `> ${cents(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX)}`, cap: 'Expensive · Paid', pill: 'text-[var(--fg-1)] border-[var(--line-3)] bg-[var(--bg-3)]' },
];

export default function ModelsPage() {
    return (
        <div className="max-w-[1040px] mx-auto w-full text-[var(--fg-0)] pb-16">
            {/* Page header */}
            <header className="pt-10 sm:pt-14 pb-2">
                <div className="inline-flex items-center gap-2 font-mono text-[11px] tracking-[0.16em] uppercase text-[var(--fg-2)] mb-3.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent-line)]" />
                    Catalog
                </div>
                <h1 className="m-0 font-bold tracking-[-0.03em] leading-[1.02] text-[clamp(34px,5vw,50px)] text-[var(--fg-0)]">Models</h1>
                <p className="mt-3.5 text-[clamp(15px,1.8vw,17px)] text-[var(--fg-2)] leading-[1.55] max-w-[60ch]">
                    Every model you can seat at the table — what it costs to run, and where it&apos;s available. Free plays on the
                    cheapest group, any number of bots, plus one bot each of a few larger models; Paid unlocks the whole catalog.
                </p>
            </header>

            {/* Which models are on Free */}
            <section className="mt-7">
                <div className="border border-[var(--line-1)] rounded-[var(--radius-xl)] bg-[var(--bg-1)] p-6 sm:p-7 overflow-hidden">
                    <div className="grid grid-cols-1 lg:grid-cols-[1.05fr_0.95fr] gap-6 lg:gap-8 items-start">
                        <div>
                            <h3 className="m-0 mb-2 text-base font-semibold tracking-[-0.01em] text-[var(--fg-0)]">Which models are on Free</h3>
                            <p className="m-0 mb-3.5 text-[13.5px] text-[var(--fg-2)] leading-[1.6]">
                                The metric is what <strong className="text-[var(--fg-1)] font-semibold">one bot turn costs</strong>: the context the
                                model reads, the reply it writes and the hidden thinking it does first, all billed. The Free group is every model
                            whose turn costs no more than the first line in the table. A few larger models are on Free too, one bot
                            each per game, while we measure what they cost in real games.
                            </p>
                            <p className="m-0 text-[13.5px] text-[var(--fg-2)] leading-[1.6]">
                                <strong className="text-[var(--fg-1)] font-semibold">Why not the sticker price:</strong> every model here reasons before
                                it answers, and how much varies a lot. Two models with the same output rate can differ five-fold in tokens written per
                                turn, so the per-turn figure is measured from real games over the last {MEASURED_TURN_COSTS.windowDays} days
                                (as of {MEASURED_TURN_COSTS.measuredAt}) and re-measured periodically. A model that has not been played enough yet is
                                banded on an estimate from its sticker prices until it has.
                            </p>
                        </div>
                        <table className="w-full border-collapse text-[13px]">
                            <thead>
                                <tr>
                                    <th className="text-left pb-2.5 font-mono text-[10.5px] tracking-[0.06em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)]">Cost per turn</th>
                                    <th className="text-right pb-2.5 font-mono text-[10.5px] tracking-[0.06em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)]">Available on</th>
                                </tr>
                            </thead>
                            <tbody>
                                {PRICE_BANDS.map((b) => (
                                    <tr key={b.range}>
                                        <td className="py-[11px] border-b border-[var(--line-1)] last:border-b-0 font-mono text-[var(--fg-2)] align-middle">{b.range}</td>
                                        <td className="py-[11px] border-b border-[var(--line-1)] text-right align-middle">
                                            <span className={`font-mono text-[10.5px] tracking-[0.03em] uppercase px-[9px] py-[3px] rounded-full whitespace-nowrap border ${b.pill}`}>{b.cap}</span>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </section>

            {/* The catalog */}
            <section className="mt-11">
                <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                    <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">The catalog</h2>
                </div>
                <ModelsCatalog />

                <div className="flex items-start gap-3 border border-dashed border-[var(--line-2)] rounded-[var(--radius-lg)] bg-[var(--bg-1)] p-4 mt-[22px]">
                    <InfoIcon className="w-4 h-4 text-[var(--fg-3)] flex-shrink-0 mt-0.5" />
                    <p className="m-0 text-[13px] text-[var(--fg-2)] leading-[1.55]">
                        On the <b className="text-[var(--fg-1)] font-semibold">Paid tier</b> the entire catalog above is available with{' '}
                        <b className="text-[var(--fg-1)] font-semibold">no per-game bot caps</b> — the Free-tier column shows the limit that
                        applies when you play for free.
                    </p>
                </div>
            </section>

            {/* Voice models */}
            <section className="mt-11">
                <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                    <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">Voice models (TTS / STT)</h2>
                </div>
                <div className="border border-[var(--line-1)] rounded-[var(--radius-xl)] bg-[var(--bg-1)] p-6 sm:p-7">
                    <p className="m-0 mb-4 text-[13.5px] text-[var(--fg-2)] leading-[1.55] max-w-[70ch]">
                        Each game is cast from one voice set, picked on the new-game form: {VOICE_PROVIDER_DISPLAY_NAMES.openai} or {VOICE_PROVIDER_DISPLAY_NAMES.google}.
                        The set decides both how characters speak and which model transcribes your microphone. Voice runs on platform keys on every
                        tier; usage is recorded in your monthly spendings.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {VOICE_SETS.map(set => (
                            <div key={set.name} className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-4 py-3.5 flex flex-col gap-3">
                                <div>
                                    <div className="text-[14px] font-semibold text-[var(--fg-0)]">{set.name} voice set</div>
                                    <div className="text-[12.5px] text-[var(--fg-2)] mt-0.5">{set.blurb}</div>
                                </div>
                                <div>
                                    <div className="font-mono text-[11px] tracking-[0.06em] uppercase text-[var(--fg-3)] mb-1">Text-to-speech</div>
                                    <div className="text-[13.5px] text-[var(--fg-0)] font-mono">{set.tts}</div>
                                    <div className="text-[12.5px] text-[var(--fg-2)] mt-0.5">{set.ttsPrice}</div>
                                </div>
                                <div>
                                    <div className="font-mono text-[11px] tracking-[0.06em] uppercase text-[var(--fg-3)] mb-1">Speech-to-text</div>
                                    <div className="text-[13.5px] text-[var(--fg-0)] font-mono">{set.stt}</div>
                                    <div className="text-[12.5px] text-[var(--fg-2)] mt-0.5">{set.sttPrice}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            {/* Image models */}
            <section className="mt-11">
                <div className="flex items-baseline justify-between gap-4 mb-[18px] flex-wrap">
                    <h2 className="m-0 font-mono text-[13px] font-semibold tracking-[0.08em] uppercase text-[var(--fg-2)]">Image models</h2>
                </div>
                <div className="border border-[var(--line-1)] rounded-[var(--radius-xl)] bg-[var(--bg-1)] p-6 sm:p-7">
                    <p className="m-0 mb-4 text-[13.5px] text-[var(--fg-2)] leading-[1.55] max-w-[70ch]">
                        Every new game gets a themed visual set generated once at creation: portrait avatars for the whole cast
                        (including the Game Master) plus day and night scene illustrations for the chat — all drawn in a single
                        style matching your game&apos;s theme. Eventful nights also get a one-off illustration of what happened,
                        with the involved characters drawn from their portraits.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-4 py-3.5">
                            <div className="font-mono text-[11px] tracking-[0.06em] uppercase text-[var(--fg-3)] mb-1.5">Avatars, scenes &amp; illustrations</div>
                            <div className="text-[14px] text-[var(--fg-0)] font-mono">{IMAGE_MODEL_CONSTANTS.AVATARS}</div>
                            <div className="text-[12.5px] text-[var(--fg-2)] mt-1">About $0.05 per picture; a whole game&apos;s pictures come to about $0.13</div>
                        </div>
                        <div className="border border-[var(--line-1)] rounded-[var(--radius-lg)] bg-[var(--bg-0)] px-4 py-3.5">
                            <div className="font-mono text-[11px] tracking-[0.06em] uppercase text-[var(--fg-3)] mb-1.5">Scene briefs</div>
                            <div className="text-[14px] text-[var(--fg-0)] font-mono">{SupportedAiModels[ILLUSTRATION_BRIEF_MODEL].modelApiName}</div>
                            <div className="text-[12.5px] text-[var(--fg-2)] mt-1">Drafts illustration briefs from night narration; negligible cost</div>
                        </div>
                    </div>
                </div>
            </section>
        </div>
    );
}
