import Link from 'next/link';
import {getAllGames} from "@/app/api/game-actions";
import RemoveGame from "@/app/games/components/RemoveGame";
import { SceneThumbnail } from "@/app/games/components/GameThumbnail";
import { getSceneUrl } from "@/app/utils/avatar-utils";
import {redirect} from "next/navigation";
import {Game} from "@/app/api/game-models";
import { auth } from "@/auth";
import { getUser, getUserTier } from "@/app/api/user-actions";
import { listStarterGames } from "@/app/api/starter-game-actions";
import StarterGames from "@/app/games/components/StarterGames";
import { starterDefaultName } from "@/app/utils/starter-games";
import { isGuestEmail } from "@/app/utils/guest";
import { canOpenGameOnTier } from "@/app/utils/tier-access";
import { listPreviewDrafts } from "@/app/api/preview-draft-actions";
import { PreviewDraftSummary } from "@/app/utils/preview-drafts";
import RemoveDraft from "@/app/games/components/RemoveDraft";
import { seatFor } from "@/app/api/game-seats";

function formatCreationDate(timestamp?: number): string {
    if (!timestamp) return '';

    const date = new Date(timestamp);
    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });
}

const GamePages = async ({searchParams}: {searchParams?: Promise<{error?: string; blocked?: string}>}) => {
    const session = await auth();
    if (!session) {
        redirect('/?login=true&callbackUrl=%2Fgames');
    }

    const userEmail = session.user?.email;
    if (!userEmail) {
        redirect('/?login=true&callbackUrl=%2Fgames');
    }

    // A guest (app/utils/guest.ts) has no lobby: the landing page holds the story cards.
    if (isGuestEmail(userEmail)) {
        redirect('/');
    }

    const userTier = await getUserTier(userEmail);
    const games: Game[] = await getAllGames(userEmail);
    // Ready-made first games (app/utils/starter-games.ts) are for beginners: once the player
    // has created a game with the form they are gone from the lobby, and the games started
    // from them stay in the list like any other. The mark is on the account (`madeOwnGame`,
    // set by createGame); a form game still in the list counts too, for accounts older than
    // the mark. A failed read must not take the list down.
    const madeOwnGame = games.some(game => !game.starterTemplateId && game.ownerEmail === userEmail)
        || await getUser(userEmail).then(user => user.madeOwnGame === true).catch(() => false);
    const starterCards = madeOwnGame ? [] : await listStarterGames().catch(() => []);
    // Previews generated on the form and not yet made into games (app/utils/preview-drafts.ts).
    const drafts = await listPreviewDrafts().catch(() => []);
    const resolvedSearchParams = await searchParams;
    const errorCode = resolvedSearchParams?.error;
    const blockedGameId = resolvedSearchParams?.blocked;
    return (
        <div className="flex flex-col h-full overflow-hidden max-w-[1040px] mx-auto w-full">
            <div className="flex justify-between items-center mb-6 pt-4">
                <h1 className="text-[20px] font-semibold text-[var(--fg-0)] tracking-[-0.01em]">Game List</h1>
                <div className="flex items-center gap-3">
                    <Link
                        href="/games/newgame"
                        className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 transition-all duration-[120ms]"
                    >
                        Create Game
                    </Link>
                </div>
            </div>

            {errorCode === 'tier_mismatch' && (
                <div className="mb-4 p-4 border border-[oklch(75%_0.10_65_/_0.4)] bg-[oklch(75%_0.10_65_/_0.08)] rounded-[var(--radius-lg)] flex items-start justify-between gap-4">
                    <div className="text-[13px] text-[var(--fg-0)]">
                        You can only open games created on your current tier. {blockedGameId ? `Game ${blockedGameId} is locked.` : ''}
                    </div>
                    <Link
                        href="/games"
                        className="text-[var(--fg-1)] hover:text-[var(--fg-0)] text-[12px] font-medium transition-colors"
                        aria-label="Dismiss tier warning"
                    >
                        Dismiss
                    </Link>
                </div>
            )}

            {starterCards.length > 0 ? (
                <div className="flex-grow overflow-auto">
                    {/* A card opens the player's unfinished game from that story, or deals a new one. */}
                    <h2 className="m-0 text-[18px] font-semibold text-[var(--fg-0)] mb-1">
                        {games.length === 0 ? 'Play your first game' : 'Ready-made stories'}
                    </h2>
                    <p className="m-0 text-[13.5px] text-[var(--fg-2)] leading-[1.55] mb-5 max-w-[620px]">
                        {games.length === 0
                            ? <>Pick a story and you&apos;re at the table in seconds, with AI players who think they&apos;re human. Can you spot the werewolves before they get you? Or{' '}</>
                            : <>Pick a story and you&apos;re at the table in seconds. Or{' '}</>}
                        <Link href="/games/newgame" className="underline underline-offset-2 text-[var(--fg-1)] hover:text-[var(--fg-0)]">create your own game</Link>
                        {' '}with any theme and cast.
                    </p>
                    <StarterGames cards={starterCards} defaultName={starterDefaultName(session.user?.name)} />
                    {drafts.length > 0 && (
                        <>
                            <h2 className="m-0 mt-8 mb-3 text-[18px] font-semibold text-[var(--fg-0)]">Drafts</h2>
                            <DraftList drafts={drafts} />
                        </>
                    )}
                    {games.length > 0 && (
                        <>
                            <h2 className="m-0 mt-8 mb-3 text-[18px] font-semibold text-[var(--fg-0)]">Your games</h2>
                            <GameList games={games} userTier={userTier} userEmail={userEmail} />
                        </>
                    )}
                </div>
            ) : games.length === 0 && drafts.length === 0 ? (
                <div className="flex-grow flex items-start justify-center pt-[16vh]">
                    <div className="text-center max-w-[420px] mx-auto px-6">
                        <div className="mx-auto w-14 h-14 rounded-full grid place-items-center border border-[var(--line-2)] bg-[var(--bg-2)] shadow-[var(--shadow-1)] mb-5">
                            <svg className="w-6 h-6 text-[var(--fg-1)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
                            </svg>
                        </div>
                        <h2 className="text-[18px] font-semibold text-[var(--fg-0)] mb-2">No games yet</h2>
                        <p className="text-[13.5px] text-[var(--fg-2)] leading-[1.55] mb-6">
                            Start your first match — pick a theme, choose your models, and drop into a table full of AI players
                            who think they&apos;re human. Can you spot the werewolves before they get you?
                        </p>
                        <div className="flex items-center justify-center gap-3 flex-wrap">
                            <Link
                                href="/games/newgame"
                                className="px-5 py-2.5 text-[14px] font-semibold rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-[var(--shadow-1)] hover:brightness-110 transition-all duration-[120ms]"
                            >
                                Create your first game
                            </Link>
                            <Link
                                href="/rules"
                                className="px-5 py-2.5 text-[14px] font-medium rounded-[var(--radius-md)] bg-transparent text-[var(--fg-1)] border border-[var(--line-2)] hover:bg-[var(--bg-1)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)] transition-all duration-[120ms]"
                            >
                                Read the rules
                            </Link>
                        </div>
                    </div>
                </div>
            ) : (
            <div className="flex-grow overflow-auto">
                {drafts.length > 0 && (
                    <div className="mb-3">
                        <DraftList drafts={drafts} />
                    </div>
                )}
                <GameList games={games} userTier={userTier} userEmail={userEmail} />
            </div>
            )}
        </div>
    );
}

