import Link from 'next/link';
import {getAllGames} from "@/app/api/game-actions";
import RemoveGame from "@/app/games/components/RemoveGame";
import { SceneThumbnail } from "@/app/games/components/GameThumbnail";
import { getSceneUrl } from "@/app/utils/avatar-utils";
import {redirect} from "next/navigation";
import {cookies} from "next/headers";
import {Game} from "@/app/api/game-models";
import { auth } from "@/auth";
import { getUserTier } from "@/app/api/user-actions";
import { listStarterGames } from "@/app/api/starter-game-actions";
import StarterGames from "@/app/games/components/StarterGames";
import { LOBBY_STORIES_COOKIE, starterDefaultName } from "@/app/utils/starter-games";
import StoriesToggle, { StoriesGate, StoriesProvider } from "@/app/games/components/StoriesToggle";
import { isGuestEmail } from "@/app/utils/guest";
import { canOpenGameOnTier } from "@/app/utils/tier-access";
import { listPreviewDrafts } from "@/app/api/preview-draft-actions";
import { PreviewDraftSummary } from "@/app/utils/preview-drafts";
import RemoveDraft from "@/app/games/components/RemoveDraft";
import { seatFor } from "@/app/api/game-seats";
import HostFigure from "@/app/components/HostFigure";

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
    // The ready-made stories (app/utils/starter-games.ts) sit above the list for every
    // account, until the player hides them: then the header carries the button that brings
    // them back. Both layouts are rendered here and the gates pick one in the browser, so
    // the switch is instant (StoriesToggle; the cookie only says which one to start with).
    // Until 2026-12-13 the stories left the lobby for good once the player had created a
    // game with the form. A failed read must not take the list down.
    const storiesHidden = (await cookies()).get(LOBBY_STORIES_COOKIE)?.value === 'hidden';
    const starterCards = await listStarterGames().catch(() => []);
    const hasStories = starterCards.length > 0;
    // Previews generated on the form and not yet made into games (app/utils/preview-drafts.ts).
    const drafts = await listPreviewDrafts().catch(() => []);
    const resolvedSearchParams = await searchParams;
    const errorCode = resolvedSearchParams?.error;
    const blockedGameId = resolvedSearchParams?.blocked;
    // The Host (app/components/HostFigure.tsx) is the lobby's backdrop, once per screen:
    // behind the story cards while they are shown, standing by when there is nothing yet,
    // otherwise in the header, seated on the top edge of the list.
    const hasList = games.length > 0 || drafts.length > 0;
    const counts = [
        games.length > 0 ? `${games.length} ${games.length === 1 ? 'game' : 'games'}` : '',
        drafts.length > 0 ? `${drafts.length} ${drafts.length === 1 ? 'draft' : 'drafts'}` : '',
    ].filter(Boolean).join(' · ');

    /** `seated`: the Host sits in the header (the list-only layout). `stories`: the button that brings the stories back. */
    const header = (seated: boolean, stories: boolean) => (
        <div className={`relative isolate z-10 flex justify-between mb-6 pt-4 ${seated ? 'items-center sm:items-end sm:min-h-[204px]' : 'items-center'}`}>
            {/* He stands on the list's top edge (the header's bottom margin below), which hides his foot. */}
            {seated && <HostFigure className="absolute -z-10 hidden sm:block w-[250px] right-[230px] -bottom-[57px]" />}
            <div className="flex flex-col gap-1">
                <h1 className={`m-0 font-semibold text-[var(--fg-0)] tracking-[-0.01em] ${seated ? 'text-[20px] sm:text-[24px]' : 'text-[20px]'}`}>Game List</h1>
                {seated && <span className="hidden sm:block text-[12.5px] text-[var(--fg-2)]">{counts}</span>}
            </div>
            <div className="flex items-center gap-3">
                {stories && (
                    <StoriesToggle className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-1)] text-[var(--fg-1)] border border-[var(--line-2)] hover:border-[var(--line-3)] hover:text-[var(--fg-0)] transition-all duration-[120ms]" />
                )}
                <Link
                    href="/games/newgame"
                    className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 transition-all duration-[120ms]"
                >
                    Create Game
                </Link>
            </div>
        </div>
    );

    const tierWarning = errorCode === 'tier_mismatch' && (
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
    );

    // The lobby with the stories: ONE scrolling column, header included, so the Host behind
    // the cards has the header's height to rise into (a scroll box under the header cut his head off).
    const withStories = (
        <div className="flex-grow overflow-y-auto overflow-x-hidden">
            {header(false, false)}
            {tierWarning}
            {/* A card opens the player's unfinished game from that story, or deals a new one. */}
            <div className="relative z-10 flex items-baseline gap-4 mb-1">
                <h2 className="m-0 text-[18px] font-semibold text-[var(--fg-0)]">
                    {games.length === 0 ? 'Play your first game' : 'Ready-made stories'}
                </h2>
                <StoriesToggle className="text-[12px] text-[var(--fg-2)] underline underline-offset-2 hover:text-[var(--fg-0)] transition-colors duration-[120ms]" />
            </div>
            <p className="relative z-10 m-0 text-[13.5px] text-[var(--fg-2)] leading-[1.55] mb-5 max-w-[560px]">
                {games.length === 0
                    ? <>Pick a story and you&apos;re at the table in seconds, with AI players who think they&apos;re human. Can you spot the werewolves before they get you? Or{' '}</>
                    : <>Pick a story and you&apos;re at the table in seconds. Or{' '}</>}
                <Link href="/games/newgame" className="underline underline-offset-2 text-[var(--fg-1)] hover:text-[var(--fg-0)]">create your own game</Link>.
            </p>
            <StarterGames
                cards={starterCards}
                defaultName={starterDefaultName(session.user?.name)}
                backdrop={<HostFigure className="absolute bottom-0 translate-y-[14%] hidden lg:block w-[250px] right-[130px]" />}
            />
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
    );

    const withoutStories = (
        <>
            {header(hasList, hasStories)}
            {tierWarning}
            {!hasList ? (
                <div className="flex-grow flex items-start justify-center pt-[8vh]">
                    <div className="text-center max-w-[420px] mx-auto px-6">
                        {/* The Host waiting, on his feet (the header has him seated): the line is the floor. */}
                        <div className="relative isolate mx-auto w-[320px] h-[352px] mb-6 border-b border-[var(--line-3)]">
                            <HostFigure pose="standing" className="absolute -z-10 h-[340px] left-1/2 -translate-x-1/2 bottom-0" />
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
                    <ListFoot />
                </div>
            )}
        </>
    );

    return (
        <div className="flex flex-col h-full overflow-hidden max-w-[1040px] mx-auto w-full">
            {hasStories ? (
                <StoriesProvider initialHidden={storiesHidden}>
                    <StoriesGate when="shown">{withStories}</StoriesGate>
                    <StoriesGate when="hidden">{withoutStories}</StoriesGate>
                </StoriesProvider>
            ) : withoutStories}
        </div>
    );
}

export default GamePages;

/** Under the last row of the list: the Host on his feet (the header has him seated), and the way to a new game. */
function ListFoot() {
    return (
        <div className="flex flex-col items-center pt-20 pb-10">
            <div className="relative isolate w-[360px] h-[352px] border-b border-[var(--line-3)]">
                <HostFigure pose="standing" className="absolute -z-10 h-[340px] left-1/2 -translate-x-1/2 bottom-0" />
            </div>
            <p className="m-0 mt-4 text-[12.5px] text-[var(--fg-2)]">
                That&apos;s every table.{' '}
                <Link href="/games/newgame" className="underline underline-offset-2 text-[var(--fg-1)] hover:text-[var(--fg-0)]">Create a new game</Link>
            </p>
        </div>
    );
}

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
