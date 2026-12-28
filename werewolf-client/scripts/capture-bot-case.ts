// Saves the moment a bot's turn failed in a real game as a case every model can be asked again:
// app/ai/evals/cases/<id>.json (read app/ai/evals/saved-cases.ts first). Reads the game, writes
// nothing to it. THE REPOSITORY IS PUBLIC, so this goes in two steps:
//   1. without --rewrites: every line a person typed becomes a [[REWRITE n]] marker, and the
//      originals go to logs/case-<id>-originals.json (not in git);
//   2. write logs/case-<id>-rewrites.json as {"n": "your line saying about the same"} and run
//      again with --rewrites. The script then lists every run of 5 words a person typed that is
//      still in the case (bots quote people): the case is written only when there are none, or
//      with "replace": {"quoted words": "other words"} in the same file.
// --forward: for a failure that needs the model's own replies with their sealed reasoning (see
// saved-cases.ts); the bot's replies are then kept as words only.
// The person's character is renamed everywhere (--rename Name).
// Usage: npx tsx --env-file=.env scripts/capture-bot-case.ts <gameId> --bot <name> --day <n>
//        --at <ISO time of the failed command or of the reply that finally came> --id <case-id>
//        --failure "<model, date, what happened, how often>" [--rename Nora] [--max-output 6000] [--forward] [--rewrites]
import * as fs from 'fs';
import { REWRITE_MARKER, SavedCase } from '../app/ai/evals/saved-cases';
import { getBotMessages, getGame } from '../app/api/game-actions';
import { Bot, Game, GAME_MASTER, GameMessage, MessageType } from '../app/api/game-models';

const argv = process.argv.slice(2);
const arg = (flag: string) => { const i = argv.indexOf(flag); return i > -1 ? argv[i + 1] : undefined; };
const need = (flag: string) => arg(flag) ?? (() => { throw new Error(`${flag} is required`); })();

