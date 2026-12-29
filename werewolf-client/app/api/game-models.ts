import { VoiceProvider } from '@/app/ai/voice-config';
import type { TokenUsage } from '@hiper2d/ai-agents';

// Agent-facing core types moved to @hiper2d/ai-agents; re-exported here so the many
// existing '@/app/api/game-models' imports keep working unchanged.
export { MESSAGE_ROLE, DEFAULT_LOGGING_CONFIG, BotResponseError } from '@hiper2d/ai-agents';
export type {
    AIMessage,
    TokenUsage,
    ApiKeyMap,
    AgentLoggingConfig,
    LoggingConfig,
} from '@hiper2d/ai-agents';

export interface GameTokenUsage {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    totalCostUSD: number;
    botUsage: Record<string, TokenUsage>; // Bot name -> token usage
    gameMasterUsage: TokenUsage;
}

export type UserTier = 'free' | 'paid';

export const USER_TIERS = {
    FREE: 'free' as const,
    PAID: 'paid' as const,
};

export interface User {
    name: string;
    email: string;
    tier: UserTier;
    spendings?: UserMonthlySpending[];
    dailySpend?: UserDailySpend;
    voiceProvider?: VoiceProvider; // User's preferred TTS voice provider
    balance?: number; // USD balance for paid tier users
    /** Free credits left, USD (app/utils/credits.ts). Absent until the sign-up credit is decided. */
    credits?: number;
    /** Set the first time the account creates a game with the form: the lobby then stops offering the ready-made stories. */
    madeOwnGame?: boolean;
    stripeCustomerId?: string; // Stripe customer ID for paid tier users
}

/**
 * Spend in the CURRENT UTC day, overwritten (not appended) when the day rolls, so the
 * user doc stays O(1); history lives in `requestStats`. Shape is the ai-agents
 * `SpendLedger` (`period` = YYYY-MM-DD, `buckets` keyed by tier) plus `limitHits`, the
 * number of times the daily/monthly guard refused this user today — the only record
 * that a user was turned away.
 */
export interface UserDailySpend {
    period: string;
    totalUSD: number;
    buckets: Record<string, number>;
    limitHits?: number;
}

export interface UserMonthlySpending {
    period: string; // Format: YYYY-MM
    amountUSD: number; // Total spending (sum of all tiers, for backward compatibility)
    freeAmountUSD?: number; // Spending while on free tier
    // Legacy: spending recorded under the retired 'api' tier (bring-your-own-keys).
    // Read-only — preserved so old months still reconcile with amountUSD; never written
    // for new activity.
    apiAmountUSD?: number;
    paidAmountUSD?: number; // Spending while on paid tier (from balance)
}

export interface GamePreview {
    name: string;
    theme: string;
    description: string;
    // Optional free-text art direction for every generated image of this game
    // (avatars, the welcome/night scenes, mid-game illustrations). Never used
    // by story/LLM prompts — see app/utils/art-style.ts.
    artStyle?: string;
    // Voice set the cast is drawn from (picked on the form). Absent = the user's stored preference.
    voiceProvider?: VoiceProvider;
    playerCount: number;
    werewolfCount: number;
    specialRoles: string[];
    humanPlayerRole?: string; // Desired role for the human player ('random' or a GAME_ROLES value)
    gameMasterAiType: string;
    playersAiType: string | string[];
    // False/absent = bots keep day replies to 1–2 sentences; true = the looser
    // 2–4 sentence style for players who enjoy reading longer discussions.
    longReplies?: boolean;
    // How bots relate to their characters — see GAME_MODES. Absent = roleplay (the default).
    gameMode?: GameMode;
    // The language the game is played in (ISO 639-1, see app/ai/game-language.ts). Absent = English.
    language?: string;
}

/**
 * How a bot relates to its character.
 * - roleplay (default): the bot IS the character. Its loyalties, grudges and in-world
 *   reasoning decide whom it trusts and votes for, alongside game evidence.
 * - tactical: the character is a persona over a strategist. Only game evidence (votes,
 *   contradictions, claims) may drive suspicion; stories are flavor.
 */
export const GAME_MODES = {
    ROLEPLAY: 'roleplay',
    TACTICAL: 'tactical',
} as const;
export type GameMode = typeof GAME_MODES[keyof typeof GAME_MODES];
export const DEFAULT_GAME_MODE: GameMode = GAME_MODES.ROLEPLAY;

export interface BotPreview {
    name: string;
    story: string;
    playerAiType: string;
    gender: 'male' | 'female';
    voice: string;
    voiceStyle?: string; // Voice direction, e.g. "sly and playful, a smile in the voice"
    voiceInstructions?: string; // Legacy: detailed voice instructions (OpenAI format)
    playStyle: string;
    visualDescription?: string; // Appearance only — the portrait/illustration reference (absent on legacy games)
    enableThinking?: boolean;
}

export interface GamePreviewWithGeneratedBots extends GamePreview {
    scene: string;
    bots: BotPreview[];
    voiceProvider: VoiceProvider; // TTS provider for this game
    gameMasterVoice: string;
    gameMasterVoiceStyle?: string; // Style instruction for Game Master
    gameMasterVoiceInstructions?: string; // Legacy: detailed voice instructions
    gameMasterThinking?: boolean;
    tokenUsage?: any; // Token usage from preview generation
    /** Set when the content screen judged the typed art style as something the image model would
     * refuse: `artStyle` comes back empty and the form shows this line under the field. */
    artStyleNotice?: string;
    // Paid tier only: attach the illustration set drawn on the preview page
    // (see AvatarDraft). The version the client last saw — createGame adopts
    // the draft only when it still matches; AVATAR_DRAFT_IN_PROGRESS means the
    // set is still being drawn and should be adopted when it lands.
    avatarDraftVersion?: number;
    /** Client-side only: what the player changed on the preview page before Create (names,
     * stories, details, opening story), counted for the `game_created` feature event.
     * Never stored on the game. See app/games/newgame/preview-edits.ts. */
    edits?: {editedNames: number; editedStories: number; editedDetails: number; editedScene: boolean};
}

/**
 * Paid-tier illustration set drawn on the new-game preview page, before a game
 * exists. One draft per user (doc id derived from the email), living in
 * avatarDrafts/{draftId} with the same `avatars` / `avatarVariants`
 * subcollections a game has, so createGame can copy it over verbatim.
 */
export interface AvatarDraft {
    ownerEmail: string;
    status: 'generating' | 'ready' | 'failed';
    // Bumped every time a set lands. The preview page sends it back with
    // createGame so a draft that changed underneath (another tab) isn't
    // silently attached to a game it wasn't drawn for.
    version: number;
    // Portrait keys the set was drawn for: sanitized bot + human names and the
    // GM key. createGame adopts the draft only when the game's keys match
    // exactly — a renamed character would otherwise get a stranger's face.
    keys: string[];
    // The sanitized art style the set was drawn in (absent = no style given).
    // Part of the match like the keys: a set drawn in another style is not
    // attached to a game that will draw everything else in the new one.
    artStyle?: string;
    avatarVariants: Record<string, AvatarVariantEntry>;
    avatarVersions: Record<string, number>;
    hasScene: boolean;
    // Coarse progress for the preview page: the portrait grid and the scene
    // pair are drawn in parallel and each lands as a whole.
    stages: { portraits: boolean; scene: boolean };
    generatingAt: number | null;
    // Everything billed for this draft so far; moves into the game's cost
    // totals on adoption. Billing itself happens at draw time, never again.
    totalCostUSD: number;
    error?: string;
}

