'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { LLM_CONSTANTS, SupportedAiModels, getModelDisplayName, getModelTags, type ModelTag } from '@/app/ai/ai-models';
import { getModelPickerOptions, isAllowedAsGameMasterForTier, isStarterModel } from '@/app/ai/model-limit-utils';
import { GAME_MASTER, UserTier, USER_TIERS, type ProviderBlock } from '@/app/api/game-models';
import { providerBlockMessage } from '@/app/api/provider-blocks';
import { useUIControls } from '../context/UIControlsContext';

const TAG_STYLES: Record<ModelTag, { text: string; border: string; bg: string; label: string }> = {
    'very-fast': { text: 'var(--tag-fast-text)', border: 'var(--tag-fast-border)', bg: 'var(--tag-fast-bg)', label: 'very fast' },
    fast: { text: 'var(--tag-fast-text)', border: 'var(--tag-fast-border)', bg: 'var(--tag-fast-bg)', label: 'fast' },
    slow: { text: 'var(--tag-std-text)', border: 'var(--tag-std-border)', bg: 'var(--tag-std-bg)', label: 'slow' },
    'very-slow': { text: 'var(--warn-fg)', border: 'var(--warn-line)', bg: 'var(--warn-soft)', label: 'very slow' },
    'extremely-slow': { text: 'var(--danger)', border: 'oklch(70% 0.13 25 / 0.3)', bg: 'oklch(70% 0.13 25 / 0.08)', label: 'extremely slow' },
    cheap: { text: 'var(--tag-fast-text)', border: 'var(--tag-fast-border)', bg: 'var(--tag-fast-bg)', label: 'cheap' },
    expensive: { text: 'var(--tag-std-text)', border: 'var(--tag-std-border)', bg: 'var(--tag-std-bg)', label: 'expensive' },
};

interface ModelSelectionDialogProps {
    onClose: () => void;
    onSelect: (model: string, enableThinking?: boolean) => void;
    currentModel: string;
    currentThinkingMode?: boolean;
    botName: string;
    gameTier: UserTier;
    usageCounts: Record<string, number>;
    // 'change' (default) permanently switches the bot's model; 'retry' re-runs the failed
    // request with the chosen model AND keeps it as the player's model for the rest of the
    // game; 'retry-once' (a hidden role's night action) applies it to the failed request
    // only, leaving the bot's model untouched; 'reassign' moves every player on a blocked
    // provider to the chosen model.
    mode?: 'change' | 'retry' | 'retry-once' | 'reassign';
    // Providers whose content filter refused this game (Game.providerBlocks): their models
    // are left out of the list entirely and named in a notice, so the player is never
    // offered the option the server would reject.
    blockedProviders?: Record<string, ProviderBlock>;
    // A starter game offers only the cheapest model group (app/utils/starter-limits.ts).
    starterGame?: boolean;
}