(async () => {
    const id = need('--id'), botName = need('--bot'), day = Number(need('--day')), cut = Date.parse(need('--at')) + 50;
    const game = await getGame(argv[0]) as Game;
    const human = game.humanPlayerName, rename = arg('--rename') ?? 'Nora';
    if (game.seats) throw new Error('A shared game has several people in it: not supported.');
    if ([...game.bots.map(b => b.name), GAME_MASTER].includes(rename)) throw new Error(`${rename} is taken`);

    const seen = (await getBotMessages(argv[0], botName, day)).filter(m => (m.timestamp ?? 0) < cut);
    while (seen.length && !(seen[seen.length - 1].messageType === MessageType.GM_COMMAND && seen[seen.length - 1].recipientName === botName)) seen.pop();
    if (!seen.length) throw new Error('No command to this bot before --at');

    // Lines of the person: n -> what they typed.
    const originals: Record<string, string> = {};
    // n -> what the others had said before it: words the person took from there are not the person's.
    const saidBefore: Record<string, string> = {};
    // Votes of the days before count as said (the person's own votes are judged against nothing).
    let said = (game.votingHistory ?? []).filter(v => v.day < day).flatMap(v => v.votes ?? []).filter(v => v.voter !== human).map(v => v.reason).join(' ');
    const typed = (text: string) => { const n = String(Object.keys(originals).length + 1); if (!text?.trim()) return ''; originals[n] = text; saidBefore[n] = said; return `${REWRITE_MARKER} ${n}]]`; };

    const messages: GameMessage[] = seen.map(m => {
        const base = { id: null, recipientName: m.recipientName, authorName: m.authorName, messageType: m.messageType, day: m.day, timestamp: 0 };
        if (m.authorName !== human) said += ` ${typeof m.msg === 'string' ? m.msg : [m.msg?.reply, m.msg?.why, m.msg?.story, m.authorName === botName ? m.msg?.thinking : ''].join(' ')}`;
        if (m.authorName === human) return { ...base, msg: typeof m.msg === 'string' ? typed(m.msg) : m.msg?.why !== undefined ? { who: m.msg.who, why: typed(m.msg.why) } : { reply: typed(m.msg?.reply ?? '') } };
        // Another bot's reasoning is never sent to this one. Its own is kept when it is plain text.
        // With --forward the seal is made anew on every run; without it a seal would only be refused.
        const sealed = typeof m.msg === 'object' && Object.keys(m.msg).some(k => /signature|encrypted/i.test(k));
        if (typeof m.msg === 'string' || (m.authorName === botName && !sealed && !argv.includes('--forward'))) return { ...base, msg: m.msg };
        const { reply, who, why, story } = m.msg;
        return { ...base, msg: Object.fromEntries(Object.entries({ reply, who, why, story }).filter(([, v]) => v !== undefined)) };
    });

    const past = <T extends { day: number }>(xs?: T[]) => xs?.filter(x => x.day < day);
    const bots = game.bots.map(b => {
        const isAlive = !(b.eliminationDay !== undefined && b.eliminationDay < day);
        const small = { name: b.name, role: b.role, isAlive, playStyle: b.playStyle, gender: b.gender, aiType: b.aiType, voice: '', story: '' };
        if (b.name !== botName) return small as Bot;
        const roleKnowledge = b.roleKnowledge && Object.fromEntries(Object.entries(b.roleKnowledge).map(([k, v]) => [k, Array.isArray(v) ? past(v) : v]));
        return { ...small, story: b.story, personalSummaries: past(b.personalSummaries), ...(roleKnowledge ? { roleKnowledge } : {}) } as Bot;
    });
    const saved: SavedCase = {
        id, failure: need('--failure'), source: 'captured', botName, kind: 'table', ...(argv.includes('--forward') ? { forward: true } : {}), maxOutputTokens: Number(arg('--max-output') ?? 6000),
        game: {
            currentDay: day, gameState: 'DAY_DISCUSSION', gameMode: game.gameMode, language: game.language, longReplies: game.longReplies,
            humanPlayerName: human, humanPlayerRole: game.humanPlayerRole, humanPlayerIsAlive: true, bots,
            votingHistory: past(game.votingHistory)?.map(v => ({ ...v, votes: v.votes?.map(x => { if (x.voter !== human) return x; said = ''; return { ...x, reason: typed(x.reason) }; }) })),
            nightNarratives: past(game.nightNarratives)?.map(n => ({ day: n.day, narrative: n.narrative })),
            dayDiscussionSummaries: past(game.dayDiscussionSummaries), storyChapters: past(game.storyChapters),
        } as SavedCase['game'],
        messages,
    };

    // The state is wound back from the finished game: it must agree with what the bot was told then.
    const listed = (text?: string) => (text?.match(/\*\*Alive Players:\*\* (.*)/)?.[1] ?? '').replace(' (you)', '').split(', ').filter(n => n && n !== botName).sort().join();
    const then = listed(seen[seen.length - 1].turnTail);
    const now = [...bots.filter(b => b.isAlive).map(b => b.name), human].filter(n => n !== botName).sort().join();
    if (then && then !== now) throw new Error(`Alive players differ. Then: ${then}. Rebuilt: ${now}`);

    const file = `app/ai/evals/cases/${id}.json`;
    fs.mkdirSync('logs', { recursive: true });
    if (!argv.includes('--rewrites')) {
        fs.writeFileSync(`logs/case-${id}-originals.json`, JSON.stringify(originals, null, 1));
        console.log(`${messages.length} messages, ${Object.keys(originals).length} lines typed by a person: logs/case-${id}-originals.json`);
        process.exit(0);
    }

    const rewrites = JSON.parse(fs.readFileSync(`logs/case-${id}-rewrites.json`, 'utf8'));
    const wholeName = new RegExp(`(?<![\\p{L}\\p{N}])${human}(?![\\p{L}\\p{N}])`, 'gu');
    const walk = (value: unknown): unknown => {
        if (typeof value === 'string') {
            let text = value.replace(/\[\[REWRITE (\d+)\]\]/g, (whole, n) => rewrites[n] ?? whole);
            for (const [from, to] of Object.entries((rewrites.replace ?? {}) as Record<string, string>)) text = text.split(from).join(to);
            return text.replace(wholeName, rename);
        }
        if (Array.isArray(value)) return value.map(walk);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replace(wholeName, rename), walk(v)]));
        return value;
    };
    const words = (t: string) => t.toLowerCase().normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
    const joined = (t: string) => ` ${words(t).join(' ')} `;
    const persons = new Set<string>();
    for (const [n, text] of Object.entries(originals)) {
        const w = words(text.replace(wholeName, rename)), before = joined(saidBefore[n].replace(wholeName, rename));
        for (let i = 0; i + 5 <= w.length; i++) { const run = ` ${w.slice(i, i + 5).join(' ')} `; if (!before.includes(run)) persons.add(run); }
    }
    const quotes = (t: string) => { const j = joined(t); return [...persons].filter(run => j.includes(run)); };

    const clean = walk(saved) as SavedCase;
    for (const m of clean.messages) {
        // Reasoning without a provider's seal is plain text: a sentence that quotes the person is cut.
        if (typeof m.msg === 'object' && m.msg?.thinking) {
            let text = m.msg.thinking.split(/(?<=[.!?\n"”])\s+/).filter((part: string) => !quotes(part).length).join(' ');
            // A quote that runs over a sentence end.
            for (const run of quotes(text)) text = text.replace(new RegExp(run.trim().split(' ').join('[^\\p{L}\\p{N}]+'), 'giu'), '...');
            m.msg.thinking = text;
        }
    }
    const left: string[] = [];
    const look = (value: unknown, at: string): void => {
        if (typeof value === 'string') { for (const run of quotes(value)) left.push(`${at}:${run}`); }
        else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) look(v, at ? `${at}.${k}` : k);
    };
    look(clean, '');
    const out = JSON.stringify(clean, null, 1);
    if (out.includes(REWRITE_MARKER)) throw new Error('Some lines have no rewrite.');
    if (left.length) { console.log(`Words a person typed are still in the case (add them to "replace"):\n${left.join('\n')}`); process.exit(1); }
    fs.writeFileSync(file, out + '\n');
    console.log(`WROTE ${file} (${Math.round(out.length / 1024)} KB)`);
    process.exit(0);
})().catch(e => { console.error(String(e?.stack ?? e)); process.exit(1); });