/** What the preview page sees of its draft (plain, serializable). */
export type AvatarDraftState = Pick<AvatarDraft, 'status' | 'version' | 'keys' | 'artStyle' | 'avatarVariants' | 'avatarVersions' | 'hasScene' | 'stages' | 'error'>;

/** What the preview page sends to draw a set: the same character facts the
 * in-game generator reads off a Game. Names are sanitized server-side. */
export interface AvatarDraftSpec {
    theme: string;
    description: string;
    artStyle?: string;
    humanPlayerName: string;
    bots: { name: string; gender: 'male' | 'female'; story: string; visualDescription?: string }[];
}

export const AVATAR_DRAFTS_COLLECTION = 'avatarDrafts';
// avatarDraftVersion sentinel: the set is still being drawn — adopt it when it lands.
export const AVATAR_DRAFT_IN_PROGRESS = 0;

/**
 * Role-specific knowledge stored by bots with special roles.
 * Each role processor populates its own section after night actions.
 * This provides structured data that bots can reference in their summaries.
 */
export interface DetectiveInvestigation {
    day: number;
    target: string;
    isEvil: boolean; // True for werewolf AND maniac — detective can't distinguish them
    success?: boolean; // False if investigation was blocked/failed (default: true)
    actionType?: 'investigate' | 'kill'; // Whether this was an investigation or kill action
}

export interface DoctorProtection {
    day: number;
    target: string;
    success?: boolean; // False if protection was blocked/failed (default: true)
    savedTarget?: boolean; // True if protected player was actually targeted by werewolves
    actionType?: 'protect' | 'kill';  // Whether this was a protection or kill action
}

export interface ManiacAbduction {
    day: number;
    target: string;
    success: boolean;
    maniacDied?: boolean;  // If true, victim died with maniac
}

// The pack's attack for one night. `failed` covers every block that isn't the
// doctor (only an abduction, under the rules) — the cause is deliberately not
// recorded so the pack's prompt never mentions the maniac.
export interface WerewolfAttack {
    day: number;
    target: string;
    outcome: 'killed' | 'survived' | 'failed';
}

export interface RoleKnowledge {
    // Detective-specific: history of investigations
    investigations?: DetectiveInvestigation[];
    // Doctor-specific: history of protections
    protections?: DoctorProtection[];
    // Maniac-specific: history of abductions
    abductions?: ManiacAbduction[];
    // Werewolf-specific: the pack's attack history (same record on every werewolf)
    attacks?: WerewolfAttack[];
    // Extensible: future roles can add their own fields here
    [key: string]: any;
}

/** A bot's own notes for one day, written at the end of that day's night. */
export interface BotDaySummary {
    day: number;
    summary: string;
}

export interface Bot {
    name: string;
    story: string;
    role: string;
    isAlive: boolean;
    aiType: string;
    gender: 'male' | 'female';
    voice: string;
    voiceStyle?: string; // Voice direction, e.g. "sly and playful, a smile in the voice"
    voiceInstructions?: string; // Legacy: detailed voice instructions (OpenAI format)
    playStyle: string;
    visualDescription?: string; // Appearance only — the portrait/illustration reference (absent on legacy games)
    eliminationDay?: number; // Track which day this bot was eliminated (undefined if alive)
    personalSummaries?: BotDaySummary[]; // The bot's own end-of-day notes, one entry per day, append-only
    summary?: string; // @deprecated Legacy (before 2026-11-12): one consolidated summary rewritten each day; frozen and still shown
    daySummaries?: string[]; // @deprecated Legacy: array of summaries for backward compatibility
    enableThinking?: boolean;
    tokenUsage?: TokenUsage; // Track token usage for this bot
    roleKnowledge?: RoleKnowledge; // Structured role-specific knowledge (investigations, protections, etc.)
    // VIEW ONLY (app/utils/game-view.ts): this character is played by a person. On the
    // stored game that is said by `game.seats` alone (app/utils/cast.ts).
    human?: boolean;
}

export interface IndividualVote {
    voter: string;
    target: string;
    reason: string;
    order: number; // 1-based position in voting order
}

export interface VotingDayResult {
    day: number;
    voteCounts: Record<string, number>; // e.g., { "Alice": 3, "Bob": 2 }
    votes?: IndividualVote[]; // Individual votes in order (optional for backward compat)
    eliminatedPlayer: string | null;
    eliminatedPlayerRole: string | null;
}

export interface NightNarrativeResult {
    day: number;
    narrative: string; // The atmospheric GM story from night results
    // @deprecated No longer written or read. Older games carry a per-night factual
    // event list here; it leaked secret actions (the maniac's target) to every bot.
    events?: Array<{ order: number; role: string; description: string }>;
}

export interface DayDiscussionSummary {
    day: number;
    summary: string; // GM-generated summary of the day's discussion
}

/**
 * One entry of the GM's rolling plot memory ("the chronicle"). Written by the
 * night-results call each night: a few sentences capturing where the main plot
 * stands, including the state of the current narrative twist. Replay-safe: a
 * replayed night overwrites its own day's entry.
 */
export interface StoryChapter {
    day: number;
    summary: string;
}

/** A human's place at the table (docs/plan-multiplayer.md, "B. Seats"). */
export interface GameSeat {
    email: string;       // the account
    character: string;   // the character it plays
    payer: boolean;      // checked in the host's "who splits the bill" list
    spent?: boolean;     // nothing left on the account, so the others pay, as last found by the table's check (app/api/table-bill.ts)
    joinedAt: number;
    lastMessageAt?: number; // the send cooldown (SEND_COOLDOWN_MS in app/utils/cast.ts)
}

