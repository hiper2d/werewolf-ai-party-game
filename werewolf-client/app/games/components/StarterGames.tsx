'use client';

import {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useRouter} from 'next/navigation';
import {useSession} from 'next-auth/react';
import {useLoginDialog} from '@/app/providers/LoginDialogProvider';
import {GUEST_DEVICE_LIMIT_MESSAGE, GUEST_STORY_LIMIT_MESSAGE} from '@/app/utils/guest';
import {createStarterGame} from '@/app/api/starter-game-actions';
import {collectBrowserSignals} from '@/app/utils/collect-browser-signals';
import {readLocalDeviceId} from '@/app/utils/device-local';
import DeviceCheckNote from '@/app/components/DeviceCheckNote';
import {starterCardPictureUrl, starterIntroKey, starterTableLine, type StarterCard} from '@/app/utils/starter-games';
import RoleCard from '@/app/games/[id]/components/RoleCard';
import {UI_TEXT_EN, type UiTextKey} from '@/app/i18n/en';
import {useUiText} from '@/app/i18n/use-ui-text';
import {preferredLanguage, rememberLanguage} from '@/app/i18n/preferred-language';
import {GAME_ROLES} from '@/app/api/game-models';
import {INPUT_LIMITS} from '@/app/utils/input-limits';
import {validatePlayerName} from '@/app/utils/name-utils';
import {DEFAULT_GAME_LANGUAGE, GAME_LANGUAGES} from '@/app/ai/game-language';

const SIZE_STORAGE_KEY = 'starterPlayers';

/**
 * The start screen's cards: pick a ready-made story, type a name, play. One click creates
 * the game from its template (no setup form, no generation wait) and opens it.
 *
 * `guest` is the landing page's mode, for a visitor with no account (app/utils/guest.ts):
 * the same one click also makes them a guest, they play each story once (no "Start
 * over"), and a game that reaches day 2 asks for a sign-in.
 */
