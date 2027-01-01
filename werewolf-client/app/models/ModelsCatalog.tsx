'use client';

import React, { useMemo, useState } from 'react';
import {
    SupportedAiModels,
    SupportedAiKeyNames,
    MODEL_PRICING,
    FREE_TIER_LIMITED_MAX_BOTS,
    FREE_TIER_TURN_COST_BANDS,
    MEASURED_TURN_COSTS,
    getCostBand,
    getTurnCost,
    type TurnCost,
} from '@/app/ai/ai-models';
import { sharesFreeSeat } from '@/app/ai/model-limit-utils';

type BandId = 'unlim' | 'three' | 'one' | 'paid';
type Filter = 'all' | 'free' | 'paid';

interface CatalogModel {
    id: string;               // SupportedAiModels key (LLM_CONSTANTS value)
    name: string;
    provider: string;
    inputPrice: number;       // input $/1M (cache-miss)
    cachedPrice: number | null; // cached input $/1M, when the model has a cache-hit rate
    price: number;            // listed output $/1M
    freeBots: number;         // bots per Free game: -1 any number, 0 not on Free
    turnCost: TurnCost;       // what one bot turn costs: measured from real games, or estimated from the sticker prices
}

// Cache prices can be tiny (e.g. $0.0028); keep enough precision instead of rounding to $0.00.
const fmtCached = (price: number): string => parseFloat(price.toFixed(4)).toString();
// Turn costs read best in cents: "0.12¢" for a flash model, "3.5¢" for Grok.
const fmtCents = (usd: number): string => `${parseFloat((usd * 100).toFixed(2))}¢`;

interface BandMeta {
    id: BandId;
    capLabel: string;   // header pill label
    range: string;
    desc: string;
    pill: string;       // tailwind classes for pill / cap-tag surface
    dot: string;        // tailwind class for the status dot bg
}

const BAND_META: Record<BandId, BandMeta> = {
    unlim: {
        id: 'unlim', capLabel: 'Cheap', range: `≤ ${fmtCents(FREE_TIER_TURN_COST_BANDS.UNLIMITED_MAX)} / turn`,
        desc: 'Free and Paid: any number of bots, on every tier.',
        pill: 'text-[var(--good-fg)] border-[var(--good-line)] bg-[var(--good-soft)]', dot: 'bg-[var(--good-fg)]',
    },
    three: {
        id: 'three', capLabel: 'Medium', range: `≤ ${fmtCents(FREE_TIER_TURN_COST_BANDS.LIMITED_MAX)} / turn`,
        desc: 'Paid, except where a model is marked Free.',
        pill: 'text-[var(--accent-text)] border-[var(--accent-line)] bg-[var(--accent-soft)]', dot: 'bg-[var(--accent)]',
    },
    one: {
        id: 'one', capLabel: 'A Bit Expensive', range: `≤ ${fmtCents(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX)} / turn`,
        desc: 'Paid, except where a model is marked Free.',
        pill: 'text-[var(--warn-fg)] border-[var(--warn-line)] bg-[var(--warn-soft)]', dot: 'bg-[var(--warn-fg)]',
    },
    paid: {
        id: 'paid', capLabel: 'Expensive', range: `> ${fmtCents(FREE_TIER_TURN_COST_BANDS.SINGLE_MAX)} / turn`,
        desc: 'Paid, except where a model is marked Free.',
        pill: 'text-[var(--fg-1)] border-[var(--line-3)] bg-[var(--bg-3)]', dot: 'bg-[var(--fg-2)]',
    },
};

// The four cost bands by name (Alex, 2026-12-15): Cheap, Medium, A Bit Expensive, Expensive.
// The Free tier plays the Cheap band, plus one bot from FREE_TRIAL_MODELS in all; the band says what a model costs, not a per-game cap.
const BAND_ORDER: BandId[] = ['unlim', 'three', 'one', 'paid'];

function policyToBand(maxBots: number, available: boolean): BandId {
    if (!available) return 'paid';
    if (maxBots === -1) return 'unlim';
    if (maxBots === FREE_TIER_LIMITED_MAX_BOTS) return 'three';
    return 'one';
}