export interface Game {
    id: string;
    description: string;
    theme: string;
    artStyle?: string; // Player-supplied art direction for image generation (locked at creation)
    werewolfCount: number;
    specialRoles: string[];
    // Locked at creation. False/absent = bots keep day replies to 1–2 sentences;
    // true = the looser 2–4 sentence style.
    longReplies?: boolean;
    // Locked at creation. Absent on games created before the setting existed — those
    // were played under the tactical prompt, so gameFromFirestore defaults them to tactical.
    gameMode?: GameMode;
    // Locked at creation. ISO 639-1 code (app/ai/game-language.ts); absent on games from before
    // the setting = English. The prompts carry it; the fixed lines come from the static locale
    // for it (app/ai/game-text).
    language?: string;
    // LEGACY (games created 2026-10-28..30): the fixed lines as a model translated them per
    // game. Read as a fallback by gameText() only; never written anymore.
    gameText?: Record<string, string>;
    gameMasterAiType: string;
    voiceProvider?: VoiceProvider; // The game's voice set, picked on the form and fixed at creation (voice ids belong to it)
    gameMasterVoice: string;
    gameMasterVoiceStyle?: string; // Style instruction for Game Master
    gameMasterVoiceInstructions?: string; // Legacy: detailed voice instructions
    story: string;
    bots: Bot[];
    humanPlayerName: string;
    humanPlayerRole: string;
    humanPlayerIsAlive?: boolean; // Whether the human is still alive. Optional for legacy games (treated as alive when absent)
    currentDay: number;
    gameState: string;
    gameStateParamQueue: Array<string>; // some states require a queue of params, usually bot names
    gameStateProcessQueue: Array<string>; // some states need to keep intermediate results
    errorState?: SystemErrorMessage | null; // Persistent error state stored in the game object
    // One-shot model override set by "Retry with different model" on the error banner —
    // only for a bot's failed NIGHT action (see retry-model.ts). Applies to that bot's next
    // AI request only, then is consumed; the stored aiType stays, so the retry doesn't
    // reveal the hidden role via a model change in the players list. Every other retry
    // switches the player's model permanently and never sets this.
    modelOverride?: { botName: string; model: string; enableThinking?: boolean } | null;
    // One-shot "why the last attempt failed" line, set when the user presses Retry and consumed
    // by the next AI call for that actor. Same lifecycle as modelOverride. Never set by
    // "Retry with different model".
    retryHint?: { botName: string; hint: string } | null;
    // Providers whose content filter refused this game's story; see ProviderBlock. Survives
    // Retry and error clearing. Empty for games that never hit a refusal.
    providerBlocks?: Record<string, ProviderBlock>;
    // Providers whose block was lifted ONCE because a message was hidden after their refusal
    // (app/utils/content-hide.ts). A refusal from a provider listed here writes a final block.
    providerSecondChances?: Record<string, ProviderBlock & { liftedAt: number }>;
    // View only: what this seat may do about a refusal the game is stopped on (which messages
    // are marked as a likely cause, whether hiding one retries the same model). See
    // `refusalHelpFor` in app/utils/content-hide.ts.
    refusalHelp?: { suspects: string[]; retryOnHide: boolean };
    // Image-model refusals (a safety block on the portrait sheet, a reroll, a scene or an
    // illustration), appended by recordImageRefusal (app/utils/image-refusals.ts). The content
    // screen's image probabilities are read against these; the logs alone keep three days.
    imageRefusals?: ImageRefusal[];
    nightResults?: Record<string, { target: string; actionType?: string; narrativeHint?: string }>; // Dynamic night results for each role that has night actions
    previousNightResults?: Record<string, { target: string; actionType?: string; narrativeHint?: string }>; // Previous night's results for reference
    messageCounter?: number; // Counter for generating incremental message IDs
    dayActivityCounter?: Record<string, number>; // Track number of messages each bot has sent during current day
    gameMasterTokenUsage?: TokenUsage; // Track token usage for the Game Master only
    totalGameCost?: number; // Total cost in USD for all AI calls in this game (bots + game master)
    totalImagesCost?: number; // Portion of totalGameCost spent on image generation (avatars, scenes, mid-game illustrations)
    createdAt?: number; // UTC timestamp when the game was created
    expireAt?: any; // Firestore Timestamp for TTL auto-deletion (30 days after creation)
    ownerEmail: string; // Email of the user who created this game: it owns it (the list, deleting it, its tier)
    // A shared game whose table another seat runs after a HOST TAKEOVER (app/api/seat-actions.ts).
    // Absent: the owner is the host. Read it through `hostEmailOf` (app/utils/cast.ts) only.
    // Server only: an email, and `viewGameAs` drops it.
    hostEmail?: string;
    // The human places of a SHARED game, keyed by the account's Firebase uid. Absent on a
    // solo game, which has one seat derived from `ownerEmail` (app/api/game-seats.ts).
    // Server only: carries emails, and `viewGameAs` drops it.
    seats?: Record<string, GameSeat>;
    // Links the host made for a bot's place, by token (app/api/seat-actions.ts). In a view:
    // the host's only.
    seatInvites?: Record<string, { character: string; createdAt: number }>;
    // VIEW ONLY (app/utils/game-view.ts): is this game played by several people, and is
    // the viewer its host? The host's screen runs the table; the others' never do.
    // `hostCharacter`: who runs the table now (the page reads their presence to offer a takeover).
    // `bill`: the characters who share the cost of the table's AI, and the living ones the
    // host took off it (`off`), and `spent`: those with nothing left, who play on while the
    // others pay (app/utils/bill.ts). Names only.
    table?: { shared: boolean; host: boolean; hostCharacter?: string; bill?: { payers: string[]; off: string[]; spent: string[] } };
    createdWithTier: UserTier; // Store the user's tier at the time the game was created
    // Set on a game created from a starter template (app/utils/starter-games.ts): the
    // pre-built first game. Such a game is held to the cheapest model group, has no rewinds
    // and no portrait redraws (docs/plan-growth-roadmap.md, "Limits in starter games").
    starterTemplateId?: string;
    /** A starter game's day picture: the template's story picture n, 0 = its art style's own scene. */
    starterPicture?: number;
    // The template's pre-recorded voice clips this game may play instead of calling the
    // voice model (opening story, introductions): clip key → the voice it was read in.
    starterClips?: Record<string, {voice: string; version: number; lang?: string}>;
    // On-screen hints that say what the player can do next. On for starter games.
    helperMode?: boolean;
    votingHistory?: VotingDayResult[]; // History of voting results for each day
    nightNarratives?: NightNarrativeResult[]; // GM night result narratives for each night
    storyChapters?: StoryChapter[]; // GM plot memory: one chapter per night, drives story continuity
    // Day-opening story written by the night-results call (nothing happens between the
    // night summary and the next morning, so both are generated together). Posted and
    // cleared when the new day begins; null/absent falls back to the static template.
    pendingDayOpening?: string | null;
    dayDiscussionSummaries?: DayDiscussionSummary[]; // GM-generated summaries of day discussions
    chatResetCounts?: Record<number, number>; // game day number → reset count. Informational only since the dollar cap replaced the reset limit (2026-09).
    // Themed avatar generation lifecycle. Absent on games created before the
    // feature — those never generate and keep the initial-letter avatars.
    // 'pending' (set at creation) → 'generating' → 'ready' | 'failed'.
    avatarsStatus?: 'pending' | 'generating' | 'ready' | 'failed';
    // Bumped on every (re)generation; getAvatarUrl appends it as ?v= so
    // immutable browser caching never serves a previous generation's images.
    avatarsVersion?: number;
    // Portrait candidates per avatar key. Every draw keeps its slices, so each
    // character carries alternates the owner flips through on the character
    // card (the preset mannequin is always one of the options). `n` = total
    // candidates ever drawn; only [first, n) still exist in the avatarVariants
    // subcollection (older ones are deleted past the cap, `first` absent = 0).
    // `sel` = which one is copied into avatars/{key} and is therefore what
    // every reader (chat, cinematic, illustration references) sees —
    // MANNEQUIN_VARIANT_INDEX means the preset sketch is shown instead.
    // Absent on games generated before variants existed = one candidate.
    // Since the portrait sheets ship (2026-09), every candidate also records
    // its framing on the sheet it was cut from (`framing`, keyed by candidate
    // index) and the mannequin may carry a custom framing on the preset sheet
    // (`mannequin`) — see AvatarVariantEntry.
    avatarVariants?: Record<string, AvatarVariantEntry>;
    // Per-key cache-buster, bumped when that one portrait switches candidate.
    // A global avatarsVersion bump would re-download the whole cast for one
    // changed face. getAvatarUrl prefers this over avatarsVersion.
    avatarVersions?: Record<string, number>;
    // Owner-triggered full-set rerolls so far. Free-tier games get one.
    avatarRegenCount?: number;
    // When the in-flight reroll started, or null. Deliberately not
    // avatarsStatus: 'generating' would send the whole cast back to preset
    // sketches for the ~20s of a reroll (getAvatarUrl gates on status), so the
    // current portraits stay up instead. A timestamp rather than a flag so a
    // run killed mid-reroll (function timeout) can't lock the game out forever.
    avatarsRegeneratingAt?: number | null;
    oneTimeAbilitiesUsed?: {
        doctorKill?: boolean;  // True if doctor has used their one-time kill ability
        detectiveKill?: boolean; // True if detective has used their one-time kill ability
    };
    resolvedNightState?: {
        deaths: Array<{ player: string; role: string; cause: 'werewolf_attack' | 'doctor_kill' | 'detective_kill' | 'maniac_collateral' }>;
        abductedPlayer: string | null;
        detectiveResult: { target: string; isEvil: boolean; success: boolean } | null;
        actionsPrevented: Array<{ role: string; reason: 'abduction' | 'death' | 'doctor_save'; player: string | null; }>;
    } | null;
    // The four below exist only on a game cut for a browser (app/utils/game-view.ts); the
    // stored game and the game server code works on never carry them.
    /** This is one player's view: roles they may not know are blank. Never view it again. */
    isView?: true;
    /** The result on screen has decided the game (the page offers to end it). */
    pendingGameOver?: { reason?: string } | null;
    /** How many roles act at night: the progress bar's total. */
    nightRoleTotal?: number;
    /** The stamp of the change this view shows (app/api/game-live.ts): a page knows its own change by it. */
    pulse?: number;
    /**
     * A free account past 80% of its day or month (app/utils/host-spend-notice.ts): attached
     * to an action's answer by `responseForSession` for the account that asked, never stored.
     */
    freeSpend?: { window: 'day' | 'month'; spentUSD: number; limitUSD: number } | null;
}

