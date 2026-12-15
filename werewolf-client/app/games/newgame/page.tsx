'use client';

import Link from "next/link";
import React, {useEffect, useMemo, useRef, useState} from 'react';
import { isFreeSpendLimitError, isInsufficientBalanceError, isProviderBudgetDepletedError } from '@/app/api/errors';
import SpendLimitModal from '@/app/components/SpendLimitModal';
import {useRouter} from 'next/navigation';
import {useSession} from 'next-auth/react';
import {isGuestEmail} from '@/app/utils/guest';
import {createGame, getPreviewProgress, previewGameAction} from '@/app/api/game-actions';
import {generateDraftIllustrations, getAvatarDraft, reframeDraftAvatar} from '@/app/api/avatar-draft-actions';
import {deletePreviewDraft, getPreviewDraft, savePreviewDraft} from '@/app/api/preview-draft-actions';
import {PreviewDraftPayload} from '@/app/utils/preview-drafts';
import {getPreviewShare, leavePreviewDraft, sharePreviewDraft} from '@/app/api/preview-share-actions';
import {applyClaims, ClaimedCharacter, claimedCharactersOf} from '@/app/utils/preview-share';
import {usePreviewView} from '@/app/games/preview/use-preview-view';
import type {PreviewProgress} from '@/app/ai/preview-generation';
import {AVATAR_DRAFT_IN_PROGRESS, AVATAR_GM_KEY, AvatarDraftState, AvatarFraming, avatarSheetKey, DEFAULT_GAME_MODE, GAME_MODES, GAME_ROLES, GameMode, GamePreview, GamePreviewWithGeneratedBots, getRandomVoiceForGender, RANDOM_ROLE, UserTier, USER_TIERS, maxWerewolvesFor, MIN_WEREWOLVES} from "@/app/api/game-models";
import {duplicateNameErrors, sanitizePlayerName, validatePlayerName} from "@/app/utils/name-utils";
import {circleFocus} from "@/app/utils/avatar-framing";
import IllustrationsPanel, {CastEntry, draftFraming, draftImageUrl} from '@/app/games/newgame/components/IllustrationsPanel';
import CastList, {RowPortrait} from '@/app/games/newgame/components/CastList';
import GeneratingStatus from '@/app/games/newgame/components/GeneratingStatus';
import {iconButton, InfoButton, inputStyle, labelStyle, monoLabel, monoMeta, PlayIcon, primaryButton, secondaryButton, SegmentedControl} from '@/app/games/newgame/components/form-ui';
import ReframeModal from '@/app/components/ReframeModal';
import {LLM_CONSTANTS, SupportedAiModels, getModelDisplayName, isAllowedAsGameMaster, isExcludedFromGmAndRandom, modelHasTag, modelIsFast} from "@/app/ai/ai-models";
import {FREE_TIER_UNLIMITED, getCandidateModelsForTier, getGameMasterCandidateModelsForTier, getModelPickerOptions, getPerGameModelLimit} from "@/app/ai/model-limit-utils";
import AIModelSelect from '@/app/components/AIModelSelect';
import ModelSelectDropdown from '@/app/components/ModelSelectDropdown';
import SelectDropdown from '@/app/components/SelectDropdown';
import {ART_STYLE_MAX_LENGTH, sanitizeArtStyle} from "@/app/utils/art-style";
import {INPUT_LIMITS} from "@/app/utils/input-limits";
import {ttsService} from "@/app/services/tts-service";
import {getVoiceConfig, getDefaultVoiceProvider, SUPPORTED_VOICE_PROVIDERS, VOICE_PROVIDER_DESCRIPTIONS, VOICE_PROVIDER_DISPLAY_NAMES, VoiceProvider} from "@/app/ai/voice-config";
import {DEFAULT_GAME_LANGUAGE, GAME_LANGUAGES} from "@/app/ai/game-language";
import {previewEdits} from '@/app/games/newgame/preview-edits';

// Marks `lastSavedDraftRef` right after a saved preview was opened: the form's first state
// is what the server already has.
const RESTORED_DRAFT = '\u0000restored';
const RANDOM_NAMES = ['Bob', 'John', 'Alex', 'Sam', 'Max', 'Leo', 'Kai', 'Finn'];
const RANDOM_THEMES = ['Dracula', 'Sherlock Holmes', 'Cthulhu Mythos', 'Treasure Island', 'Spaceship Crew', 'Wild West Town'];

function pickRandom<T>(arr: T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
}

// Default GM pick: the GM narrates every turn, so speed matters most.
// Prefer fast+cheap, then any fast, then whatever the pool allows.
function pickDefaultGmModel(pool: string[]): string {
    const fastCheap = pool.filter(m => modelIsFast(m) && modelHasTag(m, 'cheap'));
    const fast = fastCheap.length > 0 ? fastCheap : pool.filter(m => modelIsFast(m));
    const candidates = fast.length > 0 ? fast : pool;
    return candidates.length > 0 ? pickRandom(candidates) : LLM_CONSTANTS.RANDOM;
}

// One word of letters and digits in any script — the rule createGame enforces (name-utils).
const validateName = validatePlayerName;

// Per-bot name errors for the cast list: the format rule, then uniqueness across
// the table (human included) — the same check createGame enforces. Recomputed
// for the whole cast on every edit, since renaming one bot can clear another's
// duplicate error.
const botNameErrorsFor = (humanName: string, botNames: string[]): {[key: number]: string} => {
    const errors: {[key: number]: string} = {};
    botNames.forEach((botName, index) => {
        const formatError = validateName(botName);
        if (formatError) errors[index] = formatError;
    });
    Object.entries(duplicateNameErrors(humanName, botNames)).forEach(([index, message]) => {
        if (!errors[Number(index)]) errors[Number(index)] = message;
    });
    return errors;
};

const validateTheme = (theme: string): string | null => {
    if (!theme.trim()) {
        return "Theme cannot be empty";
    }
    return null;
};

const AVAILABLE_ROLES = [GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE, GAME_ROLES.MANIAC];
const ROLE_TOOLTIPS: Record<string, string> = {
    [GAME_ROLES.DOCTOR]: 'Each night, protects one player from werewolf attacks. Cannot protect the same player two nights in a row. Has a one-time ability to kill instead of protect.',
    [GAME_ROLES.DETECTIVE]: 'Each night, investigates one player to learn if they are evil (werewolf or maniac) or innocent. Cannot investigate the same player twice. Has a one-time ability to kill a player instead of investigating.',
    [GAME_ROLES.MANIAC]: 'Each night, abducts one player — blocking all their actions and any actions targeting them. Abductions are secret. If the maniac dies at night, the abducted victim dies too. Aligned with villagers.',
};
const ROLE_GLYPHS: Record<string, React.ReactNode> = {
    doctor: (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M7 3v8M3 7h8" /></svg>
    ),
    detective: (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="5.5" cy="5.5" r="3.5" /><path d="M8.5 8.5L12.5 12.5" /></svg>
    ),
    maniac: (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M7 2L12 12H2L7 2Z" /></svg>
    ),
};

const SECTION = "px-[clamp(16px,3vw,28px)] py-5 flex gap-5 flex-wrap";
const SECTION_LABEL = `${monoLabel} flex-[0_0_88px] pt-2`;
const SECTION_BODY = "flex-[1_1_320px] min-w-0 flex flex-col gap-3.5";
const CARD = "bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] px-[clamp(14px,3vw,18px)] py-4 flex flex-col";