function buildBands(): Record<BandId, CatalogModel[]> {
    const out: Record<BandId, CatalogModel[]> = { unlim: [], three: [], one: [], paid: [] };
    for (const [id, config] of Object.entries(SupportedAiModels)) {
        const pricing = MODEL_PRICING[config.modelApiName];
        const turnCost = getTurnCost(id);
        if (!pricing || !turnCost) continue;
        const policy = getCostBand(id);
        const band = policyToBand(policy.maxBotsPerGame, policy.available);
        out[band].push({
            id,
            name: config.displayName,
            provider: SupportedAiKeyNames[config.apiKeyName] ?? config.apiKeyName,
            inputPrice: pricing.inputPrice,
            cachedPrice: pricing.cacheHitPrice ?? null,
            price: pricing.outputPrice,
            freeBots: config.freeTier?.available ? config.freeTier.maxBotsPerGame : 0,
            turnCost,
        });
    }
    // Within each band, order by what a turn costs, cheapest first; sticker prices break ties.
    for (const id of BAND_ORDER) {
        out[id].sort((a, b) =>
            a.turnCost.usd - b.turnCost.usd || a.inputPrice - b.inputPrice || a.price - b.price);
    }
    return out;
}

function Band({ meta, models }: { meta: BandMeta; models: CatalogModel[] }) {
    if (models.length === 0) return null;
    return (
        <section className="mt-[26px]">
            <div className="flex items-center gap-3 mb-3 flex-wrap">
                <span className={`inline-flex items-center gap-[7px] font-mono text-[11px] tracking-[0.04em] uppercase px-3 py-[5px] rounded-full whitespace-nowrap border ${meta.pill}`}>
                    <span className={`w-[7px] h-[7px] rounded-full ${meta.dot}`} />
                    {meta.capLabel}
                </span>
                <span className="text-[13px] text-[var(--fg-3)] font-mono whitespace-nowrap">{meta.range}</span>
                <span className="text-[13px] text-[var(--fg-2)]">{meta.desc}</span>
            </div>
            <div className="overflow-x-auto">
                <div className="min-w-[560px] border border-[var(--line-1)] rounded-[var(--radius-lg)] overflow-hidden bg-[var(--bg-1)]">
                    <table className="w-full border-collapse">
                        <thead>
                            <tr>
                                <th className="text-left px-5 py-3 font-mono text-[10.5px] tracking-[0.07em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)] bg-[var(--bg-2)]">Model</th>
                                <th className="text-right px-5 py-3 font-mono text-[10.5px] tracking-[0.07em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)] bg-[var(--bg-2)]">In $/1M</th>
                                <th className="text-right px-5 py-3 font-mono text-[10.5px] tracking-[0.07em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)] bg-[var(--bg-2)]">Out $/1M</th>
                                <th className="text-right px-5 py-3 font-mono text-[10.5px] tracking-[0.07em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)] bg-[var(--bg-2)]">Per turn</th>
                                <th className="text-right px-5 py-3 font-mono text-[10.5px] tracking-[0.07em] uppercase text-[var(--fg-3)] font-medium border-b border-[var(--line-1)] bg-[var(--bg-2)]">Free-tier</th>
                            </tr>
                        </thead>
                        <tbody>
                            {models.map((m, i) => (
                                <tr key={m.name + i} className="transition-colors duration-[120ms] hover:bg-[var(--bg-2)]">
                                    <td className="px-5 py-[14px] border-b border-[var(--line-1)] last:border-b-0 align-middle">
                                        <span className="flex items-center gap-[9px] flex-wrap text-[14px] font-medium text-[var(--fg-0)]">
                                            <span>{m.name}</span>
                                        </span>
                                        <span className="block text-[12px] text-[var(--fg-3)] font-mono mt-0.5">{m.provider}</span>
                                    </td>
                                    <td className="px-5 py-[14px] border-b border-[var(--line-1)] text-right font-mono text-[13.5px] text-[var(--fg-1)] whitespace-nowrap align-middle">
                                        {m.inputPrice.toFixed(2)}
                                        {m.cachedPrice !== null && <span className="block text-[11px] text-[var(--fg-3)] mt-0.5">cached {fmtCached(m.cachedPrice)}</span>}
                                    </td>
                                    <td className="px-5 py-[14px] border-b border-[var(--line-1)] text-right font-mono text-[13.5px] text-[var(--fg-1)] whitespace-nowrap align-middle">
                                        {m.price.toFixed(2)}
                                    </td>
                                    <td className="px-5 py-[14px] border-b border-[var(--line-1)] text-right font-mono text-[13.5px] text-[var(--fg-1)] whitespace-nowrap align-middle">
                                        {fmtCents(m.turnCost.usd)}
                                        <span className="block text-[11px] text-[var(--fg-3)] mt-0.5">
                                            {m.turnCost.source === 'measured' ? `${m.turnCost.calls.toLocaleString('en-US')} turns` : 'estimate'}
                                        </span>
                                    </td>
                                    <td className="px-5 py-[14px] border-b border-[var(--line-1)] text-right align-middle">
                                        <span className={`font-mono text-[10.5px] tracking-[0.03em] uppercase px-[9px] py-[3px] rounded-full whitespace-nowrap border ${m.freeBots !== 0 ? BAND_META.unlim.pill : meta.pill}`}>{m.freeBots !== 0 ? 'Free' : 'Paid'}</span>
                                        {m.freeBots > 0 && <span className="block text-[11px] text-[var(--fg-3)] font-mono mt-1 whitespace-nowrap">{sharesFreeSeat(m.id) ? 'one of these per game' : `${m.freeBots} ${m.freeBots === 1 ? 'bot' : 'bots'} per game`}</span>}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </section>
    );
}

export default function ModelsCatalog() {
    const bands = useMemo(buildBands, []);
    const [filter, setFilter] = useState<Filter>('all');

    // By model, not by band: a few models above the Cheap band are on Free too.
    const shown = BAND_ORDER.map((id) => ({
        id,
        models: bands[id].filter((m) => filter === 'all' || (filter === 'free') === (m.freeBots !== 0)),
    }));
    const count = shown.reduce((n, band) => n + band.models.length, 0);

    const seg = (id: Filter, label: string) => (
        <button
            type="button"
            onClick={() => setFilter(id)}
            className={`font-mono text-[11px] tracking-[0.05em] uppercase px-[14px] py-[6px] rounded-full whitespace-nowrap transition-all duration-[120ms] ${
                filter === id ? 'bg-[var(--bg-3)] text-[var(--fg-0)] shadow-[var(--shadow-1)]' : 'text-[var(--fg-2)] hover:text-[var(--fg-0)]'
            }`}
        >
            {label}
        </button>
    );

    return (
        <div>
            <div className="flex items-center gap-3 mb-1.5 flex-wrap">
                <div className="inline-flex items-center p-[3px] border border-[var(--line-2)] rounded-full bg-[var(--bg-1)]">
                    {seg('all', 'All')}
                    {seg('free', 'On Free')}
                    {seg('paid', 'Paid only')}
                </div>
                <span className="text-[12.5px] text-[var(--fg-3)] font-mono whitespace-nowrap">{count} models</span>
            </div>
            {shown.map(({ id, models }) => <Band key={id} meta={BAND_META[id]} models={models} />)}
            <p className="mt-6 text-[12.5px] leading-[1.6] text-[var(--fg-3)]">
                <span className="font-mono text-[var(--fg-2)]">Per turn</span> is what one bot reply costs on average:
                the conversation context it reads, the reply it writes, and the hidden thinking tokens a reasoning model
                burns before answering, all billed at the listed rates. Measured over the last {MEASURED_TURN_COSTS.windowDays} days
                of real games (as of {MEASURED_TURN_COSTS.measuredAt}; twice as long for a model played less); a model that has not been played enough yet shows an
                estimate from its sticker prices. It decides which group a model is in, because two models
                with the same output price can differ five-fold in how much they write per turn.
            </p>
        </div>
    );
}
