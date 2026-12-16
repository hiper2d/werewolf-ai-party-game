'use client';

import React, { useState } from 'react';
import { Game } from '@/app/api/game-models';
import { setSeatPayer } from '@/app/api/seat-actions';
import PlayerAvatar from '@/app/components/PlayerAvatar';
import { getAvatarView } from '@/app/utils/avatar-utils';

/**
 * WHO SHARES THE BILL of a shared game (app/utils/bill.ts), opened from the "host" tag in
 * the players list. Everybody at the table reads it; only the host's screen can change it
 * (`canEdit`, and the server refuses anybody else). The host's own row is always on, and a
 * dead player's is off: the dead watch and do not pay. A PAID PLAYER COVERS THE TABLE: while
 * one is on the bill, the players on Free are `covered` and pay nothing.
 */
export default function BillDialog({ game, canEdit, onGame, onClose }: {
    game: Game;
    canEdit: boolean;
    onGame: (game: Game) => void;
    onClose: () => void;
}) {
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const host = game.table?.hostCharacter;
    const payers = game.table?.bill?.payers ?? [];
    const covered = game.table?.bill?.covered ?? [];
    const people = [
        { name: game.humanPlayerName, alive: game.humanPlayerIsAlive, you: true },
        ...game.bots.filter(bot => bot.human).map(bot => ({ name: bot.name, alive: bot.isAlive, you: false })),
    ].sort((a, b) => Number(b.name === host) - Number(a.name === host));

    const change = async (name: string, payer: boolean) => {
        setBusy(name);
        setError(null);
        try {
            const result = await setSeatPayer(game.id, name, payer);
            if (result.ok) onGame(result.game); else setError(result.error);
        } catch {
            setError('Could not change it. Try again.');
        } finally {
            setBusy(null);
        }
    };

    const tag = 'text-[9px] font-mono font-semibold uppercase tracking-[0.08em] px-1.5 py-0.5 rounded border';

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
            <div className="relative z-10 max-w-md w-full mx-4 bg-[var(--bg-1)] border border-[var(--line-1)] rounded-[var(--radius-xl)] shadow-pop">
                <div className="px-5 pt-5 pb-2">
                    <h3 className="text-[16px] font-semibold text-[var(--fg-0)]">Who shares the cost</h3>
                </div>
                <div className="px-5 pb-5">
                    <p className="text-[13px] text-[var(--fg-1)] mb-4">
                        {payers.length > 1
                            ? `What the bots and the Game Master cost is split equally, ${payers.length} ways.`
                            : `${payers[0] ?? host ?? 'The host'} pays for what the bots and the Game Master cost.`}
                        {covered.length > 0 && ' Players on Free play free while a Paid player is at the table.'}
                        {' '}{canEdit ? 'Uncheck a player to take them off the bill: the rest cover their share.' : 'Only the host can change this.'}
                    </p>
                    <ul className="space-y-1.5 mb-4">
                        {people.map(person => {
                            const isHost = person.name === host;
                            const on = payers.includes(person.name);
                            const locked = !canEdit || isHost || !person.alive || busy !== null;
                            const free = covered.includes(person.name);
                            const note = on ? (payers.length > 1 ? `Pays 1/${payers.length}` : 'Pays for the table') : free ? 'Free: a Paid player pays' : !person.alive ? 'Dead: no longer pays' : 'Plays free';
                            return (
                                <li key={person.name}>
                                    <label className={`flex items-center gap-3 px-3 py-2 rounded-[var(--radius-md)] border border-[var(--line-2)] bg-[var(--bg-2)] ${locked ? '' : 'cursor-pointer hover:bg-[var(--bg-3)]'}`}>
                                        <input
                                            type="checkbox"
                                            checked={on || free}
                                            disabled={locked}
                                            onChange={e => change(person.name, e.target.checked)}
                                            aria-label={`${person.name} shares the cost`}
                                        />
                                        <PlayerAvatar name={person.name} size={28} isDead={!person.alive} avatarUrl={getAvatarView(game, person.name)?.url} focus={getAvatarView(game, person.name)?.focus} />
                                        <span className="flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
                                            <span className={`text-[13px] font-medium truncate ${person.alive ? 'text-[var(--fg-0)]' : 'line-through text-[var(--fg-3)]'}`}>{person.name}</span>
                                            {isHost && <span className={`${tag} bg-[var(--bg-3)] border-[var(--line-3)] text-[var(--fg-1)]`}>host</span>}
                                            {on && covered.length > 0 && <span className={`${tag} bg-[oklch(60%_0.10_70_/_0.12)] border-[oklch(60%_0.10_70_/_0.3)] text-[oklch(75%_0.10_70)]`}>sponsor</span>}
                                            {person.you && <span className={`${tag} bg-[var(--accent-soft)] border-[var(--accent-line)] text-[var(--accent)]`}>you</span>}
                                        </span>
                                        <span className="text-[12px] text-[var(--fg-2)] whitespace-nowrap">{busy === person.name ? 'Saving…' : note}</span>
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                    <p className="text-[12px] text-[var(--fg-2)] mb-4">
                        A player on Paid pays for the table from their balance, and several split it. If nobody at the table is on Paid, the cost is split between everybody, each from their own free play. A player who pays and has been away for two minutes, or has run out, pauses the game.
                    </p>
                    {error && <p className="mb-3 text-[12px] text-[var(--danger)]">{error}</p>}
                    <div className="flex justify-end">
                        <button
                            className="px-4 py-2 text-[13px] font-medium rounded-[var(--radius-md)] bg-[var(--bg-3)] border border-[var(--line-3)] text-[var(--fg-0)] hover:bg-[var(--bg-4)] transition-all duration-[120ms]"
                            onClick={onClose}
                        >
                            Close
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
