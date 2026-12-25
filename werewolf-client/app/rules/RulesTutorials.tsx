'use client';

import {useEffect, useState} from "react";
import {usePathname, useRouter, useSearchParams} from "next/navigation";
import SelectDropdown from "@/app/components/SelectDropdown";
import {DEFAULT_GAME_LANGUAGE, GAME_LANGUAGES} from "@/app/ai/game-language";
import {PLAY_STYLE_CONFIGS} from "@/app/api/game-models";
import type {UiTextKey} from "@/app/i18n/en";
import {preferredLanguage, rememberLanguage} from "@/app/i18n/preferred-language";
import {type UiText, useUiText} from "@/app/i18n/use-ui-text";
import {ROLE_DETAILS} from "@/app/rules/role-details";

/** Title and description: `tut_<id>_title` / `tut_<id>_desc` in app/i18n/en.ts. */
interface TutorialVideo {
    id: string;
    youtubeId: string | null;
    duration: string | null;
}

const OVERVIEW_VIDEO = {
    youtubeId: '6x5awI8HRK0',
    title: 'The Rules in 2 Minutes',
};

const TUTORIALS: TutorialVideo[] = [
    {
        id: 'create-a-game',
        youtubeId: 'nwHEuNbRXXQ',
        duration: '1:30',
    },
    {
        id: 'full-game',
        youtubeId: 'cPpwOJtGilQ',
        duration: '5:44',
    },
    {
        id: 'special-roles',
        youtubeId: null,
        duration: null,
    },
];

const READY_TUTORIALS = TUTORIALS.filter(t => t.youtubeId !== null);

function PlayIcon({className}: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" className={className}>
            <path d="M8 5.14v13.72a1 1 0 0 0 1.54.84l10.3-6.86a1 1 0 0 0 0-1.68L9.54 4.3A1 1 0 0 0 8 5.14Z"/>
        </svg>
    );
}

function ClockIcon({className}: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
             strokeLinejoin="round" className={className}>
            <circle cx="12" cy="12" r="9"/>
            <path d="M12 7v5l3 2"/>
        </svg>
    );
}

function BookIcon({className}: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
             strokeLinejoin="round" className={className}>
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>
        </svg>
    );
}

function FilmIcon({className}: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
             strokeLinejoin="round" className={className}>
            <rect x="2" y="3" width="20" height="18" rx="2"/>
            <path d="M7 3v18M17 3v18M2 8h5M2 16h5M17 8h5M17 16h5"/>
        </svg>
    );
}

function VideoPlayer({youtubeId, title, autoplay}: { youtubeId: string; title: string; autoplay: boolean }) {
    return (
        <div className="relative w-full aspect-video rounded-lg overflow-hidden border border-[var(--line-2)] bg-black">
            <iframe
                key={youtubeId}
                className="absolute inset-0 w-full h-full"
                src={`https://www.youtube-nocookie.com/embed/${youtubeId}${autoplay ? '?autoplay=1' : ''}`}
                title={title}
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
            />
        </div>
    );
}

function RuleNumber({n}: { n: number }) {
    return (
        <span className="w-[22px] h-[22px] rounded-full flex-shrink-0 border border-[var(--line-2)] bg-[var(--bg-2)]
                         text-[var(--fg-1)] font-mono text-[11px] grid place-items-center">
            {n}
        </span>
    );
}