export default GamePages;

/** Saved previews: a row opens the form with the cast and the story as they were left. */
function DraftList({drafts}: {drafts: PreviewDraftSummary[]}) {
    return (
        <ul className="space-y-3">
            {drafts.map(draft => (
                <li
                    key={draft.id}
                    className="bg-[var(--bg-1)] border border-dashed border-[var(--line-2)] rounded-[var(--radius-lg)] px-4 py-4 transition-all duration-[120ms] hover:border-[var(--line-3)]"
                >
                    <div className="flex justify-between items-start gap-2">
                        <Link href={draft.joined ? `/games/preview/${draft.id}` : `/games/newgame?draft=${draft.id}`} className="flex-grow min-w-0 flex items-start gap-3.5">
                            {draft.sceneUrl ? (
                                <SceneThumbnail src={draft.sceneUrl} alt={`${draft.theme} scene`} />
                            ) : draft.drawing ? (
                                <div className="flex-none w-24 h-16 sm:w-36 sm:h-24 rounded-[var(--radius-md)] border border-[var(--line-1)] bg-[var(--bg-3)] animate-pulse grid place-items-center text-[11px] font-mono text-[var(--fg-2)]">
                                    drawing…
                                </div>
                            ) : null}
                            <div className="flex flex-col gap-1.5 min-w-0 flex-grow">
                                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1 sm:gap-4">
                                    <h2 className="text-[16px] capitalize text-[var(--fg-0)] font-semibold truncate">
                                        {draft.theme}
                                        {draft.name && (
                                            <span className="text-[13px] font-normal text-[var(--fg-2)] ml-2">as {draft.name}</span>
                                        )}
                                    </h2>
                                    <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono text-[var(--fg-2)]">
                                        <span>{formatCreationDate(draft.updatedAt)}</span>
                                        <span className="hidden sm:inline text-[var(--line-3)]">&middot;</span>
                                        <span className="font-medium text-[var(--fg-1)] uppercase tracking-[0.04em]">{draft.joined ? <>Joined &middot; not started</> : <>Draft &middot; not started</>}</span>
                                    </div>
                                </div>
                                <p className="text-[13px] text-[var(--fg-1)] leading-relaxed">
                                    {draft.joined
                                        ? `${draft.players} players. A friend's game you joined: open it to write your character while the host gets it ready.`
                                        : `${draft.players} players. The cast and the story are ready: open it to edit them or create the game.`}
                                </p>
                            </div>
                        </Link>
                        {!draft.joined && <RemoveDraft draftId={draft.id} />}
                    </div>
                </li>
            ))}
        </ul>
    );
}