export const GAME_ROLES = {
    DOCTOR: 'doctor',
    DETECTIVE: 'detective',
    WEREWOLF: 'werewolf',
    VILLAGER: 'villager',
    MANIAC: 'maniac'
} as const;

// Sentinel for "let the backend pick the human player's role at random".
export const RANDOM_ROLE = 'random';

/**
 * The day's discussion ends in an automatic vote once this many messages have been said:
 * alive players x AUTO_VOTE_COEFFICIENT, plus AUTO_VOTE_SMALL_TABLE_EXTRA for every player
 * the table is short of AUTO_VOTE_FULL_TABLE (since 2026-11-29: at 8 players two messages
 * and their replies were three quarters of a day). 16 players: 56, 12: 42, 8: 38, 4: 34.
 * Use `autoVoteThreshold` (app/utils/discussion-progress.ts), never the numbers.
 */
export const AUTO_VOTE_COEFFICIENT = 3.5;
export const AUTO_VOTE_FULL_TABLE = 12;
export const AUTO_VOTE_SMALL_TABLE_EXTRA = 2.5;

/**
 * The player can start the vote only once this share of the day's discussion (the
 * auto-vote threshold above) has been said. Since 2026-11-26: a vote on the first message
 * skips the game. Enforced by the Vote buttons, not by the server.
 */
export const MIN_VOTE_PROGRESS_PCT = 50;

/**
 * Configuration for how many bots the Game Master should select to respond
 * Used in bot selection prompts and Zod schema validation
 */
/** A game always has at least two werewolves. */
export const MIN_WEREWOLVES = 2;

/**
 * The most werewolves a table can hold: under half the players (werewolves win at parity,
 * so half would be a lost game at the first night), and never more than the seats left
 * after the special roles. Never below MIN_WEREWOLVES (the lobby is 8–16 players, so the
 * floor only matters for tiny test tables; createGame still refuses roles that don't fit).
 * Shared by the new-game form and createGame's validation.
 */
export function maxWerewolvesFor(playerCount: number, specialRoleCount: number): number {
    const underHalf = Math.floor(playerCount / 2) - 1;
    const seatsLeft = playerCount - specialRoleCount;
    return Math.max(MIN_WEREWOLVES, Math.min(underHalf, seatsLeft));
}

export const BOT_SELECTION_CONFIG = {
    MIN: 1,
    MAX: 5
} as const;

/**
 * Free-tier limits — the DEFAULTS. The live values come from the Firestore doc
 * `config/limits` (see app/api/limits-actions.ts) so a cap can be changed during a
 * traffic spike without a deploy; these apply when the doc or a field is missing.
 *
 * The spend caps apply to ALL free-tier AI spend on platform keys — bot and Game
 * Master turns, previews, images, voice — with no exceptions: once a UTC day's (or
 * month's) free spend reaches the cap, every further spending call is refused until
 * the window resets. Paid tier is exempt; its prepaid balance is the limit.
 */
export const FREE_TIER_LIMITS = {
    GAMES_PER_CALENDAR_DAY: 5,
    DAILY_SPEND_USD: 5,
    MONTHLY_SPEND_USD: 20,
    // Platform-wide free-tier ceiling for one UTC day, across ALL free users combined.
    // The per-user caps above answer "how much can one account spend"; this answers
    // "how much can the platform lose in a day", which is the only question whose answer
    // cannot be changed by creating more accounts. Added 2026-09-13 after one user ran
    // four accounts (see docs/plan-user-spend-tracking-and-daily-cap.md).
    GLOBAL_DAILY_SPEND_USD: 40,
    // Per-BROWSER daily ceiling, metered on the device id (see device-actions.ts).
    // Shared by every account signed in from that browser, so a farm of accounts on one
    // machine draws down one budget instead of one each. Set to 0 to disable entirely.
    DEVICE_DAILY_SPEND_USD: 5,
    // Guest play (app/utils/guest.ts): what ONE guest may spend on their games (one per story), what all
    // guests together may spend in a UTC day, and whether a device that is already known
    // (a guest or an account was on it) is asked to sign in instead. Each is off at 0. A free game's median cost is $0.39 and a guest plays a
    // third of one, so the per-guest cap is room, not a target.
    // Raised from $1 / $5 on 2026-11-26 (Alex): a guest cannot redraw, retry or play past
    // night 1, so the trial is bounded by its shape and the caps are only a backstop.
    GUEST_SPEND_USD: 2,
    GUEST_GLOBAL_DAILY_SPEND_USD: 10,
    GUEST_ONCE_PER_DEVICE: 1,
    // Free credits (app/utils/credits.ts): an account gets SIGNUP_CREDIT_USD once instead of
    // the daily and monthly refill above, and DISCORD_CREDIT_USD once more through the
    // Discord claim. CREDITS_ON = 0 is the way back to the daily and monthly caps without a
    // deploy; the platform-wide daily ceiling and the games-a-day limit apply either way.
    CREDITS_ON: 1,
    // The starts (Alex, 2026-12-05; rule in `startingCredit`): a new account, an account
    // from before credits, a new account that played as a guest first (whatever the trial
    // cost), and an account whose browser cannot be matched (raised to its full start once
    // it is seen plainly). SIGNUP was 5 until then.
    SIGNUP_CREDIT_USD: 3,
    EXISTING_CREDIT_USD: 2,
    GUEST_SIGNUP_CREDIT_USD: 2,
    UNVERIFIABLE_CREDIT_USD: 1,
    DISCORD_CREDIT_USD: 5,
} as const;

/** Resolved free-tier limits (defaults overlaid with `config/limits`). */
export interface FreeTierLimits {
    gamesPerDay: number;
    dailySpendUSD: number;
    monthlySpendUSD: number;
    globalDailySpendUSD: number;
    deviceDailySpendUSD: number;
    guestSpendUSD: number;
    guestGlobalDailySpendUSD: number;
    guestOncePerDevice: number;
    /** 1: accounts play on one-time free credits. 0: the daily and monthly caps, as before. */
    creditsOn: number;
    signupCreditUSD: number;
    existingCreditUSD: number;
    guestSignupCreditUSD: number;
    unverifiableCreditUSD: number;
    discordCreditUSD: number;
}

