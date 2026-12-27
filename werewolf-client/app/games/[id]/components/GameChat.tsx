'use client';

import { mergeMessages } from '../merge-messages';
import { starterClipKeyFor, starterClipUrl } from "@/app/utils/starter-games";
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { talkToAll, humanPlayerVote, getSuggestion } from "@/app/api/bot-actions";
import { clampUserText, INPUT_LIMITS, MAX_STT_RECORDING_MS } from "@/app/utils/input-limits";
import { humanPlayerTalkWerewolves } from "@/app/api/night-actions";
import { GAME_STATES, MessageType, RECIPIENT_ALL, RECIPIENT_WEREWOLVES, RECIPIENT_DOCTOR, RECIPIENT_DETECTIVE, RECIPIENT_MANIAC, GameMessage, Game, GameActionResponse, SystemErrorMessage, BotResponseError, GAME_MASTER, ROLE_CONFIGS, GAME_ROLES, LlmRetryNotice } from "@/app/api/game-models";
import PlayerAvatar from "@/app/components/PlayerAvatar";
import { getAvatarGradient } from "@/app/utils/color-utils";
import ImageLightbox from "@/app/components/ImageLightbox";
import type { VoiceSelection } from "./CharacterVoicePanel";
import { clearGameErrorState } from "@/app/api/game-actions";
import { hideMessagesAfterRefusal } from "@/app/api/content-hide-actions";
import { isHideableMessage } from "@/app/utils/content-hide";
import { getAvatarView, getIllustrationUrl, getSceneUrl } from "@/app/utils/avatar-utils";
import VotingModal from "./VotingModal";
import NightActionModal from "./NightActionModal";
import MentionDropdown from "./MentionDropdown";
import ConfirmModal from "./ConfirmModal";
import CinematicMode, { SPEECH_TYPES } from "./CinematicMode";

// localStorage key for the cinematic on/off switch (browser-wide, not per game).
const CINEMATIC_ENABLED_KEY = 'autoPlay';
// The scene's own auto-read switch before the two merged (2026-09-25); read
// once so a browser that had turned voices off keeps them off.
const LEGACY_AUTO_VOICE_KEY = 'cinematicAutoVoice';
const VOICE_MUTED_KEY = 'voiceMuted';
// The Host's warnings before the free limit already said in this browser ("day:2026-12-14").
const SPEND_WARNED_KEY = 'hostSpendWarned';
import HelperHints from "./HelperHints";
import {readHintsOff, writeHintsOff, writeHintsOffTold} from "@/app/games/[id]/helper-hint-storage";
import { discussionProgress } from "@/app/utils/discussion-progress";
import type { HelperHintState } from "@/app/games/[id]/helper-hints";
import { LoadingRail, PhaseBar, StreamPill, stripChromeClass, stripChromeStyle, type LoadingRailProps, type PhaseTone, type RailActor } from "./PhaseStrip";
import { ttsService } from "@/app/services/tts-service";
import { voiceForAuthor } from "@/app/utils/game-voice";
import { sttService } from "@/app/services/stt-service";
import { getVoiceConfig, LEGACY_VOICE_PROVIDER } from "@/app/ai/voice-config";
import { getModelDisplayName, getModelProviderName } from "@/app/ai/ai-models";
import { billBlockCharacter, isBillBlockError } from '@/app/utils/bill';
import { setSeatPayer } from '@/app/api/seat-actions';
import { freeSpendLimitScope, freeSpendLimitWindow, isFreeSpendLimitError, isInsufficientBalanceError, isModelRefusalError, isProviderBudgetDepletedError, isProviderBusyError, modelRefusalReason } from "@/app/api/errors";
import { actorsOnProvider, isProviderBlockedError, providerDisplayName, providerKeyOf, refusalReasonLabel } from "@/app/api/provider-blocks";
import { isHiddenRoleRetry } from "@/app/api/retry-model";
import SpendLimitModal from "@/app/components/SpendLimitModal";
import HostSpendNotice from "./HostSpendNotice";
import HostSpendWarning from "./HostSpendWarning";
import HostBillNotice from "./HostBillNotice";
import { BILL_NOTICE_LINES, BILL_NOTICE_TOLD_KEY, BillNotice, BillNoticeKind, billNotice, billNoticeFor } from "@/app/utils/bill-notice";
import { FreeSpendWarning, hostSpendNotice, spendNoticeKey, spendWarningKey } from "@/app/utils/host-spend-notice";
import { formatReplyForDisplay } from "@/app/utils/text-format";
import { DISCORD_URL } from "@/app/config/external-links";
import Link from "next/link";
import { useUIControls } from '../context/UIControlsContext';
import { SEND_COOLDOWN_MS } from "@/app/utils/cast";
import { useTurnAlert } from '../use-turn-alert';
import HostFigure from "@/app/components/HostFigure";

interface GameChatProps {
    gameId: string;
    game: Game;
    // GamePage's in-flight lock: serializes chat sends with the page's own
    // actions (Vote, Go on, night flow). Resolves undefined when skipped.
    runGameAction?: <T>(action: () => Promise<T>) => Promise<T | undefined>;
    onGameStateChange?: (response: GameActionResponse) => void;
    pendingMessages?: GameMessage[];
    /** False while this screen follows moves made on another one: it then runs no bot turns itself (GamePage). */
    driving?: boolean;
    onPendingMessagesConsumed?: () => void;
    clearNightMessages?: boolean;
    onErrorHandled?: () => void;
    // One-shot retry: opens the model picker; the chosen model applies to the failed
    // request only (never changes the bot's stored model). failedName may be a role
    // name (night hidden roles) or undefined — the server resolves the real target.
    onRetryWithModel?: (failedName?: string) => void;
    // Refusal banner: move every player still on the blocked provider to one new model.
    onReassignProvider?: (providerKey: string) => void;
    // Re-runs the GM bot-selection step after a router failure, where clearing the error alone
    // cannot resume the game (the process queue was never written).
    onRetryBotSelection?: () => void;
    isExternalLoading?: boolean;
    // A model inside the running action is being asked again after an empty or malformed
    // answer; the loading rail says so, since the turn takes a second round trip.
    retryNotice?: LlmRetryNotice | null;
    // Flow actions for the phase bar that replaces the disabled composer
    // (Start Night, Next Day, Exit Game…) plus the phase context shown next to them.
    phaseControls?: PhaseControls | null;
    chatControls?: React.ReactNode;
    onBeforeAction?: () => void;
    cancelButton?: React.ReactNode;
    skipVoteButton?: React.ReactNode; // the host's "Skip" while another person holds up the vote or the night
    // Opens the character card for a participant (avatar clicks in messages).
    onAvatarClick?: (name: string) => void;
    // Cinematic mode's voice line under the speaker's portrait (see CinematicMode):
    // the owner may change a bot's or the GM's voice from there too.
    isOwner?: boolean;
    onGameChange?: (patch: Partial<Game>) => void;
    onUpdateVoice?: (gameId: string, name: string, selection: VoiceSelection) => Promise<Game>;
    // A fresh starter game: once true, open cinematic mode on the first line with
    // voices on, whatever this browser's saved switches say (see the intro effect).
    playIntro?: boolean;
}

export interface PhaseControls {
    tone: PhaseTone;
    label: string;
    note?: string;
    actions: React.ReactNode;
}

interface BotAnswer {
    reply: string;
    type: string;
}

interface GameStory {
    story: string;
}

interface VoteMessage {
    who: string;
    why: string;
}


interface ErrorBannerProps {
    error: SystemErrorMessage;
    onDismiss: () => void;
}

function ErrorBanner({ error, onDismiss }: ErrorBannerProps) {
    const isWarning = error.error.toLowerCase().includes('warning');
    const bgColor = isWarning ? 'bg-[oklch(75%_0.10_65_/_0.08)] border-[oklch(75%_0.10_65_/_0.3)]' : 'bg-[oklch(70%_0.13_25_/_0.08)] border-[oklch(70%_0.13_25_/_0.3)]';
    const textColor = 'text-[var(--fg-0)]';
    const iconColor = isWarning ? 'text-[oklch(75%_0.10_65)]' : 'text-[var(--danger)]';

    // Truncate very long error messages to prevent UI blocking
    const truncateText = (text: string, maxLength: number = 200) => {
        if (text.length <= maxLength) return text;
        return text.substring(0, maxLength) + '...';
    };

    return (
        <div className={`mb-4 p-3 rounded-lg border ${bgColor} ${textColor} max-h-32 overflow-y-auto`}>
            <div className="flex items-start justify-between">
                <div className="flex items-start space-x-2 flex-1 min-w-0">
                    <div className={`mt-0.5 flex-shrink-0 ${iconColor}`}>
                        {isWarning ? (
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
                                <line x1="12" y1="9" x2="12" y2="13"/>
                                <line x1="12" y1="17" x2="12.01" y2="17"/>
                            </svg>
                        ) : (
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                <circle cx="12" cy="12" r="10"/>
                                <line x1="15" y1="9" x2="9" y2="15"/>
                                <line x1="9" y1="9" x2="15" y2="15"/>
                            </svg>
                        )}
                    </div>
                    <div className="flex-1 min-w-0">
                        {/* Only the user-facing summary is shown; technical `error.details`
                            is intentionally not rendered — read it from the logs instead. */}
                        <div className="font-medium text-sm break-words">{truncateText(error.error)}</div>
                    </div>
                </div>
                <button
                    onClick={onDismiss}
                    className="ml-4 flex-shrink-0 p-1.5 rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms]"
                    title="Dismiss error and retry"
                >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="23 4 23 10 17 10"/>
                        <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                    </svg>
                </button>
            </div>
        </div>
    );
}

function renderMessageContent(rawContent: string) {
    // Display-only cleanup: drop quotes wrapping the whole reply, open closed
    // em dashes (stored text and the TTS input keep the raw form — see
    // text-format.ts).
    const content = formatReplyForDisplay(rawContent);
    // Detect voting results and render as a formatted table
    const voteMatch = content.match(/^Voting results(?:\s*\(tie\))?:\n([\s\S]+?)\n\n(.+)$/);
    if (voteMatch) {
        const lines = voteMatch[1].split('\n').filter(l => l.trim());
        const conclusion = voteMatch[2];
        // Parse "Name: N votes" lines
        const votes = lines.map(line => {
            const m = line.match(/^(.+?):\s*(\d+)\s*vote/);
            return m ? { name: m[1].trim(), count: parseInt(m[2]) } : null;
        }).filter(Boolean) as { name: string; count: number }[];

        if (votes.length > 0) {
            const maxVotes = Math.max(...votes.map(v => v.count));
            const sorted = [...votes].sort((a, b) => b.count - a.count);
            return (
                <div className="space-y-2">
                    <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--fg-2)] mb-1">Voting Results</div>
                    <div className="space-y-1">
                        {sorted.map(({ name, count }) => {
                            const pct = maxVotes > 0 ? (count / maxVotes) * 100 : 0;
                            const isTop = count === maxVotes;
                            return (
                                <div key={name} className="flex items-center gap-2">
                                    <span className={`text-[13px] w-24 truncate ${isTop ? 'font-semibold text-[var(--fg-0)]' : 'text-[var(--fg-1)]'}`}>{name}</span>
                                    <div className="flex-1 h-[6px] rounded-full bg-[var(--bg-3)] overflow-hidden">
                                        <div
                                            className={`h-full rounded-full transition-all duration-300 ${isTop ? 'bg-[var(--werewolf-fg)]' : 'bg-[var(--fg-3)]'}`}
                                            style={{ width: `${pct}%` }}
                                        />
                                    </div>
                                    <span className={`text-[12px] font-mono w-8 text-right ${isTop ? 'text-[var(--fg-0)] font-semibold' : 'text-[var(--fg-2)]'}`}>{count}</span>
                                </div>
                            );
                        })}
                    </div>
                    <div className="text-[13px] text-[var(--fg-1)] pt-1 border-t border-[var(--line-1)]">{conclusion}</div>
                </div>
            );
        }
    }

    // Default: render as text with newlines preserved
    if (content.includes('\n')) {
        return <span className="whitespace-pre-wrap">{content}</span>;
    }
    return content;
}

/** Chat scene illustration with a pulsing skeleton while the image streams in
 *  (authed route, a few hundred ms) and a fade-in on load. The fixed aspect
 *  ratio (scene slices are ~3:2) prevents layout shift; a 404 (scene
 *  generation failed) collapses the block entirely. */
function ChatSceneImage({ src, alt, standalone = false }: { src: string; alt: string; standalone?: boolean }) {
    const [loaded, setLoaded] = useState(false);
    const [failed, setFailed] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const close = useCallback(() => setExpanded(false), []);
    if (failed) return null;
    // The thumbnail is cropped to 3:2 for a stable chat layout; the click shows
    // the whole stored image (1024px wide) letterboxed in a lightbox.
    return (
        <>
            <button
                type="button"
                aria-label={`${alt} — view full size`}
                title="View full size"
                disabled={!loaded}
                onClick={() => setExpanded(true)}
                className={`block w-full max-w-[560px] p-0 text-left rounded-[var(--radius-md)] border border-[var(--line-1)] ${standalone ? '' : 'mb-2'} overflow-hidden aspect-[3/2] ${loaded ? 'cursor-zoom-in' : 'animate-pulse bg-[var(--bg-3)] cursor-default'}`}
            >
                {/* eslint-disable-next-line @next/next/no-img-element -- authed dynamic route; next/image can't optimize it */}
                <img
                    src={src}
                    alt={alt}
                    className={`block w-full h-full object-cover transition-opacity duration-500 ${loaded ? 'opacity-100' : 'opacity-0'}`}
                    onLoad={() => setLoaded(true)}
                    onError={() => setFailed(true)}
                />
            </button>
            {expanded && <ImageLightbox src={src} alt={alt} onClose={close} />}
        </>
    );
}

interface GameMessageItemProps {
    message: GameMessage;
    gameId: string;
    onDeleteAfter: (messageId: string) => void;
    onDeleteAfterExcluding: (messageId: string) => void;
    game: Game;
    onSpeak: (messageId: string, text: string) => void;
    speakingMessageId: string | null;
    loadingMessageId: string | null;
    pausedMessageId: string | null;
    onAvatarClick?: (name: string) => void;
    // True on the first Game-Master message of the rendered day: that message
    // (game story on day 1, "Day N begins" later) carries the day scene image.
    showDayScene?: boolean;
    // A model refused to answer and this seat may hide this message (app/utils/content-hide.ts).
    onHide?: (messageId: string) => void;
    // Our own screen disliked it when it was sent: marked as the likely cause of the refusal.
    suspect?: boolean;
}