function GameList({games, userTier, userEmail}: {games: Game[]; userTier: string; userEmail: string}) {
    return (
        <ul className="space-y-3">
            {games.map((game) => {
                // A game somebody else hosts: this account plays one character in it and is
                // not held to its tier (the host's account carries the game).
                const joinedAs = game.ownerEmail && game.ownerEmail !== userEmail ? seatFor(game, userEmail)?.character : undefined;
                const isSameTier = !!joinedAs || canOpenGameOnTier(game.createdWithTier, userTier);
                return (
                <li
                    key={game.id}
                    className={`bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] px-4 py-4 shadow-subtle transition-all duration-[120ms] ${
                        isSameTier ? 'hover:border-[var(--line-3)]' : 'opacity-50'
                    }`}
                >
                    <div className="flex justify-between items-start gap-2">
                        {isSameTier ? (
                            <Link href={`/games/${game.id}`} className="flex-grow">
                                <GameListEntryContent game={game} playAs={joinedAs} />
                            </Link>
                        ) : (
                            <div className="flex-grow cursor-not-allowed">
                                <GameListEntryContent game={game} locked />
                                <p className="mt-2 text-[11px] text-[var(--fg-2)]">
                                    Switch to the <span className="font-medium uppercase">{game.createdWithTier}</span> tier to continue this game.
                                </p>
                            </div>
                        )}
                        <RemoveGame gameId={game.id} ownerEmail={userEmail} leaveAs={joinedAs} />
                    </div>
                </li>
                );
            })}
        </ul>
    );
}

function GameListEntryContent({
    game,
    locked = false,
    playAs,
}: {
    game: Game;
    locked?: boolean;
    // The account's own character in a game somebody else hosts.
    playAs?: string;
}) {
    const stateLabel = game.gameState.toLowerCase().replace(/_/g, ' ');
    return (
        <div className={`flex items-start gap-3.5 ${locked ? 'pointer-events-none' : ''}`}>
            {/* Only the picture's address crosses to the browser: a whole game as a client
                component's prop would put every role in the page source. */}
            <SceneThumbnail src={getSceneUrl(game, 'welcome')} alt={`${game.theme} scene`} locked={locked} />
            <div className="flex flex-col gap-1.5 min-w-0 flex-grow">
            {/* Top row: Theme and Date/Status */}
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1 sm:gap-4">
                <h2 className="text-[16px] capitalize text-[var(--fg-0)] font-semibold truncate">
                    {game.theme}
                    {(playAs || game.humanPlayerName) && (
                        <span className="text-[13px] font-normal text-[var(--fg-2)] ml-2">as {playAs || game.humanPlayerName}{playAs ? ' · joined' : ''}</span>
                    )}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-mono text-[var(--fg-2)]">
                    <span>{formatCreationDate(game.createdAt)}</span>
                    <span className="hidden sm:inline text-[var(--line-3)]">&middot;</span>
                    <span className="font-medium text-[var(--fg-1)] uppercase tracking-[0.04em]">
                        Day {game.currentDay} &middot; {stateLabel}
                    </span>
                </div>
            </div>

            {/* Description row */}
            <p className="text-[13px] text-[var(--fg-1)] line-clamp-2 leading-relaxed">{game.description}</p>

            {/* Bottom row: Tier */}
            <div className="text-[10px] font-mono uppercase tracking-[0.06em] text-[var(--fg-3)]">
                {game.createdWithTier} tier
            </div>
            </div>
        </div>
    );
}