function RulesTab({t}: { t: UiText }) {
    return (
        <div>
            <VideoPlayer youtubeId={OVERVIEW_VIDEO.youtubeId} title={OVERVIEW_VIDEO.title} autoplay={false}/>

            <div className="mt-[30px] flex flex-col gap-[26px]">
                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={1}/> {t('rules_idea')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_idea_1')}
                    </p>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_idea_2')}
                    </p>
                </div>

                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={2}/> {t('rules_teams')}
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2.5 ml-8">
                        <div className="border border-[var(--line-1)] rounded-lg bg-[var(--bg-1)] px-4 py-3.5">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-text)]">
                                <span className="w-2 h-2 rounded-full bg-[var(--accent)] shadow-[0_0_7px_var(--accent-line)]"/>
                                {t('rules_village')}
                            </div>
                            <p className="mt-[7px] text-[13px] text-[var(--fg-2)] leading-[1.55]">
                                {t('rules_village_text')}
                            </p>
                        </div>
                        <div className="border border-[var(--line-1)] rounded-lg bg-[var(--bg-1)] px-4 py-3.5">
                            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--danger)]">
                                <span className="w-2 h-2 rounded-full bg-[var(--danger)] shadow-[0_0_7px_var(--danger-line)]"/>
                                {t('rules_werewolves')}
                            </div>
                            <p className="mt-[7px] text-[13px] text-[var(--fg-2)] leading-[1.55]">
                                {t('rules_werewolves_text')}
                            </p>
                        </div>
                    </div>
                </div>

                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={3}/> {t('rules_round')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_round_lead')}
                    </p>
                    <ul className="mt-2 ml-8 pl-[18px] list-disc text-[14px] text-[var(--fg-1)] leading-[1.6] space-y-1.5">
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_discussion')}</b> {t('rules_discussion_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_voting')}</b> {t('rules_voting_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_night')}</b> {t('rules_night_text')}
                        </li>
                    </ul>
                </div>

                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={4}/> {t('rules_winning')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_winning_text')}
                    </p>
                </div>

                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={5}/> {t('rules_roles')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_roles_lead')}
                    </p>
                    <div className="flex flex-col gap-3 mt-2.5 ml-8">
                        {ROLE_DETAILS.map(role => {
                            const line = (part: string) => t(`role_${role.name.toLowerCase()}_${part}` as UiTextKey);
                            return (
                            <div key={role.name}
                                 className="border border-[var(--line-1)] rounded-lg bg-[var(--bg-1)] px-4 py-3.5">
                                <div className="flex items-center gap-2.5 flex-wrap">
                                    <span className={`flex items-center gap-2 text-[13px] font-semibold ${
                                        role.team === 'werewolf' ? 'text-[var(--danger)]' : 'text-[var(--accent-text)]'
                                    }`}>
                                        <span className={`w-2 h-2 rounded-full ${
                                            role.team === 'werewolf'
                                                ? 'bg-[var(--danger)] shadow-[0_0_7px_var(--danger-line)]'
                                                : 'bg-[var(--accent)] shadow-[0_0_7px_var(--accent-line)]'
                                        }`}/>
                                        {line('name')}
                                    </span>
                                    <span className={`font-mono text-[10px] uppercase tracking-[0.06em] border rounded px-1.5 py-px ${
                                        role.team === 'werewolf'
                                            ? 'text-[var(--danger)] border-[var(--danger-line)]'
                                            : 'text-[var(--fg-2)] border-[var(--line-2)]'
                                    }`}>
                                        {t(role.team === 'werewolf' ? 'rules_werewolf_team' : 'rules_village_team')}
                                    </span>
                                    {role.nightOrder && (
                                        <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--fg-2)] border border-[var(--line-2)] rounded px-1.5 py-px">
                                            {line('order')}
                                        </span>
                                    )}
                                </div>
                                <p className="mt-[7px] text-[13px] text-[var(--fg-1)] leading-[1.55]">
                                    {line('body')}
                                </p>
                                {role.oneTimeAbility && (
                                    <p className="mt-1.5 text-[13px] text-[var(--fg-1)] leading-[1.55]">
                                        <b className="text-[var(--fg-0)]">{t('role_ability_label')}</b> {line('ability')}
                                    </p>
                                )}
                            </div>
                            );
                        })}
                    </div>
                </div>

                <div>
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={6}/> {t('rules_styles')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_styles_lead')}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2.5 ml-8">
                        {Object.keys(PLAY_STYLE_CONFIGS).map(key => (
                            <div key={key}
                                 className="border border-[var(--line-1)] rounded-lg bg-[var(--bg-1)] px-4 py-3.5">
                                <div className="text-[13px] font-semibold text-[var(--fg-0)]">{t(`style_${key}_name` as UiTextKey)}</div>
                                <p className="mt-[7px] text-[13px] text-[var(--fg-2)] leading-[1.55]">
                                    {t(`style_${key}_desc` as UiTextKey)}
                                </p>
                            </div>
                        ))}
                    </div>
                </div>

                <div id="friends">
                    <h3 className="flex items-center gap-2.5 text-[15px] font-semibold text-[var(--fg-0)]">
                        <RuleNumber n={7}/> {t('rules_friends')}
                    </h3>
                    <p className="mt-2 ml-8 text-[14px] text-[var(--fg-1)] leading-[1.62] max-w-[66ch]">
                        {t('rules_friends_lead')}
                    </p>
                    <ul className="mt-2 ml-8 pl-[18px] list-disc text-[14px] text-[var(--fg-1)] leading-[1.6] space-y-1.5">
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_inviting')}</b> {t('rules_inviting_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_host')}</b> {t('rules_host_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_different')}</b> {t('rules_different_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_pays')}</b> {t('rules_pays_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_waits')}</b> {t('rules_waits_text')}
                        </li>
                        <li>
                            <b className="text-[var(--fg-0)]">{t('rules_models')}</b> {t('rules_models_text')}
                        </li>
                    </ul>
                </div>
            </div>
        </div>
    );
}

