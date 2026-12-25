'use client';

import HostFigure, { pickStandingPose } from "@/app/components/HostFigure";
import { providerDisplayName } from "@/app/api/provider-blocks";
import { isGuestEmail } from "@/app/utils/guest";
import { useLoginDialog } from "@/app/providers/LoginDialogProvider";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getGameForPlayer, updateBotModel, updateGameMasterModel, updateCharacterVoice, clearGameErrorState, setGameErrorState, afterGameDiscussion, retryWithModelOverride, reassignProviderModels } from "@/app/api/game-actions";
import { isHiddenRoleRetry } from "@/app/api/retry-model";
import { ttsService } from "@/app/services/tts-service";
import { startNewDay, summarizePastDay, selectDayResponders } from "@/app/api/night-actions";
import GameChat, { type PhaseControls } from "@/app/games/[id]/components/GameChat";
import SeatPanel from "@/app/games/[id]/components/SeatPanel";
import BillDialog from "@/app/games/[id]/components/BillDialog";
import { btnFlowPrimary, btnFlowPrimaryStyle, btnFlowDanger, btnFlowSecondary, btnRailCancel, MoonIcon, SunriseIcon, ReplayIcon, MaskIcon, ExitIcon } from "@/app/games/[id]/components/PhaseStrip";
import ModelSelectionDialog from "@/app/games/[id]/components/ModelSelectionDialog";
const btnGhost = "px-3 py-1.5 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms]";
const btnDanger = "px-3 py-1.5 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--danger)] text-white hover:brightness-110 transition-all duration-[120ms]";
const btnAccent = "px-3 py-1.5 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--on-accent)] hover:brightness-110 transition-all duration-[120ms]";
const btnWarn = "px-3 py-1.5 text-[13px] font-medium rounded-[var(--radius-md)] bg-[oklch(75%_0.10_65)] text-[var(--bg-0)] hover:brightness-110 transition-all duration-[120ms]";
import { getModelDisplayName } from "@/app/ai/ai-models";
import { GAME_STATES, GAME_ROLES, MIN_VOTE_PROGRESS_PCT, BOT_SELECTION_CONFIG, FREE_TIER_AVATAR_REGENS, USER_TIERS } from "@/app/api/game-models";
import type { Game, GameActionResponse, GameMessage, LlmRetryNotice } from "@/app/api/game-models";
import { watchLlmRetryNotice } from './llm-retry-notice';
import type { Session } from "next-auth";
import { welcome, vote, keepBotsGoing, manualSelectBots, cancelBotResponses, skipAbsentVote } from '@/app/api/bot-actions';
import BotSelectionDialog from '@/app/games/[id]/components/BotSelectionDialog';
import ConfirmModal from '@/app/games/[id]/components/ConfirmModal';
import { replayNight, performNightAction, skipAbsentNight } from '@/app/api/night-actions';
import PlayerAvatar from "@/app/components/PlayerAvatar";
import CharacterCard from "@/app/games/[id]/components/CharacterCard";
import RoleCard from "@/app/games/[id]/components/RoleCard";
import { generateGameAvatars, reframeAvatar, regenerateGameAvatars, selectAvatarVariant } from "@/app/api/avatar-actions";
import { getAvatarView, getSceneUrl } from "@/app/utils/avatar-utils";
import { DiscordIcon } from "@/app/components/ui-icons";
import { DISCORD_URL } from "@/app/config/external-links";
import { isTierMismatchError } from '@/app/api/errors';
import { starterIntroKey } from '@/app/utils/starter-games';
import { HINT_TALK_WITHOUT_TYPING } from '@/app/games/[id]/helper-hints';
import { retireHelperHint } from '@/app/games/[id]/helper-hint-storage';
import { discussionProgress } from '@/app/utils/discussion-progress';
import Link from 'next/link';
import { UIControlsProvider, useUIControls } from './context/UIControlsContext';
import React from 'react';
import { usePresence } from './use-presence';
import { takeOverAsHost } from '@/app/api/seat-actions';
import { useGamePulse, type GamePulse } from './use-game-pulse';

// How long a screen that follows another one waits for the next change before it takes the
// game back. Longer than a model call may take (60 s), so a slow turn is not taken for silence.
const FOLLOW_TIMEOUT_MS = 90_000;
// How long another person may sit at the head of the vote before the host is offered "Skip".
const SKIP_VOTE_AFTER_MS = 30_000;
// At night a person may need longer, and the host cannot see who it is.
const SKIP_NIGHT_AFTER_MS = 60_000;

interface Participant {
    name: string;
    role: string;
    isHuman: boolean;
    isAlive: boolean;
    aiType?: string;
    enableThinking?: boolean;
    isGameMaster?: boolean;
    cost?: number;
}

export default function GamePage({
    initialGame,
    session
}: {
    initialGame: Game,
    session: Session | null
}) {
    return (
        <UIControlsProvider>
            <GamePageContent initialGame={initialGame} session={session} />
        </UIControlsProvider>
    );
}