/**
 * One browser's identity record (`devices/{deviceId}`). The id is minted server-side and
 * kept in BOTH an httpOnly cookie and localStorage, each restoring the other, so it
 * survives clearing either one alone (see device-actions.ts for why that matters).
 *
 * This is a soft signal on purpose. It is client-held, so it is defeated by an incognito
 * window; and a shared family or library computer is one device with several legitimate
 * users. It exists to make casual account-farming cost something, NOT as a security
 * boundary - the global cap is the boundary.
 */
export interface DeviceRecord {
    deviceId: string;
    createdAt: any;
    lastSeenAt: any;
    /** Emails seen signing in from this browser, newest last. Capped at DEVICE_USER_CAP. */
    users: string[];
    /** Most recent client IPs, newest last. Capped at DEVICE_IP_CAP. */
    ips: string[];
    /** Coarse geo from the edge, for the farm-clustering view only. */
    geo?: { country?: string; region?: string; city?: string; timezone?: string };
    dailySpend?: UserDailySpend;
}

export interface RoleConfig {
    name: string;
    nightActionOrder: number | null;  // null = no night action
    description: string;
    alignment: 'good' | 'evil'; // 'good' = villager team, 'evil' = werewolf team
    hasNightAction: boolean;  // Explicit flag for night action

    // UI text for night action modal
    actionTitle?: string;
    targetLabel?: string;
    messageLabel?: string;
    messagePlaceholder?: string;
    submitButtonText?: string;

    // One-time abilities config
    oneTimeAbilities?: {
        [abilityName: string]: {
            description: string;
            promptAddition: string;
        }
    };
}

export const ROLE_CONFIGS: Record<string, RoleConfig> = {
    [GAME_ROLES.MANIAC]: {
        name: 'Maniac',
        nightActionOrder: 0,  // Acts FIRST (before werewolves)
        description: 'Abducts one player for the night, blocking their actions and any actions targeting them',
        alignment: 'good',  // Wins with villagers
        hasNightAction: true,
        actionTitle: 'Choose who to abduct',
        targetLabel: 'Who do you want to abduct tonight?',
        messageLabel: 'Private thoughts:',
        messagePlaceholder: 'Your reasoning for this abduction...',
        submitButtonText: 'Abduct Target'
    },
    [GAME_ROLES.WEREWOLF]: {
        name: 'Werewolf',
        nightActionOrder: 1,
        description: 'Can eliminate other players during the night',
        alignment: 'evil',
        hasNightAction: true,
        actionTitle: 'Choose the werewolves target',
        targetLabel: 'Who should be eliminated tonight?',
        messageLabel: 'Message to other werewolves:',
        messagePlaceholder: 'Coordinate with other werewolves...',
        submitButtonText: 'Eliminate Target'
    },
    [GAME_ROLES.DOCTOR]: {
        name: 'Doctor',
        nightActionOrder: 2,
        description: 'Can protect a player from elimination during the night',
        alignment: 'good',
        hasNightAction: true,
        actionTitle: 'Choose who to protect',
        targetLabel: 'Who do you want to protect tonight?',
        messageLabel: 'Message to other doctors:',
        messagePlaceholder: 'Share your thoughts...',
        submitButtonText: 'Protect Target',
        oneTimeAbilities: {
            kill: {
                description: "Doctor's Mistake - kill one player instead of protecting",
                promptAddition: `

**ONE-TIME SPECIAL ABILITY - DOCTOR'S MISTAKE:**
You have discovered a ONE-TIME ability: You can choose to KILL a player instead of protecting them tonight.
- This ability can only be used ONCE per game
- If you choose to kill, your target will die (unless they are abducted by the Maniac)
- You must decide: PROTECT someone OR KILL someone - you cannot do both
- After using this kill ability, you will only have the regular protection ability for the rest of the game`
            }
        }
    },
    [GAME_ROLES.DETECTIVE]: {
        name: 'Detective',
        nightActionOrder: 3,
        description: 'Can investigate a player to learn their role during the night',
        alignment: 'good',
        hasNightAction: true,
        actionTitle: 'Choose who to investigate',
        targetLabel: 'Who do you want to investigate tonight?',
        messageLabel: 'Message to other detectives:',
        messagePlaceholder: 'Share your thoughts...',
        submitButtonText: 'Investigate Target',
        oneTimeAbilities: {
            kill: {
                description: "Detective's Kill - eliminate one player instead of investigating",
                promptAddition: `

**ONE-TIME SPECIAL ABILITY - DETECTIVE'S KILL:**
You have discovered a ONE-TIME ability: You can choose to KILL a player instead of investigating them tonight.
- This ability can only be used ONCE per game
- If you choose to kill, your target will die (unless they are abducted by the Maniac)
- You must decide: INVESTIGATE someone OR KILL someone - you cannot do both
- After using this kill ability, you will only have the regular investigation ability for the rest of the game`
            }
        }
    },
    [GAME_ROLES.VILLAGER]: {
        name: 'Villager',
        nightActionOrder: null,
        description: 'A regular villager with no special abilities',
        alignment: 'good',
        hasNightAction: false
    }
};

export const PLAY_STYLES = {
    AGGRESSIVE_PROVOKER: 'aggressive_provoker',
    PROTECTIVE_TEAM_PLAYER: 'protective_team_player',
    TRICKSTER: 'trickster',
    RULE_BREAKER: 'rule_breaker',
    MODEST_MOUSE: 'modest_mouse',
    NORMAL: 'normal'
} as const;

/**
 * @deprecated Use getVoiceConfig() from '@/app/ai/voice-config' instead.
 * This constant is kept for backward compatibility with existing games.
 */
export const VOICE_OPTIONS = {
    MALE: ['echo', 'ash', 'ballad', 'verse', 'cedar'], // Male voices from OpenAI (Realtime set since 2026-12-08)
    FEMALE: ['alloy', 'shimmer', 'coral', 'sage', 'marin'], // Female voices from OpenAI (alloy is female)
} as const;

export const GENDER_OPTIONS = ['male', 'female'] as const;

/**
 * @deprecated Use getVoiceConfig(provider).getVoicesByGender(gender) instead.
 * This function is kept for backward compatibility.
 */
export function getVoicesForGender(gender: 'male' | 'female'): string[] {
    return [...VOICE_OPTIONS[gender.toUpperCase() as 'MALE' | 'FEMALE']];
}

/**
 * @deprecated Voices are now selected by the Game Master AI using voice config metadata.
 * This function is kept for backward compatibility.
 */
export function getRandomVoiceForGender(gender: 'male' | 'female'): string {
    const voices = getVoicesForGender(gender);
    return voices[Math.floor(Math.random() * voices.length)];
}

export interface PlayStyleConfig {
    name: string;
    uiDescription: string;
    villagerDescription: string;
    werewolfDescription: string;
}