function TutorialsTab({t, translated}: { t: UiText; translated: boolean }) {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const active = (selectedId && TUTORIALS.find(t => t.id === selectedId)) || READY_TUTORIALS[0];

    return (
        <div>
            {active?.youtubeId && (
                <VideoPlayer youtubeId={active.youtubeId} title={t(`tut_${active.id}_title` as UiTextKey)} autoplay={selectedId !== null}/>
            )}

            {translated && <p className="mt-2.5 text-[12px] text-[var(--fg-2)]">{t('rules_videos_english')}</p>}

            <div className="mt-[26px] flex flex-col gap-2.5">
                <div className="flex items-center justify-between font-mono text-[11px] tracking-[0.1em] uppercase text-[var(--fg-2)] mb-0.5">
                    <span>{t('tut_series')}</span>
                    <span>{t('tut_count', {count: TUTORIALS.length})}</span>
                </div>

                {TUTORIALS.map(tutorial => {
                    const isReady = tutorial.youtubeId !== null;
                    const isActive = isReady && tutorial.id === active?.id;
                    return (
                        <button
                            key={tutorial.id}
                            type="button"
                            disabled={!isReady}
                            onClick={() => setSelectedId(tutorial.id)}
                            className={`flex gap-3.5 p-2.5 border rounded-lg text-left transition-all duration-[120ms] ${
                                isActive
                                    ? 'border-[var(--accent-line)] bg-[var(--accent-soft)]'
                                    : isReady
                                        ? 'border-[var(--line-1)] bg-[var(--bg-1)] cursor-pointer hover:border-[var(--line-3)] hover:bg-[var(--bg-2)]'
                                        : 'border-[var(--line-1)] bg-[var(--bg-1)] opacity-[0.62] cursor-default'
                            }`}
                        >
                            <div className={`relative flex-shrink-0 w-[150px] h-[84px] rounded-md overflow-hidden grid place-items-center ${
                                isReady ? 'bg-[#12161b] text-white/90' : 'bg-[var(--bg-3)] text-[var(--fg-3)]'
                            }`}>
                                {isReady ? (
                                    <>
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                            src={`https://i.ytimg.com/vi/${tutorial.youtubeId}/mqdefault.jpg`}
                                            alt=""
                                            className="absolute inset-0 w-full h-full object-cover"
                                        />
                                        <span className="relative w-[30px] h-[30px] rounded-full bg-white/[0.12] border border-white/[0.22] grid place-items-center backdrop-blur-[2px]">
                                            <PlayIcon className="w-[13px] h-[13px] ml-0.5"/>
                                        </span>
                                        {tutorial.duration && (
                                            <span className="absolute bottom-[5px] right-[5px] bg-black/65 text-white font-mono text-[9px] px-[5px] py-0.5 rounded">
                                                {tutorial.duration}
                                            </span>
                                        )}
                                    </>
                                ) : (
                                    <ClockIcon className="w-5 h-5"/>
                                )}
                            </div>

                            <div className="flex-1 min-w-0 self-center">
                                <div className="text-[14px] font-semibold text-[var(--fg-0)]">{t(`tut_${tutorial.id}_title` as UiTextKey)}</div>
                                <div className="text-[13px] text-[var(--fg-2)] mt-[3px] line-clamp-2">{t(`tut_${tutorial.id}_desc` as UiTextKey)}</div>
                                <div className="flex flex-wrap items-center gap-x-[9px] gap-y-1 mt-2">
                                    {isReady && tutorial.duration && (
                                        <>
                                            <span className="font-mono text-[11px] text-[var(--fg-2)]">{tutorial.duration}</span>
                                            <span className="w-[3px] h-[3px] rounded-full bg-[var(--fg-3)]"/>
                                        </>
                                    )}
                                    {isActive ? (
                                        <span className="text-[10px] uppercase tracking-[0.05em] text-[var(--accent-text)] border border-[var(--accent-line)] bg-[var(--accent-soft)] rounded px-1.5 py-px">
                                            {t('tut_playing')}
                                        </span>
                                    ) : isReady ? (
                                        <span className="text-[10px] uppercase tracking-[0.05em] text-[var(--fg-2)] border border-[var(--line-2)] rounded px-1.5 py-px">
                                            {t('tut_tutorial')}
                                        </span>
                                    ) : (
                                        <span className="text-[10px] uppercase tracking-[0.05em] text-[var(--fg-3)] border border-[var(--line-2)] rounded px-1.5 py-px">
                                            {t('tut_soon')}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

export default function RulesTutorials() {
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const activeTab: 'rules' | 'tutorials' = searchParams.get('tab') === 'tutorials' ? 'tutorials' : 'rules';

    // The page has no game to take a language from: the last one picked anywhere, else the
    // browser's. The server renders English (what search engines read).
    const [language, setLanguage] = useState(DEFAULT_GAME_LANGUAGE);
    useEffect(() => setLanguage(preferredLanguage()), []);
    const {t, lang} = useUiText(language);

    const setTab = (tab: 'rules' | 'tutorials') => {
        router.replace(tab === 'rules' ? pathname : `${pathname}?tab=tutorials`, {scroll: false});
    };

    const tabClass = (isActive: boolean) =>
        `flex items-center gap-[7px] text-[13px] font-medium px-[18px] py-2 rounded-full border transition-all duration-[120ms] ${
            isActive
                ? 'bg-[var(--accent-soft)] border-[var(--accent-line)] text-[var(--accent-text)]'
                : 'border-transparent text-[var(--fg-1)] hover:text-[var(--fg-0)]'
        }`;

    return (
        <div className="h-full overflow-auto text-[var(--fg-0)]">
            <div lang={lang} className="max-w-[860px] mx-auto w-full px-7 pt-[38px] pb-[60px]">
                <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-[1_1_300px]">
                    <div className="font-mono text-[11px] tracking-[0.12em] uppercase text-[var(--fg-2)] mb-2">
                        {t('rules_kicker')}
                    </div>
                    <h1 className="text-[27px] font-bold tracking-[-0.02em]">{t('rules_title')}</h1>
                    <p className="text-[14px] text-[var(--fg-2)] mt-[7px] max-w-[60ch]">
                        {t('rules_lead')}
                    </p>
                </div>
                <div className="flex-[0_0_190px]">
                    <div className="mb-1.5 text-[12px] font-medium text-[var(--fg-1)]">{t('rules_language')}</div>
                    <SelectDropdown
                        options={GAME_LANGUAGES.map(l => ({value: l.code, label: l.native, secondaryLabel: l.code === DEFAULT_GAME_LANGUAGE ? undefined : l.name}))}
                        value={language}
                        onChange={code => { setLanguage(code); rememberLanguage(code); }}
                    />
                </div>
                </div>

                <div className="inline-flex gap-1 my-0 mt-[18px] mb-[26px] p-1 bg-[var(--bg-2)] border border-[var(--line-2)] rounded-full"
                     role="tablist">
                    <button type="button" role="tab" aria-selected={activeTab === 'rules'}
                            className={tabClass(activeTab === 'rules')} onClick={() => setTab('rules')}>
                        <BookIcon className="w-[15px] h-[15px]"/> {t('rules_tab_rules')}
                    </button>
                    <button type="button" role="tab" aria-selected={activeTab === 'tutorials'}
                            className={tabClass(activeTab === 'tutorials')} onClick={() => setTab('tutorials')}>
                        <FilmIcon className="w-[15px] h-[15px]"/> {t('rules_tab_tutorials')}
                        <span className={`font-mono text-[10px] rounded-full px-1.5 leading-4 border ${
                            activeTab === 'tutorials'
                                ? 'text-[var(--accent-text)] border-[var(--accent-line)]'
                                : 'text-[var(--fg-2)] border-[var(--line-2)]'
                        }`}>
                            {READY_TUTORIALS.length}
                        </span>
                    </button>
                </div>

                {activeTab === 'rules' ? <RulesTab t={t}/> : <TutorialsTab t={t} translated={lang !== DEFAULT_GAME_LANGUAGE}/>}
            </div>
        </div>
    );
}