export default function StarterGames({cards, defaultName, guest = false, backdrop}: {cards: StarterCard[]; defaultName: string; guest?: boolean; backdrop?: React.ReactNode}) {
    const router = useRouter();
    const {update: refreshSession} = useSession();
    const {openLoginDialog} = useLoginDialog();
    const [name, setName] = useState(defaultName);
    // Each card's picture is drawn on the server per visit; the first draw is kept, so a
    // refresh of the list does not swap pictures under the player.
    const [firstPictures] = useState(() => Object.fromEntries(cards.map(card => [card.id, card.picture ?? 0])));
    const pictureOf = (card?: StarterCard) => card ? (card.resumeGameId ? card.picture ?? 0 : firstPictures[card.id] ?? card.picture ?? 0) : undefined;
    const [startingId, setStartingId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    // A NEW game takes a few seconds to deal. The player spends them on the card they
    // would read first anyway: their role (always a villager in a starter game) over the
    // story's picture. `gameId` arrives when the game exists; `begun` is the button pressed
    // before that, in which case the game opens the moment it is ready.
    const [intro, setIntro] = useState<{templateId: string; gameId?: string; begun?: boolean} | null>(null);

    // The languages the stories can be played in (a story without a translation is dealt
    // in its own language: the server decides). The picker shows only with a real choice.
    const offered = GAME_LANGUAGES.filter(l => cards.some(card => card.languages?.includes(l.code)));
    const offeredCodes = offered.map(l => l.code).join(',');
    const [language, setLanguage] = useState(DEFAULT_GAME_LANGUAGE);
    // After mount (the server cannot know): the last pick, else the browser's language.
    useEffect(() => {
        setLanguage(preferredLanguage(offeredCodes.split(',')));
    }, [offeredCodes]);
    const chooseLanguage = (code: string) => {
        setLanguage(code);
        rememberLanguage(code);
    };

    // The table size, for an account (a guest always plays the smallest): every size some
    // story offers. A story without the picked size is dealt at its own smallest.
    const sizes = guest ? [] : [...new Set(cards.flatMap(card => card.tables.map(table => table.players)))].sort((x, y) => x - y);
    const sizeList = sizes.join(',');
    const [players, setPlayers] = useState(0);
    useEffect(() => {
        let saved = 0;
        try { saved = Number(localStorage.getItem(SIZE_STORAGE_KEY)); } catch { /* private mode */ }
        if (saved && sizeList.split(',').map(Number).includes(saved)) setPlayers(saved);
    }, [sizeList]);
    const choosePlayers = (size: number) => {
        setPlayers(size);
        try { localStorage.setItem(SIZE_STORAGE_KEY, String(size)); } catch { /* private mode */ }
    };
    /** What the picked size means (the roles follow the size, the same in every story that has it). */
    const pickedTable = cards.flatMap(card => card.tables).find(table => table.players === (players || sizes[0]));
    /** The table a card would deal now: the picked size when the story has it, else its smallest. */
    const tableOf = (card: StarterCard) => card.tables.find(table => table.players === players) ?? card.tables[0];

    // Coming back with the browser's Back button restores this page from the router's
    // cache, which still says "Play" for a story the player has just started. Ask the server
    // again on every mount, so the card offers Continue.
    useEffect(() => {
        router.refresh();
        // A full page restored from the browser's back/forward cache does not remount.
        const onPageShow = (event: PageTransitionEvent) => {
            if (event.persisted) {
                setStartingId(null);
                setIntro(null);
                router.refresh();
            }
        };
        window.addEventListener('pageshow', onPageShow);
        return () => window.removeEventListener('pageshow', onPageShow);
    }, [router]);

    const nameError = validatePlayerName(name);

    // The card opens the game the player already has from this story (the server decides,
    // so a stale card behaves the same) or deals one: a story is on a list once.
    const play = async (templateId: string) => {
        if (startingId) return;
        // An existing game already has its name; only a new one needs a valid name here.
        const resuming = cards.some(card => card.id === templateId && card.resumeGameId);
        if (nameError && !resuming) {
            setError(nameError);
            return;
        }
        setError(null);
        setStartingId(templateId);
        if (!resuming) setIntro({templateId});
        try {
            // A visitor asking for a free game: the device check runs now, with this click
            // (not on page load), and the server registers the device before it makes the
            // guest. Nothing is read when an existing game is only being opened.
            // A guest who already has a game was checked when it was made: nothing is read again.
            const browser = guest && !resuming && !cards.some(card => card.resumeGameId)
                ? {deviceId: readLocalDeviceId(), signals: (await collectBrowserSignals().catch(() => null)) ?? undefined}
                : undefined;
            const result = await createStarterGame(templateId, name, {language, browser, ...(players ? {players} : {}), picture: pictureOf(cards.find(card => card.id === templateId))});
            if (result.ok) {
                // A visitor became a guest inside that call: tell the session hooks (navbar,
                // device record) before the game page opens. Best effort.
                if (guest) await refreshSession().catch(() => null);
                if (resuming || result.existing) {
                    // An old game (also when a stale card said Play): no card, just open it.
                    setIntro(null);
                    router.push(`/games/${result.gameId}`);
                } else {
                    router.prefetch(`/games/${result.gameId}`);
                    setIntro(current => current ? {...current, gameId: result.gameId} : current);
                }
                return; // keep the buttons busy until the game page takes over
            }
            setIntro(null);
            setError(result.error);
            // A known device is asked to sign in, not offered another free game.
            if (result.error === GUEST_DEVICE_LIMIT_MESSAGE) openLoginDialog('/games');
            if (result.error === GUEST_STORY_LIMIT_MESSAGE) openLoginDialog('/games/start');
        } catch {
            setIntro(null);
            setError('Could not start the game. Please try again.');
        }
        setStartingId(null);
    };

    // The role card's button. The game page is told the card has been read, so it opens
    // straight on the story (GamePage reads both keys). Storage failures only mean the
    // game shows its own card once more.
    const introGameId = intro?.gameId;
    const introBegun = intro?.begun === true;
    useEffect(() => {
        if (!introGameId || !introBegun) return;
        try {
            localStorage.setItem(`roleCardSeen:${introGameId}`, '1');
            sessionStorage.setItem(starterIntroKey(introGameId), '1');
        } catch { /* private mode */ }
        router.push(`/games/${introGameId}`);
    }, [introGameId, introBegun, router]);
    const introCard = intro ? cards.find(card => card.id === intro.templateId) : undefined;
    // The role card is in the language the story is dealt in (its own when it has no
    // translation); the text is fetched as soon as the language is known.
    const cardLanguage = (card: StarterCard) => card.languages?.includes(language) ? language : card.languages?.[0];
    const {t} = useUiText(introCard ? cardLanguage(introCard) : language);
    const tableLine = (table: StarterCard['tables'][number]) => {
        const english = starterTableLine(table.players, table.werewolfCount, table.specialRoles);
        // The fixed tables are translated as whole lines; an odd one is described in English.
        const key = `card_table_${table.players}` as UiTextKey;
        return UI_TEXT_EN[key] === english ? t(key) : english;
    };

    // The stories are ONE row that scrolls sideways: three cards on a wide screen, two on a
    // medium one, one on a phone with the edge of the next showing. `shown` is which cards
    // are in view (the dots), and the arrows appear only when there is more to either side.
    const trackRef = useRef<HTMLUListElement>(null);
    const [shown, setShown] = useState<boolean[]>([]);
    const [more, setMore] = useState({before: false, after: false});
    const measure = useCallback(() => {
        const track = trackRef.current;
        if (!track) return;
        const left = track.scrollLeft, right = left + track.clientWidth;
        setShown(Array.from(track.children).map(child => {
            const el = child as HTMLElement;
            const middle = el.offsetLeft + el.offsetWidth / 2;
            return middle > left && middle < right;
        }));
        setMore({before: left > 4, after: right < track.scrollWidth - 4});
    }, []);
    useEffect(() => {
        measure();
        const track = trackRef.current;
        if (!track || typeof ResizeObserver === 'undefined') return;
        // The track's own size, not the window's: a breakpoint changes the cards' width
        // after the window's resize event has fired.
        const observer = new ResizeObserver(measure);
        observer.observe(track);
        Array.from(track.children).forEach(child => observer.observe(child));
        return () => observer.disconnect();
    }, [measure, cards.length]);
    const slide = (direction: 1 | -1) => {
        const track = trackRef.current;
        if (track) track.scrollBy({left: direction * track.clientWidth, behavior: 'smooth'});
    };
    const slideTo = (index: number) => {
        const track = trackRef.current;
        const card = track?.children[index] as HTMLElement | undefined;
        if (track && card) track.scrollTo({left: card.offsetLeft, behavior: 'smooth'});
    };
    const slides = more.before || more.after;
    const arrowClass = 'hidden sm:flex absolute top-1/2 -translate-y-1/2 z-10 w-9 h-9 items-center justify-center rounded-full bg-[var(--bg-1)] text-[var(--fg-0)] border border-[var(--line-2)] shadow-subtle hover:border-[var(--line-3)] transition-colors duration-[120ms]';

    return (
        <div className={`w-full ${backdrop ? 'relative isolate' : ''}`}>
            {!(guest && cards.every(card => card.resumeGameId)) && <div className={`flex flex-col items-start gap-3 mb-5 md:flex-row md:items-center md:gap-6 ${backdrop ? '' : 'md:justify-between'}`}>
            <label className="flex items-center gap-3 flex-wrap">
                <span className="text-[13px] font-medium text-[var(--fg-1)]">Your name</span>
                <input
                    value={name}
                    onChange={e => { setName(e.target.value); setError(null); }}
                    maxLength={INPUT_LIMITS.playerName}
                    placeholder="One word"
                    aria-label="Your name in the game"
                    className="w-[200px] px-3 py-2 text-[14px] rounded-[var(--radius-md)] bg-[var(--bg-1)] text-[var(--fg-0)] border border-[var(--line-2)] focus:border-[var(--accent)] focus:outline-none transition-colors duration-[120ms]"
                />
                <span className="text-[12px] text-[var(--fg-2)]">Letters and numbers, no spaces.</span>
            </label>
            {offered.length > 1 && <label className="flex items-center gap-3">
                <span className="text-[13px] font-medium text-[var(--fg-1)]">Language</span>
                {/* The browser's own arrow sits on the border: ours, with room on its right. */}
                <span className="relative">
                    <select
                        value={language}
                        onChange={e => chooseLanguage(e.target.value)}
                        aria-label="The language the game is played in"
                        className="appearance-none pl-3 pr-9 py-2 text-[14px] rounded-[var(--radius-md)] bg-[var(--bg-1)] text-[var(--fg-0)] border border-[var(--line-2)] focus:border-[var(--accent)] focus:outline-none transition-colors duration-[120ms]"
                    >
                        {offered.map(l => <option key={l.code} value={l.code}>{l.native}</option>)}
                    </select>
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fg-2)]">
                        <path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                </span>
            </label>}
            {sizes.length > 1 && <div role="group" aria-label="How many players sit at the table" className="flex items-center gap-3">
                <span className="text-[13px] font-medium text-[var(--fg-1)]">Table</span>
                <div className="flex rounded-[var(--radius-md)] border border-[var(--line-2)] overflow-hidden bg-[var(--bg-1)]">
                    {sizes.map(size => {
                        const picked = size === (players || sizes[0]);
                        return (
                            <button
                                key={size}
                                type="button"
                                onClick={() => choosePlayers(size)}
                                aria-pressed={picked}
                                className={`px-3 py-2 text-[14px] transition-colors duration-[120ms] ${picked ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-semibold' : 'text-[var(--fg-1)] hover:text-[var(--fg-0)] hover:bg-[var(--bg-2)]'}`}
                            >
                                {size}
                            </button>
                        );
                    })}
                </div>
            </div>}
            </div>}
            {pickedTable && sizes.length > 1 && (
                <p className="relative m-0 -mt-2 mb-5 text-[12.5px] text-[var(--fg-2)]">
                    {starterTableLine(pickedTable.players, pickedTable.werewolfCount, pickedTable.specialRoles)} You are a villager.
                </p>
            )}
            {guest && !cards.some(card => card.resumeGameId) && <DeviceCheckNote className="mb-4" />}

            {error && (
                <div role="alert" className="mb-4 px-4 py-3 text-[13px] text-[var(--fg-0)] border border-[oklch(62%_0.19_25_/_0.45)] bg-[oklch(62%_0.19_25_/_0.08)] rounded-[var(--radius-lg)]">
                    {error}
                </div>
            )}

            {/* On the body, not here: a parent that clips or fades (the lobby's sliding section) would cut this full-screen card to its own box. */}
            {intro && introCard && typeof document !== 'undefined' && createPortal(
                <RoleCard
                    role={GAME_ROLES.VILLAGER}
                    own
                    locked
                    backdropSrc={starterCardPictureUrl(introCard, pictureOf(introCard))}
                    language={cardLanguage(introCard)}
                    note={<>{introCard.title}. {tableLine(tableOf(introCard))}</>}
                    actionLabel={t(!intro.begun ? 'card_begin' : intro.gameId ? 'card_opening' : 'card_setting_table')}
                    actionDisabled={intro.begun === true}
                    onClose={() => setIntro(current => current ? {...current, begun: true} : current)}
                />,
                document.body,
            )}

            {startingId && !intro && (
                <div role="status" className="mb-4 px-4 py-3 text-[13px] text-[var(--fg-1)] border border-[var(--line-2)] bg-[var(--bg-1)] rounded-[var(--radius-lg)]">
                    Setting the table… your game opens in a moment.
                </div>
            )}

            {/* The picture behind the cards: it stands on their top edge, which hides its foot. */}
            {backdrop && <div className="relative h-0 -z-10">{backdrop}</div>}

            <div className="relative">
            {more.before && <button type="button" onClick={() => slide(-1)} aria-label="Earlier stories" className={`${arrowClass} left-2`}>‹</button>}
            {more.after && <button type="button" onClick={() => slide(1)} aria-label="More stories" className={`${arrowClass} right-2`}>›</button>}
            <ul ref={trackRef} onScroll={measure} className="m-0 p-0 list-none flex gap-4 overflow-x-auto snap-x snap-mandatory [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {cards.map(card => {
                    const starting = startingId === card.id;
                    return (
                        <li key={card.id} className="shrink-0 snap-start basis-[86%] sm:basis-[calc((100%-1rem)/2)] lg:basis-[calc((100%-2rem)/3)] flex flex-col overflow-hidden bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] shadow-subtle hover:border-[var(--line-3)] transition-all duration-[120ms]">
                            <div className="aspect-[16/9] bg-[var(--bg-2)] overflow-hidden">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={starterCardPictureUrl(card, pictureOf(card))} alt="" className="w-full h-full object-cover" loading="lazy" />
                            </div>
                            <div className="flex flex-col gap-2 p-4 flex-grow">
                                <h3 className="m-0 text-[16px] font-semibold text-[var(--fg-0)] tracking-[-0.01em]">
                                    {card.title}
                                    {card.draft && <span className="ml-2 align-middle text-[10.5px] font-medium uppercase tracking-[0.06em] px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--line-2)] text-[var(--fg-2)]">Draft · local only</span>}
                                </h3>
                                <p className="m-0 text-[13px] leading-[1.55] text-[var(--fg-2)] flex-grow">{card.hook}</p>
                                <div className="flex items-center justify-between gap-3 pt-2">
                                    <span className="text-[11.5px] text-[var(--fg-2)] whitespace-nowrap">{card.locked ? 'Free with an account' : card.walled ? 'Day 2 is waiting for you' : card.finished ? 'Finished · delete it to play again' : card.resumeGameId ? 'In progress' : <>{tableOf(card).players} players · you&apos;re a villager</>}</span>
                                    <div className="flex items-center gap-3">
                                        <button
                                            type="button"
                                            onClick={() => card.locked ? openLoginDialog('/games/start') : card.walled ? openLoginDialog(`/games/${card.resumeGameId}`) : play(card.id)}
                                            disabled={!!startingId}
                                            className="px-4 py-2 text-[13px] font-semibold rounded-[var(--radius-md)] bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed transition-all duration-[120ms]"
                                        >
                                            {starting ? 'Opening…' : card.locked ? 'Sign in to play' : card.walled ? 'Sign in to continue' : card.finished ? 'Open' : card.resumeGameId ? 'Continue' : guest ? 'Play' : 'Create'}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </li>
                    );
                })}
            </ul>
            </div>
            {slides && (
                <div className="flex justify-center gap-2 mt-3">
                    {cards.map((card, index) => (
                        <button
                            key={card.id}
                            type="button"
                            onClick={() => slideTo(index)}
                            aria-label={`Show ${card.title}`}
                            className={`w-2 h-2 rounded-full transition-colors duration-[120ms] ${shown[index] ? 'bg-[var(--accent)]' : 'bg-[var(--line-3)] hover:bg-[var(--fg-2)]'}`}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