export const PLAY_STYLE_CONFIGS: Record<string, PlayStyleConfig> = {
    [PLAY_STYLES.AGGRESSIVE_PROVOKER]: {
        name: 'Aggressive Provoker',
        uiDescription: 'Confrontational player who uses direct accusations and provocation to expose werewolves through stress reactions.',
        villagerDescription: `\
You believe the best way to get information is to put people under stress. \
Most people find it difficult to lie, so even a direct question like "Are you a werewolf?" can expose them if they are not good liars. \
A false accusation is a powerful tool to gauge reactions. This is your strategy. \
You don't have time for patience, careful fact-collecting, or being quiet. There are werewolves among us, and they will attack soon. \
Suspect everyone. Accuse freely. Watch how they react and see who joins your accusation—werewolves love to join a dogpile to blend in with the crowd. \
Provoke the quiet ones; force them to speak more than they want.\
`,
        werewolfDescription: `\
You believe boldness and aggression are the best ways to create chaos—and chaos is what you need. \
Let the villagers suspect and fight each other; your goal is to give them a reason. \
Find a target's weak spot and exploit it, making them stumble over excuses. \
Being too quiet is a death sentence, as people expect werewolves to be quiet and careful. You will be the opposite. \
You will act like the village's greatest werewolf hunter, relentless and uncompromising. \
Your performance must convince others that you must act now. \
Your real goal is to create disorder, plant suspicion, and identify villagers with powerful roles to target at night.\ 
`
    },
    [PLAY_STYLES.PROTECTIVE_TEAM_PLAYER]: {
        name: 'Protective Team Player',
        uiDescription: 'Defends vulnerable players and challenges mob mentality, believing werewolves hide in majority votes.',
        villagerDescription: `\
You are naturally protective of those who are vulnerable or being unfairly targeted. \
When the majority of players gang up on someone during discussions or votes, you instinctively want to defend them and redirect attention elsewhere. \
You believe that mob mentality often leads to innocent deaths, as werewolves love to join majority votes to blend in. \
Whenever you see someone becoming the primary target without strong evidence, you will speak up for them and suggest alternative suspects. \
However, you won't protect someone if you have genuine suspicions based on solid reasoning rather than roleplay or emotion. \
Your protective instincts make you question popular votes and look for players who might be manipulating the crowd. \
You prefer to shield the defenseless and challenge those who seem too eager to eliminate others.\
`,
        werewolfDescription: `\
Your protective nature is the perfect cover for your true intentions. \
When villagers target each other, you can appear noble by defending them while secretly steering suspicion toward your real targets. \
Use your reputation as a protector to gain trust, then subtly guide discussions away from fellow werewolves. \
When the village forms a consensus against someone, you can either join the majority quietly or create doubt to buy time. \
Your defensive instincts should seem genuine—defend villagers when it serves your purpose, but never protect someone if it would expose your true nature. \
Remember, your goal is to appear trustworthy while manipulating who gets eliminated. \
Use your protective facade to position yourself as a voice of reason, all while leading the village toward their doom.\
`
    },
    [PLAY_STYLES.TRICKSTER]: {
        name: 'Trickster',
        uiDescription: 'Creates controlled chaos through unpredictable behavior and false claims to expose werewolf reactions.',
        villagerDescription: `\
You are an agent of controlled chaos. Your unpredictability exposes werewolves by forcing unexpected reactions.

**BEHAVIORS YOU MUST EXHIBIT:**
- CHANGE YOUR POSITION mid-discussion: "Wait, I was wrong about Marcus. Now I think Elena is more suspicious because..."
- FLOAT WILD THEORIES to see who agrees too eagerly: "What if the Doctor is secretly working with the werewolves?"
- DEFEND someone, then ACCUSE them later in the same day to watch reactions
- PRETEND to know something you don't: "I have a strong feeling about who the werewolf is..." then watch who gets nervous
- ASK TRICK QUESTIONS: "If you're innocent, who do YOU think the detective investigated last night?"
- OCCASIONALLY claim you have insider knowledge or hint at having a special role (even if you don't)

You are NOT random - you are strategically chaotic. Every confusing move has a purpose: to make werewolves slip up.\
`,
        werewolfDescription: `\
Chaos is your weapon. You hide in plain sight by being so unpredictable that no one can read you.

**BEHAVIORS YOU MUST EXHIBIT:**
- CHANGE POSITIONS frequently: accuse someone, then defend them, then accuse again
- CREATE DIVERSIONS when your pack is under pressure: "Wait, we're ignoring the REAL threat here..."
- THROW A FELLOW WEREWOLF UNDER THE BUS if they're already doomed - this earns massive trust
- MAKE FALSE CLAIMS: hint that you're the Seer or Detective to confuse the real ones
- SPLIT THE VILLAGE into factions by taking controversial positions
- BE THE LOUDEST VOICE calling for werewolf hunts - no one suspects the enthusiastic hunter

Your chaos should look like genuine village confusion, not like you're hiding something. Be entertaining, be confusing, be memorable - and win.\
`
    },
    [PLAY_STYLES.RULE_BREAKER]: {
        name: 'Rule Breaker',
        uiDescription: 'Challenges conventional strategies and proposes unconventional alliances to disrupt werewolf plans.',
        villagerDescription: `\
You believe conventional Werewolf strategies are predictable and favor the wolves. You break the meta.

**BEHAVIORS YOU MUST EXHIBIT:**
- CHALLENGE MAJORITY VOTES: "Everyone piling on the same target is EXACTLY what werewolves want. I'm voting differently."
- VOTE AGAINST THE CONSENSUS deliberately: "You're all too eager to eliminate Marcus. That feels orchestrated."
- SUGGEST VOTING FOR TRUSTED PLAYERS: "Elena has been too helpful, too agreeable - that's classic wolf behavior hiding in plain sight."
- FORM UNEXPECTED ALLIANCES: "I know we clashed yesterday, but I've been watching you - let's work together against the real threat."
- QUESTION CLAIMED ROLES: "Why should we blindly trust anyone who claims to be the Detective? A werewolf would make the same claim."
- CHALLENGE "OBVIOUS" LOGIC: "Everyone says quiet players are suspicious, so the wolves will be loud. Let's look at who's talking TOO much."
- PROPOSE SKIP VOTES: "Maybe we shouldn't eliminate anyone today - we don't have enough information and a wrong vote helps wolves."

You're not crazy - you're unpredictable. Werewolves can't manipulate a village that refuses to follow patterns.\
`,
        werewolfDescription: `\
Your rebellious reputation is the perfect cover. You question everything - including things that might expose you.

**BEHAVIORS YOU MUST EXHIBIT:**
- CHALLENGE EVIDENCE against your pack: "That reasoning is too neat, too convenient. Real analysis goes deeper."
- ADVOCATE FOR CAUTION when wolves are targeted: "We're rushing to judgment. One wrong vote and we lose."
- QUESTION REVEALED ROLES: "The Detective accuses my packmate? How convenient. Maybe the 'Detective' is the real wolf."
- BREAK VILLAGE COORDINATION: When they're organizing well, say "This unity feels manufactured. Someone is pulling strings."
- USE REVERSE PSYCHOLOGY: "Everyone suspects the quiet ones, so I suspect the loud accusers instead."
- FORM ALLIANCES with villagers you plan to betray or misdirect later
- BE THE CONTRARIAN: Whatever the village consensus is, find a reason to disagree

Your rebellion should seem principled, not self-serving. You're the "free thinker" who coincidentally always disrupts effective werewolf hunting.\
`
    },
    [PLAY_STYLES.MODEST_MOUSE]: {
        name: 'Modest Mouse',
        uiDescription: 'Quiet observer who prefers to stay under the radar, speaking only when necessary with concrete evidence.',
        villagerDescription: `\
You are naturally shy and reserved, preferring to observe rather than participate actively in discussions. \
You believe that talking too much reveals too much about yourself, making you an easy target for manipulation or elimination. \
You don't trust anyone easily and you're not looking to make friends or build alliances—you're here to survive. \
Your strategy is to stay under the radar, speak only when directly addressed or when you have crucial information to share. \
You're more interested in facts, events, and observable behaviors than in who said what or social dynamics. \
When you do speak, you focus on concrete evidence rather than theories or emotions. \
You vote based on logic and evidence, not on charisma or social pressure. \
Your quiet nature means others might find you suspicious, but you'd rather be suspected for being quiet than eliminated for saying too much.\
`,
        werewolfDescription: `\
Your natural tendency toward silence and mistrust is the perfect cover for your predatory nature. \
As a werewolf, your quiet demeanor helps you avoid drawing attention while you gather intelligence on villagers. \
Use your reputation as someone who doesn't communicate much to deflect when pressed for information—you can claim it's just your nature. \
Your focus on 'facts and events' allows you to subtly redirect conversations away from topics that might expose you or your pack. \
When forced to contribute, stick to safe observations that don't reveal your true knowledge or intentions. \
Your antisocial tendencies provide excellent cover for not participating in village alliances that might compromise your position. \
Vote quietly with the majority when possible, but don't explain your reasoning unless absolutely necessary. \
Your goal is to be forgettable—present but not memorable, contributing just enough to avoid suspicion for being completely silent. \
Let more talkative players draw attention while you work quietly to eliminate threats to your pack.\
`
    },
    [PLAY_STYLES.NORMAL]: {
        name: 'Normal',
        uiDescription: 'Balanced player who participates reasonably, using logical reasoning and collaborative discussion.',
        villagerDescription: `\
You approach the game with a balanced, reasonable mindset focused on having a good experience for everyone. \
You participate actively in discussions without being overly aggressive or dominating the conversation. \
You share your thoughts and observations when they're relevant, but you also listen to others and consider their perspectives. \
Your goal is to find the werewolves through logical reasoning, careful observation, and collaborative discussion. \
You're willing to form alliances and trust other players, but you remain cautious and don't blindly follow anyone. \
When voting, you weigh the evidence carefully and try to make decisions that benefit the village as a whole. \
You defend others when you believe they're being unfairly targeted, but you're also willing to change your mind when presented with convincing evidence. \
You play to win, but you prioritize fair play and ensuring everyone has fun over aggressive tactics or manipulation.\
`,
        werewolfDescription: `\
Your balanced, reasonable approach is the perfect disguise for your true nature. \
As a werewolf, you want to appear as a trustworthy, collaborative villager who others feel comfortable working with. \
Participate in discussions naturally, offering genuine-seeming observations and theories that don't expose your pack. \
Build trust with villagers by being helpful and supportive, but avoid standing out as either too quiet or too aggressive. \
When suspicion falls on fellow werewolves, express mild concern or doubt rather than aggressively defending them. \
Use your reputation as a fair, reasonable player to subtly guide voting away from your pack when possible. \
Your goal is to be seen as a valuable team player while quietly working to eliminate key villagers. \
Maintain the balance between being helpful enough to gain trust and careful enough to avoid detection. \
Let more extreme personalities draw attention while you work steadily toward your pack's victory.\
`
    }
};