export default function CreateNewGamePage() {
    const { data: session, status } = useSession();
    const router = useRouter();

    // All hooks must be called before any conditional returns
    const [name, setName] = useState(() => pickRandom(RANDOM_NAMES));
    const [theme, setTheme] = useState(() => pickRandom(RANDOM_THEMES));
    const [description, setDescription] = useState('');
    // The language the whole game is played in (story, bots, Game Master). Fixed once the
    // preview is generated: the story and the translated fixed lines are made for it.
    const [language, setLanguage] = useState<string>(DEFAULT_GAME_LANGUAGE);
    // Free-text drawing direction for avatars/illustrations — image prompts only,
    // never the story prompts. Stays editable after the preview is generated, so
    // the live value (not the one baked into gameData) is what createGame gets.
    const [artStyle, setArtStyle] = useState('');
    // Set by a preview that judged the art style as something the image model
    // would refuse: the field is cleared and this line explains why.
    const [artStyleNotice, setArtStyleNotice] = useState<string | null>(null);
    const [playerCount, setPlayerCount] = useState(12);
    const [werewolfCount, setWerewolfCount] = useState(3);
    const [specialRoles, setSpecialRoles] = useState<string[]>([GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE, GAME_ROLES.MANIAC]);
    const [humanPlayerRole, setHumanPlayerRole] = useState<string>(RANDOM_ROLE);
    const [longReplies, setLongReplies] = useState(false);
    // Role-play (default) or tactical bots — see GAME_MODES. Stays editable after the
    // preview is generated; createGame gets the live value.
    const [gameMode, setGameMode] = useState<GameMode>(DEFAULT_GAME_MODE);
    const [gameMasterAiType, setGameMasterAiType] = useState<string>(() => {
        // Initial seed from the full catalog. Tier/key data isn't loaded yet on first
        // render — a reconciliation effect below re-picks from the user's actually-allowed
        // pool once that data is in.
        return pickDefaultGmModel(
            Object.values(LLM_CONSTANTS).filter(m => m !== LLM_CONSTANTS.RANDOM && isAllowedAsGameMaster(m))
        );
    });
    // The untouched form sends this list BY NAME, never RANDOM, so the server's Random
    // pool rule does not apply to it: the default must leave the `excludedFromGmAndRandom`
    // models (slow or timing out) unticked itself. A player can still tick them.
    // Found 2026-10-23: every game created after the pool rule shipped still had 4-6
    // of them, because the default selected the whole catalog.
    const [selectedPlayerAiTypes, setSelectedPlayerAiTypes] = useState<string[]>(
        Object.values(LLM_CONSTANTS).filter(model => model !== LLM_CONSTANTS.RANDOM && !isExcludedFromGmAndRandom(model))
    );
    const [isFormValid, setIsFormValid] = useState(false);
    const [gameData, setGameData] = useState<GamePreviewWithGeneratedBots | null>(null);
    // The preview exactly as it came back, so Create can count what was edited on it.
    const previewBaselineRef = useRef<GamePreviewWithGeneratedBots | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    // isLoading also covers createGame; the status card belongs to preview runs only.
    const [isPreviewing, setIsPreviewing] = useState(false);
    // Stage of the running preview generation (casting → character-sheet batches), polled
    // from the server while isLoading; null before the first poll lands.
    const [previewProgress, setPreviewProgress] = useState<PreviewProgress | null>(null);
    const [error, setError] = useState<string | null>(null);
    // Spend-cap refusal popup. The inline banner below keeps the same text after dismissal.
    const [spendLimitNotice, setSpendLimitNotice] = useState<string | null>(null);
    const [isSpeaking, setIsSpeaking] = useState(false);
    const [nameError, setNameError] = useState<string | null>(null);
    const [themeError, setThemeError] = useState<string | null>(null);
    const [playersAiError, setPlayersAiError] = useState<string | null>(null);
    const [, setFastModelsOnly] = useState(false);
    const [botNameErrors, setBotNameErrors] = useState<{[key: number]: string}>({});
    const [userTier, setUserTier] = useState<UserTier>('free');
    // Whether this account may still create a game with the form: a Free account has one
    // (app/utils/custom-game.ts). The server decides; this only chooses what the page shows.
    const [customGameAllowed, setCustomGameAllowed] = useState(true);
    const [isTierLoaded, setIsTierLoaded] = useState(false);
    // Voice set the cast is drawn from. Seeded from the user's last pick and
    // fixed once a preview exists: its voice ids belong to this set, and the
    // game keeps it for life (only voices within the set change in-game).
    const [voiceProvider, setVoiceProvider] = useState<VoiceProvider>(getDefaultVoiceProvider());
    // Paid tier: the illustration set drawn for this preview (server-side
    // draft, polled while it draws). null until the player asks for one.
    const [draft, setDraft] = useState<AvatarDraftState | null>(null);
    const [draftBusy, setDraftBusy] = useState(false);
    const [draftError, setDraftError] = useState<string | null>(null);
    // Portrait clicked in the illustrations grid — opens its crop editor over
    // the sheet it was cut from.
    const [reframeEntry, setReframeEntry] = useState<CastEntry | null>(null);
    const hasInitializedPlayerModels = useRef(false);
    // Saved preview (app/utils/preview-drafts.ts): the draft this form writes to, the text
    // it last wrote, the write in flight, and whether Create has taken over.
    const previewDraftIdRef = useRef<string | null>(null);
    const lastSavedDraftRef = useRef<string | null>(null);
    const draftSaveInFlightRef = useRef<Promise<unknown> | null>(null);
    const gameCreatedRef = useRef(false);
    const draftRestoreStartedRef = useRef(false);
    const [draftSaveState, setDraftSaveState] = useState<'saving' | 'saved' | 'failed' | null>(null);
    const [draftRestoreError, setDraftRestoreError] = useState<string | null>(null);
    // Shared preview (app/utils/preview-share.ts): the link's secret once the host has
    // invited friends, and the characters friends play, which are theirs to write.
    const [shareToken, setShareToken] = useState<string | null>(null);
    const [sharedDraftId, setSharedDraftId] = useState<string | null>(null);
    const [claimed, setClaimed] = useState<ClaimedCharacter[]>([]);
    const claimedRef = useRef<ClaimedCharacter[]>([]);
    const [shareBusy, setShareBusy] = useState(false);
    const [shareError, setShareError] = useState<string | null>(null);
    const [copied, setCopied] = useState<string | null>(null);
    const playerOptions = useMemo(() => {
        // 8–16 players. 12 was a leftover of the API-tier removal; a full table is 16.
        const minPlayers = 8, maxPlayers = 16;
        return Array.from({ length: maxPlayers - minPlayers + 1 }, (_, i) => i + minPlayers);
    }, []);
    const candidateModels = useMemo(() => getCandidateModelsForTier(userTier), [userTier]);

    const gmModelOptions = useMemo(() => {
        // Tested single source of truth: the tier's models minus the ones too slow to be the GM.
        return getGameMasterCandidateModelsForTier(userTier)
            .map(model => {
                const name = getModelDisplayName(model);
                return { model, disabled: false, label: name, displayLabel: name };
            });
    }, [userTier]);

    // Free tier shows ALL models (available selectable, unavailable greyed out via
    // showUnavailableDisabled). Single tested source of truth — no inline tier rules here.
    const playerPickerOptions = useMemo(
        () => getModelPickerOptions(userTier, { showUnavailableDisabled: true }),
        [userTier]
    );
    const playerModelOptions = useMemo(
        () => playerPickerOptions.map(o => o.model),
        [playerPickerOptions]
    );

    // For the multi-select: provide meta (disabled + counter suffix) for each model option.
    const playerModelOptionMeta = useMemo(() => {
        if (userTier !== USER_TIERS.FREE) return undefined;
        const metaByModel = new Map(playerPickerOptions.map(o => [o.model, o]));
        return (model: string) => {
            const o = metaByModel.get(model);
            return o ? { disabled: o.disabled, suffix: o.suffix } : undefined;
        };
    }, [userTier, playerPickerOptions]);

    // Redirect to login if not authenticated
    useEffect(() => {
        if (status === 'unauthenticated') {
            router.push('/api/auth/signin');
        }
        // A guest (app/utils/guest.ts) plays ready-made stories only; the server refuses
        // the form's actions too.
        if (isGuestEmail(session?.user?.email)) {
            router.replace('/?login=true&callbackUrl=%2Fgames%2Fnewgame');
        }
    }, [status, router, session?.user?.email]);

    useEffect(() => {
        if (status !== 'authenticated' || isTierLoaded) {
            return;
        }

        let cancelled = false;

        const loadTier = async () => {
            try {
                const response = await fetch('/api/user-tier');
                if (!cancelled && response?.ok) {
                    const data = await response.json();
                    setUserTier(data.tier as UserTier);
                    setCustomGameAllowed(data.customGame !== false);
                    if (SUPPORTED_VOICE_PROVIDERS.includes(data.voiceProvider)) setVoiceProvider(data.voiceProvider as VoiceProvider);
                }
            } catch (err) {
                console.error('Failed to load user tier for model selection', err);
                // Fallback to existing default (free) if we cannot load the tier
            } finally {
                if (!cancelled) {
                    setIsTierLoaded(true);
                }
            }
        };

        loadTier();

        return () => {
            cancelled = true;
        };
    }, [status, isTierLoaded]);

    // Under half the table, and never more than the seats left after the special roles
    // (same rule createGame enforces).
    const maxWerewolves = maxWerewolvesFor(playerCount, specialRoles.length);
    useEffect(() => {
        if (werewolfCount > maxWerewolves) {
            setWerewolfCount(maxWerewolves);
        } else if (werewolfCount < MIN_WEREWOLVES) {
            setWerewolfCount(MIN_WEREWOLVES);
        }
    }, [maxWerewolves, werewolfCount]);

    useEffect(() => {
        const nameValidationError = validateName(name);
        setNameError(nameValidationError);

        const themeValidationError = validateTheme(theme);
        setThemeError(themeValidationError);

        let playersAiValidationError = selectedPlayerAiTypes.length === 0 ? 'At least one AI model must be selected' : null;

        if (!playersAiValidationError && userTier === USER_TIERS.FREE) {
            const requiredBots = Math.max(0, playerCount - 1);
            const totalCapacity = selectedPlayerAiTypes.reduce<number>((total, model) => {
                if (total === FREE_TIER_UNLIMITED) {
                    return total;
                }

                try {
                    const limit = getPerGameModelLimit(model, 'free');
                    if (limit === FREE_TIER_UNLIMITED) {
                        return FREE_TIER_UNLIMITED;
                    }
                    return total + limit;
                } catch (err) {
                    console.warn('Unable to evaluate free tier capacity for model', model, err);
                    return total;
                }
            }, 0);

            if (totalCapacity !== FREE_TIER_UNLIMITED && totalCapacity < requiredBots) {
                const capacityLabel = totalCapacity === 1 ? '1 bot' : `${totalCapacity} bots`;
                const requiredLabel = requiredBots === 1 ? '1 bot' : `${requiredBots} bots`;
                playersAiValidationError = `Selected models can cover only ${capacityLabel} on the free tier. Add more models to cover ${requiredLabel}.`;
            }
        }

        setPlayersAiError(playersAiValidationError);

        setIsFormValid(
            name.trim() !== '' &&
            theme.trim() !== '' &&
            selectedPlayerAiTypes.length > 0 &&
            !nameValidationError &&
            !themeValidationError &&
            !playersAiValidationError
        );
    }, [name, theme, selectedPlayerAiTypes, userTier, playerCount]);

    useEffect(() => {
        if (gameData && !gameData.gameMasterVoice) {
            setGameData({ ...gameData, gameMasterVoice: getRandomVoiceForGender('male') });
        }
    }, [gameData]);

    // The cast the illustrations are for, keyed the way the server keys
    // portrait docs (sanitized names + the GM key). A draft drawn for a
    // different key set is shown but not attached to the game.
    const cast = useMemo<CastEntry[]>(() => {
        if (!gameData) return [];
        return [
            ...gameData.bots.map(bot => ({ key: sanitizePlayerName(bot.name), name: bot.name, kind: 'bot' as const })),
            { key: sanitizePlayerName(gameData.name), name: gameData.name, kind: 'you' as const },
            { key: AVATAR_GM_KEY, name: 'Game Master', kind: 'gm' as const },
        ];
    }, [gameData]);
    const draftMatchesNames = useMemo(() => {
        if (!draft) return false;
        const a = [...draft.keys].sort(), b = cast.map(c => c.key).sort();
        return a.length === b.length && a.every((k, i) => k === b[i]);
    }, [draft, cast]);
    // Compared sanitized, the way the server records it, so stray spaces in
    // the field don't count as a new style.
    const draftMatchesStyle = !!draft && (draft.artStyle ?? '') === (sanitizeArtStyle(artStyle) ?? '');
    const draftMatchesCast = draftMatchesNames && draftMatchesStyle;
    const draftReadyForCast = draft?.status === 'ready' && draftMatchesCast;

    // Poll the draft while the server draws it. The draw runs off the request
    // (like avatar generation at game creation), so this is the only way the
    // page learns it landed. 100 × 3s outlasts the worst case; the server also
    // reports a run that died as failed after its stale window.
    useEffect(() => {
        if (draft?.status !== 'generating') return;
        let cancelled = false;
        const poll = async () => {
            for (let i = 0; i < 100 && !cancelled; i++) {
                await new Promise(resolve => setTimeout(resolve, 3000));
                if (cancelled) return;
                try {
                    const fresh = await getAvatarDraft();
                    if (cancelled) return;
                    if (fresh) {
                        setDraft(fresh);
                        if (fresh.status !== 'generating') return;
                    }
                } catch (err) {
                    console.error('Illustration draft poll failed', err);
                }
            }
        };
        poll();
        return () => { cancelled = true; };
    }, [draft?.status]);

    // Takes the preview explicitly: the auto-draw right after a preview lands
    // runs before React has committed that preview to gameData.
    const drawIllustrations = async (preview: GamePreviewWithGeneratedBots) => {
        if (draftBusy) return;
        setDraftBusy(true);
        setDraftError(null);
        try {
            const state = await generateDraftIllustrations({
                theme: preview.theme,
                description: preview.description,
                artStyle,
                humanPlayerName: preview.name,
                bots: preview.bots.map(bot => ({ name: bot.name, gender: bot.gender, story: bot.story, visualDescription: bot.visualDescription })),
            });
            setDraft(state);
        } catch (err: any) {
            setDraftError(err?.message ?? 'Drawing failed.');
        } finally {
            setDraftBusy(false);
        }
    };

    const handleGenerateIllustrations = async () => {
        if (!gameData || draft?.status === 'generating') return;
        await drawIllustrations(gameData);
    };

    // Save a moved crop: the server re-cuts the card from the stored sheet and
    // bumps that one key's cache-buster; the local draft picks both up so the
    // grid and the cast rows show the new crop without a poll.
    const handleReframeSave = async (key: string, index: number, framing: AvatarFraming) => {
        const result = await reframeDraftAvatar(key, index, framing);
        if (!result) throw new Error('This portrait has no sheet to reframe on.');
        setDraft(prev => {
            if (!prev) return prev;
            const entry = prev.avatarVariants[key];
            if (!entry) return prev;
            return {
                ...prev,
                avatarVariants: { ...prev.avatarVariants, [key]: { ...entry, framing: { ...(entry.framing ?? {}), [String(index)]: result.framing } } },
                avatarVersions: { ...prev.avatarVersions, [key]: result.version },
            };
        });
        setReframeEntry(null);
    };

    // GM defaults to RANDOM, resolved during preview generation

    useEffect(() => {
        if (!isTierLoaded) {
            return;
        }

        // Only candidate (available) models should be auto-selected
        const availablePlayerModels = candidateModels.filter(m => m !== LLM_CONSTANTS.RANDOM);
        // Set actually shown in the UI.
        const visiblePlayerModels = playerModelOptions;

        setSelectedPlayerAiTypes(prev => {
            const filtered = prev.filter(model => visiblePlayerModels.includes(model) && availablePlayerModels.includes(model));

            if (!hasInitializedPlayerModels.current) {
                hasInitializedPlayerModels.current = true;
                if (filtered.length > 0) {
                    return filtered;
                }
                // Fall back to whatever is actually visible, reliable models first.
                const reliable = visiblePlayerModels.filter(model => !isExcludedFromGmAndRandom(model));
                return reliable.length > 0 ? reliable : visiblePlayerModels;
            }

            if (filtered.length !== prev.length) {
                return filtered;
            }

            return prev;
        });
    }, [isTierLoaded, userTier, playerModelOptions, candidateModels]);

    // If the auto-picked GM model isn't allowed for the current tier, re-pick from
    // the user's actually-allowed models (fast preferred), regardless of tier.
    useEffect(() => {
        if (!isTierLoaded) return;
        if (gameMasterAiType === LLM_CONSTANTS.RANDOM) return;

        // Tested single source of truth for the allowed-for-this-user set (tier + GM speed rule).
        const allowed = getGameMasterCandidateModelsForTier(userTier);
        if (allowed.includes(gameMasterAiType)) return;

        setGameMasterAiType(pickDefaultGmModel(allowed.filter(m => m !== LLM_CONSTANTS.RANDOM)));
    }, [isTierLoaded, userTier, gameMasterAiType]);

    // Compute per-model usage counts from preview data (GM + all bots)
    const previewUsageCounts = useMemo(() => {
        if (!gameData) return {};
        const counts: Record<string, number> = {};
        const increment = (model?: string) => {
            if (!model) return;
            counts[model] = (counts[model] ?? 0) + 1;
        };
        increment(gameData.gameMasterAiType);
        for (const bot of gameData.bots) {
            increment(bot.playerAiType);
        }
        return counts;
    }, [gameData]);

    // Build option list with remaining capacity for preview model dropdowns. Tier/usage
    // rules come from the shared helper; here we only decorate to the dropdown's shape.
    const getPreviewModelOptions = useMemo(() => {
        return (currentModel: string) =>
            getModelPickerOptions(userTier, {
                usageCounts: userTier === USER_TIERS.FREE ? previewUsageCounts : undefined,
                currentModel,
            }).map(({ model, disabled, suffix }) => {
                const displayLabel = getModelDisplayName(model);
                return { model, disabled, label: suffix ? `${displayLabel} ${suffix}` : displayLabel, displayLabel };
            });
    }, [userTier, previewUsageCounts]);

    // Open a saved preview: /games/newgame?draft=<id> puts the form and the preview back as
    // they were left. After the tier is known, so the tier's own defaults do not overwrite
    // what the draft restores. The address is read from `window` on purpose: useSearchParams
    // would need a Suspense boundary around this whole page.
    useEffect(() => {
        if (status !== 'authenticated' || !isTierLoaded || draftRestoreStartedRef.current) return;
        draftRestoreStartedRef.current = true;
        const draftId = new URLSearchParams(window.location.search).get('draft');
        if (!draftId) return;
        let cancelled = false;
        (async () => {
            try {
                const saved = await getPreviewDraft(draftId);
                if (cancelled) return;
                if (!saved) {
                    setDraftRestoreError('This draft no longer exists. You can start a new game below.');
                    window.history.replaceState(window.history.state, '', '/games/newgame');
                    return;
                }
                const {form, preview, baseline} = saved;
                setName(form.name);
                setTheme(form.theme);
                setDescription(form.description ?? '');
                if (typeof form.language === 'string') setLanguage(form.language);
                setArtStyle(form.artStyle ?? '');
                if (Number.isFinite(form.playerCount)) setPlayerCount(form.playerCount);
                if (Number.isFinite(form.werewolfCount)) setWerewolfCount(form.werewolfCount);
                if (Array.isArray(form.specialRoles)) setSpecialRoles(form.specialRoles);
                if (typeof form.humanPlayerRole === 'string') setHumanPlayerRole(form.humanPlayerRole);
                setLongReplies(form.longReplies === true);
                if ((Object.values(GAME_MODES) as string[]).includes(form.gameMode)) setGameMode(form.gameMode as GameMode);
                if (typeof form.gameMasterAiType === 'string') setGameMasterAiType(form.gameMasterAiType);
                if ((SUPPORTED_VOICE_PROVIDERS as readonly string[]).includes(form.voiceProvider)) setVoiceProvider(form.voiceProvider as VoiceProvider);
                if (Array.isArray(form.playersAiType) && form.playersAiType.length > 0) setSelectedPlayerAiTypes(form.playersAiType);
                setGameData(preview);
                previewBaselineRef.current = baseline ?? preview;
                setBotNameErrors(botNameErrorsFor(preview.name, preview.bots.map(bot => bot.name)));
                previewDraftIdRef.current = draftId;
                // The first save after a restore would write back what was just read.
                lastSavedDraftRef.current = RESTORED_DRAFT;
                setDraftSaveState('saved');
                const token = await getPreviewShare(draftId).catch(() => null);
                if (!cancelled && token) {
                    setShareToken(token);
                    setSharedDraftId(draftId);
                }
                // Illustrations drawn for this cast, when the account's set is still that one.
                const drawn = await getAvatarDraft().catch(() => null);
                if (!cancelled && drawn) setDraft(drawn);
            } catch (err) {
                console.error('Could not open the saved preview', err);
                if (!cancelled) setDraftRestoreError('Could not open this draft. Reload the page to try again.');
            }
        })();
        return () => { cancelled = true; };
    }, [status, isTierLoaded]);

    // Save the preview as a draft the moment it exists, and again a little after every edit.
    useEffect(() => {
        if (!gameData || isPreviewing || gameCreatedRef.current) return;
        const payload: PreviewDraftPayload = {
            form: {
                name, theme, description, language, artStyle, playerCount, werewolfCount, specialRoles,
                humanPlayerRole, longReplies, gameMode, gameMasterAiType, voiceProvider,
                playersAiType: selectedPlayerAiTypes,
            },
            preview: gameData,
            baseline: previewBaselineRef.current,
        };
        const json = JSON.stringify(payload);
        if (lastSavedDraftRef.current === RESTORED_DRAFT) {
            lastSavedDraftRef.current = json;
            return;
        }
        if (json === lastSavedDraftRef.current) return;
        // A new preview is saved at once; an edit waits for the typing to stop.
        const timer = setTimeout(() => {
            if (gameCreatedRef.current) return;
            setDraftSaveState('saving');
            const run = (async () => {
                // One write at a time: the first save is what gives the draft its id.
                await draftSaveInFlightRef.current?.catch(() => undefined);
                if (gameCreatedRef.current) return;
                const result = await savePreviewDraft(previewDraftIdRef.current, payload);
                if (result.ok) {
                    lastSavedDraftRef.current = json;
                    if (previewDraftIdRef.current !== result.id) {
                        previewDraftIdRef.current = result.id;
                        window.history.replaceState(window.history.state, '', `/games/newgame?draft=${result.id}`);
                    }
                    setDraftSaveState('saved');
                } else {
                    // Removed elsewhere: the next edit starts a new draft.
                    if (result.error === 'Draft not found') previewDraftIdRef.current = null;
                    setDraftSaveState('failed');
                }
            })();
            draftSaveInFlightRef.current = run;
        }, previewDraftIdRef.current ? 2500 : 0);
        return () => clearTimeout(timer);
    }, [gameData, isPreviewing, name, theme, description, language, artStyle, playerCount, werewolfCount, specialRoles,
        humanPlayerRole, longReplies, gameMode, gameMasterAiType, voiceProvider, selectedPlayerAiTypes]);

    // Friends at the shared preview: their characters are written over the form's own copy
    // as they change them (and a rename follows into the other stories).
    usePreviewView(sharedDraftId, view => {
        const next = claimedCharactersOf(view);
        claimedRef.current = next;
        setClaimed(next);
        setGameData(current => {
            if (!current || next.length === 0) return current;
            const merged = applyClaims(current, next);
            return JSON.stringify(merged) === JSON.stringify(current) ? current : merged;
        });
    });

    // If the selected role becomes unavailable (its special role was unchecked), fall back to Random.
    // Must run before any conditional returns to keep hook order stable.
    useEffect(() => {
        const specialRoleValues: string[] = [GAME_ROLES.MANIAC, GAME_ROLES.DOCTOR, GAME_ROLES.DETECTIVE];
        if (specialRoleValues.includes(humanPlayerRole) && !specialRoles.includes(humanPlayerRole)) {
            setHumanPlayerRole(RANDOM_ROLE);
        }
    }, [specialRoles, humanPlayerRole]);

    // Show loading while checking auth
    if (status === 'loading') {
        return (
            <div className="flex items-center justify-center h-full">
                <div className="text-white text-xl">Loading...</div>
            </div>
        );
    }

    // Don't render if not authenticated
    if (!session) {
        return null;
    }

    // Helper function to check if a model has thinking capabilities
    const hasThinkingMode = (aiType: string): boolean => {
        if (aiType === LLM_CONSTANTS.RANDOM) return true; // Allow thinking mode for random (will be applied to actual model)
        const modelConfig = SupportedAiModels[aiType];
        return modelConfig?.hasThinking === true;
    };

    // "Your Role" options. Villager and Werewolf are always available; the special roles
    // are only selectable when their corresponding special role is enabled above.
    const humanRoleOptions = [
        { value: RANDOM_ROLE, label: 'Random' },
        { value: GAME_ROLES.VILLAGER, label: 'Villager' },
        { value: GAME_ROLES.WEREWOLF, label: 'Werewolf' },
        { value: GAME_ROLES.MANIAC, label: 'Maniac', disabled: !specialRoles.includes(GAME_ROLES.MANIAC) },
        { value: GAME_ROLES.DOCTOR, label: 'Doctor', disabled: !specialRoles.includes(GAME_ROLES.DOCTOR) },
        { value: GAME_ROLES.DETECTIVE, label: 'Detective', disabled: !specialRoles.includes(GAME_ROLES.DETECTIVE) },
    ];

    const handleGeneratePreview = async () => {
        const gamePreviewData: GamePreview = {
            name,
            theme,
            description,
            language,
            artStyle,
            playerCount,
            werewolfCount,
            specialRoles,
            humanPlayerRole,
            longReplies,
            gameMode,
            gameMasterAiType,
            voiceProvider,
            playersAiType: selectedPlayerAiTypes.length > 0 ? selectedPlayerAiTypes : [LLM_CONSTANTS.RANDOM]
        };

        setIsLoading(true);
        setIsPreviewing(true);
        setError(null);
        setPreviewProgress(null);

        // Progress channel: the server writes the pipeline's stage under this token while
        // previewGame runs; poll it until the action itself returns.
        const progressId = typeof crypto !== 'undefined' && 'randomUUID' in crypto
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
        let polling = true;
        (async () => {
            while (polling) {
                await new Promise(resolve => setTimeout(resolve, 1500));
                if (!polling) return;
                try {
                    const fresh = await getPreviewProgress(progressId);
                    if (polling && fresh) setPreviewProgress(fresh);
                } catch (err) {
                    console.error('Preview progress poll failed', err);
                }
            }
        })();

        try {
            // The action reports failure as a value: a thrown error loses its message in
            // production, and the mapping in the catch below needs the real text.
            const result = await previewGameAction(gamePreviewData, progressId);
            if (!result.ok) {
                throw new Error(result.error);
            }
            const game: GamePreviewWithGeneratedBots = result.preview;

            // Set all thinking modes to false by default
            const updatedGame: GamePreviewWithGeneratedBots = {
                ...game,
                gameMasterThinking: false,
                bots: game.bots.map(bot => ({
                    ...bot,
                    name: sanitizePlayerName(bot.name) || bot.name,
                    enableThinking: false
                }))
            };

            // Validate initial bot names
            setBotNameErrors(botNameErrorsFor(updatedGame.name, updatedGame.bots.map(bot => bot.name)));

            // A regenerated cast replaces only the characters no friend plays.
            setGameData(applyClaims(updatedGame, claimedRef.current));
            previewBaselineRef.current = updatedGame;
            // The screen set the art style aside: clear the field so Create
            // and the drafts send none, and say why under it.
            if (updatedGame.artStyleNotice) {
                setArtStyle('');
                setArtStyleNotice(updatedGame.artStyleNotice);
            }
            // A new cast: whatever was drawn belongs to the previous one.
            setDraft(null);
            setDraftError(null);
            setReframeEntry(null);
            // Paid tier: start drawing this cast right away instead of waiting
            // for a click. Create Game adopts a set that is still in progress,
            // so the player never has to wait for it; the panel keeps its
            // button for redraws. Not awaited: a draw failure (no balance,
            // provider down) shows in the panel and must not fail the preview.
            if (userTier === USER_TIERS.PAID) {
                void drawIllustrations(updatedGame);
            }
        } catch (err: any) {
            // Provide user-friendly error messages for common issues
            let userFriendlyError = err.message;
            // The server tags model failures with the pipeline stage ("(while
            // casting the lobby)"); keep that tail on whatever friendly text follows.
            const stageTail = /\(while [^)]+\)\s*$/.exec(err.message)?.[0];

            if (isFreeSpendLimitError(err.message) || isInsufficientBalanceError(err.message)) {
                // The free-tier spend cap and the empty-prepaid-balance refusals are already
                // player-worded (and name the profile page); the generic "API" branches
                // below must not overwrite them.
                userFriendlyError = err.message;
                // Announce it up front too: on this page the inline banner sits below the
                // fold after a long form, and a player who just waited on a preview should
                // not have to hunt for why nothing happened. For the balance case the
                // popup is also where the two exits (add funds / switch to Free) are buttons.
                setSpendLimitNotice(err.message);
            } else if (err.message.includes('failed to produce a valid response')) {
                userFriendlyError = `The Game Master model failed to produce a valid response — the output was empty, malformed or cut off. This happens occasionally; generate the preview again, or pick a different Game Master model.`;
            } else if (err.message.includes('Failed to parse JSON response') || err.message.includes('JSON mode failed')) {
                userFriendlyError = `The AI model had trouble generating a properly formatted response. This sometimes happens with certain models. Please try again, or consider using a different AI model for the Game Master.`;
            } else if (err.message.includes('Response validation failed')) {
                userFriendlyError = `The AI model generated an invalid response format. Please try again or use a different AI model.`;
            } else if (isProviderBudgetDepletedError(err.message)) {
                // Platform keys serve every tier, so an empty provider balance is
                // our outage, not the player's. Name the provider so they can
                // sidestep it with a Game Master from another one.
                const provider = /from (\w+) API/.exec(err.message)?.[1];
                userFriendlyError = `${provider ?? 'The AI provider'} has stopped serving requests: the platform's ${provider ?? 'provider'} budget is depleted. This is on our side and retrying won't help until it is topped up. Pick a Game Master model from a different provider, or try again later.`;
            } else if (err.message.includes('Failed to get response') || err.message.includes('API')) {
                userFriendlyError = `Unable to connect to the AI service. Please try again.`;
            }

            if (stageTail && !userFriendlyError.includes(stageTail)) {
                userFriendlyError = `${userFriendlyError} Failed ${stageTail.slice(1, -1)}.`;
            }
            setError(userFriendlyError);
            console.error("Error previewing game:", err);
        } finally {
            polling = false;
            setPreviewProgress(null);
            setIsPreviewing(false);
            setIsLoading(false);
        }
    };

    const handleCreateGame = async () => {
        if (!gameData) {
            return;
        }

        // Check for any validation errors in bot names
        const hasNameErrors = Object.values(botNameErrors).some(error => error);
        if (hasNameErrors) {
            setError("Please fix all name validation errors before creating the game");
            return;
        }

        setIsLoading(true);
        setError(null);
        // From here the draft is Create's: no more saves, and it is removed once the game exists.
        gameCreatedRef.current = true;
        try {
            // Attach the preview's illustrations when they were drawn for this
            // exact cast: a ready set by version, a set still being drawn by
            // the in-progress marker (createGame waits for it).
            const avatarDraftVersion = draft && draftMatchesCast
                ? draft.status === 'ready' ? draft.version
                    : draft.status === 'generating' ? AVATAR_DRAFT_IN_PROGRESS
                        : undefined
                : undefined;
            const newGameId = await createGame({
                ...gameData,
                artStyle,
                gameMode,
                edits: previewEdits(previewBaselineRef.current, gameData),
                ...(avatarDraftVersion !== undefined ? { avatarDraftVersion } : {}),
            }, shareToken && previewDraftIdRef.current ? previewDraftIdRef.current : undefined);
            await draftSaveInFlightRef.current?.catch(() => undefined);
            if (previewDraftIdRef.current) {
                await deletePreviewDraft(previewDraftIdRef.current);
            }
            if (newGameId) {
                router.push(`/games/${newGameId}`);
            } else {
                router.push("/games");
            }
        } catch (err: any) {
            gameCreatedRef.current = false;
            setError(err.message);
            console.error("Error creating game:", err);
        } finally {
            setIsLoading(false);
        }
    };

    const linkFor = (draftId: string, token: string, slot?: number) =>
        `${window.location.origin}/games/preview/${draftId}/join?t=${encodeURIComponent(token)}${slot !== undefined ? `&p=${slot}` : ''}`;
    const inviteLink = (slot?: number) => linkFor(sharedDraftId ?? '', shareToken ?? '', slot);

    // Copy the invite link, for any free place or (from a character's details) for that
    // exact one. Pressed on a character before "Invite friends", it makes the link first.
    const copyInvite = async (slot?: number) => {
        const share = shareToken && sharedDraftId ? {token: shareToken, draftId: sharedDraftId} : await handleShare();
        if (!share) return;
        try {
            await navigator.clipboard.writeText(linkFor(share.draftId, share.token, slot));
            setCopied(slot === undefined ? 'all' : String(slot));
            setTimeout(() => setCopied(null), 2000);
        } catch {
            setShareError('Could not copy. Select the link and copy it by hand.');
        }
    };

    // Invite friends: the preview must be saved first (the link names the draft).
    const handleShare = async (renew: boolean = false): Promise<{token: string; draftId: string} | null> => {
        setShareBusy(true);
        setShareError(null);
        try {
            await draftSaveInFlightRef.current?.catch(() => undefined);
            const draftId = previewDraftIdRef.current;
            if (!draftId) {
                setShareError('The preview is still being saved. Try again in a moment.');
                return null;
            }
            const result = await sharePreviewDraft(draftId, renew);
            if (!result.ok) {
                setShareError(result.error);
                return null;
            }
            setShareToken(result.token);
            setSharedDraftId(draftId);
            return {token: result.token, draftId};
        } finally {
            setShareBusy(false);
        }
    };

    const handleRemovePlayer = async (slot: number) => {
        if (!sharedDraftId) return;
        const result = await leavePreviewDraft(sharedDraftId, slot);
        if (!result.ok) setShareError(result.error);
    };

    const handleStoryChange = (story: string) => {
        if (gameData) {
            setGameData({ ...gameData, scene: story });
        }
    };

    const handlePlayerChange = (index: number, field: string, value: string | boolean) => {
        // A friend's character is theirs: its name, story and voice are not the host's to edit.
        if (['name', 'story', 'voice', 'voiceStyle'].includes(field) && claimedRef.current.some(character => character.slot === index)) {
            return;
        }
        if (gameData) {
            const updatedPlayers = [...gameData.bots];
            updatedPlayers[index] = { ...updatedPlayers[index], [field]: value };
            setGameData({ ...gameData, bots: updatedPlayers });

            // Validate bot names (the whole cast: uniqueness is a table-wide rule)
            if (field === 'name' && typeof value === 'string') {
                setBotNameErrors(botNameErrorsFor(gameData.name, updatedPlayers.map(bot => bot.name)));
            }
        }
    };

    // Reset individual bot thinking mode when the game master AI model changes in preview
    const handleGameMasterAiChange = (newAiType: string) => {
        if (gameData) {
            const updatedData = { ...gameData, gameMasterAiType: newAiType };
            // If the new model doesn't support thinking, disable it
            if (!hasThinkingMode(newAiType)) {
                updatedData.gameMasterThinking = false;
            }
            setGameData(updatedData);
        }
    };

    // Reset individual bot thinking mode when a bot's AI model changes in preview
    const handleBotAiChange = (index: number, newAiType: string) => {
        if (gameData) {
            const updatedPlayers = [...gameData.bots];
            updatedPlayers[index] = { ...updatedPlayers[index], playerAiType: newAiType };
            // If the new model doesn't support thinking, disable it for this bot
            if (!hasThinkingMode(newAiType)) {
                updatedPlayers[index].enableThinking = false;
            }
            setGameData({ ...gameData, bots: updatedPlayers });
        }
    };

    const handlePlayStory = async (story: string, voice: string, voiceStyle?: string) => {
        try {
            setIsSpeaking(true);
            const voiceProvider = gameData?.voiceProvider || getDefaultVoiceProvider();
            await ttsService.speakText(story, {
                voice: voice,
                voiceStyle: voiceStyle,
                voiceProvider: voiceProvider,
                source: 'preview',
                onPlaybackError: () => setIsSpeaking(false)
            });
            setIsSpeaking(false);
        } catch (error) {
            console.error('TTS Error:', error);
            setIsSpeaking(false);
        }
    };

    const handleStopTTS = () => {
        ttsService.stopSpeaking();
        setIsSpeaking(false);
    };

    // A drawn portrait for a cast key (with its framed circle), once the set
    // matches this cast; undefined keeps the initial-letter circle.
    const portraitFor = (key: string): RowPortrait | undefined => {
        if (!draftReadyForCast || !draft) return undefined;
        const framing = draftFraming(draft, key);
        return { url: draftImageUrl(draft, key), focus: framing ? circleFocus(framing.framing.circle) : undefined };
    };

    // The crop editor's source for the clicked portrait. Portraits cut before
    // sheets were kept have nothing to reframe on and simply don't open.
    const reframeSource = reframeEntry && draft ? draftFraming(draft, reframeEntry.key) : undefined;

    const gmVoices = gameData ? getVoiceConfig(gameData.voiceProvider).getVoicesByGender('male') : [];
    const gmVoice = gameData ? (gameData.gameMasterVoice || gmVoices[0]?.id || '') : '';
    const werewolfPercent = playerCount > 0 ? Math.round(werewolfCount / playerCount * 100) : 0;

    // A Free account whose one custom game is made: the form is part of Paid from here.
    if (isTierLoaded && userTier === USER_TIERS.FREE && !customGameAllowed) {
        return (
            <div className="flex flex-col w-full h-full max-w-[640px] mx-auto pt-10 sm:pt-16 pb-16">
                <div className="bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-xl)] shadow-card px-[clamp(18px,4vw,32px)] py-8">
                    <h1 className="m-0 text-lg font-semibold text-[var(--fg-0)]">You have used your free custom game</h1>
                    <p className="mt-3 mb-0 text-[14px] leading-[1.6] text-[var(--fg-2)]">
                        Creating your own games, with your setting, your cast and any model, is part of Paid.
                        Add a balance to create as many as you like. The stories stay free, at 8, 10 or 12 players.
                    </p>
                    <div className="mt-6 flex flex-wrap gap-3">
                        <Link href="/profile" className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 transition-all duration-[120ms]">
                            Add a balance
                        </Link>
                        <Link href="/games/start" className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] border border-[var(--line-2)] text-[var(--fg-1)] hover:text-[var(--fg-0)] hover:border-[var(--line-3)] transition-all duration-[120ms]">
                            Play a story
                        </Link>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col w-full h-full max-w-[1040px] mx-auto pt-6 sm:pt-10 pb-16 gap-7">
            {/* Form card */}
            <div className="bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-xl)] shadow-card">
                <div className="flex items-center justify-between gap-3 flex-wrap px-[clamp(16px,3vw,28px)] py-[18px] border-b border-[var(--line-1)]">
                    <div className="flex items-baseline gap-3 flex-wrap min-w-0">
                        <h1 className="m-0 text-lg font-semibold text-[var(--fg-0)]">Create New Game</h1>
                        <span className={monoMeta}>{playerCount} players · {werewolfCount} {werewolfCount === 1 ? 'wolf' : 'wolves'} · {specialRoles.length} special {specialRoles.length === 1 ? 'role' : 'roles'}</span>
                    </div>
                    <button
                        type="button"
                        className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 whitespace-nowrap transition-all duration-[120ms] disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={handleGeneratePreview}
                        disabled={!isFormValid || isLoading}
                    >
                        {isLoading ? 'Generating…' : gameData ? 'Regenerate Preview' : 'Generate Preview'}
                    </button>
                </div>

                {isTierLoaded && userTier === USER_TIERS.FREE && (
                    <div className="px-[clamp(16px,3vw,28px)] py-3 border-b border-[var(--line-1)] text-[13px] leading-[1.5] text-[var(--fg-2)]">
                        This is your <strong className="font-semibold text-[var(--fg-1)]">one free custom game</strong>. It plays on the Free
                        models. More games of your own, and the rest of the models, are part of Paid.
                    </div>
                )}

                <form id="create-game-form" className="flex flex-col" onSubmit={e => e.preventDefault()}>
                    {/* Setting */}
                    <div className={`${SECTION} border-b border-[var(--line-1)]`}>
                        <div className={SECTION_LABEL}>Setting</div>
                        <div className={SECTION_BODY}>
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
                                <div>
                                    <label className={labelStyle}>Your name</label>
                                    <input
                                        className={`${inputStyle} ${nameError ? '!border-[var(--danger)]' : ''}`}
                                        type="text"
                                        placeholder="Your name"
                                        value={name}
                                        onChange={(e) => setName(e.target.value)}
                                        maxLength={INPUT_LIMITS.playerName}
                                        required
                                    />
                                    {nameError && <p className="text-[var(--danger)] text-[12px] mt-1">{nameError}</p>}
                                </div>
                                <div>
                                    <label className={labelStyle}>Game title</label>
                                    <input
                                        className={`${inputStyle} ${themeError ? '!border-[var(--danger)]' : ''}`}
                                        type="text"
                                        placeholder="Theme or setting"
                                        value={theme}
                                        onChange={(e) => setTheme(e.target.value)}
                                        maxLength={INPUT_LIMITS.gameTitle}
                                        required
                                    />
                                    {themeError && <p className="text-[var(--danger)] text-[12px] mt-1">{themeError}</p>}
                                </div>
                            </div>
                            <div className="grid grid-cols-[minmax(0,1fr)_minmax(150px,200px)] gap-3 items-start">
                                <div className="min-w-0">
                                    <div className="flex items-baseline justify-between gap-2 flex-wrap mb-1.5">
                                        <label className="text-[12px] font-medium text-[var(--fg-1)]">Instructions for the Game Master</label>
                                        <span className="text-[11px] text-[var(--fg-3)]">optional</span>
                                    </div>
                                    <textarea
                                        className={`${inputStyle} min-h-[58px] resize-y leading-[1.5]`}
                                        placeholder="A single family with old grudges. A horror twist. All characters female…"
                                        value={description}
                                        onChange={(e) => setDescription(e.target.value)}
                                        maxLength={INPUT_LIMITS.gmInstructions}
                                        rows={2}
                                    />
                                </div>
                                <div>
                                    <div className="flex items-center gap-1.5 mb-1.5">
                                        <label className={labelStyle + ' !mb-0'}>Language</label>
                                        <InfoButton label="Language info" size={16}>
                                            The language the whole game is played in: the story, every character, the Game Master and the bots. Names stay as written. Fixed once the preview is generated — regenerate to switch. Smaller, faster models hold a language less reliably over long passages.
                                        </InfoButton>
                                    </div>
                                    <SelectDropdown
                                        options={GAME_LANGUAGES.map(l => ({ value: l.code, label: l.native, secondaryLabel: l.code === DEFAULT_GAME_LANGUAGE ? undefined : l.name }))}
                                        value={language}
                                        onChange={setLanguage}
                                        disabled={!!gameData}
                                    />
                                </div>
                            </div>
                            <div>
                                <div className="flex items-baseline justify-between gap-2 flex-wrap mb-1.5">
                                    <label className="text-[12px] font-medium text-[var(--fg-1)]">Art style</label>
                                    <span className="text-[11px] text-[var(--fg-3)]">optional · sets how portraits and scenes are drawn</span>
                                </div>
                                <input
                                    className={inputStyle}
                                    type="text"
                                    placeholder="90s anime cel animation, muted watercolor, gritty noir comic…"
                                    value={artStyle}
                                    onChange={(e) => { setArtStyle(e.target.value); setArtStyleNotice(null); }}
                                    maxLength={ART_STYLE_MAX_LENGTH}
                                />
                                {artStyleNotice && (
                                    <p className="mt-1.5 text-[12px] text-[var(--danger)]">{artStyleNotice}</p>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* The table */}
                    <div className={`${SECTION} border-b border-[var(--line-1)]`}>
                        <div className={SECTION_LABEL}>The table</div>
                        <div className={SECTION_BODY}>
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-3">
                                <div>
                                    <label className={labelStyle}>Players</label>
                                    <SelectDropdown
                                        options={playerOptions.map(count => ({ value: String(count), label: `${count} players`, displayLabel: String(count) }))}
                                        value={String(playerCount)}
                                        onChange={(val) => setPlayerCount(Number(val))}
                                    />
                                </div>
                                <div>
                                    <div className="flex items-center gap-1.5 mb-1.5">
                                        <label className="text-[12px] font-medium text-[var(--fg-1)]">Werewolves</label>
                                        <span className={monoMeta}>{werewolfPercent}%</span>
                                        <InfoButton label="Werewolf count hint" size={16}>For a balanced game, werewolves should be about 20–30% of all players.</InfoButton>
                                    </div>
                                    <SelectDropdown
                                        options={Array.from({length: maxWerewolves - MIN_WEREWOLVES + 1}, (_, i) => ({ value: String(MIN_WEREWOLVES + i), label: `${MIN_WEREWOLVES + i} werewolves`, displayLabel: String(MIN_WEREWOLVES + i) }))}
                                        value={String(werewolfCount)}
                                        onChange={(val) => setWerewolfCount(Number(val))}
                                    />
                                </div>
                                <div>
                                    <label className={labelStyle}>Your role</label>
                                    <SelectDropdown
                                        options={humanRoleOptions}
                                        value={humanPlayerRole}
                                        onChange={setHumanPlayerRole}
                                    />
                                </div>
                            </div>
                            <div>
                                <label className={labelStyle}>Special roles</label>
                                <div className="flex flex-wrap items-center gap-2">
                                    {AVAILABLE_ROLES.map(role => {
                                        const isSelected = specialRoles.includes(role);
                                        const roleName = role.charAt(0).toUpperCase() + role.slice(1);
                                        return (
                                            <React.Fragment key={role}>
                                                <button
                                                    type="button"
                                                    aria-pressed={isSelected}
                                                    title={ROLE_TOOLTIPS[role]}
                                                    onClick={() => setSpecialRoles(isSelected ? specialRoles.filter(r => r !== role) : [...specialRoles, role])}
                                                    className={`flex items-center gap-2 pl-2 pr-3 py-[7px] rounded-[var(--radius-md)] border text-[13px] font-medium whitespace-nowrap transition-all duration-[120ms] ${
                                                        isSelected
                                                            ? 'bg-[var(--accent-soft)] border-[var(--accent-line)] text-[var(--accent)]'
                                                            : 'bg-[var(--bg-2)] border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)]'
                                                    }`}
                                                >
                                                    <span className={`w-[22px] h-[22px] rounded-full grid place-items-center ${isSelected ? 'bg-[var(--accent-line)]' : 'bg-[var(--bg-3)]'}`}>
                                                        {ROLE_GLYPHS[role]}
                                                    </span>
                                                    {roleName}
                                                </button>
                                                <InfoButton label={`${roleName} role info`}>{ROLE_TOOLTIPS[role]}</InfoButton>
                                            </React.Fragment>
                                        );
                                    })}
                                    <span className="text-[12px] text-[var(--fg-3)]">Click to toggle</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* The bots */}
                    <div className={SECTION}>
                        <div className={SECTION_LABEL}>The bots</div>
                        <div className={SECTION_BODY}>
                            {/* The model picker opens a search + provider-chip
                                popover the width of its trigger, so it gets the
                                whole row; halving it on a tablet wrapped the
                                chips into a tall narrow list. */}
                            <div>
                                <label className={labelStyle}>Models bots are drawn from</label>
                                <AIModelSelect
                                    options={playerModelOptions}
                                    selectedOptions={selectedPlayerAiTypes}
                                    onChange={setSelectedPlayerAiTypes}
                                    placeholder="Select AI models for bots..."
                                    className="w-full"
                                    hasError={!!playersAiError}
                                    disabled={!isTierLoaded}
                                    optionMetaFn={playerModelOptionMeta}
                                    onFastOnlyChange={setFastModelsOnly}
                                />
                                {playersAiError && <p className="text-[var(--danger)] text-[12px] mt-1">{playersAiError}</p>}
                            </div>
                            <div className="max-w-[420px]">
                                <label className={labelStyle}>Game Master model</label>
                                <ModelSelectDropdown
                                    options={gmModelOptions}
                                    value={gameMasterAiType}
                                    onChange={setGameMasterAiType}
                                />
                            </div>
                            <div className="flex items-center gap-5 flex-wrap pt-0.5">
                                <div className="flex items-center gap-2.5">
                                    <span className="text-[12px] font-medium text-[var(--fg-1)]">Bot mode</span>
                                    <SegmentedControl<GameMode>
                                        value={gameMode}
                                        options={[{ value: GAME_MODES.ROLEPLAY, label: 'Role-play' }, { value: GAME_MODES.TACTICAL, label: 'Plain' }]}
                                        onChange={setGameMode}
                                    />
                                    <InfoButton label="Bot mode info">
                                        Role-play: bots are their characters — stories, grudges and motives drive whom they trust and vote for, alongside game evidence. Plain: the character is a facade over a strategist; only votes, claims and contradictions may drive suspicion.
                                    </InfoButton>
                                </div>
                                <div className="flex items-center gap-2.5">
                                    <span className="text-[12px] font-medium text-[var(--fg-1)]">Voices</span>
                                    <SegmentedControl<VoiceProvider>
                                        value={voiceProvider}
                                        options={[getDefaultVoiceProvider(), ...SUPPORTED_VOICE_PROVIDERS.filter(p => p !== getDefaultVoiceProvider())].map(p => ({ value: p, label: VOICE_PROVIDER_DISPLAY_NAMES[p] }))}
                                        onChange={setVoiceProvider}
                                        disabled={!!gameData}
                                    />
                                    <InfoButton label="Voices info">
                                        The voice set every character is cast from. {VOICE_PROVIDER_DISPLAY_NAMES.openai}: {VOICE_PROVIDER_DESCRIPTIONS.openai} {VOICE_PROVIDER_DISPLAY_NAMES.google}: {VOICE_PROVIDER_DESCRIPTIONS.google}
                                        {' '}Fixed for the game once the preview is generated — regenerate to switch. Individual voices and styles stay editable on each character card in the game.
                                    </InfoButton>
                                </div>
                                <div className="flex items-center gap-2.5">
                                    <span className="text-[12px] font-medium text-[var(--fg-1)]">Reply length</span>
                                    <SegmentedControl<'short' | 'long'>
                                        value={longReplies ? 'long' : 'short'}
                                        options={[{ value: 'short', label: 'Short' }, { value: 'long', label: 'Long' }]}
                                        onChange={v => setLongReplies(v === 'long')}
                                    />
                                    <InfoButton label="Reply length info">
                                        Short: bots keep day-discussion replies to one or two sentences. Long: bots write longer, more detailed replies — more to read, more flavor.
                                    </InfoButton>
                                </div>
                            </div>
                        </div>
                    </div>
                </form>
            </div>

            {isPreviewing && <GeneratingStatus progress={previewProgress} />}

            {spendLimitNotice && (
                <SpendLimitModal message={spendLimitNotice} onClose={() => setSpendLimitNotice(null)} />
            )}

            {error && (() => {
                // Free-tier limits (the $/day, $/month spend caps and the games-per-day cap)
                // and an empty prepaid balance are a pause, not a failure: neutral tone,
                // and the server's own wording, which names both ways out.
                const noBalance = isInsufficientBalanceError(error);
                const freeLimit = noBalance || isFreeSpendLimitError(error) || /^Free tier limit reached/i.test(error);
                return (
                    <div className={`p-4 border rounded-[var(--radius-lg)] ${freeLimit ? 'bg-[var(--warn-soft)] border-[var(--warn-line)]' : 'bg-[oklch(70%_0.13_25_/_0.08)] border-[oklch(70%_0.13_25_/_0.3)]'}`}>
                        <div className="flex items-start gap-2">
                            <span className={`${freeLimit ? 'text-[var(--warn-fg)]' : 'text-[var(--danger)]'} text-lg flex-none`}>&#9888;</span>
                            <div>
                                <h3 className={`${freeLimit ? 'text-[var(--warn-fg)]' : 'text-[var(--danger)]'} font-semibold text-[14px] mb-1`}>
                                    {noBalance ? 'Your prepaid balance has run out' : freeLimit ? 'Free tier limit reached' : 'Game Preview Generation Failed'}
                                </h3>
                                <p className="text-[var(--fg-1)] text-[13px]">{error}</p>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {draftRestoreError && (
                <div className="p-4 border rounded-[var(--radius-lg)] bg-[var(--warn-soft)] border-[var(--warn-line)] text-[13px] text-[var(--fg-1)]">
                    {draftRestoreError}
                </div>
            )}

            {/* Preview */}
            {gameData && (
                <div className="flex flex-col gap-[22px]">
                    <div className="flex items-center gap-3 flex-wrap">
                        <h2 className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[var(--fg-0)]">Preview</h2>
                        <span className={monoMeta}>
                            story · {gameData.bots.length} characters · ready to start
                            {draftSaveState === 'saved' && ' · saved as a draft in your game list'}
                            {draftSaveState === 'saving' && ' · saving the draft…'}
                            {draftSaveState === 'failed' && ' · draft not saved'}
                        </span>
                        <span className="flex-1" />
                        <button type="button" className={secondaryButton} onClick={handleGeneratePreview} disabled={!isFormValid || isLoading}>
                            {isLoading ? 'Generating…' : 'Regenerate'}
                        </button>
                        <button type="button" className={primaryButton} onClick={handleCreateGame} disabled={isLoading}>
                            {isLoading ? 'Processing…' : 'Create Game'}
                        </button>
                    </div>

                    <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-4 items-stretch">
                        {/* Opening story */}
                        <div className={`${CARD} gap-2`}>
                            <div className="flex items-center gap-2">
                                <span className={monoLabel}>Opening story</span>
                                <span className="flex-1" />
                                <button
                                    type="button"
                                    className={`${iconButton} !w-[26px] !h-[26px] !rounded-[var(--radius-sm)]`}
                                    onClick={() => isSpeaking ? handleStopTTS() : handlePlayStory(gameData.scene, gmVoice, gameData.gameMasterVoiceStyle)}
                                    disabled={!gameData.scene}
                                    title={isSpeaking ? 'Stop speaking' : 'Play game story'}
                                    aria-label={isSpeaking ? 'Stop speaking' : 'Play game story'}
                                >
                                    <PlayIcon playing={isSpeaking} />
                                </button>
                            </div>
                            <textarea
                                id="gameStory"
                                aria-label="Opening story"
                                className={`${inputStyle} flex-1 min-h-[132px] resize-y leading-[1.6] py-2.5`}
                                value={gameData.scene}
                                onChange={(e) => handleStoryChange(e.target.value)}
                                maxLength={INPUT_LIMITS.openingStory}
                            />
                        </div>

                        {/* Game Master */}
                        <div className={`${CARD} gap-3`}>
                            <div className="flex items-center gap-2">
                                <span className={`${monoLabel} !text-[var(--gm-fg)]`}>Game Master</span>
                                <span className="flex-1" />
                                <span className="font-mono text-[10px] uppercase text-[var(--fg-3)]">{VOICE_PROVIDER_DISPLAY_NAMES[gameData.voiceProvider] || gameData.voiceProvider} voice</span>
                            </div>
                            <div>
                                <label className={labelStyle}>Model</label>
                                <ModelSelectDropdown
                                    options={getPreviewModelOptions(gameData.gameMasterAiType).filter(o => isAllowedAsGameMaster(o.model))}
                                    value={gameData.gameMasterAiType}
                                    onChange={(value) => handleGameMasterAiChange(value)}
                                    className="w-full"
                                />
                            </div>
                            <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] gap-2.5">
                                <div>
                                    <label className={labelStyle}>Voice</label>
                                    <SelectDropdown
                                        options={gmVoices.map(voice => ({ value: voice.id, label: voice.id, secondaryLabel: voice.gender }))}
                                        value={gmVoice}
                                        onChange={(val) => setGameData({ ...gameData, gameMasterVoice: val })}
                                    />
                                </div>
                                {gameData.gameMasterVoiceStyle !== undefined && (
                                    <div>
                                        <label className={labelStyle}>Voice style</label>
                                        <input
                                            type="text"
                                            className={inputStyle}
                                            value={gameData.gameMasterVoiceStyle}
                                            onChange={(e) => setGameData({ ...gameData, gameMasterVoiceStyle: e.target.value })}
                                            maxLength={INPUT_LIMITS.voiceStyle}
                                            placeholder="e.g., grave storyteller, low and unhurried"
                                        />
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Invite friends: they take places in this cast before the game starts. */}
                    <div className={`${CARD} gap-2.5`} data-testid="invite-friends">
                        <div className="flex items-center gap-3 flex-wrap">
                            <span className={monoLabel}>Play with friends</span>
                            <span className="text-[12px] text-[var(--fg-2)]">
                                {shareToken
                                    ? claimed.length > 0
                                        ? `${claimed.length} ${claimed.length === 1 ? 'friend has' : 'friends have'} joined. They get their seats when you create the game.`
                                        : 'Send the link. A friend who opens it takes a free place in the cast and writes their own character.'
                                    : userTier === USER_TIERS.PAID
                                        ? 'Optional. Friends with an account take places in the cast before the game starts. A Free friend plays without paying.'
                                        : 'Part of Paid. Add a balance on your profile page to invite friends into your games.'}
                            </span>
                            <span className="flex-1" />
                            {!shareToken && userTier === USER_TIERS.PAID && (
                                <button type="button" className={secondaryButton} onClick={() => handleShare()} disabled={shareBusy || isLoading}>
                                    {shareBusy ? 'Making the link…' : 'Invite friends'}
                                </button>
                            )}
                        </div>
                        {shareToken && sharedDraftId && (
                            <div className="flex items-center gap-2 flex-wrap">
                                <input type="text" readOnly aria-label="Invite link" className={`${inputStyle} flex-[1_1_260px] font-mono !text-[11px]`} value={inviteLink()} onFocus={e => e.currentTarget.select()} />
                                <button type="button" className={secondaryButton} onClick={() => copyInvite()}>{copied === 'all' ? 'Copied' : 'Copy link'}</button>
                                <button type="button" className={secondaryButton} onClick={() => handleShare(true)} disabled={shareBusy} title="The old link stops working. Friends who already joined keep their places.">New link</button>
                            </div>
                        )}
                        {shareError && <p className="m-0 text-[12px] text-[var(--danger)]">{shareError}</p>}
                    </div>

                    {/* Illustrations — paid tier draws them here; free games draw
                        their own set when they start. Hidden until the tier is
                        known so paid users never see the locked card flash. */}
                    {isTierLoaded && (
                        <IllustrationsPanel
                            draft={draft}
                            cast={cast}
                            castChanged={!!draft && draft.status !== 'generating' && !draftMatchesNames}
                            styleChanged={!!draft && draft.status !== 'generating' && !draftMatchesStyle}
                            busy={draftBusy}
                            error={draftError}
                            onGenerate={handleGenerateIllustrations}
                            locked={userTier !== USER_TIERS.PAID}
                            upgradeHref="/profile"
                            onPortraitClick={draftReadyForCast ? setReframeEntry : undefined}
                        />
                    )}

                    <CastList
                        bots={gameData.bots}
                        humanName={gameData.name}
                        botPortrait={index => portraitFor(sanitizePlayerName(gameData.bots[index].name))}
                        humanPortrait={portraitFor(sanitizePlayerName(gameData.name))}
                        botNameErrors={botNameErrors}
                        onPlayerChange={handlePlayerChange}
                        takenSlots={claimed.map(character => character.slot)}
                        onCopyInvite={copyInvite}
                        copiedSlot={copied}
                        onRemovePlayer={handleRemovePlayer}
                        onBotAiChange={handleBotAiChange}
                        modelOptionsFor={getPreviewModelOptions}
                        voiceOptions={getVoiceConfig(gameData.voiceProvider).getVoices().map(voice => ({ value: voice.id, label: voice.id, secondaryLabel: voice.gender }))}
                        isSpeaking={isSpeaking}
                        onPlay={handlePlayStory}
                        onStop={handleStopTTS}
                    />

                    {/* Bottom actions */}
                    <div className="flex justify-end gap-3 pt-2">
                        <button type="button" className={secondaryButton} onClick={handleGeneratePreview} disabled={!isFormValid || isLoading}>
                            {isLoading ? 'Generating…' : 'Regenerate'}
                        </button>
                        <button type="button" className={primaryButton} onClick={handleCreateGame} disabled={isLoading}>
                            {isLoading ? 'Processing…' : 'Create Game'}
                        </button>
                    </div>
                </div>
            )}

            {/* Crop editor for a clicked preview portrait, over the sheet it
                was cut from. */}
            {reframeEntry && draft && reframeSource && (
                <ReframeModal
                    name={reframeEntry.name}
                    sheetUrl={`/api/avatar-drafts/${avatarSheetKey(reframeSource.index)}?v=${draft.version}`}
                    framing={reframeSource.framing}
                    initial={reframeSource.initial}
                    onSave={framing => handleReframeSave(reframeEntry.key, reframeSource.index, framing)}
                    onClose={() => setReframeEntry(null)}
                />
            )}
        </div>
    );
}