export default function ModelSelectionDialog({
    onClose,
    onSelect,
    currentModel,
    botName,
    gameTier,
    usageCounts,
    mode = 'change',
    blockedProviders,
    starterGame = false
}: ModelSelectionDialogProps) {
    const { isModalOpen } = useUIControls();
    const isOpen = isModalOpen('modelSelection');
    const isRetry = mode === 'retry' || mode === 'retry-once';
    const [search, setSearch] = useState('');

    const modelOptions = useMemo(() => {
        // Tested single source of truth for tier rules, usage counts, and the
        // current-model escape hatch. We only strip the suffix (this dialog renders its
        // own labels) and hide disabled non-current models (they can't be selected here).
        return getModelPickerOptions(gameTier, {
            usageCounts,
            currentModel,
        })
            .map(({ model, disabled }) => ({ model, disabled }))
            .filter(option => !(option.disabled && option.model !== currentModel))
            .filter(option => !starterGame || isStarterModel(option.model) || option.model === currentModel)
            .filter(option => {
                const apiKeyName = SupportedAiModels[option.model]?.apiKeyName;
                return !(apiKeyName && blockedProviders?.[apiKeyName]);
            })
            // Models too slow to be the Game Master (`excludedFromGmAndRandom` in the model config), or
            // bots only on the Free tier, are not offered for the GM; the server rejects them too.
            .filter(option => botName !== GAME_MASTER || isAllowedAsGameMasterForTier(option.model, gameTier));
    }, [gameTier, usageCounts, currentModel, blockedProviders, botName, starterGame]);

    const blockedNotices = useMemo(() => Object.values(blockedProviders ?? {}).map(providerBlockMessage), [blockedProviders]);

    // Group by provider
    const groupedModels = useMemo(() => {
        const groups: Record<string, typeof modelOptions> = {};
        const providerNames: Record<string, string> = {
            ANTHROPIC_API_KEY: 'Anthropic', OPENAI_API_KEY: 'OpenAI', GOOGLE_API_KEY: 'Google',
            DEEPSEEK_API_KEY: 'DeepSeek', GROK_API_KEY: 'Grok', MISTRAL_API_KEY: 'Mistral', MOONSHOT_API_KEY: 'Moonshot',
            Z_AI_API_KEY: 'Z.AI', FUGU_API_KEY: 'Sakana Fugu', QWEN_API_KEY: 'Qwen', MINIMAX_API_KEY: 'MiniMax', META_API_KEY: 'Meta'
        };
        for (const opt of modelOptions) {
            const config = SupportedAiModels[opt.model];
            const provider = config ? (providerNames[config.apiKeyName] || 'Other') : 'Other';
            if (!groups[provider]) groups[provider] = [];
            groups[provider].push(opt);
        }
        return Object.entries(groups);
    }, [modelOptions]);

    // Filter by search
    const filteredGroups = useMemo(() => {
        const q = search.toLowerCase();
        if (!q) return groupedModels;
        return groupedModels
            .map(([provider, models]) => [provider, models.filter(m => {
                const name = getModelDisplayName(m.model).toLowerCase();
                return name.includes(q) || provider.toLowerCase().includes(q);
            })] as [string, typeof modelOptions])
            .filter(([, models]) => models.length > 0);
    }, [groupedModels, search]);

    const selectableModels = useMemo(() => modelOptions.filter(o => !o.disabled).map(o => o.model), [modelOptions]);

    const hasThinkingMode = (aiType: string): boolean => {
        return SupportedAiModels[aiType]?.hasThinking === true;
    };

    const [selectedModel, setSelectedModel] = useState('');
    const [isUpdating, setIsUpdating] = useState(false);

    useEffect(() => {
        if (isOpen) {
            const fallbackModel = selectableModels[0] ?? modelOptions[0]?.model ?? '';
            const validModel = currentModel && modelOptions.some(o => o.model === currentModel)
                ? currentModel : fallbackModel;
            setSelectedModel(validModel ?? '');
            setSearch('');
        }
    }, [isOpen, currentModel, modelOptions, selectableModels]);

    const handleConfirm = async () => {
        if (!selectedModel || (currentModel && selectedModel === currentModel)) {
            onClose();
            return;
        }
        setIsUpdating(true);
        try {
            await onSelect(selectedModel, hasThinkingMode(selectedModel));
            onClose();
        } catch (error) {
            console.error('Error updating model:', error);
        } finally {
            setIsUpdating(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50" onClick={onClose}>
            <div className="bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-xl)] p-0 max-w-lg w-full mx-4 shadow-pop" onClick={e => e.stopPropagation()}>
                {/* Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--line-1)]">
                    <div>
                        <h3 className="text-[16px] font-semibold text-[var(--fg-0)]">
                            {isRetry ? 'Retry with a Different Model' : mode === 'reassign' ? `Reassign ${botName} Players` : 'Change AI Model'}
                        </h3>
                        <p className="text-[12px] text-[var(--fg-2)] mt-0.5">
                            {mode === 'retry'
                                ? <>{botName ? <>{botName} &middot; </> : null}retries with the model you pick, and keeps it for the rest of the game</>
                                : mode === 'retry-once'
                                    ? <>{botName ? <>{botName} &middot; </> : null}one-time retry &mdash; no player&apos;s model is changed</>
                                : mode === 'reassign'
                                    ? <>every player still on {botName} moves to the model you pick, for the rest of the game</>
                                    : <>{botName} &middot; Currently: <span className="font-mono">{getModelDisplayName(currentModel)}</span></>}
                        </p>
                    </div>
                    <button onClick={onClose} className="w-8 h-8 rounded-[var(--radius-md)] hover:bg-[var(--bg-3)] text-[var(--fg-2)] flex items-center justify-center transition-colors duration-[120ms]">
                        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7" /></svg>
                    </button>
                </div>

                {/* Search */}
                <div className="px-5 py-3 border-b border-[var(--line-1)]">
                    <input
                        type="text"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Search models..."
                        className="w-full px-3 py-1.5 text-[13px] bg-[var(--bg-2)] border border-[var(--line-2)] rounded-[var(--radius-sm)] text-[var(--fg-0)] placeholder:text-[var(--fg-3)] focus:outline-none focus:border-[var(--accent-line)] focus:shadow-[0_0_0_3px_var(--accent-soft)] transition-all duration-[120ms]"
                        autoFocus
                    />
                </div>

                {blockedNotices.length > 0 && (
                    <div className="mx-4 mb-1 px-3 py-2 rounded-[var(--radius-md)] bg-[oklch(70%_0.13_25_/_0.08)] border border-[oklch(70%_0.13_25_/_0.3)] text-[12px] text-[var(--fg-1)]">
                        {blockedNotices.map(notice => <div key={notice}>{notice}</div>)}
                    </div>
                )}
                {starterGame && (
                    <div className="mx-4 mb-1 px-3 py-2 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-1)] text-[12px] text-[var(--fg-2)]">
                        Starter games use the light model set. Create your own game for the full catalog.
                    </div>
                )}
                {/* Model list */}
                <div className="max-h-[340px] overflow-y-auto px-2 py-2">
                    {filteredGroups.map(([provider, models]) => (
                        <div key={provider}>
                            <div className="px-3 py-1.5 text-[10px] font-mono font-medium uppercase tracking-[0.08em] text-[var(--fg-3)]">
                                {provider}
                            </div>
                            {models.map(({ model, disabled: optDisabled }) => {
                                const isSelected = model === selectedModel;
                                const tags = getModelTags(model);
                                const config = SupportedAiModels[model];
                                return (
                                    <button
                                        key={model}
                                        type="button"
                                        onClick={() => !optDisabled && setSelectedModel(model)}
                                        disabled={optDisabled}
                                        className={`w-full flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] transition-all duration-[120ms] ${
                                            optDisabled ? 'opacity-40 cursor-not-allowed' :
                                            isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-3)] cursor-pointer'
                                        }`}
                                    >
                                        {/* Radio circle */}
                                        <span className={`flex-none w-4 h-4 rounded-full border-2 flex items-center justify-center transition-all duration-[120ms] ${
                                            isSelected ? 'border-[var(--accent)] bg-[var(--accent)]' : 'border-[var(--line-2)]'
                                        }`}>
                                            {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-white"></span>}
                                        </span>
                                        <div className="flex-1 min-w-0 text-left">
                                            <div className="flex items-center gap-2">
                                                <span className={`text-[13px] font-medium ${isSelected ? 'text-[var(--fg-0)]' : 'text-[var(--fg-1)]'}`}>
                                                    {getModelDisplayName(model)}
                                                </span>
                                                {tags.map(tag => {
                                                    const s = TAG_STYLES[tag];
                                                    return (
                                                        <span key={tag} className="text-[9px] font-mono px-1.5 py-0.5 rounded border"
                                                            style={{ color: s.text, borderColor: s.border, backgroundColor: s.bg }}>
                                                            {s.label}
                                                        </span>
                                                    );
                                                })}
                                                {config?.hasThinking && (
                                                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded border border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--accent)]">
                                                        thinking
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    ))}
                </div>

                {/* Footer */}
                <div className="flex justify-end gap-2 px-5 py-4 border-t border-[var(--line-1)]">
                    <button
                        onClick={onClose}
                        disabled={isUpdating}
                        className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms]"
                    >
                        Cancel
                    </button>
                    <button
                        onClick={handleConfirm}
                        disabled={isUpdating || selectedModel === currentModel}
                        className={`px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--on-accent)] hover:brightness-110 transition-all duration-[120ms] ${isUpdating || selectedModel === currentModel ? 'opacity-50 cursor-not-allowed' : ''}`}
                    >
                        {isUpdating
                            ? (isRetry ? 'Retrying...' : mode === 'reassign' ? 'Reassigning...' : 'Updating...')
                            : (isRetry ? 'Retry' : mode === 'reassign' ? 'Reassign' : 'Apply')}
                    </button>
                </div>
            </div>
        </div>
    );
}