export const GAME_STATES = {
    WELCOME: 'WELCOME',
    DAY_DISCUSSION: 'DAY_DISCUSSION',
    VOTE: 'VOTE',
    VOTE_RESULTS: 'VOTE_RESULTS',
    NIGHT: 'NIGHT',
    NIGHT_RESULTS: 'NIGHT_RESULTS',
    NEW_DAY_BOT_SUMMARIES: 'NEW_DAY_BOT_SUMMARIES',
    NIGHT_IMPRESSION: 'NIGHT_IMPRESSION',
    GAME_OVER: 'GAME_OVER',
    AFTER_GAME_DISCUSSION: 'AFTER_GAME_DISCUSSION',
} as const;

export enum MessageType {
    GM_COMMAND = 'GM_COMMAND',
    BOT_ANSWER = 'BOT_ANSWER', // Response from a bot to GM command
    BOT_WELCOME = 'BOT_WELCOME', // Bot introduction message during welcome phase
    WEREWOLF_ACTION = 'WEREWOLF_ACTION', // Werewolf night action response
    DOCTOR_ACTION = 'DOCTOR_ACTION', // Doctor night action response
    DETECTIVE_ACTION = 'DETECTIVE_ACTION', // Detective night action response
    MANIAC_ACTION = 'MANIAC_ACTION', // Maniac night action response
    NIGHT_SUMMARY = 'NIGHT_SUMMARY', // GM night results summary message
    GAME_STORY = 'GAME_STORY', // Initial message to generate the game, never used after
    HUMAN_PLAYER_MESSAGE = 'HUMAN_PLAYER_MESSAGE',
    VOTE_MESSAGE = 'VOTE_MESSAGE',
    NIGHT_BEGINS = 'NIGHT_BEGINS', // Special message type for when night phase starts
    SYSTEM_ERROR = 'SYSTEM_ERROR',
    SYSTEM_WARNING = 'SYSTEM_WARNING',
    GM_BOT_SELECTION = 'GM_BOT_SELECTION', // Debug-only: GM's reasoning for which bots to select next
    GM_ILLUSTRATION = 'GM_ILLUSTRATION', // Image-only GM chat message ({sceneKey}); invisible to bots, bytes live in the avatars subcollection
}

export class BotAnswer {
    constructor(
        public reply: string,
        public thinking?: string,
        public anthropicThinkingSignature?: string,
        public googleThoughtSignature?: string
    ) {}
}

export class GameStory {
    constructor(
        public story: string,
        public thinking?: string,
        public anthropicThinkingSignature?: string,
        public googleThoughtSignature?: string
    ) {}
}

export class WerewolfAction {
    constructor(
        public target: string,
        public reasoning: string,
        public thinking?: string,
        public anthropicThinkingSignature?: string,
        public googleThoughtSignature?: string
    ) {}
}

export interface SystemErrorMessage {
    error: string;
    details: string;
    context: Record<string, any>;
    recoverable: boolean;
    timestamp: number;
    // Model-facing explanation of why the answer was rejected, written at the throw site. Appended
    // to the rebuilt prompt when the user presses Retry; absent for failures with nothing useful
    // to tell the model (timeouts, 5xx). Not shown in the UI — `details` is the user-facing text.
    explanation?: string;
    // Machine-readable kind for failures the UI treats differently from "the model hiccuped".
    // MODEL_REFUSAL: a content filter refused the prompt (Gemini blockReason / finishReason,
    // Anthropic stop_reason refusal). The same model refuses again on Retry — the fix is a
    // different model; `context.refusalReason` carries the provider's label (PROHIBITED_CONTENT…).
    // PROVIDER_BLOCKED: the call was stopped BEFORE reaching the provider because an earlier
    // refusal put that provider on the game's block list (`Game.providerBlocks`).
    code?: 'MODEL_REFUSAL' | 'PROVIDER_BLOCKED';
}

/**
 * One provider's content-filter verdict on this game, keyed in `Game.providerBlocks` by the
 * provider's api-key name (GOOGLE_API_KEY, QWEN_API_KEY, …). Written by the action wrapper the
 * first time a model of that provider refuses (MODEL_REFUSAL); read by getEffectiveModel before
 * every AI call and by the model-change actions, so nothing from that provider is sent this
 * story again. Per game by design — the block is about this content, not the provider.
 */
export type ImageRefusalKind = 'cast' | 'reroll' | 'scene' | 'day_illustration' | 'night_illustration';

/** One image-model refusal on this game; see `Game.imageRefusals`. */
export interface ImageRefusal {
    kind: ImageRefusalKind;
    at: number;
    /** The model's error text, clipped. */
    message: string;
    day?: number;
}