function GamePageContent({
    initialGame,
    session
}: {
    initialGame: Game,
    session: Session | null
}) {
    const [game, setGame] = useState(initialGame);
    const [pendingMessages, setPendingMessages] = useState<GameMessage[]>([]);
    // A model being asked again inside the running action (see LlmRetryNotice); the rail shows it.
    const [retryNotice, setRetryNotice] = useState<LlmRetryNotice | null>(null);
    const [selectedBot, setSelectedBot] = useState<{ name: string; aiType: string; enableThinking?: boolean } | null>(null);
    // 'change' permanently updates the bot's model (players list); 'retry' applies the
    // chosen model to the failed request only (error banner), so hidden roles don't leak.
    const [modelDialogMode, setModelDialogMode] = useState<'change' | 'retry' | 'retry-once' | 'reassign'>('change');
    // Provider key (GOOGLE_API_KEY…) whose players the open 'reassign' dialog moves.
    const [reassignProviderKey, setReassignProviderKey] = useState<string | null>(null);
    const [clearNightMessages, setClearNightMessages] = useState(false);
    const [isKeepGoingLoading, setIsKeepGoingLoading] = useState(false);
    const [voteConfirmOpen, setVoteConfirmOpen] = useState(false);
    const [showCancel, setShowCancel] = useState(false);
    const [descExpanded, setDescExpanded] = useState(false);
    const [descClamps, setDescClamps] = useState(false);
    // Owner-only portrait redraw (participants header). One flag gates the
    // button and the banner; the server's claim transaction is the real guard
    // against a second tab starting another paid draw.
    const [redrawing, setRedrawing] = useState(false);
    const [redrawError, setRedrawError] = useState<string | null>(null);
    // Who may use the host's controls. In a shared game that is whoever runs the table now
    // (it can change hands: takeOverAsHost), in a solo game the owner.
    const isOwner = game.table?.shared
        ? !!game.table.host
        : !!session?.user?.email && session.user.email === initialGame.ownerEmail;
    // Character card modal: participant name, or null when closed.
    const [characterCardFor, setCharacterCardFor] = useState<string | null>(null);
    // Role explainer card: a GAME_ROLES value (own = the human player's role,
    // which titles the card "You are the …"), or null when closed. Opens
    // automatically on the first open of a fresh game (the player's own role)
    // and from clicking any visible role tag in the players panel.
    const [roleCardFor, setRoleCardFor] = useState<{ role: string; own: boolean } | null>(null);
    // The split bill of a shared game, opened from the host's tag in the players list.
    const [billOpen, setBillOpen] = useState(false);
    const descRef = useRef<HTMLParagraphElement>(null);
    const avatarGenerationRef = useRef(false);

    // Introduce the player to their secret role the first time a freshly
    // created game (still in WELCOME) is opened. Dismissal is remembered per
    // game in localStorage; storage failures (private mode) just skip the card.
    // A starter game is created past WELCOME (its introductions come with the
    // template), so there the card shows on the first open of day 1 instead.
    const isFreshStarterGame = !!initialGame.starterTemplateId
        && initialGame.currentDay === 1
        && initialGame.gameState === GAME_STATES.DAY_DISCUSSION;
    // Set when the role card of a fresh starter game is closed: the chat then
    // opens cinematic mode on the opening story with voices on (see GameChat).
    const [playStarterIntro, setPlayStarterIntro] = useState(false);
    useEffect(() => {
        if (initialGame.gameState !== GAME_STATES.WELCOME && !isFreshStarterGame) return;
        // A starter game dealt a moment ago: the player read this card on the start
        // screen while the game was created (StarterGames), so open on the story.
        if (isFreshStarterGame) {
            try {
                if (sessionStorage.getItem(starterIntroKey(initialGame.id))) {
                    sessionStorage.removeItem(starterIntroKey(initialGame.id));
                    setPlayStarterIntro(true);
                    return;
                }
            } catch { /* storage unavailable: the card shows here instead */ }
        }
        try {
            if (!localStorage.getItem(`roleCardSeen:${initialGame.id}`)) setRoleCardFor({ role: initialGame.humanPlayerRole, own: true });
        } catch { /* storage unavailable — skip the card */ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const closeRoleCard = () => {
        if (roleCardFor?.own && isFreshStarterGame) setPlayStarterIntro(true);
        setRoleCardFor(null);
        try { localStorage.setItem(`roleCardSeen:${game.id}`, '1'); } catch { /* ignore */ }
    };

    // Themed avatar generation follow-up. createGame starts generation
    // server-side at creation; by the time the player lands here the status is
    // usually 'generating' (in flight) or already 'ready'. This effect:
    //  - 'pending'    → safety net: the creation kickoff died before claiming
    //                   the game, so trigger generation from here (transaction-
    //                   guarded; a double-invoke is a no-op);
    //  - 'generating' → poll until it lands so avatars appear without a reload.
    // Never retries 'failed' — regeneration costs money and stays a deliberate
    // (future, paid) action. Legacy games have no avatarsStatus: never processed.
    useEffect(() => {
        if (game.avatarsStatus !== 'pending' && game.avatarsStatus !== 'generating') return;
        if (avatarGenerationRef.current) return;
        avatarGenerationRef.current = true;
        let cancelled = false;

        const run = async () => {
            try {
                if (game.avatarsStatus === 'pending') {
                    const result = await generateGameAvatars(game.id);
                    if (cancelled || !result) return;
                    setGame(prev => ({ ...prev, avatarsStatus: result.avatarsStatus }));
                    if (result.avatarsStatus !== 'generating') return;
                }
                // Another runner (the creation kickoff, a second tab) holds the
                // claim — poll the game doc until generation lands. 100 × 3s
                // (~5min) comfortably outlasts the worst case (grid regen after
                // a failed slice check); until then the preset sketches
                // stand in, but a poll that gives up too early would leave them
                // up permanently even after the themed art arrives.
                for (let i = 0; i < 100 && !cancelled; i++) {
                    await new Promise(resolve => setTimeout(resolve, 3000));
                    const fresh = await getGameForPlayer(game.id);
                    if (cancelled || !fresh) return;
                    if (fresh.avatarsStatus === 'ready' || fresh.avatarsStatus === 'failed') {
                        setGame(prev => ({ ...prev, avatarsStatus: fresh.avatarsStatus }));
                        return;
                    }
                }
            } catch (error) {
                console.error('Avatar generation follow-up failed:', error);
            }
        };
        run();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [game.avatarsStatus, game.id]);

    // Portraits-only redraw for the whole cast (never the scenes). Every
    // previous portrait stays as a candidate on the character card; the new
    // ones become the shown faces. Free games get FREE_TIER_AVATAR_REGENS of
    // these, paid games are unlimited (billed like any image).
    const isPaidGame = game.createdWithTier === USER_TIERS.PAID;

    const redrawsLeft = isPaidGame
        ? Infinity
        : Math.max(0, FREE_TIER_AVATAR_REGENS - (game.avatarRegenCount ?? 0));
    // A starter game (app/utils/starter-limits.ts) keeps its pre-drawn portraits, has no
    // rewinds and offers only the cheapest model group; the server enforces all three.
    const isStarterGame = !!game.starterTemplateId;
    // A visitor playing without an account (app/utils/guest.ts).
    const isGuestPlayer = isGuestEmail(session?.user?.email);
    const {openLoginDialog} = useLoginDialog();
    const canRedraw = isOwner && game.avatarsStatus === 'ready' && !isStarterGame;
    const redrawPortraits = async () => {
        if (redrawing || redrawsLeft <= 0) return;
        setRedrawing(true);
        setRedrawError(null);
        try {
            const result = await regenerateGameAvatars(game.id);
            if (!result) {
                // Not claimable: another tab is drawing, or the allowance went
                // in another tab. Pull the doc so the header reflects it.
                const fresh = await getGameForPlayer(game.id);
                if (fresh) {
                    setGame(prev => ({
                        ...prev,
                        avatarsStatus: fresh.avatarsStatus,
                        avatarsVersion: fresh.avatarsVersion,
                        avatarVariants: fresh.avatarVariants,
                        avatarVersions: fresh.avatarVersions,
                        avatarRegenCount: fresh.avatarRegenCount,
                    }));
                }
                setRedrawError('Redraw unavailable right now.');
                return;
            }
            const { failure, ...fields } = result;
            setGame(prev => ({ ...prev, ...fields }));
            // The server drew nothing (most often the image model refused the
            // cast); without this the button just stops spinning.
            if (failure) setRedrawError(failure.message);
        } catch (error: any) {
            setRedrawError(error?.message ?? 'Redraw failed.');
        } finally {
            setRedrawing(false);
        }
    };
    const preActionGameRef = useRef<Game | null>(null);
    const cancelledRef = useRef(false);
    // Guards against dispatching a second game action while one is still in flight.
    // The auto-processing effects re-fire on every state/render change and the manual
    // control buttons can be double-clicked, so without this the same state-machine
    // action ran concurrently and raced (e.g. triple `startNewDay`, overlapping
    // `summarizePastDay` calls that left a recoverable error mid-summary).
    const inFlightRef = useRef(false);

    // LIVE UPDATES (app/api/game-live.ts). The server writes this player's view whenever the
    // game changes; this page listens to it. A pulse this page's own action returned is its own
    // change and needs nothing. Any other pulse means the game moved on another screen (a
    // second tab, a phone, later another player): the page shows the view that came with it and stops
    // DRIVING, that is, it no longer runs the game's automatic loops (introductions, bot
    // replies, votes, the night), because two screens running them would ask every bot
    // twice. It drives again when the player does something here, or after
    // FOLLOW_TIMEOUT_MS without a pulse (the other screen was closed mid-round).
    const [followingSince, setFollowingSince] = useState<number | null>(null);
    // In a game several people play, the host's screen runs the table and nobody
    // else's does, whoever acted last (docs/plan-multiplayer.md, "E. Who runs the game").
    const joinedPlayer = !!game.table?.shared && !game.table.host;
    const driving = game.table?.shared ? game.table.host : followingSince === null;
    // How many other people sit at the table. The vote and night loops wait for a person at
    // the head of a queue; when the host removes that player the character is a bot again
    // and the loop has to ask once more, though the queue itself has not changed.
    const [seatGone, setSeatGone] = useState(false); // see useGamePulse below
    const peopleAtTable = game.bots.filter(bot => bot.human).length;
    // Who of them is away from their screen: marked in the players list for everybody.
    const {away: awayPlayers, hostGone} = usePresence(initialGame.id, !!game.table?.shared && !seatGone, game.table?.hostCharacter);
    // (the host's "Skip" for a person holding up the vote: see skipVoteButtonElement)
    const absentVoter = game.table?.shared && game.table.host && game.gameState === GAME_STATES.VOTE
        && game.bots.some(bot => bot.human && bot.name === game.gameStateProcessQueue[0])
        ? game.gameStateProcessQueue[0] : null;
    const [skipOffered, setSkipOffered] = useState(false);
    useEffect(() => {
        setSkipOffered(false);
        if (!absentVoter) return;
        const timer = setTimeout(() => setSkipOffered(true), SKIP_VOTE_AFTER_MS);
        return () => clearTimeout(timer);
    }, [absentVoter]);
    // The same at night, without a name: the host does not know whose turn it is. The
    // position changes with every step of the night (a sealed token in the host's view),
    // so the wait restarts on each turn; pressed during a bot's turn it does nothing.
    const nightTurn = game.table?.shared && game.table.host && game.gameState === GAME_STATES.NIGHT
        && game.gameStateProcessQueue.length > 0 && game.gameStateParamQueue.length > 0
        && !(game.gameStateProcessQueue[0] === game.humanPlayerRole && game.gameStateParamQueue[0] === game.humanPlayerName)
        ? game.gameStateParamQueue.join(',') : null;
    const [nightSkipOffered, setNightSkipOffered] = useState(false);
    useEffect(() => {
        setNightSkipOffered(false);
        if (!nightTurn || peopleAtTable === 0) return;
        const timer = setTimeout(() => setNightSkipOffered(true), SKIP_NIGHT_AFTER_MS);
        return () => clearTimeout(timer);
    }, [nightTurn, peopleAtTable]);
    const ownPulseRef = useRef(0);      // the newest pulse this page has already accounted for
    const missedPulseRef = useRef<GamePulse | null>(null); // a change that arrived while an action of ours was in flight
    const heldMessagesRef = useRef<GameMessage[]>([]);  // what the pulses that arrived meanwhile added to the chat
    const heldGapRef = useRef(false);                     // one of them said a change before it was not delivered

    const applyActionResult = useCallback((result: GameActionResponse) => {
        setGame(prev => {
            // If queue was locally cleared by cancel, don't restore it from a stale in-flight result
            if (cancelledRef.current && result.game.gameStateProcessQueue.length > 0
                && (prev.gameState === GAME_STATES.DAY_DISCUSSION || prev.gameState === GAME_STATES.AFTER_GAME_DISCUSSION)) {
                cancelledRef.current = false;
                return { ...result.game, gameStateProcessQueue: [] };
            }
            return result.game;
        });
        if (result.messages.length > 0) {
            setPendingMessages(prev => [...prev, ...result.messages]);
        }
    }, []);
    const { openModal, closeModal, areControlsEnabled } = useUIControls();
    const isGameOver = game.gameState === GAME_STATES.GAME_OVER || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION;

    // Mobile panel overlay state
    const [mobilePanel, setMobilePanel] = useState<'players' | 'status' | null>(null);

    const modelUsageCounts = useMemo(() => {
        const counts: Record<string, number> = {};
        const increment = (model?: string) => {
            if (!model) {
                return;
            }
            counts[model] = (counts[model] ?? 0) + 1;
        };

        increment(game.gameMasterAiType);
        for (const bot of game.bots) {
            increment(bot.aiType);
        }

        return counts;
    }, [game]);

    // Whether the result on screen decides the game is the server's answer: counting the
    // sides needs every role, and the browser only knows the ones this player may know.
    const pendingEnd = game.pendingGameOver ?? null;
    const showVoteGameOverCTA = !isGameOver && !!pendingEnd && game.gameState === GAME_STATES.VOTE_RESULTS;
    const showNightGameOverCTA = !isGameOver && !!pendingEnd && game.gameState === GAME_STATES.NIGHT_RESULTS;
    const pendingGameOverReason = (showVoteGameOverCTA || showNightGameOverCTA) ? pendingEnd?.reason : undefined;

    // Calculate vote urgency based on message count vs threshold
    const voteUrgency = useMemo(() => {
        if (game.gameState !== GAME_STATES.DAY_DISCUSSION) {
            return { percentage: 0, progressPct: 0, canVote: false, isUrgent: false, isWarning: false, messagesLeft: 0 };
        }
        const { percentage, messagesLeft, canVote } = discussionProgress(game);
        return {
            percentage: Math.min(percentage, 100),
            // How much of the day's discussion has been said, shown on the Vote button:
            // it grows from 0 to 100, and the vote opens at MIN_VOTE_PROGRESS_PCT.
            progressPct: Math.min(100, Math.round(percentage)),
            canVote,
            isUrgent: percentage >= 90,
            isWarning: percentage >= 70,
            messagesLeft
        };
    }, [game.gameState, game.bots, game.dayActivityCounter]);

    // The Vote buttons' tooltip (composer toolbar and side panel).
    const voteTitle = !voteUrgency.canVote
        ? `The vote opens when the discussion is ${MIN_VOTE_PROGRESS_PCT}% done (${voteUrgency.progressPct}% now)`
        : voteUrgency.isUrgent
            ? `Vote now! Auto-voting in ${Math.ceil(voteUrgency.messagesLeft)} messages`
            : `Start the voting phase \u2014 the discussion is ${voteUrgency.progressPct}% done (~${Math.ceil(voteUrgency.messagesLeft)} messages until auto-vote)`;

    // Show Cancel button after 10 seconds of bot processing
    useEffect(() => {
        const isProcessing = (game.gameState === GAME_STATES.DAY_DISCUSSION || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION)
            && (game.gameStateProcessQueue.length > 0 || isKeepGoingLoading);

        if (isProcessing) {
            const timer = setTimeout(() => setShowCancel(true), 10_000);
            return () => clearTimeout(timer);
        } else {
            setShowCancel(false);
            preActionGameRef.current = null;
        }
    }, [game.gameState, game.gameStateProcessQueue.length, isKeepGoingLoading]);

    // Collapse a long game description to a few lines; only surface the toggle when
    // the text actually overflows the clamp (measured while collapsed).
    useEffect(() => {
        const el = descRef.current;
        if (!el || descExpanded) return;
        setDescClamps(el.scrollHeight > el.clientHeight + 1);
    }, [game.description, descExpanded]);

    // Handle cancel: restore pre-action state, clear server queue
    const handleCancelBotResponses = useCallback(async () => {
        setShowCancel(false);
        setIsKeepGoingLoading(false);
        cancelledRef.current = true;

        // Clear server queue
        await cancelBotResponses(game.id).catch(() => {});

        // Restore pre-action game state or re-fetch from server
        if (preActionGameRef.current) {
            setGame({
                ...preActionGameRef.current,
                gameStateProcessQueue: [],
            });
            preActionGameRef.current = null;
        } else {
            // Fallback: just clear the queue locally
            setGame(prev => ({ ...prev, gameStateProcessQueue: [] }));
        }
    }, [game.id]);

    // Handle exit game
    const handleExitGame = () => {
        window.location.href = '/games';
    };

    const redirectForTierMismatch = () => {
        window.location.href = `/games?error=tier_mismatch&blocked=${encodeURIComponent(game.id)}`;
    };

    const handleGameActionError = (error: unknown) => {
        if (isTierMismatchError(error) || (error instanceof Error && error.message === 'TIER_MISMATCH')) {
            redirectForTierMismatch();
            return true;
        }
        return false;
    };

    // Shared with GameChat via prop so chat sends and page buttons (Vote,
    // Go on, night flow) can never dispatch concurrently from this tab.
    /** Show a change made on another screen: the view and the new messages came with it. */
    const applyLiveView = useCallback(async (pulse: GamePulse, follow: boolean) => {
        ownPulseRef.current = Math.max(ownPulseRef.current, pulse.v);
        if (follow) setFollowingSince(Date.now());
        // A late picture's view was cut when the picture was saved, and the game may have
        // moved since: take its message, not its state.
        if (!pulse.side) setGame(pulse.game);
        if (pulse.messages.length > 0) setPendingMessages(prev => [...prev, ...pulse.messages]);
        if (!pulse.missed) return;
        // A change in between never reached this page: fetch the day once. The chat keeps
        // only the messages it does not have yet.
        try {
            const response = await fetch(`/api/games/${initialGame.id}/messages?day=${pulse.game.currentDay}`);
            if (response.ok) {
                const dayMessages: GameMessage[] = await response.json();
                setPendingMessages(prev => [...prev, ...dayMessages]);
            }
        } catch (error) {
            console.warn('Could not fetch the messages missed while following', error);
        }
    }, [initialGame.id]);

    // This player's place at the table is gone while the page is open (removed by the host,
    // left on another screen, or the game was deleted): every action would be refused.
    useGamePulse(initialGame.id, pulse => {
        if (pulse.v <= ownPulseRef.current) return;
        if (inFlightRef.current) {
            // Most likely our own action's change arriving before its answer; settled when it returns.
            // Its MESSAGES are kept whatever happens to its state: in a shared game another
            // player's message lands in the middle of a bot's turn, and our action's answer,
            // stamped later, would otherwise make this pulse look already accounted for.
            heldMessagesRef.current.push(...pulse.messages);
            if (pulse.missed) heldGapRef.current = true;
            if (!pulse.side) missedPulseRef.current = pulse;
            return;
        }
        applyLiveView(pulse, !pulse.side);
    }, () => setSeatGone(true));

    // The screen we were following went quiet: take the game back.
    useEffect(() => {
        if (followingSince === null) return;
        const timer = setTimeout(() => setFollowingSince(null), FOLLOW_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [followingSince]);

    const runGameAction = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
        // Skip duplicate/concurrent dispatch — only one game action runs at a time.
        if (inFlightRef.current) {
            console.warn('⏭️ GAMEPAGE: skipping game action — one is already in flight');
            return undefined;
        }
        inFlightRef.current = true;
        // Acting here makes this the screen that runs the game.
        setFollowingSince(null);
        // The action returns nothing until the model answered, so the only way the rail can
        // explain a turn that runs long is to poll the re-send notice from inside the wait.
        const stopWatching = watchLlmRetryNotice(initialGame.id, setRetryNotice);
        try {
            const result = await action();
            // The stamp our own change left: pulses up to it are ours.
            const stamped = (result as any)?.game?.pulse ?? (result as any)?.pulse;
            if (typeof stamped === 'number') ownPulseRef.current = Math.max(ownPulseRef.current, stamped);
            return result;
        } catch (error) {
            if (isTierMismatchError(error) || (error instanceof Error && error.message === 'TIER_MISMATCH')) {
                window.location.href = `/games?error=tier_mismatch&blocked=${encodeURIComponent(initialGame.id)}`;
                return undefined;
            }
            throw error;
        } finally {
            inFlightRef.current = false;
            stopWatching();
            // A pulse newer than our own stamp came in while we were busy: another screen moved after us.
            const missed = missedPulseRef.current;
            missedPulseRef.current = null;
            const held = heldMessagesRef.current;
            heldMessagesRef.current = [];
            const gap = heldGapRef.current;
            heldGapRef.current = false;
            // Queued behind this action's own state update, so the newer view lands last.
            if (missed && missed.v > ownPulseRef.current) {
                setTimeout(() => applyLiveView({...missed, messages: held, missed: gap}, true), 0);
            } else if (held.length > 0 || gap) {
                // The state those pulses carried is older than our own answer; what they
                // added to the chat is not in it (the chat drops what it already has).
                const latest = missed;
                setTimeout(() => (gap && latest
                    ? applyLiveView({...latest, side: true, messages: held, missed: true}, false)
                    : setPendingMessages(prev => [...prev, ...held])), 0);
            }
        }
    }, [initialGame.id, applyLiveView]);

    // A link made or a player removed from a character card: the action's own answer,
    // taken like any other own change (its stamp marks the pulse as ours).
    const applySeatChange = useCallback((changed: Game) => {
        if (typeof changed.pulse === 'number') ownPulseRef.current = Math.max(ownPulseRef.current, changed.pulse);
        setGame(changed);
    }, []);

    // "Take over as host": this screen runs the table from the answer on.
    const [takingOver, setTakingOver] = useState(false);
    const [takeoverError, setTakeoverError] = useState<string | null>(null);
    const handleTakeOver = async () => {
        setTakingOver(true);
        setTakeoverError(null);
        try {
            const result = await takeOverAsHost(initialGame.id);
            if (result.ok) applySeatChange(result.game); else setTakeoverError(result.error);
        } catch {
            setTakeoverError('Could not take the game over. Try again.');
        } finally {
            setTakingOver(false);
        }
    };

    // Handle welcome state
    useEffect(() => {
        // A screen that follows somebody else's moves does not run the game's loops.
        if (!driving) return;
        const handleWelcome = async () => {
            if (game.gameState === GAME_STATES.WELCOME && !game.errorState) {
                if (game.gameStateParamQueue.length > 0) {
                    console.log('🎭 GAMEPAGE: CALLING WELCOME API for bot introductions:', {
                        gameId: game.id,
                        paramQueue: game.gameStateParamQueue,
                        timestamp: new Date().toISOString()
                    });
                } else {
                    console.log('🎭 GAMEPAGE: CALLING WELCOME API to transition from empty queue:', {
                        gameId: game.id,
                        timestamp: new Date().toISOString()
                    });
                }
                const result = await runGameAction(() => welcome(game.id));
                console.log('✅ GAMEPAGE: Welcome API completed');
                if (result) {
                    applyActionResult(result);
                }
            }
        };

        handleWelcome();
    }, [game.gameState, game.id, game.gameStateParamQueue, game.errorState, driving]);

    // Handle vote state
    useEffect(() => {
        // A screen that follows somebody else's moves does not run the game's loops.
        if (!driving) return;
        if (game.gameState !== GAME_STATES.VOTE || game.errorState) {
            return;
        }

        console.log('🔍 VOTE PROCESSING CHECK:', {
            gameState: game.gameState,
            queueLength: game.gameStateProcessQueue.length,
            queue: game.gameStateProcessQueue,
            hasError: !!game.errorState,
            gameId: game.id,
            timestamp: new Date().toISOString()
        });

        if (game.gameStateProcessQueue.length === 0) {
            console.log('🎯 EMPTY QUEUE DETECTED - TRIGGERING VOTE RESULTS:', {
                gameId: game.id,
                gameState: game.gameState,
                timestamp: new Date().toISOString()
            });
        }

        const handleVote = async () => {
            console.log('🚨 CALLING VOTE API', {
                gameId: game.id,
                queue: game.gameStateProcessQueue,
                queueLength: game.gameStateProcessQueue.length,
                isEmptyQueue: game.gameStateProcessQueue.length === 0
            });
            const result = await runGameAction(() => vote(game.id));
            if (result) {
                console.log('✅ Vote API completed, updating game state:', {
                    oldState: game.gameState,
                    newState: result.game.gameState,
                    oldQueueLength: game.gameStateProcessQueue.length,
                    newQueueLength: result.game.gameStateProcessQueue.length
                });
                applyActionResult(result);
            }
        };

        handleVote();
    }, [game.gameState, game.gameStateProcessQueue.length, game.gameStateProcessQueue.join(','), game.id, game.errorState, driving, peopleAtTable]);

    // Handle NIGHT state
    useEffect(() => {
        // A screen that follows somebody else's moves does not run the game's loops.
        if (!driving) return;
        const handleNightAction = async () => {
            if (game.gameState === GAME_STATES.NIGHT && !game.errorState) {
                if (game.gameStateProcessQueue.length === 0) {
                    console.log('🌙 GAMEPAGE: Night queues empty, generating night summary', {
                        gameId: game.id,
                        timestamp: new Date().toISOString()
                    });
                    const result = await runGameAction(() => performNightAction(game.id));
                    console.log('✅ GAMEPAGE: Night summary generation completed');
                    if (result) {
                        applyActionResult(result);
                    }
                    return;
                }

                if (game.gameStateProcessQueue.length > 0) {
                    const currentRole = game.gameStateProcessQueue[0];
                    const currentPlayer = game.gameStateParamQueue.length > 0 ? game.gameStateParamQueue[0] : null;

                    console.log('🔍 GAMEPAGE: AUTO-PROCESS NIGHT CHECK:', {
                        currentRole,
                        currentPlayer,
                        humanPlayerRole: game.humanPlayerRole,
                        humanPlayerName: game.humanPlayerName,
                        isHumanPlayerTurn: currentRole === game.humanPlayerRole && currentPlayer === game.humanPlayerName,
                        gameId: game.id,
                        timestamp: new Date().toISOString()
                    });

                    if (currentRole === game.humanPlayerRole && currentPlayer === game.humanPlayerName) {
                        console.log('🌙 GAMEPAGE: SKIPPING AUTO-PROCESS - Human player turn for night action', {
                            currentRole,
                            currentPlayer,
                            humanPlayerRole: game.humanPlayerRole,
                            humanPlayerName: game.humanPlayerName
                        });
                        return;
                    }

                    console.log('🌙 GAMEPAGE: CALLING PERFORM_NIGHT_ACTION API', {
                        gameState: game.gameState,
                        queueLength: game.gameStateProcessQueue.length,
                        queue: game.gameStateProcessQueue,
                        gameId: game.id,
                        timestamp: new Date().toISOString()
                    });
                    const result = await runGameAction(() => performNightAction(game.id));
                    console.log('✅ GAMEPAGE: PerformNightAction API completed');
                    if (result) {
                        applyActionResult(result);
                    }
                }
            }
        };

        handleNightAction();
    }, [game.gameState, game.gameStateProcessQueue.length, game.gameStateProcessQueue.join(','), game.gameStateParamQueue.length, game.gameStateParamQueue.join(','), game.humanPlayerRole, game.humanPlayerName, game.id, game.errorState, driving, peopleAtTable]);

    // Handle NEW_DAY_BOT_SUMMARIES state
    useEffect(() => {
        // A screen that follows somebody else's moves does not run the game's loops.
        if (!driving) return;
        const handleSummaryGeneration = async () => {
            if (game.gameState === GAME_STATES.NEW_DAY_BOT_SUMMARIES &&
                !game.errorState) {

                console.log('💭 GAMEPAGE: AUTO-PROCESS SUMMARY CHECK:', {
                    gameState: game.gameState,
                    queueLength: game.gameStateProcessQueue.length,
                    queue: game.gameStateProcessQueue,
                    gameId: game.id,
                    timestamp: new Date().toISOString()
                });

                try {
                    const result = await runGameAction(() => summarizePastDay(game.id));
                    console.log('✅ GAMEPAGE: SummarizeCurrentDay API completed');
                    if (result) {
                        applyActionResult(result);
                    }
                } catch (error: any) {
                    if (handleGameActionError(error)) {
                        return;
                    }
                    console.error('💭 GAMEPAGE: SummarizeCurrentDay failed:', error);

                    const errorState = {
                        error: `Failed to generate summary: ${error.message}`,
                        details: error.details || 'Summary generation encountered an error',
                        context: error.context || {},
                        recoverable: error.recoverable !== false,
                        timestamp: Date.now()
                    };

                    try {
                        const gameWithError = await runGameAction(() => setGameErrorState(game.id, errorState));
                        if (gameWithError) {
                            setGame(gameWithError);
                        }
                    } catch (setErrorError) {
                        if (handleGameActionError(setErrorError)) {
                            return;
                        }
                        console.error('💭 GAMEPAGE: Failed to set error state:', setErrorError);
                    }
                }
            }
        };

        handleSummaryGeneration();
    }, [game.gameState, game.gameStateProcessQueue.length, game.gameStateProcessQueue.join(','), game.id, game.errorState, driving]);

    // Handle NIGHT_IMPRESSION state: auto-select a few bots to open the new day,
    // then transition to DAY_DISCUSSION (mirrors the WELCOME auto-processing pattern).
    useEffect(() => {
        // A screen that follows somebody else's moves does not run the game's loops.
        if (!driving) return;
        const handleSelectDayResponders = async () => {
            if (game.gameState === GAME_STATES.NIGHT_IMPRESSION && !game.errorState) {
                console.log('🌅 GAMEPAGE: AUTO-PROCESS DAY RESPONDERS:', {
                    gameId: game.id,
                    timestamp: new Date().toISOString()
                });

                try {
                    const result = await runGameAction(() => selectDayResponders(game.id));
                    console.log('✅ GAMEPAGE: SelectDayResponders API completed');
                    if (result) {
                        applyActionResult(result);
                    }
                } catch (error: any) {
                    if (handleGameActionError(error)) {
                        return;
                    }
                    console.error('🌅 GAMEPAGE: SelectDayResponders failed:', error);

                    const errorState = {
                        error: `Failed to start the day: ${error.message}`,
                        details: error.details || 'Day responder selection encountered an error',
                        context: error.context || {},
                        recoverable: error.recoverable !== false,
                        timestamp: Date.now()
                    };

                    try {
                        const gameWithError = await runGameAction(() => setGameErrorState(game.id, errorState));
                        if (gameWithError) {
                            setGame(gameWithError);
                        }
                    } catch (setErrorError) {
                        if (handleGameActionError(setErrorError)) {
                            return;
                        }
                        console.error('🌅 GAMEPAGE: Failed to set error state:', setErrorError);
                    }
                }
            }
        };

        handleSelectDayResponders();
    }, [game.gameState, game.id, game.errorState, driving]);


    // Handle state changes logging
    useEffect(() => {
        console.log('📊 GAME STATE CHECK:', {
            gameState: game.gameState,
            gameId: game.id,
            timestamp: new Date().toISOString()
        });
    }, [game.gameState, game.id]);

    if (!game) {
        return <div>Game not found</div>;
    }

    // Handle error cleared callback from GameChat
    const handleErrorCleared = async () => {
        try {
            const updatedGame = await runGameAction(() => clearGameErrorState(game.id));
            if (updatedGame) {
                setGame(updatedGame);
            }
        } catch (error) {
            if (handleGameActionError(error)) {
                return;
            }
            console.error('Failed to clear error state:', error);
        }
    };

    // Handle manual bot selection
    const handleManualBotSelection = async (selectedBots: string[]) => {
        setMobilePanel(null);
        try {
            const result = await runGameAction(() => manualSelectBots(game.id, selectedBots));
            if (result) {
                applyActionResult(result);
            }
        } catch (error) {
            if (handleGameActionError(error)) {
                return;
            }
            console.error('Failed to manually select bots:', error);
        }
    };

    // Handle model update
    const handleModelUpdate = async (newModel: string) => {
        if (!selectedBot) return;

        try {
            let updatedGame: Game | undefined;
            if (selectedBot.name === 'Game Master') {
                updatedGame = await runGameAction(() => updateGameMasterModel(game.id, newModel));
            } else {
                updatedGame = await runGameAction(() => updateBotModel(game.id, selectedBot.name, newModel));
            }
            if (updatedGame) {
                setGame(updatedGame);
            }
        } catch (error) {
            if (handleGameActionError(error)) {
                return;
            }
            console.error('Error updating model:', error);
        }
    };

    // From the refusal banner: every player still on the blocked provider gets the model the
    // dialog returns. The dialog shows the provider's display name where a bot name would go.
    const handleReassignProvider = async (newModel: string) => {
        if (!reassignProviderKey) return;
        try {
            const updatedGame = await runGameAction(() => reassignProviderModels(game.id, reassignProviderKey, newModel));
            if (updatedGame) {
                setGame(updatedGame);
            }
        } catch (error) {
            if (handleGameActionError(error)) {
                return;
            }
            console.error('Error reassigning provider models:', error);
        }
    };

    const openModelDialog = (botName: string, currentModel: string, enableThinking?: boolean, mode: 'change' | 'retry' | 'retry-once' | 'reassign' = 'change') => {
        setModelDialogMode(mode);
        setSelectedBot({ name: botName, aiType: currentModel, enableThinking });
        openModal('modelSelection');
    };

    // "Retry with different model" from the error banner: the chosen model re-runs the failed
    // request and becomes the player's model for the rest of the game. Only a hidden role's
    // night action keeps it one-shot (see retry-model.ts); the server decides from the state.
    const handleRetryWithModel = async (newModel: string, enableThinking?: boolean) => {
        // Same gap as the plain Retry: a router failure never wrote the process queue, so the
        // auto-processing effect cannot resume on its own. Captured before the override clears
        // errorState.
        const wasBotSelectionFailure = game.errorState?.context?.action === 'bot_selection';
        try {
            const updatedGame = await runGameAction(() => retryWithModelOverride(game.id, newModel, enableThinking));
            if (updatedGame) {
                setGame(updatedGame);
            }
            if (wasBotSelectionFailure) {
                // keepBotsGoingImpl consumes the override, so the re-run uses the chosen model.
                await handleKeepGoingAction();
            }
        } catch (error) {
            if (handleGameActionError(error)) {
                return;
            }
            console.error('Error retrying with a different model:', error);
        }
    };

    // Combine human player and bots for participants list
    const participants: Participant[] = [
        {
            name: 'Game Master',
            role: 'Game Master',
            isHuman: false,
            isAlive: true,
            aiType: game.gameMasterAiType,
            isGameMaster: true,
            cost: game.gameMasterTokenUsage?.costUSD,
        },
        {
            name: game.humanPlayerName,
            role: game.humanPlayerRole,
            isHuman: true,
            isAlive: !isGameOver || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION
        },
        ...game.bots.map(bot => ({
            name: bot.name,
            role: bot.role,
            isHuman: false,
            isAlive: bot.isAlive,
            aiType: bot.aiType,
            enableThinking: bot.enableThinking,
            cost: bot.tokenUsage?.costUSD,
        }))
    ];

    // Helper function to get queue info based on game state
    const getQueueInfo = () => {
        const processQueue = game.gameStateProcessQueue || [];
        const paramQueue = game.gameStateParamQueue || [];

        switch (game.gameState) {
            case GAME_STATES.VOTE:
                return {
                    title: "🗳️ Voting Queue",
                    description: processQueue.length > 0 ? "Bots will vote in this order:" : "No bots voting currently",
                    items: processQueue,
                    currentItem: processQueue[0] || null,
                    showProgress: processQueue.length > 0
                };
            case GAME_STATES.NIGHT:
                const currentRole = processQueue[0];
                const currentPlayer = paramQueue[0];

                let progressText = '';

                if (currentRole === 'werewolf') {
                    const remainingMessages = paramQueue.length;
                    if (remainingMessages > 1) {
                        progressText = `s are talking (${remainingMessages} messages remain)`;
                    } else if (remainingMessages === 1) {
                        progressText = ` (final action)`;
                    }
                } else {
                    const totalPlayersForRole = paramQueue.length;
                    if (totalPlayersForRole > 1) {
                        const currentPosition = totalPlayersForRole - paramQueue.length + 1;
                        progressText = ` (${currentPosition} of ${totalPlayersForRole})`;
                    }
                }

                return {
                    title: "🌙 Night Actions",
                    description: currentRole ? `Current: ${currentRole}${progressText}` : "No night actions currently",
                    items: processQueue,
                    currentItem: currentRole || null,
                    showProgress: processQueue.length > 0,
                    subtitle: paramQueue.length > 0 ? `Processing night actions...` : undefined
                };
            case GAME_STATES.NEW_DAY_BOT_SUMMARIES:
                return {
                    title: "💭 Summary Generation",
                    description: processQueue.length > 0 ? "Generating summaries for:" : "Summary generation complete",
                    items: processQueue,
                    currentItem: processQueue[0] || null,
                    showProgress: processQueue.length > 0
                };
            case GAME_STATES.NIGHT_IMPRESSION:
                return {
                    title: "🌅 Starting the Day",
                    description: "Choosing who speaks first...",
                    items: [],
                    currentItem: null,
                    showProgress: false
                };
            case GAME_STATES.DAY_DISCUSSION:
                return {
                    title: "💬 Discussion Queue",
                    description: processQueue.length > 0 ? "Bots will talk in this order:" : "No bots thinking currently",
                    items: processQueue,
                    currentItem: processQueue[0] || null,
                    showProgress: processQueue.length > 0
                };
            case GAME_STATES.WELCOME:
                const totalBots = game.bots.length;
                const botsCompleted = totalBots - paramQueue.length;
                return {
                    title: "👋 Introductions",
                    description: paramQueue.length > 0 ? `Bots introducing themselves (${botsCompleted}/${totalBots} done):` : "Introductions complete",
                    items: paramQueue,
                    currentItem: paramQueue[0] || null,
                    showProgress: paramQueue.length > 0
                };
            case GAME_STATES.VOTE_RESULTS:
                return {
                    title: "📊 Vote Results",
                    description: "Processing vote results...",
                    items: [],
                    currentItem: null,
                    showProgress: false
                };
            case GAME_STATES.NIGHT_RESULTS:
                return {
                    title: "🌅 Night Complete",
                    description: "Night phase finished - ready to start new day",
                    items: [],
                    currentItem: null,
                    showProgress: false
                };
            case GAME_STATES.GAME_OVER:
                return {
                    title: "🎭 Game Over",
                    description: "Game has ended",
                    items: [],
                    currentItem: null,
                    showProgress: false
                };
            case GAME_STATES.AFTER_GAME_DISCUSSION:
                return {
                    title: "💬 After Game Discussion",
                    description: processQueue.length > 0 ? "Bots will talk in this order:" : "No bots thinking currently",
                    items: processQueue,
                    currentItem: processQueue[0] || null,
                    showProgress: processQueue.length > 0
                };
            default:
                return {
                    title: "🤖 Bot Status",
                    description: "No bots thinking currently",
                    items: [],
                    currentItem: null,
                    showProgress: false
                };
        }
    };

    const queueInfo = getQueueInfo();

    // Build game controls JSX to pass to GameChat
    const hostFlowControls = buildFlowControls();
    // Moving the game from phase to phase is the host's: a joined player sees where the
    // game is and waits.
    // (Once the game is over the buttons are everybody's: leave, or start another game.)
    const chatControlsElement = buildChatControls();
    // Dead in a game that goes on: no composer. The host still runs the table, so the
    // composer's Vote and Go on move to the strip that takes its place.
    const watchingDead = !!game.table?.shared && game.humanPlayerIsAlive === false && !isGameOver;
    const flowControlsElement: PhaseControls | null = hostFlowControls && joinedPlayer && !isGameOver
        ? {...hostFlowControls, actions: <span className="text-[12px] text-[var(--fg-2)]">The host moves the game on</span>}
        : !hostFlowControls && watchingDead && !joinedPlayer && chatControlsElement
            ? {tone: 'neutral', label: 'You are out of the game', note: 'You still run the table', actions: chatControlsElement}
            : hostFlowControls;

    // Cancel sits at the right end of the chat's loading rail, after 10s of bot processing
    const cancelButtonElement = showCancel ? (
        <button
            type="button"
            onClick={handleCancelBotResponses}
            className={btnRailCancel}
            title="Cancel bot responses"
        >
            Cancel
        </button>
    ) : null;

    // The host may pass over another PERSON who is at the head of the vote and not voting
    // (skipAbsentVote: they abstain), so a closed laptop cannot stall the table. Offered
    // after a wait, at the right end of the loading rail like Cancel.
    const skipVoteButtonElement = absentVoter && skipOffered ? (
        <button
            type="button"
            onClick={async () => {
                const result = await runGameAction(() => skipAbsentVote(game.id));
                if (result) applyActionResult(result);
            }}
            className={btnRailCancel}
            title={`${absentVoter} has not voted. Skipping counts no vote for them.`}
        >
            Skip {absentVoter}
        </button>
    ) : null;

    // At night: the absent player's character plays this one turn itself (skipAbsentNight).
    const skipNightButtonElement = nightTurn && nightSkipOffered ? (
        <button
            type="button"
            onClick={async () => {
                const result = await runGameAction(() => skipAbsentNight(game.id));
                if (result) applyActionResult(result);
            }}
            className={btnRailCancel}
            title="A player has not taken their night turn. Skipping plays this one turn for them."
        >
            Skip absent player
        </button>
    ) : null;

    // Shared by the composer toolbar (Vote / Go on) and the right-panel duplicates.
    // Both Vote buttons open a confirmation first: ending the discussion is
    // one click away from the composer and can't be undone.
    async function handleVoteAction() {
        setVoteConfirmOpen(false);
        const result = await runGameAction(() => vote(game.id));
        if (result) {
            applyActionResult(result);
        }
    }

    async function handleKeepGoingAction() {
        // The player knows this button now: no hint about it (helper-hint-storage.ts).
        retireHelperHint(game.id, HINT_TALK_WITHOUT_TYPING);
        preActionGameRef.current = game;
        setIsKeepGoingLoading(true);
        try {
            const result = await runGameAction(() => keepBotsGoing(game.id));
            if (result) {
                applyActionResult(result);
            }
        } finally {
            setIsKeepGoingLoading(false);
        }
    }

    // Chat controls: Vote + Go On — shown inside the composer toolbar alongside Send
    function buildChatControls(): React.ReactNode {
        if (game.gameState === GAME_STATES.DAY_DISCUSSION &&
            game.gameStateProcessQueue.length === 0 && !isKeepGoingLoading) {
            return (
                <>
                    {/* Starting the vote is the host's */}
                    {!joinedPlayer && <button
                        className={`${voteUrgency.isUrgent ? btnDanger + ' animate-pulse' : voteUrgency.isWarning ? btnWarn : btnGhost} ${!areControlsEnabled || !voteUrgency.canVote ? 'opacity-50 cursor-not-allowed' : ''}`}
                        disabled={!areControlsEnabled || !voteUrgency.canVote}
                        onClick={() => setVoteConfirmOpen(true)}
                        title={voteTitle}
                    >
                        Vote
                        <span className="ml-1.5 text-[11px] tabular-nums opacity-60">{voteUrgency.progressPct}%</span>
                        {(voteUrgency.isUrgent || voteUrgency.isWarning) && ' \u26A0\uFE0F'}
                    </button>}
                    <button
                        className={`${btnGhost} ${!areControlsEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                        disabled={!areControlsEnabled}
                        onClick={handleKeepGoingAction}
                        title={`Let ${BOT_SELECTION_CONFIG.MIN}-${BOT_SELECTION_CONFIG.MAX} bots continue the conversation`}
                    >
                        Go on
                    </button>
                </>
            );
        }

        if (game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION &&
            game.gameStateProcessQueue.length === 0 && !isKeepGoingLoading) {
            return (
                <button
                    className={`${btnGhost} ${!areControlsEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                    disabled={!areControlsEnabled}
                    onClick={handleKeepGoingAction}
                    title={`Let ${BOT_SELECTION_CONFIG.MIN}-${BOT_SELECTION_CONFIG.MAX} bots continue the conversation`}
                >
                    Go on
                </button>
            );
        }

        return null;
    }

    // Flow controls: Start Night, Next Day, Game Over, Exit Game — rendered by
    // GameChat as the phase bar that takes the disabled composer's strip
    // (design "Phase Controls" 1a: context left, action right). Busy phases
    // (NIGHT, NEW_DAY_BOT_SUMMARIES) are the chat's loading rail instead.
    function buildFlowControls(): PhaseControls | null {
        const exitButton = (
            <button
                className={btnFlowSecondary}
                onClick={handleExitGame}
                disabled={!areControlsEnabled}
                title="Return to the games list"
            >
                <ExitIcon size={14} />
                Exit Game
            </button>
        );
        // The game is over: the next game is one click away, next to Exit. A ready-made
        // story leads to the other stories first; a guest has no next game without an account.
        const gameOverActions = isGuestPlayer ? exitButton : (
            <>
                {exitButton}
                {isStarterGame && <Link href="/games/start" className={btnFlowSecondary}>Another story</Link>}
                <Link href="/games/newgame" className={btnFlowPrimary} style={btnFlowPrimaryStyle}>
                    {isStarterGame ? 'Create your own game' : 'New game'}
                </Link>
            </>
        );
        const gameOverButton = (
            <button
                className={btnFlowDanger}
                disabled={!areControlsEnabled}
                onClick={async () => {
                    const result = await runGameAction(() => afterGameDiscussion(game.id));
                    if (result) {
                        applyActionResult(result);
                    }
                }}
                title="End the game and move to after-game discussion"
            >
                <MaskIcon />
                Game Over
            </button>
        );

        if (game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION) {
            if (game.gameStateProcessQueue.length > 0 || isKeepGoingLoading) return null;
            return { tone: 'danger', label: 'Game over · discussion', actions: gameOverActions };
        }

        if (isGameOver) {
            // A game decided by a VOTE goes straight to GAME_OVER on the server (the vote result
            // is never a screen of its own), so the result screen's Game Over button never shows;
            // the after-game discussion is offered here too. Found 2026-12-14: a player whose
            // games ended by vote asked on Discord how to get the discussion back.
            const discussButton = isOwner && (
                <button
                    className={btnFlowSecondary}
                    disabled={!areControlsEnabled}
                    onClick={async () => {
                        const result = await runGameAction(() => afterGameDiscussion(game.id));
                        if (result) {
                            applyActionResult(result);
                        }
                    }}
                    title="Reveal every role and talk the game over with the other players"
                >
                    <MaskIcon />
                    After-game discussion
                </button>
            );
            return { tone: 'danger', label: 'Game over', actions: <>{discussButton}{gameOverActions}</> };
        }

        if (game.gameState === GAME_STATES.VOTE_RESULTS) {
            return {
                tone: showVoteGameOverCTA ? 'danger' : 'amber',
                label: `Day ${game.currentDay} · vote results`,
                note: showVoteGameOverCTA ? pendingGameOverReason : undefined,
                actions: showVoteGameOverCTA ? gameOverButton : (
                    <button
                        className={btnFlowPrimary}
                        style={btnFlowPrimaryStyle}
                        disabled={!areControlsEnabled}
                        onClick={async () => {
                            const result = await runGameAction(() => performNightAction(game.id));
                            if (result) {
                                applyActionResult(result);
                            }
                        }}
                        title="Begin the night phase where werewolves and special roles take their actions"
                    >
                        <MoonIcon />
                        Start Night
                    </button>
                ),
            };
        }

        if (game.gameState === GAME_STATES.NIGHT_RESULTS) {
            return {
                tone: showNightGameOverCTA ? 'danger' : 'good',
                label: 'Night complete',
                note: showNightGameOverCTA ? pendingGameOverReason : isGuestPlayer ? 'Your free game ends here. Sign in to keep playing: your game is saved.' : undefined,
                actions: (
                    <>
                        {/* A replay re-runs the whole night (all paid LLM calls), so it is paid-tier only. */}
                        {isPaidGame && !isStarterGame && !game.table?.shared && (
                            <button
                                className={btnFlowSecondary}
                                disabled={!areControlsEnabled}
                                onClick={async () => {
                                    setClearNightMessages(true);
                                    const result = await runGameAction(() => replayNight(game.id));
                                    if (result) {
                                        applyActionResult(result);
                                    }
                                    setTimeout(() => setClearNightMessages(false), 100);
                                }}
                                title="Clear night messages and replay the night phase actions"
                            >
                                <ReplayIcon />
                                Replay Night
                            </button>
                        )}
                        {showNightGameOverCTA ? gameOverButton : isGuestPlayer ? (
                            // A guest's game stops at the morning of day 2 (app/utils/guest.ts):
                            // signing in moves it to the account and comes back to this page.
                            <button
                                className={btnFlowPrimary}
                                style={btnFlowPrimaryStyle}
                                onClick={() => openLoginDialog(`/games/${game.id}`)}
                                title="Your game is saved. Sign in to play day 2: it is free."
                            >
                                <SunriseIcon />
                                Sign in to play Day 2
                            </button>
                        ) : (
                            <button
                                className={btnFlowPrimary}
                                style={btnFlowPrimaryStyle}
                                disabled={!areControlsEnabled}
                                onClick={async () => {
                                    const result = await runGameAction(() => startNewDay(game.id));
                                    if (result) {
                                        applyActionResult(result);
                                    }
                                }}
                                title="Continue to apply night results and start new day"
                            >
                                <SunriseIcon />
                                Next Day
                            </button>
                        )}
                    </>
                ),
            };
        }

        return null;
    }

    // Left panel content (reused in desktop sidebar and mobile overlay)
    const leftPanelContent = (
        <>
            {/* Game info */}
            <div className="mb-3 flex-shrink-0">
                <h1 className="text-[18px] font-semibold text-[var(--fg-0)] mb-1">{game.theme}</h1>
                <p
                    ref={descRef}
                    className="text-[12px] text-[var(--fg-2)] mb-1 leading-relaxed"
                    style={descExpanded ? undefined : {
                        display: '-webkit-box',
                        WebkitLineClamp: 3,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                    } as React.CSSProperties}
                >
                    {game.description}
                </p>
                {(descClamps || (game.totalGameCost !== undefined && game.totalGameCost > 0)) && (
                    <div className="flex items-center justify-between gap-2">
                        {game.totalGameCost !== undefined && game.totalGameCost > 0 ? (
                            <div
                                className="flex items-center gap-1.5 text-[11px] font-mono text-[var(--fg-2)]"
                                title={game.totalImagesCost ? `incl. $${game.totalImagesCost.toFixed(4)} on images` : undefined}
                            >
                                <span className="w-1.5 h-1.5 rounded-full bg-[var(--tag-fast-text)]"></span>
                                ${game.totalGameCost.toFixed(4)}
                                {(game.totalImagesCost ?? 0) > 0 && (
                                    <span className="inline-flex items-center gap-1 text-[var(--fg-3)]">
                                        {/* emoji renders as tofu in some mono-font contexts — use an SVG */}
                                        (<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                                            <rect x="3" y="3" width="18" height="18" rx="2"/>
                                            <circle cx="8.5" cy="8.5" r="1.5"/>
                                            <path d="M21 15l-5-5L5 21"/>
                                        </svg>
                                        ${game.totalImagesCost!.toFixed(4)})
                                    </span>
                                )}
                            </div>
                        ) : <span />}
                        {descClamps && (
                            <button
                                type="button"
                                onClick={() => setDescExpanded(v => !v)}
                                aria-label={descExpanded ? 'Show less' : 'Show more'}
                                title={descExpanded ? 'Show less' : 'Show more'}
                                className="flex items-center justify-center w-5 h-5 rounded-full border border-[var(--line-2)] bg-[var(--bg-1)] text-[var(--fg-2)] hover:bg-[var(--bg-3)] hover:text-[var(--fg-0)] hover:border-[var(--line-3)] transition-all duration-[120ms]"
                            >
                                <svg
                                    width="11" height="11" viewBox="0 0 24 24" fill="none"
                                    stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                                    className={`transition-transform duration-[140ms] ${descExpanded ? 'rotate-180' : ''}`}
                                >
                                    <polyline points="6 9 12 15 18 9" />
                                </svg>
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* Participants list */}
            <div className="flex-grow overflow-auto hide-scrollbar border-t border-[var(--line-1)] pt-3">
                <div className="flex items-center gap-2 mb-2">
                    <h2 className="text-[10px] font-mono font-medium uppercase tracking-[0.08em] text-[var(--fg-2)]">Participants</h2>
                    <span className="flex-1" />
                    {/* Owner-only: redraw portraits for the whole cast. Global, not
                        per character — one image call covers everyone, so the cost is
                        the same for one bad face or all of them. */}
                    {canRedraw && (
                        <button
                            type="button"
                            onClick={redrawPortraits}
                            disabled={redrawing || redrawsLeft <= 0}
                            title={redrawsLeft <= 0
                                ? 'Free games get one portrait redraw, and it has been used'
                                : 'Redraw portraits for the whole cast'}
                            className="flex items-center gap-[5px] px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--bg-3)] border border-[var(--line-2)] text-[10px] font-mono uppercase tracking-[0.06em] text-[var(--fg-2)] hover:bg-[var(--bg-4)] hover:text-[var(--fg-0)] disabled:opacity-50 disabled:hover:bg-[var(--bg-3)] disabled:hover:text-[var(--fg-2)] disabled:cursor-not-allowed transition-all duration-[120ms]"
                        >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={redrawing ? 'animate-spin' : ''}>
                                <polyline points="23 4 23 10 17 10" />
                                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                            </svg>
                            Redraw
                        </button>
                    )}
                </div>
                {redrawing && (
                    <div className="flex items-center gap-2 -mx-2 mb-2 px-3 py-[9px] bg-[var(--accent-soft)] border-b border-[var(--accent-line)] text-[12px] text-[var(--accent-text)]">
                        <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" className="animate-spin flex-shrink-0">
                            <path d="M10 2a8 8 0 0 1 8 8" />
                        </svg>
                        Drawing a new set of portraits…
                    </div>
                )}
                {redrawError && !redrawing && (
                    <p className="mb-2 px-1 text-[12px] text-[var(--danger)]">{redrawError}</p>
                )}
                <ul className="space-y-1">
                    {participants.map((participant, index) => {
                        const isHuman = participant.isHuman;
                        const isDead = !participant.isAlive;
                        return (
                        <li
                            key={index}
                            // The helper hint about character cards points at the middle bot
                            // (helper-hints.ts): rows 0 and 1 are the Game Master and the human.
                            data-hint={index === 2 + Math.floor(game.bots.length / 2) ? 'player' : undefined}
                            className={`flex flex-col px-2 py-1.5 rounded-[var(--radius-md)] transition-all duration-[120ms] ${
                                isHuman ? 'bg-[var(--accent-soft)] border border-[var(--accent-line)]' :
                                isDead ? 'opacity-70 hover:opacity-100 hover:bg-[var(--bg-1)]' :
                                'hover:bg-[var(--bg-2)]'
                            }`}
                        >
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setCharacterCardFor(participant.name)}
                                    className="flex-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                                    title={`View ${participant.name}`}
                                >
                                    <PlayerAvatar name={participant.name} size={32} isGM={participant.isGameMaster} isDead={isDead} avatarUrl={getAvatarView(game, participant.name)?.url} focus={getAvatarView(game, participant.name)?.focus} />
                                </button>
                                <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span
                                        className={`text-[13px] font-medium truncate ${isDead ? 'line-through text-[var(--fg-3)]' : participant.isGameMaster ? 'text-[var(--gm-fg)]' : isHuman ? 'text-[var(--you-fg)]' : 'text-[var(--fg-0)]'}`}
                                    >
                                        {participant.name}
                                    </span>
                                    {/* A person whose page is closed or hidden (use-presence.ts) */}
                                    {awayPlayers.includes(participant.name) && !isDead && (
                                        <span
                                            title={`${participant.name}'s player is not looking at the game right now`}
                                            className="text-[9px] font-mono font-semibold uppercase tracking-[0.08em] px-1.5 py-0.5 rounded border bg-[var(--warn-soft)] border-[var(--warn-line)] text-[var(--warn-fg)]"
                                        >
                                            away
                                        </span>
                                    )}
                                    {/* The host of a shared game: the tag opens who shares the cost
                                        (everybody reads it, only the host changes it). */}
                                    {game.table?.shared && !participant.isGameMaster && participant.name === game.table.hostCharacter && (
                                        <button
                                            type="button"
                                            onClick={() => setBillOpen(true)}
                                            title="The host runs the game. Click to see who shares the cost"
                                            aria-label="Host: see who shares the cost"
                                            data-hint={isHuman ? 'host-bill' : undefined}
                                            className="flex-none inline-flex items-center justify-center px-1 py-[3px] rounded border cursor-pointer bg-[var(--bg-3)] border-[var(--line-3)] text-[var(--fg-1)] hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-all duration-[120ms]"
                                        >
                                            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                                <path d="M3 18h18v2H3zM3 7l4.5 4L12 4l4.5 7L21 7l-1.5 9h-15z" />
                                            </svg>
                                        </button>
                                    )}
                                    {/* A sponsor: a Paid player who pays while players on Free play free
                                        (app/utils/bill.ts). The tag opens the same list as the host's. */}
                                    {game.table?.shared && !participant.isGameMaster && (game.table.bill?.covered.length ?? 0) > 0 && game.table.bill!.payers.includes(participant.name) && (
                                        <button
                                            type="button"
                                            onClick={() => setBillOpen(true)}
                                            title={`${participant.name} pays for this game's AI. Click to see who shares the cost`}
                                            aria-label={`Sponsor: ${participant.name} pays for this game's AI`}
                                            data-hint={isHuman ? 'sponsor' : undefined}
                                            className="flex-none inline-flex items-center justify-center px-1 py-[3px] rounded border cursor-pointer bg-[oklch(60%_0.10_70_/_0.12)] border-[oklch(60%_0.10_70_/_0.3)] text-[oklch(75%_0.10_70)] hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-all duration-[120ms]"
                                        >
                                            {/* A coin */}
                                            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                                                <circle cx="12" cy="12" r="9.5" />
                                                <path d="M14.8 9.2c-.5-1-1.5-1.5-2.8-1.5-1.7 0-2.9.8-2.9 2.1 0 3 5.9 1.4 5.9 4.4 0 1.300-1.300 2.100-3 2.100-1.400 0-2.500-.6-3-1.600M12 5.800v1.900M12 16.300v1.900" />
                                            </svg>
                                        </button>
                                    )}
                                    {/* "You" chip */}
                                    {isHuman && (
                                        <span className="text-[9px] font-mono font-semibold uppercase tracking-[0.08em] px-1.5 py-0.5 rounded border bg-[var(--accent-soft)] border-[var(--accent-line)] text-[var(--accent)]">
                                            you
                                        </span>
                                    )}
                                    {/* Inline role tag: click opens the role explainer card */}
                                    {(isHuman || isDead || isGameOver || (game.humanPlayerRole === GAME_ROLES.WEREWOLF && participant.role === GAME_ROLES.WEREWOLF)) && !participant.isGameMaster && !!participant.role && (
                                        <button
                                            type="button"
                                            onClick={() => setRoleCardFor({ role: participant.role!, own: participant.isHuman })}
                                            title={`What does the ${participant.role} do?`}
                                            className={`text-[9px] font-mono font-semibold uppercase tracking-[0.08em] px-1.5 py-0.5 rounded border cursor-pointer hover:brightness-125 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] transition-all duration-[120ms] ${
                                            participant.role === GAME_ROLES.WEREWOLF
                                                ? 'bg-[oklch(60%_0.13_25_/_0.12)] border-[oklch(60%_0.13_25_/_0.3)] text-[var(--werewolf-fg)]'
                                                : participant.role === GAME_ROLES.DOCTOR
                                                    ? 'bg-[oklch(60%_0.14_145_/_0.12)] border-[oklch(60%_0.14_145_/_0.3)] text-[oklch(65%_0.14_145)]'
                                                    : participant.role === GAME_ROLES.DETECTIVE
                                                        ? 'bg-[oklch(60%_0.10_70_/_0.12)] border-[oklch(60%_0.10_70_/_0.3)] text-[oklch(75%_0.10_70)]'
                                                        : participant.role === GAME_ROLES.MANIAC
                                                            ? 'bg-[oklch(60%_0.14_320_/_0.12)] border-[oklch(60%_0.14_320_/_0.3)] text-[oklch(65%_0.14_320)]'
                                                            : isDead
                                                                ? 'bg-transparent border-[var(--line-2)] text-[var(--fg-3)] opacity-85'
                                                                : 'bg-[var(--bg-2)] border-[var(--line-2)] text-[var(--fg-2)]'
                                        }`}>
                                            {participant.role}
                                        </button>
                                    )}
                                </div>
                                <div className="text-[11px] font-mono text-[var(--fg-2)]">
                                {isHuman ? (
                                    <span>Playing as you</span>
                                ) : participant.aiType ? (
                                    <button
                                        onClick={() => openModelDialog(participant.name, participant.aiType!, participant.enableThinking)}
                                        className={`hover:text-[var(--fg-0)] transition-colors duration-[120ms] text-left ${!areControlsEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                                        title="Click to change AI model"
                                        disabled={!areControlsEnabled}
                                    >
                                        {getModelDisplayName(participant.aiType!)}
                                    </button>
                                ) : null}
                            </div>
                            </div>{/* end flex-1 column */}
                            {participant.cost !== undefined && participant.cost > 0 && (
                                <span className="text-[11px] font-mono text-[var(--fg-3)] flex-shrink-0 self-center tabular-nums">
                                    ${participant.cost.toFixed(4)}
                                </span>
                            )}
                            </div>{/* end avatar row */}
                        </li>
                        );
                    })}
                </ul>
            </div>

            {/* Join the Discord — pinned at the bottom of the sidebar */}
            <a
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                title="Join the Werewolf AI Discord"
                className="flex-shrink-0 flex items-center gap-[9px] mt-3 px-3 py-[9px] rounded-[var(--radius-md)] border border-[var(--line-2)] bg-[var(--bg-1)] text-[var(--fg-1)] text-[12.5px] font-medium hover:bg-[var(--accent-soft)] hover:border-[var(--accent-line)] hover:text-[var(--fg-0)] transition-all duration-[130ms]"
            >
                <DiscordIcon className="w-[17px] h-[17px] flex-shrink-0 text-[var(--accent)]" />
                <span>Join the Discord</span>
            </a>
        </>
    );

    // The Host stands by in the queue panel (the lobby's figure; the line is the floor): one
    // of his two standing pictures, the same one for a whole day of a game.
    const queueHost = (
        <div aria-hidden className="relative isolate mx-auto mb-4 w-[190px] h-[236px] border-b border-[var(--line-2)]">
            <HostFigure pose={pickStandingPose(`${game.id}:${game.currentDay}`)} className="host-glow-sm absolute -z-10 h-[224px] left-1/2 -translate-x-1/2 bottom-0" />
        </div>
    );

    // Right panel content (queue info only, no game controls since those moved to chat)
    const rightPanelContent = (
        // Design: queue body scrolls, action buttons live in a footer pinned to
        // the panel's bottom edge.
        <div className="flex flex-col flex-1 min-h-0">
            <div className="flex-grow overflow-auto hide-scrollbar min-h-0">
            <h2 className="text-[15px] font-semibold text-[var(--fg-0)] mb-1">{queueInfo.title}</h2>
            <p className="text-[12px] text-[var(--fg-2)] mb-3">{queueInfo.description}</p>
            {queueInfo.subtitle && (
                <p className="text-[11px] text-[var(--fg-3)] mb-3">{queueInfo.subtitle}</p>
            )}

            {queueInfo.items.length > 0 ? (
                <ul className="space-y-1.5">
                    {queueInfo.items.map((item, index) => {
                        const isCurrent = item === queueInfo.currentItem;
                        return (
                        <li
                            key={index}
                            className={`text-[13px] px-3 py-2 rounded-[var(--radius-md)] border transition-all duration-[120ms] ${
                                isCurrent
                                    ? 'bg-[var(--accent-soft)] border-[var(--accent-line)]'
                                    : 'bg-[var(--bg-2)] border-[var(--line-1)]'
                            }`}
                        >
                            <div className="flex items-center justify-between">
                                <span
                                    className={`text-[var(--fg-0)] ${isCurrent ? 'font-medium' : ''}`}
                                >
                                    {item}
                                    {item === game.humanPlayerName && <span className="text-[var(--fg-3)] ml-1">(You)</span>}
                                </span>
                                {isCurrent && (
                                    <span className="text-[10px] font-mono italic text-[var(--accent)]">{game.errorState ? 'paused' : 'replying...'}</span>
                                )}
                            </div>
                        </li>
                        );
                    })}
                </ul>
            ) : (
                <div className="text-center py-8">
                    {queueHost}
                    <p className="text-[13px] font-medium text-[var(--fg-1)] mb-1">Auto-discussion paused</p>
                    <p className="text-[12px] italic text-[var(--fg-2)]">Bots respond after you speak</p>
                </div>
            )}

            {queueInfo.showProgress && queueInfo.items.length > 0 && (() => {
                const isWelcome = game.gameState === GAME_STATES.WELCOME;
                const total = isWelcome ? game.bots.length : queueInfo.items.length;
                const completed = isWelcome ? (game.bots.length - queueInfo.items.length) : (queueInfo.currentItem ? queueInfo.items.indexOf(queueInfo.currentItem) : 0);
                const remaining = total - completed - (isWelcome ? 0 : 1);
                const progressPct = total > 0 ? ((completed + (isWelcome ? 0 : 1)) / total) * 100 : 0;

                return (
                    <div className="mt-3 pt-3 border-t border-[var(--line-1)]">
                        <div className="text-[11px] font-mono text-[var(--fg-2)] mb-1.5">
                            {game.errorState ? 'Paused' : remaining > 0 ? `${remaining} remaining` : 'Almost done'}
                        </div>
                        <div className="w-full bg-[var(--bg-3)] rounded-full h-1.5">
                            <div
                                className="bg-[var(--accent)] h-1.5 rounded-full transition-all duration-300"
                                style={{ width: `${progressPct}%` }}
                            ></div>
                        </div>
                    </div>
                );
            })()}

            {/* With speakers queued he stays, under the list, unless the list needs the room. */}
            {queueInfo.items.length > 0 && queueInfo.items.length <= 5 && <div className="pt-10">{queueHost}</div>}

            </div>{/* end scrollable queue body */}

            {/* Action footer — pinned to the panel's bottom (design .queue-footer) */}
            {(game.gameState === GAME_STATES.DAY_DISCUSSION || game.gameState === GAME_STATES.AFTER_GAME_DISCUSSION) && game.gameStateProcessQueue.length === 0 && (
                <div data-hint="talk" className="flex-shrink-0 mt-3 pt-3 border-t border-[var(--line-1)]">
                    <button
                        className={`w-full px-3 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms] flex items-center justify-center gap-2 ${!areControlsEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                        onClick={() => { retireHelperHint(game.id, HINT_TALK_WITHOUT_TYPING); openModal('botSelection'); }}
                        disabled={!areControlsEnabled}
                        title="Manually select which bots should respond"
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v6M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8"/>
                            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>
                        </svg>
                        Select Bots Manually
                    </button>
                    {/* Same action as the composer's "Go on" button */}
                    <button
                        className={`w-full mt-2 px-3 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms] flex items-center justify-center gap-2 ${!areControlsEnabled || isKeepGoingLoading ? 'opacity-50 cursor-not-allowed' : ''}`}
                        onClick={handleKeepGoingAction}
                        disabled={!areControlsEnabled || isKeepGoingLoading}
                        title={`Let ${BOT_SELECTION_CONFIG.MIN}-${BOT_SELECTION_CONFIG.MAX} bots continue the conversation`}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="16 3 21 3 21 8"/>
                            <line x1="4" y1="20" x2="21" y2="3"/>
                            <polyline points="21 16 21 21 16 21"/>
                            <line x1="15" y1="15" x2="21" y2="21"/>
                            <line x1="4" y1="4" x2="9" y2="9"/>
                        </svg>
                        Select Bots Automatically
                    </button>
                    {game.gameState === GAME_STATES.DAY_DISCUSSION && !joinedPlayer && (
                        <button
                            data-hint="vote"
                            className={`w-full mt-2 px-3 py-2 text-[13px] font-medium rounded-[var(--radius-md)] border transition-all duration-[120ms] flex items-center justify-center gap-2 ${
                                voteUrgency.isUrgent
                                    ? 'bg-[var(--danger)] border-[var(--danger)] text-white hover:brightness-110 animate-pulse'
                                    : voteUrgency.isWarning
                                        ? 'bg-[oklch(75%_0.10_65)] border-[oklch(75%_0.10_65)] text-[var(--bg-0)] hover:brightness-110'
                                        : 'bg-[var(--bg-3)] border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)]'
                            } ${!areControlsEnabled || isKeepGoingLoading || !voteUrgency.canVote ? 'opacity-50 cursor-not-allowed' : ''}`}
                            onClick={() => setVoteConfirmOpen(true)}
                            disabled={!areControlsEnabled || isKeepGoingLoading || !voteUrgency.canVote}
                            title={voteTitle}
                        >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <polyline points="9 11 12 14 22 4"/>
                                <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
                            </svg>
                            Vote
                            <span className="text-[11px] tabular-nums opacity-60">{voteUrgency.progressPct}%</span>
                            {(voteUrgency.isUrgent || voteUrgency.isWarning) && '⚠️'}
                        </button>
                    )}
                </div>
            )}
        </div>
    );

    const pageBackdropUrl = getSceneUrl(game, 'welcome');
    const isNightPhase = game.gameState === GAME_STATES.NIGHT
        || game.gameState === GAME_STATES.NIGHT_RESULTS
        || game.gameState === GAME_STATES.NIGHT_IMPRESSION;

    if (seatGone) {
        return (
            <div className="flex flex-1 items-center justify-center h-full px-4 text-[var(--fg-0)]">
                <div role="alert" className="max-w-[420px] w-full p-5 rounded-[var(--radius-lg)] border border-[var(--line-2)] bg-[var(--bg-1)] text-center">
                    <div className="text-[16px] font-semibold">You are no longer in this game</div>
                    <div className="text-[13px] mt-2 text-[var(--fg-1)]">
                        {joinedPlayer
                            ? 'Your place at the table was given back to a bot. The game goes on without you.'
                            : 'This game was removed.'}
                    </div>
                    <button className={`${btnFlowSecondary} mt-4`} onClick={handleExitGame}>Back to my games</button>
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col lg:flex-row text-[var(--fg-0)] h-full">
            {/* Fixed edge drawer toggle buttons (mobile/tablet only) */}
            <button
                className="fixed left-0 top-1/2 -translate-y-1/2 z-40 lg:hidden bg-[var(--bg-1)] border border-[var(--line-2)] rounded-r-lg p-2 shadow-subtle"
                onClick={() => setMobilePanel('players')}
                aria-label="Open players panel"
            >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--fg-1)]">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                    <circle cx="9" cy="7" r="4"/>
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87"/>
                    <path d="M16 3.13a4 4 0 0 1 0 7.75"/>
                </svg>
            </button>
            <button
                className="fixed right-0 top-1/2 -translate-y-1/2 z-40 lg:hidden bg-[var(--bg-1)] border border-[var(--line-2)] rounded-l-lg p-2 shadow-subtle"
                onClick={() => setMobilePanel('status')}
                aria-label="Open status panel"
            >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--fg-1)]">
                    <line x1="8" y1="6" x2="21" y2="6"/>
                    <line x1="8" y1="12" x2="21" y2="12"/>
                    <line x1="8" y1="18" x2="21" y2="18"/>
                    <line x1="3" y1="6" x2="3.01" y2="6"/>
                    <line x1="3" y1="12" x2="3.01" y2="12"/>
                    <line x1="3" y1="18" x2="3.01" y2="18"/>
                </svg>
            </button>

            {/* Left column - Game info and participants (desktop only) */}
            <div className="hidden lg:flex lg:w-1/5 lg:flex-col lg:h-full lg:overflow-auto hide-scrollbar">
                {leftPanelContent}
            </div>

            {/* Center - Chat */}
            {/* No horizontal padding here: GameChat pads its sections itself so
                the composer strip can span the full column width. */}
            <div className={`game-stage ${isNightPhase ? 'stage-night' : ''} relative isolate flex-1 min-w-0 min-h-0 flex flex-col`}>
                {/* Thematic backdrop behind the CHAT ONLY: the game's welcome
                    scene (when generated) with phase-reactive drifting fog on
                    top; side panels keep the plain background. `isolate` keeps
                    the -z layer inside this stacking context, above the app
                    background but below the chat content. */}
                {/* Inset horizontally on desktop so the image doesn't touch the
                    side panels; rounded to read as a framed stage. */}
                <div aria-hidden className="game-stage-ground absolute inset-y-0 inset-x-0 lg:inset-x-4 -z-10 pointer-events-none overflow-hidden lg:rounded-[var(--radius-xl)]">
                    {pageBackdropUrl && (
                        <>
                            {/* eslint-disable-next-line @next/next/no-img-element -- authed dynamic route */}
                            <img
                                src={pageBackdropUrl}
                                alt=""
                                className="game-backdrop-img w-full h-full object-cover blur-[5px] scale-105"
                            />
                            <div
                                className="absolute inset-0"
                                style={{background: 'linear-gradient(to bottom, color-mix(in srgb, var(--bg-0) 45%, transparent), transparent 30%, transparent 65%, color-mix(in srgb, var(--bg-0) 55%, transparent))'}}
                            />
                        </>
                    )}
                    {/* The scene itself, sharp, as a strip across the top of the stage (the place
                        by day, its night view at night), fading down into the blurred wash.
                        GameChat leaves the room under its header. */}
                    {pageBackdropUrl && (
                        <>
                            {/* eslint-disable-next-line @next/next/no-img-element -- authed dynamic route */}
                            <img
                                key={isNightPhase ? 'night' : 'day'}
                                src={(isNightPhase && getSceneUrl(game, 'night')) || pageBackdropUrl}
                                alt=""
                                className="stage-banner absolute top-0 inset-x-0 w-full h-[132px] lg:h-[196px] object-cover"
                                onError={event => { event.currentTarget.style.display = 'none'; }}
                            />
                            <div className="stage-banner-scrim absolute top-0 inset-x-0 h-[72px]" />
                        </>
                    )}
                    <div className={`fogfield ${isNightPhase ? '' : 'fog-day'}`}>
                        <div className="fog" />
                        <div className="fog" />
                    </div>
                    <div className="fog-horizon" />
                </div>
                {/* Only the host's screen runs the table: when the host has been away for a
                    while, any other player can take it over (docs/plan-multiplayer.md, "E"). */}
                {joinedPlayer && hostGone && !isGameOver && !isGuestPlayer && !seatGone && (
                    <div role="status" className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 lg:px-7 py-2 border-b border-[var(--warn-line)] bg-[var(--warn-soft)] text-[13px] text-[var(--warn-fg)]">
                        <span className="flex-1 min-w-[200px]">
                            {game.table?.hostCharacter ?? 'The host'} runs this game and has been away for a while. The game waits until somebody runs it.
                        </span>
                        {takeoverError && <span className="text-[12px]">{takeoverError}</span>}
                        <button type="button" onClick={handleTakeOver} disabled={takingOver} className={`${btnGhost} ${takingOver ? 'opacity-50 cursor-not-allowed' : ''}`}>
                            {takingOver ? 'Taking over…' : 'Take over as host'}
                        </button>
                    </div>
                )}
                <GameChat
                    gameId={game.id}
                    game={game}
                    onAvatarClick={setCharacterCardFor}
                    driving={driving}
                    isOwner={isOwner}
                    onGameChange={patch => setGame(prev => ({ ...prev, ...patch }))}
                    onUpdateVoice={isGuestPlayer ? undefined : updateCharacterVoice}
                    playIntro={playStarterIntro}
                    runGameAction={runGameAction}
                    onGameStateChange={applyActionResult}
                    pendingMessages={pendingMessages}
                    onPendingMessagesConsumed={() => setPendingMessages([])}
                    clearNightMessages={clearNightMessages}
                    onErrorHandled={handleErrorCleared}
                    onRetryBotSelection={handleKeepGoingAction}
                    onRetryWithModel={(failedName?: string) => {
                        // failedName may be a role name during NIGHT (hidden roles) or
                        // missing entirely — the server resolves the actual target from
                        // the persisted error state, so an empty model here is fine.
                        const currentModel = failedName === 'Game Master'
                            ? game.gameMasterAiType
                            : game.bots.find(b => b.name === failedName)?.aiType;
                        // Capitalize lowercase night role names ("doctor") for the dialog header.
                        const displayName = failedName ? failedName.charAt(0).toUpperCase() + failedName.slice(1) : '';
                        // Mirrors the server's choice: a hidden role's night action is a one-shot retry.
                        const mode = isHiddenRoleRetry(game.gameState, failedName ?? '') ? 'retry-once' : 'retry';
                        openModelDialog(displayName, currentModel ?? '', undefined, mode);
                    }}
                    onReassignProvider={(providerKey: string) => {
                        setReassignProviderKey(providerKey);
                        openModelDialog(providerDisplayName(providerKey), '', undefined, 'reassign');
                    }}
                    isExternalLoading={isKeepGoingLoading}
                    retryNotice={retryNotice}
                    phaseControls={flowControlsElement}
                    chatControls={chatControlsElement}
                    onBeforeAction={() => { preActionGameRef.current = game; }}
                    cancelButton={cancelButtonElement}
                    skipVoteButton={skipVoteButtonElement ?? skipNightButtonElement}
                />
            </div>

            {/* Right column - Queue Info (desktop only). No overflow here: the
                queue body scrolls internally so the action footer stays pinned. */}
            <div className="hidden lg:flex lg:w-1/5 lg:flex-col lg:h-full lg:overflow-hidden">
                {rightPanelContent}
            </div>

            {/* Mobile drawer overlay */}
            {mobilePanel && (
                <div
                    className="fixed inset-0 z-50 lg:hidden"
                    onClick={() => setMobilePanel(null)}
                >
                    <div className="absolute inset-0 bg-[var(--overlay)]" />
                    <div
                        className={`absolute inset-y-0 w-80 max-w-[85vw] bg-[var(--bg-1)] border-[var(--line-1)] overflow-auto p-4 flex flex-col shadow-pop ${
                            mobilePanel === 'players' ? 'left-0 border-r' : 'right-0 border-l'
                        }`}
                        onClick={e => e.stopPropagation()}
                    >
                        <div className={`flex items-center justify-between mb-4 ${mobilePanel === 'status' ? 'flex-row-reverse' : ''}`}>
                            <h2 className="text-[15px] font-semibold text-[var(--fg-0)]">
                                {mobilePanel === 'players' ? 'Players & Info' : 'Game Status'}
                            </h2>
                            <button
                                className="p-2 rounded-[var(--radius-md)] hover:bg-[var(--bg-3)] text-[var(--fg-2)] transition-colors duration-[120ms]"
                                onClick={() => setMobilePanel(null)}
                            >
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <line x1="18" y1="6" x2="6" y2="18"/>
                                    <line x1="6" y1="6" x2="18" y2="18"/>
                                </svg>
                            </button>
                        </div>
                        {mobilePanel === 'players' ? leftPanelContent : rightPanelContent}
                    </div>
                </div>
            )}

            {/* Character card (click on any avatar) */}
            {characterCardFor && (
                <CharacterCard
                    key={characterCardFor}
                    game={game}
                    name={characterCardFor}
                    onClose={() => setCharacterCardFor(null)}
                    isOwner={isOwner}
                    onGameChange={patch => setGame(prev => ({ ...prev, ...patch }))}
                    onSelectVariant={selectAvatarVariant}
                    onReframe={reframeAvatar}
                    // A guest cannot change voices or voice directions (the server refuses too).
                    onUpdateVoice={isGuestPlayer ? undefined : updateCharacterVoice}
                    onSpeakSample={async (text, sel) => { await ttsService.speakText(text, { voice: sel.voice, voiceStyle: sel.voiceStyle || undefined, voiceProvider: game.voiceProvider, gameId: game.id, source: 'audition' }); }}
                    onStopSample={() => ttsService.stopSpeaking()}
                    // Inviting a friend into a bot's place, or removing one, is the host's;
                    // a guest account cannot share a game.
                    footer={isOwner && !isGuestPlayer ? <SeatPanel game={game} name={characterCardFor} onGame={applySeatChange} /> : undefined}
                />
            )}

            {billOpen && game.table?.shared && (
                <BillDialog game={game} canEdit={isOwner} onGame={applySeatChange} onClose={() => setBillOpen(false)} />
            )}

            {/* Role explainer card: first open of a fresh game, or a role tag click */}
            {roleCardFor && (
                <RoleCard role={roleCardFor.role} own={roleCardFor.own} onClose={closeRoleCard} language={game.language} />
            )}

            {/* Model Selection Dialog */}
            <ConfirmModal
                isOpen={voteConfirmOpen}
                title="Start the vote?"
                message="This ends the day's discussion. Everyone votes on who to eliminate, and there is no going back to talking."
                confirmLabel="Start voting"
                confirmVariant="accent"
                onConfirm={handleVoteAction}
                onCancel={() => setVoteConfirmOpen(false)}
            />
            <ModelSelectionDialog
                onClose={() => {
                    closeModal('modelSelection');
                    setSelectedBot(null);
                    setModelDialogMode('change');
                    setReassignProviderKey(null);
                }}
                onSelect={modelDialogMode === 'retry' || modelDialogMode === 'retry-once' ? handleRetryWithModel : modelDialogMode === 'reassign' ? handleReassignProvider : handleModelUpdate}
                mode={modelDialogMode}
                blockedProviders={game.providerBlocks}
                currentModel={selectedBot?.aiType || ''}
                botName={selectedBot?.name || ''}
                gameTier={game.createdWithTier}
                usageCounts={modelUsageCounts}
                starterGame={isStarterGame}
            />

            {/* Bot Selection Dialog */}
            <BotSelectionDialog
                onClose={() => closeModal('botSelection')}
                onConfirm={handleManualBotSelection}
                bots={game.bots}
                dayActivityCounter={game.dayActivityCounter || {}}
                humanPlayerName={game.humanPlayerName}
            />
        </div>
    );
}