function GameMessageItem({ message, gameId, onDeleteAfter, onDeleteAfterExcluding, game, onSpeak, speakingMessageId, loadingMessageId, pausedMessageId, onAvatarClick, showDayScene, onHide, suspect }: GameMessageItemProps) {
    const [showDeleteMenu, setShowDeleteMenu] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!showDeleteMenu) return;
        const handleClickOutside = (event: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setShowDeleteMenu(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [showDeleteMenu]);

    const isUserMessage = message.messageType === MessageType.HUMAN_PLAYER_MESSAGE || message.authorName === game.humanPlayerName;
    const isGameMaster = message.authorName === GAME_MASTER || message.messageType === MessageType.GM_COMMAND || message.messageType === MessageType.NIGHT_BEGINS;
    const isNightMessage = message.messageType === MessageType.NIGHT_BEGINS || 
        (message.messageType === MessageType.GM_COMMAND && 
         message.recipientName === RECIPIENT_ALL);
    const isBotMessage = message.messageType === MessageType.BOT_ANSWER && !isGameMaster && !isUserMessage;
    const isHumanDayDiscussionMessage =
        isUserMessage &&
        message.messageType === MessageType.HUMAN_PLAYER_MESSAGE &&
        message.recipientName === RECIPIENT_ALL &&
        message.day === game.currentDay &&
        (game.gameState === GAME_STATES.DAY_DISCUSSION || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION);
    // A starter game has no rewinds (app/utils/starter-limits.ts); the server refuses them too.
    // No rewinds in a starter game, nor in a game several people play (solo only).
    const canShowResetButton = (isBotMessage || isHumanDayDiscussionMessage) && !game.starterTemplateId && !game.table?.shared;
    
    let displayContent: string;
    try {
        switch (message.messageType) {
            case MessageType.BOT_ANSWER:
            case MessageType.BOT_WELCOME: {
                const botAnswer: BotAnswer = message.msg as BotAnswer;
                displayContent = botAnswer.reply;
                break;
            }
            case MessageType.GAME_STORY:
            case MessageType.NIGHT_SUMMARY: {
                const gameStory = message.msg as GameStory;
                displayContent = gameStory.story;
                break;
            }
            case MessageType.VOTE_MESSAGE: {
                const voteMessage: VoteMessage = message.msg as VoteMessage;
                displayContent = `🗳️ Votes for ${voteMessage.who}: "${voteMessage.why}"`;
                break;
            }
            case MessageType.WEREWOLF_ACTION: {
                const werewolfAction = message.msg as { target: string; reasoning: string };
                displayContent = `🐺 Selected ${werewolfAction.target} for elimination. Reasoning: ${werewolfAction.reasoning}`;
                break;
            }
            case MessageType.DOCTOR_ACTION: {
                const doctorAction = message.msg as { target: string; reasoning: string };
                displayContent = `🏥 Protected ${doctorAction.target} from werewolf attacks. Reasoning: ${doctorAction.reasoning}`;
                break;
            }
            case MessageType.DETECTIVE_ACTION: {
                const detectiveAction = message.msg as { target: string; reasoning: string; result?: string };
                const resultText = detectiveAction.result ? ` ${detectiveAction.result}` : '';
                displayContent = `🔍 Investigated ${detectiveAction.target}. Reasoning: ${detectiveAction.reasoning}.${resultText}`;
                break;
            }
            case MessageType.MANIAC_ACTION: {
                const maniacAction = message.msg as { target: string; reasoning: string };
                displayContent = `🔪 Abducted ${maniacAction.target}. Reasoning: ${maniacAction.reasoning}`;
                break;
            }
            case MessageType.GM_COMMAND:
                displayContent = typeof message.msg === 'string' ? `🎭 ${message.msg}` : '🎭 Invalid message format';
                break;
            case MessageType.NIGHT_BEGINS:
                displayContent = typeof message.msg === 'string' ? `🌙 ${message.msg}` : '🌙 Invalid message format';
                break;
            case MessageType.HUMAN_PLAYER_MESSAGE:
                displayContent = typeof message.msg === 'string' ? message.msg : 'Invalid message format';
                break;
            case MessageType.GM_ILLUSTRATION:
                // Image-only message: the picture renders in the scene slot
                // below; empty text also hides the speak/delete controls.
                displayContent = '';
                break;
            default:
                if (typeof message.msg === 'string') {
                    displayContent = message.msg;
                } else if (message.msg && typeof message.msg === 'object' && 'reply' in message.msg) {
                    // Handle any BotAnswer-like objects that might fall through
                    displayContent = message.msg.reply;
                } else {
                    displayContent = 'Unknown message format';
                }
        }
    } catch (error) {
        console.error('Error rendering message:', error);
        displayContent = 'Error displaying message';
    }

    const isVoteMessage = message.messageType === MessageType.VOTE_MESSAGE;

    // Hidden after a model refused to answer: one quiet line where the message was. A vote
    // keeps its bubble (the vote stands, only the reason reads "[message removed]").
    if (message.hidden && !isVoteMessage) {
        const by = message.hidden === 'author' ? ' by its author' : game.table?.shared ? ' by the host' : '';
        return (
            <div className="mb-2 pl-[46px] text-[12px] italic text-[var(--fg-2)]">
                {message.authorName}: message removed{by}
            </div>
        );
    }

    // A character's own colour (the one behind their portrait): as a rail
    // on their bubble, and as a glow while their line is being read aloud. The Game Master,
    // the player's own messages and votes keep the colours they already have.
    const speakerColor = !isGameMaster && !isUserMessage && !isVoteMessage ? getAvatarGradient(message.authorName)[0] : undefined;
    const isBeingRead = !!message.id && speakingMessageId === message.id;

    return (
        <div className={`${isGameMaster ? 'py-1.5' : 'mb-2'} group`}>
            <div className="flex gap-2.5">
                {/* The avatar renders larger than the 36px layout slot it occupies:
                    it overflows via negative margins so bumping its size never
                    shifts the message column. */}
                <button
                    type="button"
                    onClick={() => onAvatarClick?.(isGameMaster ? GAME_MASTER : message.authorName)}
                    className="flex-none self-start mt-0.5 w-9 h-9 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    title={`View ${message.authorName}`}
                >
                    <PlayerAvatar name={message.authorName} size={48} isGM={isGameMaster} className="-mt-1.5 -ml-1.5 relative z-[1]" avatarUrl={getAvatarView(game, isGameMaster ? GAME_MASTER : message.authorName)?.url} focus={getAvatarView(game, isGameMaster ? GAME_MASTER : message.authorName)?.focus} />
                </button>
                <div className="flex-1 min-w-0 text-left">
            <div className="flex items-center justify-between mb-1">
                {/* pl-2 clears the avatar's 6px overflow into this column */}
                <div className="flex items-center gap-2 pl-2">
                    {/* Names sit on the scene picture: one light colour with a dark edge, readable on
                        any picture. A character's own colour is on the bubble's rail, not the name. */}
                    <span
                        className={`text-[12px] font-semibold [text-shadow:0_1px_2px_rgb(0_0_0/0.85),0_0_6px_rgb(0_0_0/0.6)] ${
                            isGameMaster ? 'text-[var(--gm-fg)]' :
                            isUserMessage ? 'text-[var(--you-fg)]' : 'text-[var(--fg-0)]'
                        }`}
                    >
                        {message.authorName}
                    </span>
                    {message.cost !== undefined && message.cost > 0 && (
                        <span className="text-[10px] font-mono text-[var(--fg-3)] opacity-0 group-hover:opacity-100 transition-opacity duration-[120ms]">
                            ${message.cost.toFixed(4)}
                        </span>
                    )}
                    {suspect && (
                        <span className="text-[11px] text-[var(--danger)]">may be the cause</span>
                    )}
                    {onHide && message.id && (
                        <button
                            type="button"
                            onClick={() => onHide(message.id!)}
                            className="px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--line-2)] text-[11px] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] transition-colors duration-[120ms]"
                            title="Hide this message from every player and every AI model"
                        >
                            Hide
                        </button>
                    )}
                </div>
                {message.id && !isVoteMessage && displayContent && displayContent.trim() && (
                    <div className="flex gap-1 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity duration-[120ms]">
                        {/* Delete menu */}
                        {canShowResetButton && (
                            <div className="relative" ref={menuRef}>
                                <button
                                    onClick={() => setShowDeleteMenu(!showDeleteMenu)}
                                    className={`p-1 rounded-[var(--radius-sm)] hover:bg-[var(--bg-3)] transition-colors duration-[120ms] ${showDeleteMenu ? 'bg-[var(--bg-3)]' : ''}`}
                                    title="Delete options"
                                >
                                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--fg-2)] hover:text-[var(--danger)]">
                                        <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" />
                                    </svg>
                                </button>
                                {showDeleteMenu && (
                                    <div className="absolute right-0 top-full mt-1 w-56 bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-lg)] shadow-pop z-50 flex flex-col overflow-hidden">
                                        <button
                                            onClick={() => { onDeleteAfter(message.id!); setShowDeleteMenu(false); }}
                                            className="px-3 py-2 text-left text-[13px] hover:bg-[var(--bg-3)] text-[var(--danger)] flex items-center gap-2 transition-colors duration-[120ms]"
                                        >
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
                                                <circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>
                                            </svg>
                                            <span>Delete from here (incl.)</span>
                                        </button>
                                        <div className="h-px bg-[var(--line-1)]"></div>
                                        <button
                                            onClick={() => { onDeleteAfterExcluding(message.id!); setShowDeleteMenu(false); }}
                                            className="px-3 py-2 text-left text-[13px] hover:bg-[var(--bg-3)] text-[var(--fg-1)] flex items-center gap-2 transition-colors duration-[120ms]"
                                        >
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
                                                <path d="M5 12h14"/><path d="M12 5l7 7-7 7"/>
                                            </svg>
                                            <span>Delete after here (excl.)</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Speaker icon for TTS */}
                        <button
                            onClick={() => onSpeak(message.id!, displayContent)}
                            className="p-1 rounded-[var(--radius-sm)] hover:bg-[var(--bg-3)] transition-colors duration-[120ms]"
                            disabled={loadingMessageId === message.id}
                            title={
                                loadingMessageId === message.id ? "Loading audio..." :
                                speakingMessageId === message.id ? "Pause" :
                                pausedMessageId === message.id ? "Resume" :
                                "Read message aloud"
                            }
                        >
                            {loadingMessageId === message.id ? (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-[var(--accent)] animate-spin">
                                    <circle cx="12" cy="12" r="10" strokeOpacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round"/>
                                </svg>
                            ) : speakingMessageId === message.id ? (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--accent)]">
                                    <rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>
                                </svg>
                            ) : pausedMessageId === message.id ? (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--accent)]">
                                    <polygon points="5 3,19 12,5 21,5 3"/>
                                </svg>
                            ) : (
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--fg-2)] hover:text-[var(--accent)]">
                                    <polygon points="11 5,6 9,2 9,2 15,6 15,11 19"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>
                                </svg>
                            )}
                        </button>
                    </div>
                )}
            </div>
            <span className={`stage-paper inline-block px-3.5 py-2.5 text-[13.5px] leading-[1.55] rounded-[var(--radius-lg)] border transition-colors duration-[120ms] ${
                isGameMaster ? 'bg-[var(--gm-bg)] border-[var(--gm-border)] pl-4 border-l-[3px] border-l-[var(--gm-rail)]' :
                isVoteMessage ? 'bg-[var(--bg-2)] border-[var(--line-1)] pl-4 border-l-[3px] border-l-[var(--werewolf-fg)]' :
                isUserMessage ? 'bg-[var(--accent-soft)] border-[var(--accent-line)] pl-4 border-l-[3px] border-l-[var(--accent)]' : 'bg-[var(--bg-2)] border-[var(--line-1)] hover:border-[var(--line-2)] pl-4 border-l-[3px]'
            } ${suspect ? 'outline outline-2 outline-[var(--danger)]' : ''} text-[var(--fg-0)] transition-shadow duration-300`}
                style={{
                    ...(speakerColor ? {borderLeftColor: speakerColor} : {}),
                    ...(isBeingRead ? {boxShadow: `0 0 0 1px ${speakerColor ?? 'var(--accent)'}, 0 0 22px -4px ${speakerColor ?? 'var(--accent)'}`} : {}),
                }}
            >
                {(() => {
                    // Day-elimination memorial: the dead player's avatar greyed out
                    // above the GM's text. Keyed on the stable template from
                    // message-utils (`X has been eliminated!`).
                    const elim = displayContent.match(/^(\S+) has been eliminated!/);
                    const elimName = elim && (game.bots.some(b => b.name === elim[1]) || elim[1] === game.humanPlayerName) ? elim[1] : null;
                    if (!elimName) return null;
                    return (
                        <span className="flex items-center gap-3 mb-2">
                            <PlayerAvatar name={elimName} size={48} isDead avatarUrl={getAvatarView(game, elimName)?.url} focus={getAvatarView(game, elimName)?.focus} />
                            <span className="text-[15px] font-semibold line-through text-[var(--fg-2)]">{elimName}</span>
                        </span>
                    );
                })()}
                {(() => {
                    // Thematic scene images: the day scene rides only on the first
                    // GM message of the day (GAME_STORY is reused for votes and
                    // eliminations, so type alone would repeat it); the night scene
                    // rides on each "night falls" message; GM_ILLUSTRATION messages
                    // are nothing but their image. Scene generation can fail while
                    // avatars succeed, so a 404 just hides the image.
                    if (message.messageType === MessageType.GM_ILLUSTRATION) {
                        const sceneKey = (message.msg as { sceneKey?: string })?.sceneKey;
                        return sceneKey ? (
                            <ChatSceneImage src={getIllustrationUrl(game, sceneKey)} alt="A scene from this night's events" standalone />
                        ) : null;
                    }
                    const scene = message.messageType === MessageType.NIGHT_BEGINS ? 'night'
                        : showDayScene ? 'welcome' : null;
                    const sceneUrl = scene ? getSceneUrl(game, scene) : undefined;
                    return sceneUrl ? (
                        <ChatSceneImage src={sceneUrl} alt={scene === 'welcome' ? 'The setting of this game' : 'The setting at night'} />
                    ) : null;
                })()}
                {renderMessageContent(displayContent)}
                {(() => {
                    // Night-death memorial closes the night-results message: the
                    // fallen players' avatars greyed out after the narrative.
                    // Structured in the NIGHT_SUMMARY payload (newer games only).
                    if (message.messageType !== MessageType.NIGHT_SUMMARY) return null;
                    const deadNames = (((message.msg as { deaths?: string[] })?.deaths) || [])
                        .filter(n => game.bots.some(b => b.name === n) || n === game.humanPlayerName);
                    if (deadNames.length === 0) return null;
                    return (
                        <span className="flex items-center gap-4 flex-wrap mt-3">
                            {deadNames.map(n => (
                                <span key={n} className="flex items-center gap-2.5">
                                    <PlayerAvatar name={n} size={48} isDead avatarUrl={getAvatarView(game, n)?.url} focus={getAvatarView(game, n)?.focus} />
                                    <span className="text-[15px] font-semibold line-through text-[var(--fg-2)]">{n}</span>
                                </span>
                            ))}
                        </span>
                    );
                })()}
            </span>
                </div>{/* end message column */}
            </div>{/* end avatar + message row */}
        </div>
    );
}

function retryNoteFor(gameState: string, notice: LlmRetryNotice): string {
    const who = gameState === GAME_STATES.NIGHT ? 'A model' : `${notice.actor}'s model`;
    const what = notice.reason === 'empty' ? 'returned nothing' : 'returned garbled text';
    return `${who} ${what}, asking again`;
}