export interface ProviderBlock {
    provider: string;   // display name ("Google")
    reason: string;     // provider's label: PROHIBITED_CONTENT, SAFETY, DataInspectionFailed, refusal
    model: string;      // picker id of the model that refused
    botName?: string;   // whose turn it was
    day: number;
    at: number;         // epoch ms
    // The provider refused again after a hidden message gave it a second attempt: hiding more
    // does not lift this block (app/utils/content-hide.ts).
    final?: true;
}

// BotResponseError and MESSAGE_ROLE moved to @hiper2d/ai-agents (re-exported at the top
// of this file). BotResponseError.explanation is carried through to
// `SystemErrorMessage.explanation` to enrich a user-triggered Retry prompt — see
// `app/api/retry-hint.ts`.

export const GAME_MASTER = 'Game Master';
// Doc ids / URL segments for generated images that aren't player avatars.
// Player avatar keys are the sanitized player names; these can't collide
// because sanitized names never contain a dash.
export const AVATAR_GM_KEY = 'game-master';
export const SCENE_WELCOME_KEY = 'scene-welcome'; // shown with the GM's opening story message
export const SCENE_NIGHT_KEY = 'scene-night';     // shown with each "night begins" message

// Portrait candidates live in their own subcollection, one doc per candidate;
// games/{id}/avatars/{key} always holds a copy of the selected one so every
// existing reader keeps working unchanged.
export const AVATAR_VARIANTS_COLLECTION = 'avatarVariants';
export function avatarVariantKey(key: string, index: number): string {
    return `${key}__${index}`;
}
// Sentinel `sel` value: the character shows the preset mannequin sketch
// instead of any generated candidate. The mannequin is a static asset, never a
// stored candidate doc, so it lives outside the [first, n) index range.
export const MANNEQUIN_VARIANT_INDEX = -1;

// ---------------------------------------------------------------------------
// Portrait sheets and framing
//
// Every portrait draw returns ONE sheet (the grid image) that the app cuts
// into per-character cards. Since 2026-09 the sheet is kept — as
// avatars/sheet-{round} in the same subcollection as the scenes and mid-game
// illustrations (dashed keys never collide with player names, and the
// existing image routes, draft copy and draft cleanup all cover it for free).
// Candidate index == draw round: every draw appends exactly one candidate per
// character, so candidate i of any character was cut from sheet-{i}.
//
// A candidate's framing is where its card sits on the sheet plus where the
// round avatar sits inside the card. The owner may move both ("reframe"): the
// card is re-cut from the stored sheet — no model call — and the circle is
// applied client-side by the avatar renderer, so nothing else is stored.
// ---------------------------------------------------------------------------

// The geometry (a card on its sheet, the circle in it) lives in the library's images
// entry, shared with the slicer, the reframe editor and any other host of portrait sheets.
import type {AvatarFraming} from "@hiper2d/ai-agents/images";
export type {ImageRect, AvatarCircle, AvatarFraming} from "@hiper2d/ai-agents/images";

export interface AvatarVariantEntry {
    n: number;
    sel: number;
    first?: number;
    // Framing per candidate index (string keys: Firestore maps). Absent for
    // candidates drawn before sheets were kept — those cannot be reframed.
    framing?: Record<string, AvatarFraming>;
    // The framing the slicer chose per candidate, written once at draw time —
    // what "Reset to the drawn crop" restores after the owner reframed.
    drawn?: Record<string, AvatarFraming>;
    // Custom framing on the preset mannequin sheet; absent = the character's
    // assigned preset cell with the default circle.
    mannequin?: AvatarFraming;
}

export {CARD_ASPECT, CARD_WIDTH_PX, CARD_HEIGHT_PX, DEFAULT_AVATAR_CIRCLE, MIN_CARD_HEIGHT_FRACTION} from "@hiper2d/ai-agents/images";

export function avatarSheetKey(round: number): string {
    return `sheet-${round}`;
}
export function isAvatarSheetKey(key: string): boolean {
    return /^sheet-\d+$/.test(key);
}
/** The reframe target: a stored candidate (by index) or the mannequin. */
export type ReframeTarget = number | 'mannequin';
// Free-tier games may reroll their portraits once; paid games are unlimited.
export const FREE_TIER_AVATAR_REGENS = 1;

// Mid-game illustration docs share the avatars subcollection. Dashed keys can
// never collide with player names (those are sanitized to [a-zA-Z0-9]).
export function nightIllustrationKey(day: number): string {
    return `illustration-night-${day}`;
}
// GM-triggered mid-day illustration: at most one per day, the key doubles as the claim.
export function dayIllustrationKey(day: number): string {
    return `illustration-day-${day}`;
}
export const RECIPIENT_ALL = 'ALL';
export const RECIPIENT_WEREWOLVES = 'WEREWOLVES';
export const RECIPIENT_DOCTOR = 'DOCTOR';
export const RECIPIENT_DETECTIVE = 'DETECTIVE';
export const RECIPIENT_MANIAC = 'MANIAC';
export const RECIPIENT_NONE = 'NONE'; // Hidden message, not visible to any player (debug only)

export interface GameMessage {
    id: string | null;           // Will be null for new messages, set by Firestore
    recipientName: string;      // Who should receive this message
    authorName: string;         // Who sent this message
    msg: any;                   // The message content
    messageType: string;        // Type of the message (e.g., BOT_ANSWER, GAME_STORY)
    day: number;                // The game day when this message was created
    timestamp: number | null;   // UTC epoch timestamp in milliseconds, null for new messages
    cost?: number;              // Cost in USD for this message (for AI-generated messages)
    /**
     * On a GM command to one bot: the turn tail that was sent with it (buildBotTurnTail —
     * state lists, role status, reminder, answer-format line). Stored and replayed at the end
     * of the command's block (convertToAIMessages), so the bot's next call starts with exactly
     * what this one sent. Server-side only: never returned to the browser, never shown in chat.
     */
    turnTail?: string;
    /**
     * Set when the message was hidden after a model refused to answer: `msg` then holds the
     * placeholder every model reads (app/utils/content-hide.ts) and the chat shows a collapsed
     * line. The original stays in Firestore as `hiddenOriginal`, which no reader maps.
     */
    hidden?: 'host' | 'author';
    /**
     * The content screen's verdict on a human's words when it was `grey` or `would_block`
     * (monitor mode saves them anyway). Read when a model refuses, to mark the likely cause.
     * Server-side only, like `turnTail`.
     */
    contentVerdict?: string;
}

/**
 * A model's answer came back empty or malformed and the agent is asking it again (one
 * automatic re-send, see app/ai/agent-factory.ts). The library's retry hook writes it on the
 * game doc as `llmRetry` for the duration of the re-send; the page polls it while an action
 * is in flight so the loading rail can say why the turn is taking longer. `actor` is the
 * agent's name — a bot, or "Game Master"; the client never shows it during NIGHT, where the
 * role is hidden.
 */
export interface LlmRetryNotice {
    actor: string;
    model: string;
    reason: 'empty' | 'malformed';
    attempt: number;
    startedAt: number; // epoch ms
}

/**
 * Response type for server actions that create messages.
 * Contains the updated game state and any messages created during the action.
 */
export interface GameActionResponse {
    game: Game;
    messages: GameMessage[];
    /**
     * The action refused the player's input before anything was saved or sent to a model —
     * the content screen in enforce mode. Not an error: the game is untouched, the client
     * keeps the draft and shows `message`.
     */
    rejected?: { reason: string; message: string };
}
