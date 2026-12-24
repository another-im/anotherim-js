import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Anonymiser, anonymousLines, logStamp, records, type Known } from '../src/state/report.js';
import { PHRASES } from '../src/state/report-words.js';
import { CORPUS, KNOWN, PLANTED } from './report-corpus.js';

const hash = (jid: string) => createHash('sha256').update(jid).digest('hex').slice(0, 8);
const T = '[2026-12-24 04:35:00.123 info] ';

async function* one(...files: string[]) {
    yield* files;
}

/** Nothing planted in `out`, in any case. */
function clean(out: string, planted: readonly string[] = PLANTED) {
    const low = out.toLowerCase();
    return planted.filter((p) => low.includes(p.toLowerCase()));
}

describe('the anonymous report', () => {
    it('lets no planted name, address, text, IP, key or path through', async () => {
        const text = CORPUS.join('\n').replace('HASH1', hash('rosalind@quill.example')).replace('HASH2', hash('ottoline@quill.example'));
        const { lines } = await anonymousLines(one(text), KNOWN, '');
        if (process.env.SHOW) console.log(lines.join('\n'));
        expect(clean(lines.join('\n'))).toEqual([]);
        for (const p of PLANTED) expect(clean(p), p).not.toEqual([]);
    });

    it('keeps the lines readable: times, levels, objects, the words of the app, one label per address', async () => {
        const { lines } = await anonymousLines(one(CORPUS.join('\n')), KNOWN, '');
        expect(lines[0]).toMatch(/^\[2026-12-24 04:35:00\.123 info\] user1@server1 ::tacky::client1\.bookmarks: room1@server\d+: the join failed \(not-authorized\); joining again in 30 s$/);
        expect(lines[1]).toMatch(/shared pin of id\d+ in room1@server\d+ from room1@server\d+\/user\d+ dropped: the message came sealed, the marker did not$/);
        expect(lines.some((l) => l.endsWith('push: the app is in front, its live session tells of it'))).toBe(true);
        const stanza = lines.find((l) => l.startsWith("<message xmlns='jabber:client'"))!;
        expect(stanza).toMatch(/^<message xmlns='jabber:client' from='room1@server\d+\/user\d+' to='user1@server1\/name\d+' type='groupchat' id='id\d+'><body>…<\/body>/);
    });

    it('a known address behind the Android push hash is that address', async () => {
        const { lines } = await anonymousLines(one(`${T}ottoline@quill.example ::c: x\n${T}shell.android: notice: withdrawn (acc #${hash('rosalind@quill.example')} chat #${hash('ottoline@quill.example')})`), KNOWN, '');
        const who = /\] (user\d+)@/.exec(lines[0]!)![1];
        expect(lines[1]).toContain(`acc #user1 chat #${who})`);
    });

    it('labels start again in every report', () => {
        const a = new Anonymiser({ ...KNOWN, accounts: [] }).record(`${T}::c: fennimore@thistle.example then ottoline@quill.example`);
        const b = new Anonymiser({ ...KNOWN, accounts: [] }).record(`${T}::c: ottoline@quill.example`);
        expect(a).toContain('user1@server1');
        expect(b).toContain('user1@server1');
    });

    it('a name that is a word of the log stands only inside a phrase of the log', () => {
        const a = new Anonymiser(KNOWN);
        expect(a.record(`${T}::c: joined as Test`)).not.toMatch(/test/i);
        expect(a.record(`${T}::c: room invite: x`)).toContain('room invite');
        expect(a.record(`${T}::c: tea@muc.thistle.example/room left`)).not.toMatch(/\/room\b/);
    });

    it('every phrase of the code with somebody on both sides of it and in quotes', () => {
        const planted = ['Zorblax', 'zorblax@vexil.example', 'vexil.example', '203.0.113.9', 'Quux Fnord', 'https://vexil.example/fnord', 'mumblecrust'];
        const known: Known = { accounts: [], rooms: [], jids: ['zorblax@vexil.example'], names: [['Zorblax', ''], ['Quux Fnord', '']] };
        const bad = ['zorblax', 'vexil', '203.0.113', 'quux', 'fnord', 'mumblecrust'];
        const a = new Anonymiser(known);
        const leaked: string[] = [];
        PHRASES.split('\n').forEach((p, i) => {
            const v = planted[i % planted.length]!;
            const w = planted[(i + 3) % planted.length]!;
            for (const line of [`${T}::c: ${v} ${p} ${w}`, `${T}::c: ${p}: ${v}`, `${T}::c: ${p}'${v}' ${p}"${w}"`, `${T}::c: ${p}=${v}`, `${T}::c: ${p}(${v})${p}`]) {
                const out = a.record(line);
                if (clean(out, bad).length) leaked.push(`${line} -> ${out}`);
            }
        });
        expect(leaked.slice(0, 5)).toEqual([]);
    });

    it('random names in random places, in many a spelling', () => {
        // A fixed seed: a failure is the same failure again.
        let seed = Number(process.env.SEED ?? 20261224);
        const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
        const pick = <X,>(of: readonly X[]): X => of[rnd(of.length)]!;
        const syl = ['zor', 'quix', 'bla', 'vron', 'жук', 'ñu', 'ße', 'mox', 'tarq', '猫', 'wob', 'ğul', 'xyl'];
        const word = () => Array.from({ length: 2 + rnd(3) }, () => pick(syl)).join('');
        const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
        const esc = (s: string) => [...s].map((c) => (c === '@' ? pick(['@', '%40', '\\40', '\\u0040', '＠', '@\u200b']) : c)).join('');
        const phrases = PHRASES.split('\n');
        const leaked: string[] = [];
        for (let n = 0; n < Number(process.env.ROUNDS ?? 1500); n++) {
            const [first, last, node, host, res, text] = [cap(word()), cap(word()), word(), word(), word(), `${word()} ${word()}`];
            const jid = `${node}@${host}.example`;
            const known = rnd(2) === 0;
            const a = new Anonymiser(known ? { accounts: [jid], rooms: [], jids: [], names: [[`${first} ${last}`, jid], [res, '']] } : { accounts: [], rooms: [], jids: [], names: [] });
            const value = pick([`${first} ${last}`, first, jid, esc(jid), `${jid}/${res}`, `${host}.example`, text, `${node}.jpg`, `https://${host}.example/${node}`, `/home/${node}/${res}`, `${first}'s ${res}`, `@${node}:${host}.example`, `${node}_${res}`, `${first}-${last}`]);
            const line = pick([
                () => `${T}${jid} ::c: ${pick(phrases)} ${value} ${pick(phrases)}`,
                () => `${T}::c: ${pick(phrases)} "${value}" ${pick(phrases)}`,
                () => `${T}::c: {"${pick(['jid', 'to', 'body', 'name', 'x'])}":"${value}"}`,
                () => `${T}::c: ${pick(phrases)} name {${value}} jid ${jid}`,
                () => `${T}::c: x\n<message from='${jid}/${res}' to="${value.replace(/"/g, '')}"><body>${value}\n${text}</body><x name='${first}'>${last}</x></message>`,
                () => `${T}::c: ${value},${jid};${first}|${last}`,
                () => `${value} ${pick(phrases)}</body>`,
            ])();
            const out = a.record(line);
            const bad = clean(out, [first, last, node, host, res, ...text.split(' ')]);
            if (bad.length) leaked.push(`${line} -> ${out} (${bad})`);
        }
        expect(leaked.slice(0, 5)).toEqual([]);
    });

    it('a stanza that breaks its record in two gives nothing of its text', () => {
        const text = `${T}::c: x\n<message type='chat'><body>one\n[2026-12-24 04:35:00.124 info] ::c: the connection was closed\nZorblax</body></message>`;
        const a = new Anonymiser({ accounts: [], rooms: [], jids: [], names: [] });
        const out = records(text).map((r) => a.record(r.text));
        expect(out).toHaveLength(2);
        expect(out.join('\n')).not.toMatch(/connection|zorblax/i);
    });

    it('is quick on a line made to be slow', () => {
        const a = new Anonymiser({ accounts: [], rooms: [], jids: [], names: [] });
        const at = Date.now();
        for (const u of ['a', 'a.', 'a-', 'a ', '<', '<a b="c" ', '"', '(', '…', '1 ', '[webapp ', 'name: a ', 'a@', '/a']) a.record(T + u.repeat(400_000 / u.length));
        expect(Date.now() - at).toBeLessThan(8000);
    });

    it('takes the span asked for, the newest first, and stops at its size', async () => {
        const line = (h: string) => `[2026-12-24 ${h}:00:00.000 info] ::c: the connection was closed`;
        const older = [line('01'), line('02')].join('\n');
        const newer = [line('03'), `${line('04')}\n    while executing`].join('\n');
        const none: Known = { accounts: [], rooms: [], jids: [], names: [] };
        const all = await anonymousLines(one(newer, older), none, '');
        expect(all.lines.map((l) => l.slice(12, 14))).toEqual(['01', '02', '03', '04', 'ec']);
        expect(all.cut).toBe(false);
        expect((await anonymousLines(one(newer, older), none, '2026-12-24 02:30:00')).lines).toHaveLength(3);
        const small = await anonymousLines(one(newer, older), none, '', 150);
        expect(small.cut).toBe(true);
        expect(small.lines.at(-1)).toContain('while executing');
        expect(logStamp(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02 03:04:05');
    });
});