export default function GameChat({ gameId, game, runGameAction, onGameStateChange, pendingMessages, onPendingMessagesConsumed, clearNightMessages, onErrorHandled, onRetryWithModel, onReassignProvider, onRetryBotSelection, isExternalLoading, retryNotice, phaseControls, chatControls, onBeforeAction, cancelButton, skipVoteButton, onAvatarClick, isOwner, onGameChange, onUpdateVoice, playIntro, driving = true }: GameChatProps) {
    // Without a parent-provided lock, run actions directly (standalone use).
    const runAction = useMemo(
        () => runGameAction ?? (<T,>(action: () => Promise<T>) => action()),
        [runGameAction]
    );
    const [messages, setMessages] = useState<GameMessage[]>([]);
    // Cinematic mode never shows or reads a line hidden after a refusal.
    const spokenMessages = useMemo(() => messages.filter(m => !m.hidden), [messages]);
    // The spend-cap popup. Keyed on the refusal TEXT so it opens once per distinct
    // refusal: dismissing it must not re-open on the next render, but a different cap
    // (or the same one tomorrow) should still be announced. The persistent banner below
    // carries the same explanation after this is dismissed.
    const [spendLimitNotice, setSpendLimitNotice] = useState<string | undefined>(undefined);
    const dismissedSpendNoticeRef = useRef<string | undefined>(undefined);
    // Open the popup whenever the game stops on a spend-cap refusal or an empty prepaid
    // balance. The message can arrive on `error` or wrapped inside `details`, the same
    // two places the persistent banner below looks. Clearing the error resets the
    // dismissal, so tomorrow's refusal is announced again rather than silently suppressed.
    useEffect(() => {
        const err = game.errorState;
        const isWall = (t: string | undefined) => isFreeSpendLimitError(t) || isInsufficientBalanceError(t);
        const text = isWall(err?.error)
            ? err?.error
            : isWall(err?.details) ? err?.details : undefined;
        if (!text) {
            dismissedSpendNoticeRef.current = undefined;
            return;
        }
        if (dismissedSpendNoticeRef.current !== spendNoticeKey(text)) {
            setSpendLimitNotice(text);
        }
    }, [game.errorState]);

    const closeSpendLimitNotice = useCallback(() => {
        dismissedSpendNoticeRef.current = spendNoticeKey(spendLimitNotice);
        setSpendLimitNotice(undefined);
    }, [spendLimitNotice]);
    // A line read aloud refused by the same limit: the Host says it like a refused turn, and
    // no more lines are asked for (auto-play would ask for every next one) until the player
    // presses Retry or a speaker button.
    const voiceLimitRef = useRef(false);
    const announceSpendLimit = useCallback((text: string) => {
        voiceLimitRef.current = true;
        if (dismissedSpendNoticeRef.current !== spendNoticeKey(text)) setSpendLimitNotice(text);
    }, []);

    const [cinematicOpen, setCinematicOpen] = useState(false);
    // The Host (or the popup) about a spent limit is said over the chat, where the banner and
    // its Retry are: the scene view would cover him.
    useEffect(() => {
        if (spendLimitNotice) setCinematicOpen(false);
    }, [spendLimitNotice]);
    const [cinematicStartId, setCinematicStartId] = useState<string | undefined>(undefined);
    // Auto-play, one setting behind two switches (the header pill and the
    // scene's voice controls): on, fresh speech opens the scene and every line
    // it lands on is read aloud; off, speech stays in the chat and nothing is
    // generated unless asked for. Playing a scene on demand works either way.
    // Remembered per browser across games; off if either pre-merge switch was.
    const [autoPlay, setAutoPlay] = useState(true);
    useEffect(() => {
        try {
            if (localStorage.getItem(CINEMATIC_ENABLED_KEY) === '0' || localStorage.getItem(LEGACY_AUTO_VOICE_KEY) === '0') {
                setAutoPlay(false);
            }
        } catch { /* ignore */ }
    }, []);
    // Explicit play: always opens, whatever the switch says. It also lifts the
    // "let me read the chat" suppression — asking for the scene is the opposite
    // of dismissing it.
    const playCinematic = () => {
        cinematicDismissedRef.current = false;
        setCinematicStartId(undefined);
        setCinematicOpen(true);
    };
    const toggleAutoPlay = () => {
        const next = !autoPlay;
        setAutoPlay(next);
        try {
            localStorage.setItem(CINEMATIC_ENABLED_KEY, next ? '1' : '0');
            localStorage.removeItem(LEGACY_AUTO_VOICE_KEY);
        } catch { /* ignore */ }
    };
    // Ids already in the chat when we last looked — arrivals beyond this set
    // are "someone just spoke" events that auto-open cinematic mode. Starts
    // null so the initial day load never triggers it.
    const seenMsgIdsRef = useRef<Set<string> | null>(null);
    // Closing the overlay mid-burst means "let me read the chat" — don't pop
    // it back up until the current speaking burst is over.
    const cinematicDismissedRef = useRef(false);
    const [newMessage, setNewMessage] = useState('');
    const [isProcessing, setIsProcessing] = useState(false);
    // The Host's warning before the free limit: the server attaches the spend to an action's
    // answer past 80% (`game.freeSpend`); he says it once per day or month (remembered per
    // browser), when the bots have finished their round and no limit notice is up.
    const [spendWarning, setSpendWarning] = useState<FreeSpendWarning | null>(null);
    useEffect(() => {
        const warning = game.freeSpend;
        if (!warning || spendWarning || spendLimitNotice || isProcessing || game.gameStateProcessQueue.length > 0) return;
        const key = spendWarningKey(warning, Date.now());
        try {
            const said: string[] = JSON.parse(localStorage.getItem(SPEND_WARNED_KEY) || '[]');
            if (said.includes(key)) return;
            localStorage.setItem(SPEND_WARNED_KEY, JSON.stringify([...said.slice(-10), key]));
        } catch { /* no storage: he may say it again on the next visit */ }
        setSpendWarning(warning);
    }, [game.freeSpend, game.gameStateProcessQueue.length, isProcessing, spendLimitNotice, spendWarning]);
    // The Host tells a player where they stand on the bill of a shared game (HostBillNotice,
    // app/utils/bill-notice.ts): the host that they can change the split, a joined Paid
    // player that they are the sponsor. Once per kind per browser. In development
    // `?hint=host-paid | host-free | sponsor` on any game shows one, to read the wording.
    const [billNoticeShown, setBillNoticeShown] = useState<BillNotice | null>(null);
    const billNoticeKind = billNoticeFor(game.table, game.humanPlayerName)?.kind ?? null;
    useEffect(() => {
        if (billNoticeShown) return;
        const asked = process.env.NODE_ENV !== 'production' ? new URLSearchParams(window.location.search).get('hint') : null;
        if (asked && asked in BILL_NOTICE_LINES) {
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setBillNoticeShown(billNotice(asked as BillNoticeKind));
            return;
        }
        if (!billNoticeKind) return;
        try {
            const told: string[] = JSON.parse(localStorage.getItem(BILL_NOTICE_TOLD_KEY) || '[]');
            if (told.includes(billNoticeKind)) return;
            localStorage.setItem(BILL_NOTICE_TOLD_KEY, JSON.stringify([...told, billNoticeKind]));
        } catch { /* no storage: he may say it again on the next visit */ }
        setBillNoticeShown(billNotice(billNoticeKind));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [billNoticeKind]);
    const [isDeleting, setIsDeleting] = useState(false);
    const [confirmModal, setConfirmModal] = useState<{
        isOpen: boolean;
        message: string;
        onConfirm: () => void;
        title?: string;
        confirmLabel?: string;
    }>({ isOpen: false, message: '', onConfirm: () => {} });
    const [isVoting, setIsVoting] = useState(false);
    const voteSubmittedRef = useRef(false);
    const [isPerformingNightAction, setIsPerformingNightAction] = useState(false);
    const { openModal, closeModal, isModalOpen, areControlsEnabled } = useUIControls();
    const showVotingModal = isModalOpen('voting');
    const showNightActionModal = isModalOpen('nightAction');
    const [isGettingSuggestion, setIsGettingSuggestion] = useState(false);
    const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
    const [loadingMessageId, setLoadingMessageId] = useState<string | null>(null);
    const [pausedMessageId, setPausedMessageId] = useState<string | null>(null);
    // Mute is a hard stop on the whole voice pipeline, not a volume control:
    // muting cuts whatever is playing AND blocks generation, so a muted session
    // never spends a cent on TTS. It also answers "I closed the scene and the
    // voice kept going" — the header button reaches audio the closed overlay
    // can no longer stop. Remembered per browser.
    const [voiceMuted, setVoiceMuted] = useState(false);
    useEffect(() => {
        try {
            if (localStorage.getItem(VOICE_MUTED_KEY) === '1') setVoiceMuted(true);
        } catch { /* ignore */ }
    }, []);
    const toggleVoiceMuted = () => {
        const next = !voiceMuted;
        setVoiceMuted(next);
        try { localStorage.setItem(VOICE_MUTED_KEY, next ? '1' : '0'); } catch { /* ignore */ }
        if (next) {
            ttsService.stopSpeaking();
            setSpeakingMessageId(null);
            setPausedMessageId(null);
            setLoadingMessageId(null);
        }
    };
    const [isRecording, setIsRecording] = useState(false);
    const [isTranscribing, setIsTranscribing] = useState(false);
    // Mirrors isRecording for callbacks created before the state landed: the
    // recorder's cap callback is built inside handleStartRecording, whose closure
    // still sees isRecording=false, so a state check there would never stop anything.
    const isRecordingRef = useRef(false);
    // Seconds left before the dictation cap stops the recorder for us. Shown in
    // the composer placeholder so the limit is visible while speaking.
    const [recordingSecondsLeft, setRecordingSecondsLeft] = useState(MAX_STT_RECORDING_MS / 1000);
    const [composerExpanded, setComposerExpanded] = useState(false);
    const composerRef = useRef<HTMLFormElement>(null);
    // Helper mode counts how often the player opens the input (helper-hints.ts explains its
    // icons on the third time). Kept per game in localStorage; best effort.
    const [composerOpens, setComposerOpens] = useState(0);
    // The "?" button in the header (HelperHints). In a game with hints as you play it is
    // their switch: on -> off, and off -> on with a replay of the hints reached so far. In
    // any other game it plays the whole catalog as a tour.
    const [hintTourOpen, setHintTourOpen] = useState(false);
    const closeHintTour = useCallback(() => setHintTourOpen(false), []);
    const [hintsOff, setHintsOff] = useState(false);
    useEffect(() => { setHintsOff(readHintsOff().off); }, []);
    const hideHints = useCallback(() => {
        writeHintsOff(true);
        setHintsOff(true);
        setHintTourOpen(false);
    }, []);
    const pressHintButton = () => {
        if (!game.helperMode) {
            setHintTourOpen(open => !open);
        } else if (hintsOff) {
            writeHintsOff(false);
            setHintsOff(false);
            setHintTourOpen(true);
        } else {
            // Turned off from the button itself: no need to point at it afterwards.
            writeHintsOffTold();
            hideHints();
        }
    };
    const hintButtonOn = game.helperMode ? !hintsOff : hintTourOpen;
    const hintButtonTitle = !game.helperMode
        ? 'Show the hints: what each part of this screen does'
        : hintsOff ? 'Hints are off. Press to turn them on and replay the ones so far' : 'Hints are on. Press to turn them off';
    useEffect(() => {
        if (!game.helperMode || !composerExpanded) return;
        const key = `helperComposerOpens:${gameId}`;
        let count = 1;
        try {
            count = (parseInt(localStorage.getItem(key) ?? '0', 10) || 0) + 1;
            localStorage.setItem(key, String(count));
        } catch { /* private mode: counts within this visit only */
            count = composerOpens + 1;
        }
        setComposerOpens(count);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [composerExpanded, game.helperMode, gameId]);
    const [selectedDay, setSelectedDay] = useState(game.currentDay);
    const [isLoadingMessages, setIsLoadingMessages] = useState(false);
    const [showDaySelector, setShowDaySelector] = useState(false);
    const daySelectorRef = useRef<HTMLDivElement | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    // The content screen refused the draft (enforce mode): shown above the composer until
    // the player edits the text. The draft itself is kept.
    const [composerNotice, setComposerNotice] = useState<string | null>(null);
    // The send cooldown of a shared game: when it ends, and the seconds left (ticks once a second).
    const [isSending, setIsSending] = useState(false); // a message sent beside the action lock (open chat)
    const [sendCooldownUntil, setSendCooldownUntil] = useState(0);
    const [sendCooldownSeconds, setSendCooldownSeconds] = useState(0);
    useEffect(() => {
        if (!sendCooldownUntil) return;
        const tick = () => {
            const left = Math.ceil((sendCooldownUntil - Date.now()) / 1000);
            setSendCooldownSeconds(Math.max(0, left));
            if (left <= 0) setSendCooldownUntil(0);
        };
        tick();
        const timer = setInterval(tick, 250);
        return () => clearInterval(timer);
    }, [sendCooldownUntil]);
    // The content screen's reason when it refused a vote reason or a night hint (enforce mode):
    // the modal stays open with the draft and shows it.
    const [voteNotice, setVoteNotice] = useState<string | null>(null);
    const [nightNotice, setNightNotice] = useState<string | null>(null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const messagesContainerRef = useRef<HTMLDivElement>(null);
    const [showScrollToTop, setShowScrollToTop] = useState(false);
    
    // Mention state
    const [mentionState, setMentionState] = useState<{
        isOpen: boolean;
        query: string;
        matchIndex: number;
        selectedIndex: number;
    }>({
        isOpen: false,
        query: '',
        matchIndex: -1,
        selectedIndex: 0
    });

    const isCurrentDaySelected = selectedDay === game.currentDay;
    const availableDays = useMemo(
        () => Array.from({ length: game.currentDay }, (_, idx) => game.currentDay - idx),
        [game.currentDay]
    );

    const currentDayPublicMessageCount = useMemo(() => {
        return messages.filter(message =>
            message.day === selectedDay &&
            message.recipientName === RECIPIENT_ALL &&
            message.authorName !== GAME_MASTER
        ).length;
    }, [messages, selectedDay]);

    // Auto-open cinematic mode when a character speaks: any newly arrived
    // speech message not authored by the human pops the card+bubble overlay,
    // starting at that line. While the overlay is open, CinematicMode itself
    // follows the live feed.
    useEffect(() => {
        // While a day's history is (re)loading, the list is replaced wholesale —
        // that's not "someone spoke". Re-baseline and wait for real arrivals.
        if (isLoadingMessages) { seenMsgIdsRef.current = null; return; }
        if (seenMsgIdsRef.current === null) {
            seenMsgIdsRef.current = new Set(messages.map(m => m.id).filter(Boolean) as string[]);
            return;
        }
        const seen = seenMsgIdsRef.current;
        const fresh = messages.filter(m => m.id && !seen.has(m.id));
        fresh.forEach(m => seen.add(m.id!));
        if (!autoPlay || cinematicOpen || cinematicDismissedRef.current || !isCurrentDaySelected) return;
        const spoken = fresh.find(m =>
            SPEECH_TYPES.has(m.messageType as MessageType) &&
            m.authorName !== game.humanPlayerName
        );
        if (spoken) {
            setCinematicStartId(spoken.id!);
            setCinematicOpen(true);
        }
    }, [messages, isLoadingMessages, autoPlay, cinematicOpen, isCurrentDaySelected, game.humanPlayerName]);

    // A starter game's first open: the opening story and the introductions are already
    // in the chat, pre-recorded, so the scene opens on line one and reads them out. Voice
    // and auto-play are switched on for this visit only; the saved switches are not
    // rewritten, and the player can turn either off from the scene as usual.
    const introPlayedRef = useRef(false);
    useEffect(() => {
        if (!playIntro || introPlayedRef.current || isLoadingMessages || messages.length === 0) return;
        introPlayedRef.current = true;
        setAutoPlay(true);
        setVoiceMuted(false);
        cinematicDismissedRef.current = false;
        // The scene opens on the NEWEST line unless told where to start, and the story
        // begins at the top: name the first spoken line (the opening story).
        const firstLine = messages.find(m => m.id && SPEECH_TYPES.has(m.messageType as MessageType));
        setCinematicStartId(firstLine?.id ?? undefined);
        setCinematicOpen(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playIntro, isLoadingMessages, messages.length]);

    // A finished speaking burst lifts the "stop popping up" suppression.
    useEffect(() => {
        if (game.gameStateProcessQueue.length === 0) cinematicDismissedRef.current = false;
    }, [game.gameStateProcessQueue.length]);

    // Get mention candidates
    const mentionCandidates = useMemo(() => {
        if (!mentionState.isOpen) return [];
        
        const queryLower = mentionState.query.toLowerCase();
        
        // Combine bots and exclude current user
        const candidates = game.bots
            .filter(bot => bot.name !== game.humanPlayerName)
            .map(bot => ({ name: bot.name, isAlive: bot.isAlive }));
            
        // Filter by query
        return candidates.filter(c => c.name.toLowerCase().includes(queryLower));
    }, [game.bots, game.humanPlayerName, mentionState.isOpen, mentionState.query]);

    const handleMentionSelect = (name: string) => {
        const prefix = newMessage.slice(0, mentionState.matchIndex);
        const suffix = newMessage.slice(textareaRef.current?.selectionStart || newMessage.length);
        const insertedName = `${name} `;
        
        const updatedMessage = `${prefix}${insertedName}${suffix}`;
        setNewMessage(updatedMessage);
        setMentionState(prev => ({ ...prev, isOpen: false }));
        
        // Focus back on textarea
        if (textareaRef.current) {
            textareaRef.current.focus();
            // Note: Setting cursor position accurately requires useEffect or layout effect after render,
            // skipping for simplicity as adding at end of insertion is default behavior often sufficient.
        }
    };

    const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        const newValue = e.target.value;
        const newCursorPos = e.target.selectionStart;
        setNewMessage(newValue);
        if (composerNotice) setComposerNotice(null);

        // Find the active mention
        const textBeforeCursor = newValue.slice(0, newCursorPos);
        const lastAtIndex = textBeforeCursor.lastIndexOf('@');
        
        if (lastAtIndex !== -1) {
             const isStartOfLine = lastAtIndex === 0;
             const isPrecededBySpace = lastAtIndex > 0 && /[\s\n]/.test(newValue[lastAtIndex - 1]);
             
             if (isStartOfLine || isPrecededBySpace) {
                 const query = textBeforeCursor.slice(lastAtIndex + 1);
                 // Heuristic: if query is too long or contains newlines, probably not a mention
                 if (query.length < 30 && !query.includes('\n')) {
                     setMentionState({
                         isOpen: true,
                         query: query,
                         matchIndex: lastAtIndex,
                         selectedIndex: 0
                     });
                     return;
                 }
             }
        }
        
        setMentionState(prev => ({ ...prev, isOpen: false }));
    };

    const phaseLabel = game.gameState.toLowerCase().replace(/_/g, ' ');
    const headerTitle = `Day ${selectedDay}: ${isCurrentDaySelected ? phaseLabel : 'history'}`;
    const dayMessageCount = isCurrentDaySelected ? currentDayPublicMessageCount : messages.length;
    const shouldShowMessageCount = !isLoadingMessages;
    const messageCountLabel = `${dayMessageCount} message${dayMessageCount === 1 ? '' : 's'}`;

    const handleDaySelect = (day: number) => {
        setShowDaySelector(false);
        setSelectedDay(day);
    };

    const clearMessagesFromNight = useCallback(() => {
        setMessages(prev => {
            const nightBeginsIndex = prev.findIndex(msg =>
                msg.messageType === MessageType.NIGHT_BEGINS &&
                msg.day === game.currentDay
            );

            if (nightBeginsIndex === -1) {
                console.log('🌙 No NIGHT_BEGINS message found for current day, keeping all messages');
                return prev;
            }

            const messagesBeforeNight = prev.slice(0, nightBeginsIndex);
            console.log(`🌙 Cleared ${prev.length - nightBeginsIndex} messages from night phase (kept ${messagesBeforeNight.length})`);
            return messagesBeforeNight;
        });
    }, [game.currentDay]);

    const allowedRecipients = useMemo(() => {
        const recipients = new Set([RECIPIENT_ALL, game.humanPlayerName]);
        if (game.humanPlayerRole === GAME_ROLES.WEREWOLF) recipients.add(RECIPIENT_WEREWOLVES);
        else if (game.humanPlayerRole === GAME_ROLES.DOCTOR) recipients.add(RECIPIENT_DOCTOR);
        else if (game.humanPlayerRole === GAME_ROLES.DETECTIVE) recipients.add(RECIPIENT_DETECTIVE);
        else if (game.humanPlayerRole === GAME_ROLES.MANIAC) recipients.add(RECIPIENT_MANIAC);
        return recipients;
    }, [game.humanPlayerName, game.humanPlayerRole]);

    const addMessages = useCallback((newMsgs: GameMessage[]) => {
        if (newMsgs.length === 0) return;
        setMessages(prev => mergeMessages(prev, newMsgs, allowedRecipients));
    }, [allowedRecipients]);

    // Consume pending messages from parent (GamePage)
    useEffect(() => {
        if (pendingMessages && pendingMessages.length > 0) {
            addMessages(pendingMessages);
            onPendingMessagesConsumed?.();
        }
    }, [pendingMessages, addMessages, onPendingMessagesConsumed]);

    useEffect(() => {
        setSelectedDay(prev => {
            if (game.currentDay > prev) {
                setShowDaySelector(false);
                return game.currentDay;
            }
            return prev;
        });
    }, [game.currentDay]);

    useEffect(() => {
        if (availableDays.length <= 1 && showDaySelector) {
            setShowDaySelector(false);
        }
    }, [availableDays.length, showDaySelector]);

    useEffect(() => {
        if (clearNightMessages && isCurrentDaySelected) {
            clearMessagesFromNight();
        }
    }, [clearNightMessages, clearMessagesFromNight, isCurrentDaySelected]);

    useEffect(() => {
        if (selectedDay < 1) {
            setMessages([]);
            setIsLoadingMessages(false);
            return;
        }

        let ignore = false;

        const loadMessagesForDay = async () => {
            setIsLoadingMessages(true);
            setMessages([]);
            try {
                const response = await fetch(`/api/games/${gameId}/messages?day=${selectedDay}`, { cache: 'no-store' });
                if (!response.ok) {
                    throw new Error(`Failed to fetch messages for day ${selectedDay}`);
                }
                const data: GameMessage[] = await response.json();
                if (!ignore) {
                    setMessages(data);
                }
            } catch (error) {
                if (!ignore) {
                    console.error('Failed to load messages for day', selectedDay, error);
                }
            } finally {
                if (!ignore) {
                    setIsLoadingMessages(false);
                }
            }
        };

        loadMessagesForDay();

        return () => {
            ignore = true;
        };
    }, [gameId, selectedDay]);

    useEffect(() => {
        if (!showDaySelector) {
            return;
        }

        const handleClickOutside = (event: MouseEvent) => {
            if (daySelectorRef.current && !daySelectorRef.current.contains(event.target as Node)) {
                setShowDaySelector(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [showDaySelector]);

    // Collapse composer when input gets disabled (voting, night phase, etc.)
    useEffect(() => {
        if (!isInputEnabled()) {
            setComposerExpanded(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [game.gameState, isProcessing, isExternalLoading]);

    // The hints' walkthrough is on the step about the input's icons: the input is opened for
    // it and stays open while the player presses Back / Next (clicks outside the input).
    const [tourOnComposeTools, setTourOnComposeTools] = useState(false);
    const onHintTourTarget = useCallback((target: string | null) => setTourOnComposeTools(target === 'compose-tools'), []);
    const composerOpenedByTourRef = useRef(false);
    useEffect(() => {
        if (tourOnComposeTools && isInputEnabled()) {
            // An input the player had open already is left as it is afterwards.
            setComposerExpanded(open => { composerOpenedByTourRef.current = !open; return true; });
        } else if (!tourOnComposeTools && composerOpenedByTourRef.current) {
            composerOpenedByTourRef.current = false;
            setComposerExpanded(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tourOnComposeTools]);

    // Composer outside-click collapse
    useEffect(() => {
        if (!composerExpanded || tourOnComposeTools) return;
        const handleOutsideClick = (e: MouseEvent) => {
            if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
                setComposerExpanded(false);
            }
        };
        document.addEventListener('mousedown', handleOutsideClick);
        return () => document.removeEventListener('mousedown', handleOutsideClick);
    }, [composerExpanded, tourOnComposeTools]);

    // Auto-process queue when not empty
    useEffect(() => {
        console.log('🔍 AUTO-PROCESS QUEUE CHECK:', {
            gameState: game.gameState,
            processQueueLength: game.gameStateProcessQueue.length,
            paramQueueLength: game.gameStateParamQueue.length,
            processQueue: game.gameStateProcessQueue,
            paramQueue: game.gameStateParamQueue,
            isProcessing,
            hasError: !!game.errorState,
            gameId,
            timestamp: new Date().toISOString()
        });

        // Auto-process DAY_DISCUSSION and AFTER_GAME_DISCUSSION queue
        if ((game.gameState === GAME_STATES.DAY_DISCUSSION || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION) &&
            game.gameStateProcessQueue.length > 0 &&
            !isProcessing &&
            driving &&
            !game.errorState) {
            console.log('🚨 CALLING TALK_TO_ALL API', {
                gameId,
                gameState: game.gameState,
                queue: game.gameStateProcessQueue
            });
            const processQueue = async () => {
                setIsProcessing(true);
                const result = await runAction(() => talkToAll(gameId, ''));
                if (!result) {
                    // Another action holds the lock; its completion updates the
                    // game state, which re-fires this effect if still needed.
                    setIsProcessing(false);
                    return;
                }
                const { game: updatedGame, messages: newMessages } = result;
                console.log('✅ TalkToAll API completed');
                addMessages(newMessages);

                // Update parent game state to clear the queue
                if (onGameStateChange) {
                    console.log('🔄 UPDATING PARENT GAME STATE after auto-processing...');
                    onGameStateChange({ game: updatedGame, messages: [] });
                }
                setIsProcessing(false);
            };
            processQueue();
        }

        // Night processing is handled exclusively by GamePage's useEffect to avoid
        // duplicate calls. GameChat only handles human player modals for night actions.
    }, [game.gameState, game.gameStateProcessQueue, game.gameStateParamQueue, game.humanPlayerRole, game.humanPlayerName, gameId, isProcessing, game.errorState, onGameStateChange, addMessages, runAction, driving]);

    // Check if it's human player's turn to vote
    useEffect(() => {
        // Reset the vote-submitted guard when human is no longer first in queue
        if (voteSubmittedRef.current &&
            (game.gameState !== GAME_STATES.VOTE ||
             game.gameStateProcessQueue.length === 0 ||
             game.gameStateProcessQueue[0] !== game.humanPlayerName)) {
            voteSubmittedRef.current = false;
        }

        if (game.gameState === GAME_STATES.VOTE &&
            game.gameStateProcessQueue.length > 0 &&
            game.gameStateProcessQueue[0] === game.humanPlayerName &&
            !showVotingModal &&
            !isVoting &&
            !voteSubmittedRef.current) {
            openModal('voting');
        }
    }, [game.gameState, game.gameStateProcessQueue, game.humanPlayerName, showVotingModal, isVoting]);

    // Check if it's human player's turn for night action
    useEffect(() => {
        console.log('🔍 NIGHT ACTION MODAL TRIGGER CHECK:', {
            gameState: game.gameState,
            processQueue: game.gameStateProcessQueue,
            paramQueue: game.gameStateParamQueue,
            humanPlayerName: game.humanPlayerName,
            humanPlayerRole: game.humanPlayerRole,
            showNightActionModal,
            isPerformingNightAction,
            timestamp: new Date().toISOString()
        });
        
        // Check conditions for showing night action modal or enabling chat
        if (game.gameState === GAME_STATES.NIGHT &&
            game.gameStateProcessQueue.length > 0 &&
            game.gameStateParamQueue.length > 0 &&
            !showNightActionModal &&
            !isPerformingNightAction) {
            
            const currentRole = game.gameStateProcessQueue[0];
            const currentPlayer = game.gameStateParamQueue[0];
            
            // Check if it's the human player's role and they're in the param queue
            if (currentRole === game.humanPlayerRole && currentPlayer === game.humanPlayerName) {
                // Check if this is the last player in the param queue (target selection needed)
                if (game.gameStateParamQueue.length === 1) {
                    console.log('🚨 OPENING NIGHT ACTION MODAL - Last in queue, target selection needed');
                    openModal('nightAction');
                }
                // If multiple players in param queue, enable chat for werewolf coordination
                // This will be handled by enabling the input field below
            }
        }
    }, [game.gameState, game.gameStateProcessQueue, game.gameStateParamQueue, game.humanPlayerName, game.humanPlayerRole, showNightActionModal, isPerformingNightAction]);

    // Auto-scroll to bottom when new messages arrive or processing starts
    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages, isProcessing]);

    // Show/hide scroll-to-top button based on messages container scroll position
    useEffect(() => {
        const container = messagesContainerRef.current;
        if (!container) return;
        const handleScroll = () => {
            setShowScrollToTop(container.scrollTop > 300);
        };
        container.addEventListener('scroll', handleScroll);
        return () => container.removeEventListener('scroll', handleScroll);
    }, []);

    // Cleanup recording on component unmount
    useEffect(() => {
        return () => {
            if (isRecording) {
                sttService.cancelRecording();
            }
        };
    }, [isRecording]);

    // Countdown to the dictation cap. The service does the actual stopping; this
    // only drives the number the player sees.
    useEffect(() => {
        if (!isRecording) return;
        const startedAt = Date.now();
        const tick = setInterval(() => {
            const left = Math.ceil((MAX_STT_RECORDING_MS - (Date.now() - startedAt)) / 1000);
            setRecordingSecondsLeft(Math.max(0, left));
        }, 250);
        return () => clearInterval(tick);
    }, [isRecording]);

    const sendMessage = async (e?: React.FormEvent) => {
        e?.preventDefault();
        const trimmed = newMessage.trim();
        if (!trimmed || !isCurrentDaySelected) {
            return;
        }

        // A shared game's chat stays open while bots are talking (docs/plan-multiplayer.md,
        // "the queue is the lock"): the message is saved as plain chat and the bots still
        // to come read it. It goes BESIDE the action lock, because on the host's screen a
        // bot's turn is in flight almost all the time; the game state is not taken from
        // the answer (the turn in flight, or the live view, brings the newer one).
        // One message at a time, and not before the cooldown is over: the draft stays.
        if (openChat && (isSending || sendCooldownSeconds > 0)) {
            return;
        }
        if (openChat && (game.gameStateProcessQueue.length > 0 || isProcessing || isExternalLoading)) {
            setIsSending(true);
            try {
                const result = await talkToAll(gameId, trimmed);
                if (result.rejected) {
                    setComposerNotice(result.rejected.message);
                    return;
                }
                addMessages(result.messages);
                if (result.messages.some(m => m.authorName === game.humanPlayerName)) {
                    setNewMessage('');
                    setSendCooldownUntil(Date.now() + SEND_COOLDOWN_MS);
                }
            } catch (error) {
                console.error('Error sending message:', error);
                setComposerNotice('The message was not sent. Try again.');
            } finally {
                setIsSending(false);
            }
            return;
        }

        setIsProcessing(true);
        // The composer stays in a shared game's day: the Send button shows the wait.
        if (openChat) setIsSending(true);

        try {
            if (game.gameState === GAME_STATES.NIGHT &&
                game.gameStateProcessQueue.length > 0 &&
                game.gameStateParamQueue.length > 1) {

                const currentRole = game.gameStateProcessQueue[0];
                const currentPlayer = game.gameStateParamQueue[0];

                if (currentRole === game.humanPlayerRole &&
                    currentPlayer === game.humanPlayerName &&
                    currentRole === GAME_ROLES.WEREWOLF) {

                    console.log('🐺 SENDING WEREWOLF COORDINATION MESSAGE:', { message: trimmed, gameId });
                    const result = await runAction(() => humanPlayerTalkWerewolves(gameId, trimmed));
                    if (!result) {
                        // Another action holds the lock — keep the draft.
                        return;
                    }
                    if (result.rejected) {
                        // The content screen refused it before anything was saved: keep the draft, say why.
                        setComposerNotice(result.rejected.message);
                        return;
                    }
                    const { game: updatedGame, messages: newMessages } = result;
                    addMessages(newMessages);

                    if (onGameStateChange) {
                        console.log('🔄 UPDATING GAME STATE after werewolf coordination...');
                        onGameStateChange({ game: updatedGame, messages: [] });
                    }

                    // Clear the composer only if our message was actually persisted —
                    // errors and stale no-ops both return without a human-authored message.
                    if (newMessages.some(m => m.authorName === game.humanPlayerName)) {
                        setNewMessage('');
                    }
                    return;
                }
            }

            onBeforeAction?.();
            const result = await runAction(() => talkToAll(gameId, trimmed));
            if (!result) {
                // Another action holds the lock — keep the draft.
                return;
            }
            if (result.rejected) {
                // The content screen refused it before anything was saved: keep the draft, say why.
                setComposerNotice(result.rejected.message);
                return;
            }
            const { game: updatedGame, messages: newMessages } = result;
            addMessages(newMessages);

            if (onGameStateChange) {
                console.log('🔄 UPDATING GAME STATE after human message...');
                onGameStateChange({ game: updatedGame, messages: [] });
            }

            // Clear the composer only if our message was actually persisted —
            // errors and stale no-ops both return without a human-authored message.
            if (newMessages.some(m => m.authorName === game.humanPlayerName)) {
                setNewMessage('');
                // A shared game's chat stays open, so the next message waits (the server
                // refuses an earlier one: SEND_COOLDOWN_MS).
                if (game.table?.shared) setSendCooldownUntil(Date.now() + SEND_COOLDOWN_MS);
            }
        } catch (error) {
            console.error('Error sending message:', error);
            alert('Failed to send message. Please try again.');
        } finally {
            setIsProcessing(false);
            setIsSending(false);
        }
    };

    const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (mentionState.isOpen && mentionCandidates.length > 0) {
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setMentionState(prev => ({
                    ...prev,
                    selectedIndex: (prev.selectedIndex - 1 + mentionCandidates.length) % mentionCandidates.length
                }));
                return;
            }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setMentionState(prev => ({
                    ...prev,
                    selectedIndex: (prev.selectedIndex + 1) % mentionCandidates.length
                }));
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                handleMentionSelect(mentionCandidates[mentionState.selectedIndex].name);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                setMentionState(prev => ({ ...prev, isOpen: false }));
                return;
            }
        }

        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void sendMessage();
        }
    };

    const [billError, setBillError] = useState<string | null>(null);
    const handleDismissError = async () => {
        voiceLimitRef.current = false;
        setBillError(null);
        // A GM-router failure throws BEFORE the process queue is written, so clearing the error
        // is not enough to resume: the auto-processing effect below is gated on a non-empty
        // queue and would never fire. Re-run the selection step explicitly instead. Read the
        // flag before clearing — clearGameErrorState wipes errorState.
        const wasBotSelectionFailure = game.errorState?.context?.action === 'bot_selection';

        // Clear the persistent error state in the database
        try {
            console.log('🔄 CLEARING GAME ERROR STATE and refreshing...');
            // Through the shared runner, so the page knows this change is its own.
            const updatedGame = await runAction(() => clearGameErrorState(gameId));
            if (updatedGame && onGameStateChange) {
                onGameStateChange({ game: updatedGame, messages: [] });
            }
            console.log('✅ GAME ERROR STATE CLEARED and game state refreshed');
        } catch (error) {
            console.error('Error clearing game error state:', error);
            return;
        }

        if (wasBotSelectionFailure && onRetryBotSelection) {
            // The human's message (if any) was persisted before the router ran, so any draft
            // still in the composer is a duplicate of what is already in the chat.
            setNewMessage('');
            console.log('🔁 RE-RUNNING GM BOT SELECTION after router failure');
            onRetryBotSelection();
        }
    };

    // "Continue without <name>" on a bill stop: takes the player off the bill (the same switch
    // as the bill dialog), then goes on like Retry.
    const [billBusy, setBillBusy] = useState(false);
    const handleContinueWithout = async (character: string) => {
        setBillBusy(true);
        setBillError(null);
        try {
            const result = await runAction(() => setSeatPayer(gameId, character, false));
            if (!result) return; // another action holds the lock
            if (!result.ok) {
                setBillError(result.error);
                return;
            }
            onGameStateChange?.({ game: result.game, messages: [] });
            await handleDismissError();
        } catch {
            setBillError('Could not change who shares the bill. Try again.');
        } finally {
            setBillBusy(false);
        }
    };

    // A model refused to answer (app/utils/content-hide.ts): what this seat may hide. The
    // host hides any message of the day said to the table, another player their own.
    const refusalHelp = game.errorState ? game.refusalHelp : undefined;
    const viewerIsHost = game.table ? game.table.host : true;
    const [hideNotice, setHideNotice] = useState<string | null>(null);
    const [isHiding, setIsHiding] = useState(false);
    const canHideMessage = (m: GameMessage) => !!refusalHelp && isCurrentDaySelected && !!m.id
        && isHideableMessage(m, game.currentDay)
        && (viewerIsHost || m.authorName === game.humanPlayerName);
    // What the banner's own button hides: the marked messages, or with none marked the
    // player's last message to the table.
    const hideTargets: { ids: string[]; marked: boolean } = (() => {
        if (!refusalHelp) return { ids: [], marked: false };
        const hideable = messages.filter(canHideMessage);
        const marked = hideable.filter(m => refusalHelp.suspects.includes(m.id!));
        if (marked.length > 0) return { ids: marked.map(m => m.id!), marked: true };
        const ownLast = [...hideable].reverse().find(m =>
            m.authorName === game.humanPlayerName && m.messageType === MessageType.HUMAN_PLAYER_MESSAGE);
        return { ids: ownLast ? [ownLast.id!] : [], marked: false };
    })();

    const handleHide = (ids: string[]) => {
        if (ids.length === 0 || !refusalHelp) return;
        const what = ids.length === 1 ? 'this message' : `these ${ids.length} messages`;
        const then = !refusalHelp.retryOnHide
            ? 'The provider that refused stays blocked, so the turn still needs another model.'
            : viewerIsHost ? 'The same model is then asked again.' : 'The game then asks the same model again.';
        setConfirmModal({
            isOpen: true,
            title: 'Hide message',
            confirmLabel: refusalHelp.retryOnHide ? 'Hide and retry' : 'Hide',
            message: `Hide ${what} from every player and every AI model? It stays in the chat as "message removed". ${then} This cannot be undone.`,
            onConfirm: () => doHide(ids),
        });
    };

    const doHide = async (ids: string[]) => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        // Read before the error is cleared: a failed bot selection never wrote its queue,
        // so clearing the error alone does not run it again (see handleDismissError).
        const wasBotSelectionFailure = game.errorState?.context?.action === 'bot_selection';
        setIsHiding(true);
        setHideNotice(null);
        try {
            const result = await runAction(() => hideMessagesAfterRefusal(gameId, ids));
            if (!result) return;
            if (!result.ok) {
                setHideNotice(result.error);
                return;
            }
            const hiddenById = new Map(result.messages.map(m => [m.id, m]));
            setMessages(prev => prev.map(m => hiddenById.get(m.id) ?? m));
            onGameStateChange?.({ game: result.game, messages: [] });
            if (result.retried && wasBotSelectionFailure && onRetryBotSelection) {
                onRetryBotSelection();
            }
        } catch (error) {
            console.error('Error hiding messages:', error);
            setHideNotice('Could not hide the message. Try again.');
        } finally {
            setIsHiding(false);
        }
    };

    const handleDeleteAfter = (messageId: string) => {
        setConfirmModal({
            isOpen: true,
            message: 'Are you sure you want to delete this message and all messages after it? This action cannot be undone.',
            onConfirm: () => doDeleteAfter(messageId),
        });
    };

    const doDeleteAfter = async (messageId: string) => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        try {
            setIsDeleting(true);
            const response = await fetch(`/api/games/${gameId}/messages/delete-after`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ messageId }),
            });

            if (!response.ok) {
                const errorData = await response.json();
                if (response.status === 429) {
                    alert(errorData.error || 'Reset limit reached for today.');
                    return;
                }
                throw new Error(errorData.error || 'Failed to delete messages');
            }

            const result = await response.json();
            console.log(result.message);

            // Remove deleted messages from local state
            setMessages(prev => {
                const targetIndex = prev.findIndex(msg => msg.id === messageId);
                if (targetIndex === -1) return prev;
                return prev.slice(0, targetIndex);
            });

            // Refresh game state immediately if callback is provided
            if (onGameStateChange) {
                try {
                    console.log('🔄 REFRESHING GAME STATE after message deletion...');
                    const { getGameForPlayer } = await import("@/app/api/game-actions");
                    const updatedGame = await getGameForPlayer(gameId);
                    if (updatedGame) {
                        const aliveBots = updatedGame.bots.filter(bot => bot.isAlive).map(bot => bot.name);
                        console.log('✅ GAME STATE REFRESHED - Alive bots:', aliveBots);
                        onGameStateChange({ game: updatedGame, messages: [] });
                    }
                } catch (error) {
                    console.error('Error refreshing game state:', error);
                }
            }
        } catch (error) {
            console.error('Error deleting messages:', error);
            alert('Failed to delete messages. Please try again.');
        } finally {
            setIsDeleting(false);
        }
    };

    const handleDeleteAfterExcluding = (messageId: string) => {
        setConfirmModal({
            isOpen: true,
            message: 'Are you sure you want to delete all messages after this one (keeping this message)? This action cannot be undone.',
            onConfirm: () => doDeleteAfterExcluding(messageId),
        });
    };

    const doDeleteAfterExcluding = async (messageId: string) => {
        setConfirmModal(prev => ({ ...prev, isOpen: false }));
        try {
            setIsDeleting(true);
            const response = await fetch(`/api/games/${gameId}/messages/delete-after-excluding`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ messageId }),
            });

            if (!response.ok) {
                const errorData = await response.json();
                if (response.status === 429) {
                    alert(errorData.error || 'Reset limit reached for today.');
                    return;
                }
                throw new Error(errorData.error || 'Failed to delete messages');
            }

            const result = await response.json();
            console.log(result.message);

            // Remove deleted messages from local state (keep the current message)
            setMessages(prev => {
                const targetIndex = prev.findIndex(msg => msg.id === messageId);
                if (targetIndex === -1) return prev;
                return prev.slice(0, targetIndex + 1);
            });

            // Refresh game state immediately if callback is provided
            if (onGameStateChange) {
                try {
                    console.log('🔄 REFRESHING GAME STATE after message deletion...');
                    const { getGameForPlayer } = await import("@/app/api/game-actions");
                    const updatedGame = await getGameForPlayer(gameId);
                    if (updatedGame) {
                        const aliveBots = updatedGame.bots.filter(bot => bot.isAlive).map(bot => bot.name);
                        console.log('✅ GAME STATE REFRESHED - Alive bots:', aliveBots);
                        onGameStateChange({ game: updatedGame, messages: [] });
                    }
                } catch (error) {
                    console.error('Error refreshing game state:', error);
                }
            }
        } catch (error) {
            console.error('Error deleting messages:', error);
            alert('Failed to delete messages. Please try again.');
        } finally {
            setIsDeleting(false);
        }
    };

    const handleVote = async (targetPlayer: string, reason: string) => {
        console.log('🗳️ HUMAN VOTE SUBMISSION:', {
            targetPlayer,
            reason,
            gameId,
            currentState: game.gameState,
            queue: game.gameStateProcessQueue,
            timestamp: new Date().toISOString()
        });

        setIsVoting(true);
        setVoteNotice(null);
        voteSubmittedRef.current = true;
        let keepModalOpen = false;
        try {
            const result = await runAction(() => humanPlayerVote(gameId, targetPlayer, reason));
            if (!result) {
                // Another action holds the lock: undo the submitted flag so the
                // modal can reopen while the human is still at the queue head.
                voteSubmittedRef.current = false;
                return;
            }
            if (result.rejected) {
                // The content screen refused the reason before anything was written: the human
                // is still at the queue head, so keep the modal and the draft and say why.
                voteSubmittedRef.current = false;
                keepModalOpen = true;
                setVoteNotice(result.rejected.message);
                return;
            }
            const { game: updatedGame, messages: newMessages } = result;
            console.log('✅ Human vote API completed, closing modal and updating state');
            addMessages(newMessages);

            // Update game state if callback is provided
            if (onGameStateChange) {
                console.log('📊 Updating parent game state after vote');
                onGameStateChange({ game: updatedGame, messages: [] });
            }
        } catch (error) {
            console.error('❌ Human vote failed:', error);
        } finally {
            if (!keepModalOpen) {
                closeModal('voting');
            }
            setIsVoting(false);
        }
    };

    const handleCloseVotingModal = () => {
        if (!isVoting) {
            setVoteNotice(null);
            closeModal('voting');
        }
    };

    const handleNightAction = async (targetPlayer: string, message: string, actionType?: 'protect' | 'kill') => {
        console.log('HUMAN NIGHT ACTION SUBMISSION:', {
            targetPlayer,
            message,
            actionType,
            gameId,
            currentState: game.gameState,
            role: game.humanPlayerRole,
            timestamp: new Date().toISOString()
        });

        setIsPerformingNightAction(true);
        setNightNotice(null);
        let keepModalOpen = false;
        try {
            const { performHumanPlayerNightAction } = await import("@/app/api/bot-actions");
            const result = await runAction(() => performHumanPlayerNightAction(gameId, targetPlayer, message, actionType));
            if (!result) {
                // Another action holds the lock; the modal-open effect re-fires
                // once it completes if the night turn is still pending.
                return;
            }
            if (result.rejected) {
                // The content screen refused the hint before anything was written: the turn is
                // still the human's, so keep the modal and the draft and say why.
                keepModalOpen = true;
                setNightNotice(result.rejected.message);
                return;
            }
            const { game: updatedGame, messages: newMessages } = result;
            console.log('Human night action API completed, closing modal and updating state');
            addMessages(newMessages);

            // Update game state if callback is provided
            if (onGameStateChange) {
                onGameStateChange({ game: updatedGame, messages: [] });
            }
        } catch (error) {
            console.error('Night action failed:', error);
        } finally {
            if (!keepModalOpen) {
                closeModal('nightAction');
            }
            setIsPerformingNightAction(false);
        }
    };

    const handleCloseNightActionModal = () => {
        if (!isPerformingNightAction) {
            setNightNotice(null);
            closeModal('nightAction');
        }
    };

    // `silent`: the caller started this playback on its own (cinematic auto-voice),
    // so a failure must not raise an alert — a browser that blocks autoplay would
    // otherwise pop a dialog for something the player never asked for.
    // Silences the voice outright: playing, paused and still-loading lines alike.
    const stopSpeaking = () => {
        ttsService.stopSpeaking();
        setSpeakingMessageId(null);
        setPausedMessageId(null);
        setLoadingMessageId(null);
    };

    const handleSpeak = async (messageId: string, text: string, opts?: { silent?: boolean; source?: 'chat' | 'cinematic' }) => {
        const reportFailure = (message: string) => {
            if (opts?.silent) { console.warn('TTS playback failed:', message); return; }
            alert(message);
        };
        // Muted: no request, no spend. Checked before the pause/resume branches
        // too — muting already stopped playback, so there is nothing to resume.
        if (voiceMuted) return;
        // Refused by a spend limit earlier: auto-play asks for nothing more; a click tries again.
        if (voiceLimitRef.current) {
            if (opts?.silent) return;
            voiceLimitRef.current = false;
        }
        try {
            // If clicking on currently playing message, pause it
            if (speakingMessageId === messageId) {
                ttsService.pauseSpeaking();
                setSpeakingMessageId(null);
                setPausedMessageId(messageId);
                return;
            }

            // If clicking on paused message, resume it
            if (pausedMessageId === messageId) {
                ttsService.resumeSpeaking();
                setPausedMessageId(null);
                setSpeakingMessageId(messageId);
                return;
            }

            // Stop any currently playing or paused audio before starting new one
            if (speakingMessageId || pausedMessageId) {
                ttsService.stopSpeaking();
                setSpeakingMessageId(null);
                setPausedMessageId(null);
            }

            // Find the message to get the author name
            const message = messages.find(msg => msg.id === messageId);
            if (!message) console.error('Message not found for voice mapping:', messageId);
            // The same rule the server records the line by (app/utils/game-voice.ts).
            const { voiceProvider, voice, voiceStyle } = voiceForAuthor(game, message?.authorName);

            // Show loading state
            setLoadingMessageId(messageId);

            // A starter game's opening story and introductions were recorded with the
            // template: play the stored clip (no voice-model call) while the speaker still
            // has the voice it was read in.
            const prerecordedUrl = message
                ? starterClipUrl(game, starterClipKeyFor(message, GAME_MASTER), voice)
                : undefined;

            const started = await ttsService.speakText(text, {
                voice, voiceStyle, voiceProvider, gameId, prerecordedUrl,
                // A message of the game is recorded once on the server and shared.
                messageId: message ? messageId : undefined,
                // Auto-read lines are nobody's click; the metrics keep them apart.
                source: opts?.silent ? 'cinematic_auto' : (opts?.source ?? 'chat'),
                // Playback failures (autoplay policy, codec) fire after this await
                // resolves, so surface them through the same alert + reset path.
                onPlaybackError: (error) => {
                    reportFailure(`Failed to play audio: ${error.message}`);
                    setLoadingMessageId(null);
                    setSpeakingMessageId(null);
                    setPausedMessageId(null);
                },
            });

            // Superseded while loading (another line was picked, or a stop): the
            // newer request owns the loading/speaking state, so leave it alone.
            if (!started) {
                setLoadingMessageId(prev => prev === messageId ? null : prev);
                return;
            }

            // Audio started playing
            setLoadingMessageId(null);
            setSpeakingMessageId(messageId);

            // Listen for when audio ends
            const checkAudioEnd = setInterval(() => {
                if (!ttsService.hasActiveAudio()) {
                    clearInterval(checkAudioEnd);
                    setSpeakingMessageId(prev => prev === messageId ? null : prev);
                    setPausedMessageId(prev => prev === messageId ? null : prev);
                }
            }, 100);

        } catch (error) {
            const failure = error instanceof Error ? error.message : '';
            if (isFreeSpendLimitError(failure) || isInsufficientBalanceError(failure)) {
                announceSpendLimit(failure);
                setLoadingMessageId(null);
                setSpeakingMessageId(null);
                setPausedMessageId(null);
                return;
            }
            console.error('TTS Error:', error);
            reportFailure(`Failed to play audio: ${error instanceof Error ? error.message : 'Unknown error'}`);
            setLoadingMessageId(null);
            setSpeakingMessageId(null);
            setPausedMessageId(null);
        }
    };

    const handleGetSuggestion = async () => {
        if (game.gameState !== GAME_STATES.DAY_DISCUSSION) {
            return;
        }
        
        setIsGettingSuggestion(true);
        try {
            const suggestion = await getSuggestion(gameId);
            // Empty suggestion means the request went stale (game left
            // DAY_DISCUSSION) — don't wipe whatever the player has typed.
            if (suggestion) {
                setNewMessage(suggestion);
            }
        } catch (error) {
            console.error('Error getting suggestion:', error);
            const message = error instanceof Error ? error.message : '';
            // The free-tier cap refusal is already player-worded; don't bury it.
            alert(isFreeSpendLimitError(message) ? message : 'Failed to get suggestion. Please try again.');
        } finally {
            setIsGettingSuggestion(false);
        }
    };

    const handleStartRecording = async () => {
        if (isRecording) {
            return;
        }
        
        try {
            setIsRecording(true);
            isRecordingRef.current = true;
            setRecordingSecondsLeft(MAX_STT_RECORDING_MS / 1000);
            // The cap stops the recorder through the same path as a manual stop,
            // so whatever was said still gets transcribed and inserted.
            await sttService.startRecording(() => { void handleStopRecording(); });
        } catch (error) {
            console.error('Error starting recording:', error);
            alert('Failed to start recording. Please check microphone permissions.');
            setIsRecording(false);
            isRecordingRef.current = false;
        }
    };

    const handleStopRecording = async () => {
        if (!isRecordingRef.current) {
            return;
        }
        isRecordingRef.current = false;

        try {
            // Set transcribing first, but keep recording state until we actually stop
            setIsTranscribing(true);
            
            const audioBlob = await sttService.stopRecording();
            
            // Only now set recording to false after we've actually stopped
            setIsRecording(false);
            
            const transcription = await sttService.transcribeRecording(audioBlob, { gameId, voiceProvider: game.voiceProvider, language: game.language });
            
            if (!transcription.trim()) {
                // A silent clip transcribes to nothing; say so instead of leaving the
                // player staring at an unchanged box (seen 2026-09-16).
                alert('No speech was recognized in the recording. Please try again and speak a little closer to the microphone.');
                return;
            }
            // Add transcribed text to current message, within the same cap the
            // textarea enforces for typing — dictation is not a way around it.
            setNewMessage(prev => {
                const separator = prev.trim() ? ' ' : '';
                return clampUserText(prev + separator + transcription, INPUT_LIMITS.chatMessage);
            });
        } catch (error) {
            console.error('Error stopping recording:', error);
            alert(`Failed to transcribe audio: ${error instanceof Error ? error.message : 'Unknown error'}`);
            // Make sure to reset recording state on error
            setIsRecording(false);
        } finally {
            setIsTranscribing(false);
        }
    };

    const handleToggleRecording = async () => {
        // Don't allow new recording during transcription
        if (isTranscribing) {
            return;
        }
        
        if (isRecording) {
            await handleStopRecording();
        } else {
            await handleStartRecording();
        }
    };

    // Check if chat input should be enabled
    // In a game several people play, a dead player's game goes on without them: they
    // watch (the server refuses their messages too) until the after-game discussion.
    const watchingDead = !!game.table?.shared && game.humanPlayerIsAlive === false
        && game.gameState !== GAME_STATES.GAME_OVER && game.gameState !== GAME_STATES.AFTER_GAME_DISCUSSION;

    // The day's chat of a shared game is not locked while bots talk (see sendMessage).
    const openChat = !!game.table?.shared && game.gameState === GAME_STATES.DAY_DISCUSSION && !game.errorState;

    // The Send button's own wait: in the open chat a bot's turn in flight (isProcessing on
    // the host's screen) is not this message being sent.
    const sendBusy = openChat ? isSending : isProcessing;
    // The send cooldown of a shared game holds the Send button, never the input.
    const sendWaits = openChat && sendCooldownSeconds > 0;

    const isInputEnabled = () => {
        if (watchingDead) {
            return false;
        }
        // A shared game's day: the composer is never taken away (Alex, 2026-11-29), not while
        // the player's own message is on its way, not during the cooldown, not while bots
        // talk. Only the Send button waits; the rail sits above the composer.
        if (openChat) {
            return areControlsEnabled && isCurrentDaySelected && !isRecording && !isTranscribing && !isDeleting;
        }
        // Disable when any modal is open
        if (!areControlsEnabled) {
            return false;
        }
        if (!isCurrentDaySelected) {
            return false;
        }
        // Disable input during recording or transcription
        if (isRecording || isTranscribing) {
            return false;
        }
        // Disable when an external action (e.g. Keep Going) is loading
        if (isExternalLoading) {
            return false;
        }

        // After game discussion - allow chat at all times
        if (game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION &&
            !isProcessing &&
            !isDeleting) {
            return true;
        }

        // Day discussion - normal chat when no queue processing
        if (game.gameState === GAME_STATES.DAY_DISCUSSION &&
            game.gameStateProcessQueue.length === 0 &&
            !isProcessing &&
            !isDeleting) {
            return true;
        }

        // Night phase - enable chat for human werewolf coordination
        if (game.gameState === GAME_STATES.NIGHT &&
            game.gameStateProcessQueue.length > 0 &&
            game.gameStateParamQueue.length > 1 && // Multiple players in queue means coordination phase
            !isProcessing &&
            !isDeleting) {

            const currentRole = game.gameStateProcessQueue[0];
            const currentPlayer = game.gameStateParamQueue[0];

            // Enable if it's the human player's role and they're first in param queue
            return currentRole === game.humanPlayerRole && currentPlayer === game.humanPlayerName;
        }

        return false;
    };

    // Check if microphone should be enabled (separate from text input)
    const isMicrophoneEnabled = () => {
        // Disable when any modal is open
        if (!areControlsEnabled) {
            return false;
        }
        if (!isCurrentDaySelected) {
            return false;
        }
        // Disable during game over (but allow during after-game discussion)
        if (game.gameState === GAME_STATES.GAME_OVER) {
            return false;
        }

        // Disable during any active requests (voting, processing, deleting, etc.)
        if ((isProcessing && !openChat) || isSending || isDeleting || isVoting || isPerformingNightAction || isGettingSuggestion) {
            return false;
        }

        // Allow microphone during day discussion, after-game discussion, voting, night phases, etc.
        return true;
    };

    const getInputPlaceholder = () => {
        if (!isCurrentDaySelected) {
            return `Viewing Day ${selectedDay} history`;
        }
        // Voice recording states take priority
        if (isRecording) {
            return `🎤 Recording… ${recordingSecondsLeft}s left · click mic to stop`;
        }
        if (isTranscribing) {
            return "✨ Transcribing audio, please wait...";
        }

        // Stopped on an error: say so, not "waiting for <bot>" (a player who closed the
        // free-limit notice read that as a discussion that hangs, 2026-12-14).
        if (game.errorState && !isProcessing) {
            return isFreeSpendLimitError(game.errorState.error) || isFreeSpendLimitError(game.errorState.details)
                ? "Paused: the free AI limit is reached (see the note above)"
                : "Paused: see the note above";
        }
        if (game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION) {
            if (isProcessing || game.gameStateProcessQueue.length > 0) {
                const currentBot = game.gameStateProcessQueue[0];
                return `Waiting for ${currentBot || 'bots'} to respond...`;
            }
            return "Share your thoughts about the game...";
        }
        if (game.gameState === GAME_STATES.GAME_OVER) {
            return "Game has ended - chat disabled";
        }
        if (game.gameState === GAME_STATES.NIGHT) {
            if (game.gameStateProcessQueue.length > 0) {
                const currentRole = game.gameStateProcessQueue[0];
                const currentPlayer = game.gameStateParamQueue.length > 0 ? game.gameStateParamQueue[0] : null;

                // Check if it's werewolf coordination phase for human player
                if (currentRole === game.humanPlayerRole &&
                    currentPlayer === game.humanPlayerName &&
                    currentRole === GAME_ROLES.WEREWOLF &&
                    game.gameStateParamQueue.length > 1) {
                    return "Coordinate with other werewolves...";
                }

                // Another role's turn: the server does not say whose.
                if (!currentRole) return "Night phase in progress...";

                // Capitalize the role name for display
                const displayRole = currentRole.charAt(0).toUpperCase() + currentRole.slice(1);
                return `Night phase: ${displayRole} is taking action...`;
            }
            return "Night phase in progress...";
        }
        if (game.gameState === GAME_STATES.NIGHT_IMPRESSION) {
            return "Starting the day...";
        }
        if (game.gameState !== GAME_STATES.DAY_DISCUSSION) {
            return "Waiting for game to start...";
        }
        if (isSending) {
            return "Sending...";
        }
        if (!openChat && (isProcessing || game.gameStateProcessQueue.length > 0)) {
            const currentBot = game.gameStateProcessQueue[0];
            return `Waiting for ${currentBot || 'bots'} to respond...`;
        }
        return "Type a message...";
    };

    // ── Footer strip state ─────────────────────────────────────────────
    // The footer never jumps: when the composer is disabled its strip is
    // reused for the loading rail (someone is busy) or the phase bar (a flow
    // action is waiting). Queue lengths are known for votes, intros, night
    // roles and summaries, so those rails are determinate.
    const playerActor = (name: string): RailActor => ({
        kind: 'player',
        name,
        avatar: getAvatarView(game, name),
        isGM: name === GAME_MASTER,
    });
    const pronounsFor = (name: string) => {
        const gender = game.bots.find(b => b.name === name)?.gender;
        if (gender === 'female') return { reflexive: 'herself', possessive: 'her' };
        if (gender === 'male') return { reflexive: 'himself', possessive: 'his' };
        return { reflexive: 'themself', possessive: 'their' };
    };
    const aliveBotCount = game.bots.filter(b => b.isAlive).length;
    // How many roles act tonight is counted on the server (it needs every role).
    const nightRoleTotal = game.nightRoleTotal ?? 0;
    const nightVerb = (role: string, you: boolean) => {
        switch (role) {
            case GAME_ROLES.WEREWOLF: return you ? 'are choosing your prey' : 'are choosing their prey';
            case GAME_ROLES.DOCTOR: return you ? 'are choosing who to protect' : 'is choosing who to protect';
            case GAME_ROLES.DETECTIVE: return you ? 'are investigating someone' : 'is investigating someone';
            case GAME_ROLES.MANIAC: return you ? 'are choosing who to abduct' : 'is choosing who to abduct';
            default: return you ? 'are taking your night action' : 'is taking a night action';
        }
    };
    const nightSubject = (role: string) => role === GAME_ROLES.WEREWOLF ? 'The werewolves' : `The ${role}`;

    const baseRailState = ((): LoadingRailProps | null => {
        if (game.errorState || !isCurrentDaySelected) return null;
        const queue = game.gameStateProcessQueue;
        const params = game.gameStateParamQueue;
        switch (game.gameState) {
            case GAME_STATES.WELCOME:
                if (params.length > 0) {
                    const name = params[0];
                    const total = game.bots.length;
                    return {
                        actor: playerActor(name),
                        subject: name,
                        verb: `is introducing ${pronounsFor(name).reflexive}`,
                        progress: { done: Math.max(0, total - params.length), total },
                    };
                }
                break;
            case GAME_STATES.VOTE:
                if (queue.length > 0) {
                    const name = queue[0];
                    const you = name === game.humanPlayerName;
                    const total = aliveBotCount + 1; // the human always votes
                    return {
                        actor: playerActor(name),
                        subject: you ? 'You' : name,
                        verb: you ? 'are casting your vote' : 'is casting a vote',
                        trailing: skipVoteButton,
                        progress: { done: Math.max(0, total - queue.length), total },
                    };
                }
                break;
            case GAME_STATES.NIGHT:
                if (queue.length > 0) {
                    const role = queue[0];
                    const you = role === game.humanPlayerRole && params[0] === game.humanPlayerName;
                    const progress = { done: Math.max(0, nightRoleTotal - queue.length), total: nightRoleTotal, unit: 'roles' };
                    // Which role is acting is known only when it is the player's own.
                    if (!role) {
                        return { actor: { kind: 'moon' }, subject: 'Night in progress', dots: true, progress, trailing: skipVoteButton };
                    }
                    return {
                        actor: { kind: 'moon' },
                        subject: you ? 'You' : nightSubject(role),
                        verb: nightVerb(role, you),
                        dots: true,
                        progress,
                        trailing: you ? undefined : skipVoteButton,
                    };
                }
                return { actor: { kind: 'moon' }, subject: 'Night in progress' };
            case GAME_STATES.NIGHT_IMPRESSION:
                return { actor: { kind: 'dot' }, subject: 'Starting the day' };
            case GAME_STATES.NEW_DAY_BOT_SUMMARIES:
                if (queue.length > 0) {
                    const head = queue[0];
                    const total = aliveBotCount + 1; // GM's own recap comes first
                    const progress = { done: Math.max(0, total - queue.length), total };
                    if (head === '__GM_DAY_SUMMARY__') {
                        return { actor: playerActor(GAME_MASTER), subject: GAME_MASTER, verb: 'is recounting yesterday', dots: true, progress };
                    }
                    return { actor: playerActor(head), subject: head, verb: `is writing ${pronounsFor(head).possessive} summary`, dots: true, progress };
                }
                break;
            case GAME_STATES.DAY_DISCUSSION:
            case GAME_STATES.AFTER_GAME_DISCUSSION:
                if (queue.length > 0) {
                    const name = queue[0];
                    return { actor: playerActor(name), subject: name, verb: 'is thinking', dots: true, trailing: cancelButton };
                }
                break;
        }
        if (isExternalLoading) {
            return { actor: { kind: 'dot' }, subject: 'Choosing who speaks next', trailing: cancelButton };
        }
        if (isProcessing) {
            return { actor: { kind: 'dot' }, subject: 'Sending your message' };
        }
        return null;
    })();
    // A re-send in progress: say why the turn is taking longer. During NIGHT the actor stays
    // unnamed — the role is hidden, and the werewolves' chat is where most empty replies happen.
    const railState: LoadingRailProps | null = baseRailState && retryNotice
        ? { ...baseRailState, note: retryNoteFor(game.gameState, retryNotice) }
        : baseRailState;

    // Quiet status for the strip when nothing is busy and no flow action is
    // waiting (history view, a paused error, a phase the client kicks off).
    const idleStatus = ((): { tone: PhaseTone; label: string; note?: string } => {
        if (!isCurrentDaySelected) return { tone: 'neutral', label: `Day ${selectedDay} · history`, note: 'Read-only' };
        if (game.errorState) return { tone: 'danger', label: 'Paused', note: game.table?.shared && !game.table.host ? 'Waiting for the host to retry' : 'Resolve the error above to continue' };
        if (watchingDead) return { tone: 'neutral', label: 'You are out of the game', note: 'You can watch until it ends' };
        if (sendCooldownSeconds > 0) return { tone: 'neutral', label: 'Sent', note: `You can write again in ${sendCooldownSeconds}s` };
        if (game.gameState === GAME_STATES.GAME_OVER) return { tone: 'danger', label: 'Game over' };
        return { tone: 'neutral', label: getInputPlaceholder().replace(/\.{3}$/, '') };
    })();

    // What the game is waiting on the player for, if anything. The scene is a
    // portal over the whole page, so a modal that opens behind it is invisible:
    // without this the overlay just says "Waiting…" while the game sits blocked
    // on a vote that the player cannot see they were asked for.
    const pendingHumanAction: 'vote' | 'night' | null = (() => {
        const queue = game.gameStateProcessQueue;
        if (queue.length === 0) return null;
        if (game.gameState === GAME_STATES.VOTE && queue[0] === game.humanPlayerName) return 'vote';
        if (game.gameState === GAME_STATES.NIGHT &&
            queue[0] === game.humanPlayerRole &&
            game.gameStateParamQueue[0] === game.humanPlayerName) return 'night';
        return null;
    })();

    // A shared game waits for whoever's turn it is: say so beyond the page (sound, tab title).
    useTurnAlert(pendingHumanAction, !!game.table?.shared && isCurrentDaySelected, voiceMuted);

    const showComposer = isInputEnabled() || isRecording || isTranscribing;
    const artInProgress = game.avatarsStatus === 'pending' || game.avatarsStatus === 'generating';
    // Helper mode (helper-hints.ts): what the hint strip needs to know about this moment.
    const humanMessagesToday = messages.filter(m => m.messageType === MessageType.HUMAN_PLAYER_MESSAGE && m.day === game.currentDay);
    const helperHintState: HelperHintState = {
        gameState: game.gameState,
        currentDay: game.currentDay,
        humanAlive: game.humanPlayerIsAlive !== false,
        humanMessagesToday: humanMessagesToday.length,
        // The reply queue is filled once the speakers are chosen; it empties as they answer,
        // so a bot answer after the human's first message counts too.
        repliesStarted: humanMessagesToday.length > 0 && (game.gameStateProcessQueue.length > 0
            || messages.some(m => m.messageType === MessageType.BOT_ANSWER && m.day === game.currentDay
                && (m.timestamp ?? 0) > (humanMessagesToday[0].timestamp ?? 0))),
        busy: isProcessing || !!isExternalLoading || game.gameStateProcessQueue.length > 0,
        composerOpens,
        composerOpen: composerExpanded,
        voteOpen: discussionProgress(game).canVote,
    };

    // The same three states GamePage darkens the stage for.
    const stageNight = game.gameState === GAME_STATES.NIGHT
        || game.gameState === GAME_STATES.NIGHT_RESULTS
        || game.gameState === GAME_STATES.NIGHT_IMPRESSION;

    return (
        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
            <div className="flex items-center justify-between mb-3 pt-2 flex-shrink-0 px-1 lg:px-7 max-[720px]:gap-2 max-[720px]:px-3 max-[720px]:py-[10px]">
                <div className="flex items-center gap-2 max-[720px]:flex-1 max-[720px]:min-w-0">
                    <span className="phase-tag-day text-[10px] font-mono font-semibold uppercase tracking-[0.06em] px-2 py-1 rounded-[var(--radius-sm)] max-[720px]:text-[9px] max-[720px]:px-1.5 max-[720px]:py-0.5 max-[720px]:tracking-[0.05em] max-[720px]:whitespace-nowrap max-[720px]:flex-shrink-0">
                        Day {game.currentDay}
                    </span>
                    <span className="text-[16px] font-semibold text-[var(--fg-0)] max-[720px]:text-[14px] max-[720px]:flex-1 max-[720px]:min-w-0 max-[720px]:truncate">
                        {headerTitle}
                    </span>
                </div>
                <div className="flex items-center gap-3 max-[720px]:gap-2 max-[720px]:flex-shrink-0">
                    {/* One pill, two controls: press the label to play the last exchange now,
                        flick the switch for auto-play (new speech opens the scene and is read). */}
                    <div
                        className={`inline-flex items-center gap-2 rounded-full border pl-3 pr-2 py-1.5 transition-all duration-[120ms] max-[720px]:gap-1.5 max-[720px]:pl-2 max-[720px]:pr-1.5 max-[720px]:py-1 ${
                            autoPlay
                                ? 'border-[var(--accent-line)] bg-[var(--accent-soft)]'
                                : 'border-[var(--line-3)] bg-[var(--bg-3)]'
                        }`}
                    >
                        <button
                            type="button"
                            onClick={playCinematic}
                            disabled={messages.length === 0}
                            title="Play the last exchange as a scene"
                            className={`flex items-center gap-1.5 text-[13px] transition-colors duration-[120ms] disabled:opacity-40 disabled:cursor-not-allowed max-[720px]:text-[12px] ${
                                autoPlay
                                    ? 'text-[var(--fg-0)] hover:brightness-110'
                                    : 'text-[var(--fg-2)] hover:text-[var(--fg-0)]'
                            }`}
                        >
                            <svg width="10" height="10" viewBox="0 0 12 12" fill="currentColor"><path d="M2 1.5v9l8-4.5z"/></svg>
                            <span className="max-[720px]:hidden">Cinematic</span>
                        </button>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={autoPlay}
                            aria-label="Auto-play new speeches"
                            onClick={toggleAutoPlay}
                            title={autoPlay
                                ? 'Auto-play is on: new speeches open the scene and are read aloud. Click to turn off.'
                                : 'Auto-play is off: new speeches stay in the chat and nothing is read aloud. Click to turn on.'}
                            className={`relative h-[15px] w-[27px] rounded-full border transition-colors duration-[160ms] flex-shrink-0 ${
                                autoPlay
                                    ? 'bg-[var(--accent)] border-[var(--accent-line)]'
                                    : 'bg-[var(--bg-4)] border-[var(--line-3)]'
                            }`}
                        >
                            <span
                                className={`absolute top-[2px] h-[9px] w-[9px] rounded-full transition-all duration-[160ms] ${
                                    autoPlay
                                        ? 'left-[15px] bg-[var(--accent-fg)]'
                                        : 'left-[2px] bg-[var(--fg-2)]'
                                }`}
                            />
                        </button>
                    </div>
                    {/* Mute — reaches audio that outlived the overlay it started in,
                        and keeps a muted session from generating any speech at all. */}
                    <button
                        type="button"
                        data-hint="mute"
                        onClick={toggleVoiceMuted}
                        aria-pressed={voiceMuted}
                        aria-label={voiceMuted ? 'Unmute voices' : 'Mute voices'}
                        title={voiceMuted
                            ? 'Voices are muted — nothing plays and no audio is generated. Click to unmute.'
                            : 'Mute voices: stops what is playing and blocks new audio.'}
                        className={`w-[32px] h-[32px] flex items-center justify-center rounded-full border transition-colors duration-[120ms] max-[720px]:w-[28px] max-[720px]:h-[28px] ${
                            voiceMuted
                                ? 'border-[var(--line-3)] bg-[var(--bg-3)] text-[var(--fg-3)] hover:text-[var(--fg-1)]'
                                : 'border-[var(--line-3)] bg-[var(--bg-3)] text-[var(--fg-1)] hover:text-[var(--fg-0)]'
                        }`}
                    >
                        {voiceMuted ? (
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5,6 9,2 9,2 15,6 15,11 19"/><path d="M22 9l-6 6M16 9l6 6"/></svg>
                        ) : (
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5,6 9,2 9,2 15,6 15,11 19"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                        )}
                    </button>
                    {/* The hints' switch in a game with hints as you play, the tour anywhere else (helper-hints.ts). */}
                    <button
                        type="button"
                        data-hint="help"
                        onClick={pressHintButton}
                        aria-pressed={hintButtonOn}
                        aria-label={hintButtonTitle}
                        title={hintButtonTitle}
                        className={`w-[32px] h-[32px] flex items-center justify-center rounded-full border transition-colors duration-[120ms] max-[720px]:w-[28px] max-[720px]:h-[28px] border-[var(--line-3)] ${
                            hintButtonOn ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-[var(--bg-3)] text-[var(--fg-1)] hover:text-[var(--fg-0)]'
                        }`}
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 2.5-3 4.5" /><path d="M12 18h.01" /></svg>
                    </button>
                    {shouldShowMessageCount && (
                        <span className="msg-count text-[12px] font-mono text-[var(--fg-2)] max-[720px]:hidden">
                            {messageCountLabel}
                        </span>
                    )}
                    {availableDays.length > 1 && (
                        <div className="flex items-center gap-2" ref={daySelectorRef}>
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setShowDaySelector(prev => !prev)}
                                    className={`flex items-center gap-1.5 text-[13px] px-3 py-1.5 rounded-[var(--radius-md)] border transition-all duration-[120ms] max-[720px]:text-[12px] max-[720px]:px-2 max-[720px]:py-1 max-[720px]:whitespace-nowrap ${showDaySelector ? 'border-[var(--accent-line)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--line-2)] bg-[var(--bg-2)] text-[var(--fg-1)] hover:border-[var(--line-3)]'}`}
                                >
                                    Day {selectedDay}
                                    <svg className={`w-3 h-3 transition-transform duration-[160ms] ${showDaySelector ? 'rotate-180' : ''}`} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M3.5 5.25L7 8.75L10.5 5.25" /></svg>
                                </button>
                                {showDaySelector && (
                                    <div className="absolute right-0 top-full mt-1.5 w-40 bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-lg)] shadow-pop z-20 max-h-60 overflow-y-auto">
                                        {availableDays.map(day => (
                                            <button
                                                key={day}
                                                type="button"
                                                onClick={() => handleDaySelect(day)}
                                                className={`block w-full px-3 py-2 text-left text-[13px] transition-colors duration-[120ms] ${day === selectedDay ? 'bg-[var(--accent-soft)] text-[var(--fg-0)]' : 'text-[var(--fg-1)] hover:bg-[var(--bg-3)]'}`}
                                            >
                                                Day {day}{day === game.currentDay ? ' (current)' : ''}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
            {/* Room for the scene's sharp strip at the top of the stage (GamePage draws it
                behind the chat; `.stage-banner` in globals.css): the messages start under it. */}
            {getSceneUrl(game, 'welcome') && (
                <div aria-hidden className="relative flex-shrink-0 h-[48px] lg:h-[96px]">
                    {/* At night the Host sits in at the end of the strip, his moon behind him
                        (the same figure as the lobby's; the strip's bottom edge hides his foot). */}
                    {stageNight && <HostFigure className="stage-night-host absolute hidden lg:block w-[112px] right-16 bottom-0 translate-y-[14%]" />}
                </div>
            )}
            {!isCurrentDaySelected && (
                <div className="mb-3 text-xs text-[var(--fg-2)] italic lg:px-7">
                    Viewing Day {selectedDay} history (read-only)
                </div>
            )}
            {/* Error is shown inline at the bottom of the chat messages */}
            {/* Messages area - grows to fill space, scrolls internally */}
            <div ref={messagesContainerRef} className="flex-1 mb-3 px-3 lg:px-7 py-2 overflow-y-auto">
                {isLoadingMessages ? (
                    <StreamPill>Loading Day {selectedDay}</StreamPill>
                ) : messages.length === 0 ? (
                    <div className="text-center text-[var(--fg-2)] text-[13px] py-4">
                        No messages for Day {selectedDay} yet.
                    </div>
                ) : (
                    (() => {
                        // A day always OPENS with the GM's intro story. The night
                        // illustration generates asynchronously, so by timestamp it
                        // can land before or after that intro — normalize here:
                        // any illustration sitting above the day's first GM text
                        // message is moved to directly below it. Illustrations
                        // already deeper in the day (e.g. under a game-ending
                        // night summary) stay where they are.
                        const firstGmTextIndex = messages.findIndex(m => m.authorName === GAME_MASTER && m.messageType !== MessageType.GM_ILLUSTRATION);
                        let ordered = messages;
                        if (firstGmTextIndex > 0) {
                            const early = messages.slice(0, firstGmTextIndex).filter(m => m.messageType === MessageType.GM_ILLUSTRATION);
                            if (early.length > 0) {
                                const rest = messages.filter(m => !early.includes(m));
                                const anchor = rest.indexOf(messages[firstGmTextIndex]);
                                ordered = [...rest.slice(0, anchor + 1), ...early, ...rest.slice(anchor + 1)];
                            }
                        }
                        // The day scene rides on the GM's day-opening story even
                        // when a night illustration follows it — the intro keeps
                        // its establishing shot, the illustration is its own beat.
                        // (Recomputed on `ordered`: the reorder above shifts indices.)
                        const firstGmIndex = ordered.findIndex(m => m.authorName === GAME_MASTER && m.messageType !== MessageType.GM_ILLUSTRATION);
                        return ordered.map((message, index) => {
                        const fallbackKey = message.timestamp ? `ts-${message.timestamp}-${index}` : `idx-${index}`;
                        const key = message.id ?? fallbackKey;
                        return (
                            <GameMessageItem
                                key={key}
                                message={message}
                                gameId={gameId}
                                onDeleteAfter={handleDeleteAfter}
                                onDeleteAfterExcluding={handleDeleteAfterExcluding}
                                game={game}
                                onSpeak={handleSpeak}
                                speakingMessageId={speakingMessageId}
                                loadingMessageId={loadingMessageId}
                                pausedMessageId={pausedMessageId}
                                onAvatarClick={onAvatarClick}
                                showDayScene={index === firstGmIndex}
                                onHide={!isHiding && canHideMessage(message) ? (id => handleHide([id])) : undefined}
                                suspect={!!refusalHelp && !!message.id && !message.hidden && refusalHelp.suspects.includes(message.id)}
                            />
                        );
                        });
                    })()
                )}
                {isDeleting && !isLoadingMessages && (
                    <StreamPill tone="danger">Deleting messages</StreamPill>
                )}
                {/* No in-stream activity indicator: the footer's loading rail is
                    the single "someone is busy" signal. */}
                {!isProcessing && game.errorState && !isLoadingMessages && (() => {
                    // A joined player cannot retry or change a model, and their view carries
                    // no detail of the error: one line saying whose move it is.
                    if (game.table?.shared && !game.table.host && refusalHelp) {
                        // A refusal is the one error a joined player can do something about:
                        // take their own message back.
                        return (
                            <div role="status" className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[var(--warn-soft)] border-[var(--warn-line)]">
                                <div className="flex items-start gap-2">
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[13px] font-medium text-[var(--fg-0)]">An AI model refused to answer</div>
                                        <div className="text-[12px] mt-1 text-[var(--fg-1)]">
                                            Its content filter rejected something said today. {hideTargets.marked
                                                ? 'Your highlighted message may be the cause. '
                                                : ''}You can hide your own messages (the Hide button next to your name){refusalHelp.retryOnHide ? ', and the game then asks the model again' : ''}. The host can hide any message or change the model.
                                        </div>
                                        {hideNotice && <div className="text-[12px] mt-1 text-[var(--danger)]">{hideNotice}</div>}
                                    </div>
                                    {hideTargets.ids.length > 0 && (
                                        <button
                                            onClick={() => handleHide(hideTargets.ids)}
                                            disabled={isHiding}
                                            className="flex-shrink-0 px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] disabled:opacity-60"
                                        >
                                            {isHiding ? 'Hiding...' : hideTargets.marked ? 'Hide my marked message' : 'Hide my last message'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        );
                    }
                    if (game.table?.shared && !game.table.host) {
                        return (
                            <div role="status" className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[var(--warn-soft)] border-[var(--warn-line)]">
                                <div className="text-[13px] font-medium text-[var(--fg-0)]">{isBillBlockError(game.errorState.error) ? 'The game is paused' : 'The game has stopped on an error'}</div>
                                <div className="text-[12px] mt-1 text-[var(--fg-1)]">{isBillBlockError(game.errorState.error)
                                    ? game.errorState.error
                                    : 'Nothing is lost. The host can retry from their screen, and the game goes on here by itself.'}</div>
                            </div>
                        );
                    }
                    // The host's screen, a payer holds the game up: no model failed, so the
                    // way on is taking them off the bill, or Retry once they are back.
                    const waitingFor = billBlockCharacter(game.errorState.error);
                    if (waitingFor) {
                        const hostIsShort = waitingFor === game.table?.hostCharacter;
                        return (
                            <div role="status" className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[var(--warn-soft)] border-[var(--warn-line)]">
                                <div className="flex flex-wrap items-start gap-3">
                                    <div className="flex-1 min-w-[200px]">
                                        <div className="text-[13px] font-medium text-[var(--fg-0)]">The game is paused</div>
                                        <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                            {hostIsShort
                                                ? 'You have no free play or balance left. Add funds on your profile page, then press Retry.'
                                                : `${game.errorState.error} Taken off the bill, ${waitingFor} still plays, and the others cover their share.`}
                                        </div>
                                        {billError && <div role="alert" className="text-[12px] mt-1 text-[var(--danger)]">{billError}</div>}
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {!hostIsShort && (
                                            <button
                                                onClick={() => handleContinueWithout(waitingFor)}
                                                disabled={billBusy}
                                                className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] disabled:opacity-60"
                                            >
                                                {billBusy ? 'One moment...' : `Continue without ${waitingFor}`}
                                            </button>
                                        )}
                                        <button
                                            onClick={handleDismissError}
                                            disabled={billBusy}
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] text-[12px] font-medium transition-all duration-[120ms] disabled:opacity-60"
                                        >
                                            Retry
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    }
                    const failedBot = game.gameState === GAME_STATES.WELCOME
                        ? game.gameStateParamQueue[0]
                        : game.gameStateProcessQueue[0];
                    const who = failedBot || (game.errorState.context?.botName as string | undefined);
                    // During NIGHT `who` is a lowercase role name ("doctor") — capitalize for
                    // display only; callbacks get the raw value.
                    const displayWho = who ? who.charAt(0).toUpperCase() + who.slice(1) : who;
                    // "Retry with different model" switches the player's model for the rest of
                    // the game, except a hidden role's night action (one-shot, see retry-model.ts).
                    const retryModelTitle = isHiddenRoleRetry(game.gameState, who ?? '')
                        ? "Retry this action once with a different AI model (the player's model is not changed, so the role stays hidden)"
                        : "Retry this action with a different AI model — it becomes the player's model for the rest of the game";
                    // During NIGHT, `who` is a role name and showing the failing model could
                    // identify which bot holds that hidden role — keep the model hidden then.
                    const model = game.gameState === GAME_STATES.NIGHT
                        ? undefined
                        : game.errorState.context?.model as string | undefined;
                    // Provider throttling (429 "at capacity", rate limits, …) deserves its own
                    // wording: it's the AI provider's outage, not a game bug, and it clears on
                    // its own. Anthropic-shaped errors carry the status text only in `details`.
                    // An exhausted PLATFORM balance with the provider arrives as a 429 too,
                    // but it won't clear on its own — it wins over the "busy" reading.
                    const budgetDepleted = isProviderBudgetDepletedError(game.errorState.error)
                        || isProviderBudgetDepletedError(game.errorState.details);
                    const providerBusy = !budgetDepleted && (isProviderBusyError(game.errorState.error)
                        || isProviderBusyError(game.errorState.details));
                    // An empty prepaid balance is neither the model's nor the game's
                    // fault: the reply was generated and the charge was refused.
                    // Retry / model swap can't fix it — only adding funds can, so the
                    // banner says so and points at the profile page instead.
                    const insufficientBalance = isInsufficientBalanceError(game.errorState.error)
                        || isInsufficientBalanceError(game.errorState.details);
                    // A free-tier spend cap is a pause, not a failure: nothing was sent to a
                    // provider, and the same Retry resumes the game once the window resets
                    // (or right away after adding funds). Checked first — its message also
                    // arrives wrapped in other errors' prefixes.
                    const freeSpendText = isFreeSpendLimitError(game.errorState.error)
                        ? game.errorState.error
                        : isFreeSpendLimitError(game.errorState.details) ? game.errorState.details : undefined;
                    const freeSpendWindow = freeSpendLimitWindow(freeSpendText);
                    // Which ceiling refused. The global and shared-device cases must not
                    // render as "you used your allowance" - one is nothing to do with this
                    // player, the other was spent by a different account.
                    const freeSpendScope = freeSpendLimitScope(freeSpendText);
                    // Hidden during NIGHT for the same reason as the model name.
                    const provider = model ? getModelProviderName(model) : undefined;
                    // A content-filter refusal (Gemini PROHIBITED_CONTENT / SAFETY, Anthropic
                    // stop_reason refusal). The server types it as `code`; the text check covers
                    // an error state written before the code existed. Retrying the same model
                    // refuses again, so the primary action is the model swap.
                    const refusal = game.errorState.code === 'MODEL_REFUSAL'
                        || isModelRefusalError(game.errorState.error)
                        || isModelRefusalError(game.errorState.details);
                    // The call was stopped server-side because the provider was already blocked in
                    // this game — same banner, different first line.
                    const providerBlocked = !refusal && (game.errorState.code === 'PROVIDER_BLOCKED'
                        || isProviderBlockedError(game.errorState.error));
                    const refusalReason = (game.errorState.context?.refusalReason as string | undefined)
                        ?? modelRefusalReason(game.errorState.error)
                        ?? modelRefusalReason(game.errorState.details);
                    if (freeSpendWindow) {
                        // The cap amount comes from config and is only known through the message.
                        const capAmount = /free (\$[\d.]+) of AI/i.exec(freeSpendText ?? '')?.[1];
                        // The windows are UTC-aligned; show the rollover in the viewer's clock.
                        const now = new Date();
                        const resetsAt = freeSpendWindow === 'day'
                            ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
                            : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
                        const resetLabel = resetsAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
                        return (
                            <div className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[var(--warn-soft)] border-[var(--warn-line)]">
                                <div className="flex items-start gap-2">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 mt-0.5 text-[var(--warn-fg)]">
                                        <circle cx="12" cy="12" r="10"/>
                                        <polyline points="12 6 12 12 16 14"/>
                                    </svg>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[13px] font-medium text-[var(--fg-0)] break-words">
                                            {freeSpendScope === 'credits'
                                                ? 'Your free credits are used up'
                                                : freeSpendScope === 'global'
                                                ? 'Free play is paused for today'
                                                : freeSpendWindow === 'day' ? "Today's free AI allowance is used up" : "This month's free AI allowance is used up"}
                                        </div>
                                        <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                            {freeSpendScope === 'credits' ? (
                                                <>
                                                    The game is paused, not lost. Every account starts with a one-time amount of free AI, and yours is spent. Get more free on our <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Discord</a> (your code is on your profile page), or add funds there, then press Retry to pick up where the game left off.
                                                </>
                                            ) : freeSpendScope === 'global' ? (
                                                <>
                                                    The game is paused, not broken — everyone on the free tier shares a daily pool of AI on the platform&apos;s keys, and today&apos;s pool is spent. This is not about your account; you still have allowance left. Adding funds on your profile page lifts it immediately; otherwise come back after the reset and press Retry to pick up where the game left off.
                                                </>
                                            ) : (
                                                <>
                                                    The game is paused, not broken — the free tier includes a daily and a monthly amount of AI on the platform&apos;s keys, and {freeSpendWindow === 'day' ? "today's" : "this month's"}{capAmount ? ` ${capAmount}` : ''} is spent. Adding funds on your profile page lifts the cap immediately; otherwise come back after the reset and press Retry to pick up where the game left off.
                                                </>
                                            )}
                                        </div>
                                        {freeSpendScope !== 'credits' && (
                                        <div className="text-[12px] mt-1 text-[var(--fg-2)] break-words">
                                            Resets {resetLabel} (your local time){freeSpendWindow === 'day' ? ', midnight UTC' : ', the 1st at midnight UTC'}.
                                        </div>
                                        )}
                                    </div>
                                    <div className="flex-shrink-0 flex flex-col gap-1.5" data-hint="spend-limit">
                                        <Link
                                            href="/profile"
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                            title="See your allowance or add funds on your profile page"
                                        >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <line x1="12" y1="5" x2="12" y2="19"/>
                                                <line x1="5" y1="12" x2="19" y2="12"/>
                                            </svg>
                                            Add funds
                                        </Link>
                                        <button
                                            onClick={handleDismissError}
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                            title="Retry after the reset or after adding funds"
                                        >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <polyline points="23 4 23 10 17 10"/>
                                                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                                            </svg>
                                            Retry
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    }
                    if (refusal || providerBlocked) {
                        const blockedKey = providerKeyOf(model);
                        const blockedProvider = blockedKey ? providerDisplayName(blockedKey) : (provider ?? 'The AI provider');
                        const storedBlock = blockedKey ? game.providerBlocks?.[blockedKey] : undefined;
                        const reasonLabel = refusalReasonLabel(refusalReason ?? storedBlock?.reason);
                        // Hidden during NIGHT (no model, no key): naming the others would leak roles.
                        const others = blockedKey ? actorsOnProvider(game, blockedKey, who) : [];
                        const whoLine = displayWho ?? 'this player';
                        return (
                            <div className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[oklch(70%_0.13_25_/_0.08)] border-[oklch(70%_0.13_25_/_0.3)]">
                                <div className="flex items-start gap-2">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0 mt-0.5 text-[var(--danger)]">
                                        <circle cx="12" cy="12" r="10"/>
                                        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>
                                    </svg>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[13px] font-medium text-[var(--fg-0)] break-words">
                                            {providerBlocked
                                                ? `${blockedProvider} is blocked in this game`
                                                : `${blockedProvider} blocked ${whoLine}'s turn${reasonLabel ? `: ${reasonLabel}` : ''}`}
                                        </div>
                                        <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                            {providerBlocked ? (
                                                <>
                                                    {blockedProvider}&apos;s content filter refused this game&apos;s story earlier{storedBlock ? ` (day ${storedBlock.day}${refusalReasonLabel(storedBlock.reason) ? `, ${refusalReasonLabel(storedBlock.reason)}` : ''})` : ''}, so nothing is sent to it again in this game — {whoLine}{model ? ` (${getModelDisplayName(model)})` : ''} still runs on it. {refusalHelp?.retryOnHide ? 'Hide the message that caused the refusal and it is asked once more, or pick a model from another provider.' : 'Pick a model from another provider.'}
                                                </>
                                            ) : (
                                                <>
                                                    {blockedProvider}&apos;s content filter{model ? ` (${getModelDisplayName(model)})` : ''} rejected the request and returned nothing. This is the provider&apos;s policy on what was said in the game, not a glitch: the same text would be refused again. {refusalHelp?.retryOnHide
                                                        ? `Hide the message that caused it and the same model is asked again, once. Or give the turn to a model from another provider, which then reads the same text.`
                                                        : `${blockedProvider} refused again after a message was hidden, so it is blocked for the rest of this game and the turn has to go to another provider.`}
                                                </>
                                            )}
                                        </div>
                                        {refusalHelp && (
                                            <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                                {hideTargets.marked
                                                    ? `The highlighted ${hideTargets.ids.length === 1 ? 'message' : 'messages'} may be the cause. `
                                                    : ''}Any of today&apos;s messages can be hidden with the Hide button next to its author.
                                            </div>
                                        )}
                                        {hideNotice && <div className="text-[12px] mt-1 text-[var(--danger)]">{hideNotice}</div>}
                                        {others.length > 0 && (
                                            <div className="text-[12px] mt-1 text-[var(--fg-2)] break-words">
                                                Also on {blockedProvider}: {others.join(', ')} — they will hit the same wall on their next turn unless reassigned.
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex-shrink-0 flex flex-col gap-1.5">
                                        {refusalHelp && hideTargets.ids.length > 0 && (
                                            <button
                                                onClick={() => handleHide(hideTargets.ids)}
                                                disabled={isHiding}
                                                className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5 disabled:opacity-60"
                                                title={refusalHelp.retryOnHide
                                                    ? 'Every AI model reads "[message removed]" in its place, and the same model is asked again'
                                                    : 'Every AI model reads "[message removed]" in its place; the turn still needs another model'}
                                            >
                                                <span className="text-left leading-tight">
                                                    {isHiding ? 'Hiding...' : <>
                                                        {hideTargets.marked
                                                            ? (hideTargets.ids.length === 1 ? 'Hide the marked message' : `Hide the ${hideTargets.ids.length} marked messages`)
                                                            : 'Hide my last message'}
                                                        {refusalHelp.retryOnHide && <><br/>and retry</>}
                                                    </>}
                                                </span>
                                            </button>
                                        )}
                                        {onRetryWithModel && (
                                            <button
                                                onClick={() => onRetryWithModel(who)}
                                                className={refusalHelp && hideTargets.ids.length > 0
                                                    ? "px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                                    : "px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"}
                                                title={retryModelTitle}
                                            >
                                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                                                    <path d="M12 20h9"/>
                                                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
                                                </svg>
                                                <span className="text-left leading-tight">Retry with<br/>different model</span>
                                            </button>
                                        )}
                                        {onReassignProvider && blockedKey && (
                                            <button
                                                onClick={() => onReassignProvider(blockedKey)}
                                                className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                                title={`Move every player still on ${blockedProvider} to one model of your choice, for the rest of the game`}
                                            >
                                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                                                    <path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>
                                                    <path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>
                                                </svg>
                                                <span className="text-left leading-tight">Reassign all<br/>{blockedProvider} players</span>
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>
                        );
                    }
                    if (insufficientBalance) {
                        return (
                            <div className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[oklch(70%_0.13_25_/_0.08)] border-[oklch(70%_0.13_25_/_0.3)]">
                                <div className="flex items-start gap-2">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0 mt-0.5 text-[var(--danger)]">
                                        <circle cx="12" cy="12" r="10"/>
                                        <line x1="15" y1="9" x2="9" y2="15"/>
                                        <line x1="9" y1="9" x2="15" y2="15"/>
                                    </svg>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[13px] font-medium text-[var(--fg-0)] break-words">
                                            Your balance is too low to continue
                                        </div>
                                        <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                            Every AI turn is paid from your prepaid balance, and it can&apos;t cover
                                            {displayWho ? ` ${displayWho}'s next reply` : ' the next reply'}. Retrying or switching the model won&apos;t help. On your profile page you can add funds, or switch to the Free tier and keep playing on your free allowance; then come back and press Retry to pick up where the game left off.
                                        </div>
                                    </div>
                                    <div className="flex-shrink-0 flex flex-col gap-1.5">
                                        <Link
                                            href="/profile"
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                            title="Add funds on your profile page"
                                        >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <line x1="12" y1="5" x2="12" y2="19"/>
                                                <line x1="5" y1="12" x2="19" y2="12"/>
                                            </svg>
                                            Add funds
                                        </Link>
                                        <button
                                            onClick={handleDismissError}
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                            title="Retry after adding funds"
                                        >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <polyline points="23 4 23 10 17 10"/>
                                                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                                            </svg>
                                            Retry
                                        </button>
                                    </div>
                                </div>
                            </div>
                        );
                    }
                    return (
                        <div className="mx-2 my-2 p-3 rounded-[var(--radius-lg)] border bg-[oklch(70%_0.13_25_/_0.08)] border-[oklch(70%_0.13_25_/_0.3)]">
                            <div className="flex items-start gap-2">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="flex-shrink-0 mt-0.5 text-[var(--danger)]">
                                    <circle cx="12" cy="12" r="10"/>
                                    <line x1="15" y1="9" x2="9" y2="15"/>
                                    <line x1="9" y1="9" x2="15" y2="15"/>
                                </svg>
                                <div className="flex-1 min-w-0">
                                    <div className="text-[13px] font-medium text-[var(--fg-0)] break-words">
                                        {budgetDepleted
                                            ? (displayWho ? `${displayWho}'s AI provider budget is depleted` : 'The AI provider budget is depleted')
                                            : providerBusy
                                                ? (displayWho ? `${displayWho}'s AI provider is overloaded` : 'The AI provider is overloaded')
                                                : (displayWho ? `${displayWho}'s AI model call failed` : 'An AI model call failed')}
                                    </div>
                                    <div className="text-[12px] mt-1 text-[var(--fg-1)] break-words">
                                        {budgetDepleted ? (
                                            <>
                                                The platform&apos;s account with {provider ?? 'this AI provider'} has run out of credits
                                                {model ? ` (${getModelDisplayName(model)})` : ''} — this is on our side, not yours, and retrying the same model won&apos;t help until the budget is topped up. Retry this one action with a model from a different provider, or come back later — that won&apos;t change anyone&apos;s model permanently.
                                            </>
                                        ) : providerBusy ? (
                                            <>
                                                {provider ?? 'The provider'} is temporarily rate-limited or at capacity
                                                {model ? ` (${getModelDisplayName(model)})` : ''} — this is an issue on the AI provider&apos;s side, not with the game, and it usually clears within a minute or two. You can wait and retry the same model, or retry this one action with a different model — that won&apos;t change anyone&apos;s model permanently.
                                            </>
                                        ) : (
                                            <>
                                                {displayWho ? `${displayWho} couldn't generate a response` : 'The AI model couldn\'t generate a response'}
                                                {model ? ` (${getModelDisplayName(model)})` : ''}. You can retry the same model, or retry this one action with a different model — that won&apos;t change anyone&apos;s model permanently.
                                            </>
                                        )}
                                    </div>
                                    <div className="text-[12px] mt-1 text-[var(--fg-2)] break-words">
                                        Keeps happening? Let us know on{' '}
                                        <a
                                            href={DISCORD_URL}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-[var(--accent)] hover:underline"
                                        >
                                            Discord
                                        </a>
                                        {' '}and we&apos;ll take a look.
                                    </div>
                                </div>
                                <div className="flex-shrink-0 flex flex-col gap-1.5">
                                    <button
                                        onClick={handleDismissError}
                                        className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                        title="Retry the same model"
                                    >
                                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <polyline points="23 4 23 10 17 10"/>
                                            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                                        </svg>
                                        Retry
                                    </button>
                                    {onRetryWithModel && (
                                        <button
                                            onClick={() => onRetryWithModel(who)}
                                            className="px-3 py-1.5 rounded-[var(--radius-md)] bg-[var(--bg-2)] border border-[var(--line-2)] text-[var(--fg-1)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-all duration-[120ms] flex items-center justify-center gap-1.5"
                                            title={retryModelTitle}
                                        >
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                                                <path d="M12 20h9"/>
                                                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>
                                            </svg>
                                            <span className="text-left leading-tight">Retry with<br/>different model</span>
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })()}
                <div ref={messagesEndRef} />
            </div>
            {showScrollToTop && (
                <button
                    type="button"
                    onClick={() => messagesContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
                    className="stage-outside fixed bottom-20 right-6 w-7 h-7 flex items-center justify-center rounded-full bg-[var(--bg-1)] border border-[var(--line-2)] text-[var(--fg-2)] hover:text-[var(--fg-0)] hover:border-[var(--line-3)] shadow-subtle transition-all duration-[120ms] z-20"
                    title="Scroll to top"
                >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="18 15 12 9 6 15"/>
                    </svg>
                </button>
            )}

            {/* Footer strip — one translucent strip over the ambient backdrop
                (design .composer-wrap: border-top, blur, bg-0 at 78%). It holds
                the composer when the player can type; otherwise the same chrome
                carries the loading rail or the phase bar, so nothing jumps. */}
            <div className={stripChromeClass} style={stripChromeStyle}>
            {/* Themed art generates in the background for ~30s after game
                creation; without this rail players think images are missing.
                The one accent-tinted rail. */}
            {artInProgress && (
                <LoadingRail
                    actor={{ kind: 'art' }}
                    subject="Drawing portraits and the opening scene"
                    counter="~30s"
                    tone="accent"
                    className="border-b border-[var(--line-1)]"
                />
            )}
            {/* Renders into the body: callouts as the player plays (helper mode only, on the
                current day, outside the scene view) and the "?" button's tour (any game). */}
            <HelperHints
                gameId={gameId}
                state={helperHintState}
                auto={!!game.helperMode && isCurrentDaySelected && !cinematicOpen && !spendLimitNotice && !spendWarning}
                off={hintsOff}
                onHide={hideHints}
                tourOpen={hintTourOpen && !cinematicOpen}
                tourReplay={!!game.helperMode}
                onTourClose={closeHintTour}
                voiceMuted={voiceMuted}
                voiceBusy={!!speakingMessageId || !!loadingMessageId}
                onTourTarget={onHintTourTarget}
                language={game.language}
            />
            {/* A waiting flow action while the composer is still open (after-game
                discussion's Exit Game) sits above the composer. */}
            {showComposer && phaseControls && (
                <PhaseBar tone={phaseControls.tone} label={phaseControls.label} note={phaseControls.note} className="border-b border-[var(--line-1)]">
                    {phaseControls.actions}
                </PhaseBar>
            )}
            {/* Open chat: who is talking stays in sight above the composer. */}
            {showComposer && openChat && railState && (
                <LoadingRail {...railState} className="border-b border-[var(--line-1)]" />
            )}
            {!showComposer && railState ? (
                <LoadingRail {...railState} />
            ) : !showComposer && phaseControls ? (
                <PhaseBar tone={phaseControls.tone} label={phaseControls.label} note={phaseControls.note}>
                    {phaseControls.actions}
                </PhaseBar>
            ) : !showComposer ? (
                <PhaseBar tone={idleStatus.tone} label={idleStatus.label} note={idleStatus.note} />
            ) : (
            <form
                ref={composerRef}
                data-hint="composer"
                onSubmit={sendMessage}
                className="lg:px-7 pt-3 pb-2"
            >
                {composerNotice && (
                    <div role="alert" className="mb-2 px-3 py-2 rounded-[var(--radius-md)] border bg-[var(--warn-soft)] border-[var(--warn-line)] text-[13px] text-[var(--warn-fg)]">
                        {composerNotice}
                    </div>
                )}
                <div
                    // Dictation disables the text input on purpose, but the composer must
                    // stay clickable then: with pointer-events-none on this wrapper the mic
                    // button inside it could not be clicked to stop, and the recording ran
                    // until the cap with the microphone held open (2026-09-16).
                    className={`stage-paper relative rounded-[var(--radius-lg)] bg-[var(--bg-1)] border transition-[border-color,box-shadow,opacity] duration-200 ${isRecording || isTranscribing ? 'border-[var(--line-2)]' : !isInputEnabled() ? 'opacity-50 border-[var(--line-2)] pointer-events-none' : composerExpanded ? 'border-[var(--accent-line)] shadow-[0_0_0_3px_var(--accent-soft)]' : 'border-[var(--line-2)] cursor-text'}`}
                    onClick={() => { if (isInputEnabled() && !composerExpanded) { setComposerExpanded(true); textareaRef.current?.focus(); } }}
                >
                    {isInputEnabled() && (
                        <MentionDropdown
                            candidates={mentionCandidates}
                            selectedIndex={mentionState.selectedIndex}
                            onSelect={handleMentionSelect}
                            onClose={() => setMentionState(prev => ({ ...prev, isOpen: false }))}
                        />
                    )}
                    <textarea
                        ref={textareaRef}
                        value={newMessage}
                        onChange={handleTextareaChange}
                        onKeyDown={handleTextareaKeyDown}
                        onFocus={() => setComposerExpanded(true)}
                        disabled={!isInputEnabled()}
                        maxLength={INPUT_LIMITS.chatMessage}
                        rows={composerExpanded ? 5 : 1}
                        style={{outline: 'none'}}
                        className={`w-full px-4 bg-transparent text-[14px] leading-[1.5] text-[var(--fg-0)] placeholder:text-[var(--fg-3)] outline-none focus:outline-none resize-none transition-[min-height,padding] duration-200 ${
                            composerExpanded ? 'pt-3.5 pb-1.5 min-h-[140px] max-h-[280px]' : 'py-2.5 min-h-[40px] max-h-[56px]'
                        } ${!isInputEnabled() ? 'cursor-not-allowed' : ''}`}
                        placeholder={getInputPlaceholder()}
                    />
                {/* Toolbar row inside composer — hidden when collapsed */}
                <div className={`flex items-center justify-between px-3 overflow-hidden transition-all duration-200 ${composerExpanded ? 'max-h-[60px] opacity-100 pb-2' : 'max-h-0 opacity-0 pb-0'}`}>
                    {/* Left group: text buttons (Send + game controls) */}
                    <div className="flex items-center gap-1">
                        {/* Send button - only when input is enabled */}
                        {isInputEnabled() && (
                            <button
                                type="submit"
                                disabled={sendBusy || sendWaits || !newMessage.trim()}
                                className={`h-[34px] px-3.5 rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--on-accent)] text-[13px] font-medium flex items-center gap-2 transition-all duration-[120ms] hover:bg-[var(--accent-strong)] ${sendBusy || sendWaits || (!openChat && !newMessage.trim()) ? 'opacity-50 cursor-not-allowed' : ''}`}
                                title={sendBusy ? "Waiting for response..." : sendWaits ? `You can send again in ${sendCooldownSeconds}s` : "Send your message to all players"}
                            >
                                {sendBusy ? (
                                    <>
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin">
                                            <path d="M21 12a9 9 0 11-6.219-8.56"/>
                                        </svg>
                                        <span>Sending...</span>
                                    </>
                                ) : (
                                    <>
                                        <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M1.5 1.5L12.5 7L1.5 12.5V8L8.5 7L1.5 6V1.5Z"/></svg>
                                        <span>{sendWaits ? `Send · ${sendCooldownSeconds}s` : 'Send'}</span>
                                    </>
                                )}
                            </button>
                        )}

                        {/* Chat controls (Vote, Go on) — inside composer alongside Send */}
                        {chatControls}
                    </div>

                    {/* Right group: icon buttons (Mic, Suggestion) - visible when input is enabled OR during recording/transcribing */}
                    {(isInputEnabled() || isRecording || isTranscribing) && (
                        <div data-hint="compose-tools" className="flex items-center gap-1">
                            {/* Microphone button */}
                            <button
                                type="button"
                                onClick={handleToggleRecording}
                                // Stopping must always be possible: a live recording keeps the
                                // microphone open, so the button stays clickable even when the
                                // chat is otherwise locked (bots responding, a vote in flight).
                                disabled={(!isMicrophoneEnabled() && !isRecording) || isTranscribing}
                                className={`w-8 h-8 rounded-[var(--radius-md)] flex items-center justify-center transition-all duration-[120ms] ${
                                    isRecording
                                        ? 'bg-[oklch(70%_0.13_25_/_0.12)] border border-[oklch(70%_0.13_25_/_0.4)] text-[var(--danger)]'
                                        : 'hover:bg-[var(--bg-3)] text-[var(--fg-2)] hover:text-[var(--fg-0)]'
                                } ${(!isMicrophoneEnabled() && !isRecording) || isTranscribing ? 'opacity-50 cursor-not-allowed' : ''}`}
                                title={
                                    isTranscribing
                                        ? "Transcribing audio..."
                                        : isRecording
                                            ? "Stop recording"
                                            : "Start voice recording"
                                }
                            >
                                {isTranscribing ? (
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin">
                                        <path d="M21 12a9 9 0 11-6.219-8.56"/>
                                    </svg>
                                ) : isRecording ? (
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" className="animate-pulse">
                                        <rect x="4" y="4" width="16" height="16" rx="2"/>
                                    </svg>
                                ) : (
                                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                                        <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
                                        <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                                        <line x1="12" y1="19" x2="12" y2="23"/>
                                        <line x1="8" y1="23" x2="16" y2="23"/>
                                    </svg>
                                )}
                            </button>

                            {/* AI Suggestion button */}
                            {game.gameState === GAME_STATES.DAY_DISCUSSION && (
                                <button
                                    type="button"
                                    onClick={handleGetSuggestion}
                                    disabled={isGettingSuggestion}
                                    className={`w-8 h-8 rounded-[var(--radius-md)] flex items-center justify-center hover:bg-[var(--bg-3)] text-[var(--fg-2)] hover:text-[var(--fg-0)] transition-all duration-[120ms] ${isGettingSuggestion ? 'opacity-50 cursor-not-allowed' : ''}`}
                                    title={isGettingSuggestion ? "Getting suggestion..." : "Get AI suggestion for your response"}
                                >
                                    {isGettingSuggestion ? (
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin">
                                            <path d="M21 12a9 9 0 11-6.219-8.56"/>
                                        </svg>
                                    ) : (
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M9 18h6M10 22h4M12 2a7 7 0 0 1 4 12.7V17a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-2.3A7 7 0 0 1 12 2z"/>
                                        </svg>
                                    )}
                                </button>
                            )}
                        </div>
                    )}
                </div>
                </div>{/* end composer wrapper */}
            </form>
            )}
            </div>{/* end footer strip */}
            {/* The Host says a free-play limit (the banner's buttons lit); the credits and an
                empty balance keep the popup. Either way closing it leaves the banner. */}
            {billNoticeShown && !spendWarning && !spendLimitNotice && !cinematicOpen && (
                <HostBillNotice
                    notice={billNoticeShown}
                    muted={voiceMuted}
                    hold={!!speakingMessageId || !!loadingMessageId}
                    onClose={() => setBillNoticeShown(null)}
                />
            )}
            {spendWarning && !spendLimitNotice && (
                <HostSpendWarning
                    warning={spendWarning}
                    muted={voiceMuted}
                    hold={!!speakingMessageId || !!loadingMessageId}
                    overScene={cinematicOpen}
                    onClose={() => setSpendWarning(null)}
                />
            )}
            {spendLimitNotice && (hostSpendNotice(spendLimitNotice, 0) ? (
                <HostSpendNotice
                    message={spendLimitNotice}
                    muted={voiceMuted}
                    hold={!!speakingMessageId || !!loadingMessageId}
                    onClose={closeSpendLimitNotice}
                />
            ) : (
                <SpendLimitModal message={spendLimitNotice} onClose={closeSpendLimitNotice} />
            ))}
            <VotingModal
                game={game}
                onVote={handleVote}
                onClose={handleCloseVotingModal}
                isSubmitting={isVoting}
                notice={voteNotice}
            />
            <NightActionModal
                game={game}
                currentRole={game.humanPlayerRole}
                isLastInQueue={game.gameStateParamQueue.length === 1}
                onAction={handleNightAction}
                onClose={handleCloseNightActionModal}
                isSubmitting={isPerformingNightAction}
                notice={nightNotice}
            />
            <ConfirmModal
                isOpen={confirmModal.isOpen}
                title={confirmModal.title ?? "Confirm Deletion"}
                confirmLabel={confirmModal.confirmLabel}
                message={confirmModal.message}
                onConfirm={confirmModal.onConfirm}
                onCancel={() => setConfirmModal(prev => ({ ...prev, isOpen: false }))}
            />
            {cinematicOpen && (
                <CinematicMode
                    game={game}
                    messages={spokenMessages}
                    startMessageId={cinematicStartId}
                    onSpeak={handleSpeak}
                    voiceMuted={voiceMuted}
                    onToggleVoiceMuted={toggleVoiceMuted}
                    onStopSpeaking={stopSpeaking}
                    autoPlay={autoPlay}
                    onToggleAutoPlay={toggleAutoPlay}
                    pendingHumanAction={pendingHumanAction}
                    speakingMessageId={speakingMessageId}
                    loadingMessageId={loadingMessageId}
                    isOwner={isOwner}
                    onGameChange={onGameChange}
                    onUpdateVoice={onUpdateVoice}
                    onSpeakSample={async (text, sel) => { await ttsService.speakText(text, { voice: sel.voice, voiceStyle: sel.voiceStyle || undefined, voiceProvider: game.voiceProvider, gameId: game.id, source: 'audition' }); }}
                    onStopSample={() => ttsService.stopSpeaking()}
                    onClose={() => {
                        // Manual close mid-burst = "let me read the chat":
                        // suppress auto-reopen until this burst finishes.
                        if (game.gameStateProcessQueue.length > 0) cinematicDismissedRef.current = true;
                        setCinematicOpen(false);
                        setCinematicStartId(undefined);
                    }}
                />
            )}
        </div>
    );
}
