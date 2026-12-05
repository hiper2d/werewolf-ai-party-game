'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { leavePreviewDraft, updatePreviewClaim } from '@/app/api/preview-share-actions';
import { SharedPreviewView } from '@/app/utils/preview-share';
import { usePreviewView } from '@/app/games/preview/use-preview-view';
import { getVoiceConfig, VoiceProvider } from '@/app/ai/voice-config';
import { INPUT_LIMITS } from '@/app/utils/input-limits';
import { sanitizePlayerName } from '@/app/utils/name-utils';
import SelectDropdown from '@/app/components/SelectDropdown';
import ExpandableTextarea from '@/app/components/ExpandableTextarea';
import { InitialAvatar, inputStyle, labelStyle, monoLabel, monoMeta, secondaryButton } from '@/app/games/newgame/components/form-ui';

const CARD = 'bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] p-4 flex flex-col';

interface Mine { name: string; story: string; voice: string; voiceStyle?: string }

/**
 * A joined player's page of a shared preview: the opening story and the cast as they are
 * right now (live), and the player's own character with its name, story and voice to
 * write. Saved a moment after the typing stops. When the host starts the game the page
 * goes there.
 */
export default function SharedPreview({ initial }: { initial: SharedPreviewView }) {
    const router = useRouter();
    const [view, setView] = useState(initial);
    const mineOf = (v: SharedPreviewView): Mine | null => {
        const me = v.cast.find(member => member.mine);
        return me ? { name: me.name, story: me.story, voice: me.voice, ...(me.voiceStyle !== undefined ? { voiceStyle: me.voiceStyle } : {}) } : null;
    };
    const [mine, setMine] = useState<Mine | null>(() => mineOf(initial));
    const [saveState, setSaveState] = useState<'saving' | 'saved' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    // What the server last had of this player's character: a live view that only repeats
    // it must not overwrite what is being typed.
    const savedRef = useRef(JSON.stringify(mineOf(initial)));
    const dirtyRef = useRef(false);

    usePreviewView(initial.draftId, next => {
        if (next.gameId) {
            router.push(`/games/${next.gameId}`);
            return;
        }
        setView(next);
        const theirs = mineOf(next);
        if (!theirs) {
            setGone(true);
            return;
        }
        // Another player's rename can change this player's story; take it unless typing.
        if (!dirtyRef.current) {
            savedRef.current = JSON.stringify(theirs);
            setMine(theirs);
        }
    }, () => setGone(true));

    useEffect(() => {
        if (!mine || gone) return;
        const json = JSON.stringify(mine);
        if (json === savedRef.current) {
            dirtyRef.current = false;
            return;
        }
        dirtyRef.current = true;
        const timer = setTimeout(async () => {
            setSaveState('saving');
            const result = await updatePreviewClaim(initial.draftId, mine);
            if (result.ok) {
                savedRef.current = json;
                dirtyRef.current = false;
                setError(null);
                setSaveState('saved');
            } else {
                setError(result.error);
                setSaveState(null);
            }
        }, 1200);
        return () => clearTimeout(timer);
    }, [mine, gone, initial.draftId]);

    const leave = async () => {
        const result = await leavePreviewDraft(initial.draftId);
        if (result.ok) router.push('/games');
        else setError(result.error);
    };

    if (gone || !mine) {
        return (
            <div className="max-w-[520px] mx-auto mt-16 px-4">
                <div className="bg-[var(--bg-1)] border border-[var(--line-2)] rounded-[var(--radius-xl)] p-6">
                    <h1 className="text-[18px] font-semibold text-[var(--fg-0)] mb-2">You are no longer in this game</h1>
                    <p className="text-[13px] text-[var(--fg-1)] mb-4">The host removed you, or the game was removed before it started.</p>
                    <Link href="/games" className="text-[13px] underline text-[var(--fg-0)]">Go to your games</Link>
                </div>
            </div>
        );
    }

    const voices = getVoiceConfig(view.voiceProvider as VoiceProvider).getVoices();
    const nameClean = sanitizePlayerName(mine.name);
    const nameError = !nameClean || nameClean !== mine.name ? 'A name is one word of letters and digits.' : null;

    return (
        <div className="max-w-[860px] mx-auto px-4 py-6 flex flex-col gap-[22px]">
            <div className="flex items-center gap-3 flex-wrap">
                <h1 className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[var(--fg-0)] capitalize">{view.theme}</h1>
                <span className={monoMeta}>
                    hosted by {view.hostName} · {view.cast.length + 1} players · waiting for the host to start
                    {saveState === 'saving' && ' · saving…'}
                    {saveState === 'saved' && ' · saved'}
                </span>
                <span className="flex-1" />
                <button type="button" className={secondaryButton} onClick={leave}>Leave</button>
            </div>

            <div className={`${CARD} gap-3 border-[var(--accent-line)]`} data-testid="my-character">
                <span className={monoLabel}>Your character</span>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
                    <div>
                        <label className={labelStyle} htmlFor="claim-name">Name</label>
                        <input
                            id="claim-name"
                            type="text"
                            className={`${inputStyle} ${nameError ? '!border-[var(--danger)]' : ''}`}
                            value={mine.name}
                            onChange={e => setMine({ ...mine, name: e.target.value })}
                            maxLength={INPUT_LIMITS.playerName}
                        />
                        {nameError && <p className="text-[var(--danger)] text-[11px] mt-1">{nameError}</p>}
                    </div>
                    <div>
                        <label className={labelStyle}>Voice</label>
                        <SelectDropdown
                            options={voices.map(voice => ({ value: voice.id, label: voice.id, secondaryLabel: voice.gender }))}
                            value={mine.voice}
                            onChange={val => setMine({ ...mine, voice: val })}
                        />
                    </div>
                    {mine.voiceStyle !== undefined && (
                        <div>
                            <label className={labelStyle} htmlFor="claim-voice-style">Voice style</label>
                            <input
                                id="claim-voice-style"
                                type="text"
                                className={inputStyle}
                                value={mine.voiceStyle}
                                onChange={e => setMine({ ...mine, voiceStyle: e.target.value })}
                                maxLength={INPUT_LIMITS.voiceStyle}
                                placeholder="e.g., sly and playful, a smile in the voice"
                            />
                        </div>
                    )}
                </div>
                <div>
                    <label className={labelStyle}>Story</label>
                    <ExpandableTextarea
                        className={inputStyle}
                        minHeight={110}
                        value={mine.story}
                        onChange={e => setMine({ ...mine, story: e.target.value })}
                        maxLength={INPUT_LIMITS.botStory}
                        placeholder="Who your character is"
                    />
                </div>
                <p className="m-0 text-[12px] text-[var(--fg-2)]">
                    The others read this story. Your role is secret and is dealt when the game starts; the portrait is drawn by the host.
                </p>
                {error && <p className="m-0 text-[13px] text-[var(--danger)]">{error}</p>}
            </div>

            <div className={`${CARD} gap-2`}>
                <span className={monoLabel}>Opening story</span>
                <p className="m-0 text-[13px] leading-[1.6] text-[var(--fg-1)] whitespace-pre-wrap">{view.scene}</p>
            </div>

            <div>
                <div className="flex items-center gap-3 mb-2.5">
                    <h2 className="m-0 text-[15px] font-semibold text-[var(--fg-0)]">Cast</h2>
                    <span className="flex-1 h-px bg-[var(--line-1)]" />
                </div>
                <div className="bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-lg)] overflow-hidden">
                    <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-[var(--line-1)]">
                        <InitialAvatar name={view.hostName || '?'} />
                        <span className="text-[14px] font-semibold text-[var(--fg-0)]">{view.hostName}</span>
                        <span className="font-mono text-[10px] tracking-[0.08em] text-[var(--fg-3)]">HOST</span>
                    </div>
                    {view.cast.map(member => (
                        <div key={member.slot} className="flex items-start gap-2.5 px-3.5 py-2.5 border-b border-[var(--line-1)] last:border-b-0">
                            <InitialAvatar name={member.name || '?'} />
                            <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`text-[14px] font-semibold ${member.mine ? 'text-[var(--you-fg)]' : 'text-[var(--fg-0)]'}`}>{member.name}</span>
                                    {member.mine && <span className="font-mono text-[10px] tracking-[0.08em] text-[var(--fg-3)]">YOU</span>}
                                    {member.taken && !member.mine && <span className="font-mono text-[10px] tracking-[0.08em] text-[var(--fg-3)]">PLAYER</span>}
                                </div>
                                <p className="m-0 mt-0.5 text-[12px] leading-[1.5] text-[var(--fg-2)]">{member.story}</p>
                            </div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}
