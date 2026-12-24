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
        expect(lines[0]).toMatch(/^\[\+0:00:00\.000 info\] ::tacky::backend\.client\(user1@server1\)\.bookmarks: room1@server\d+: the join failed \(not-authorized\); joining again in 30 s$/);
        expect(lines[1]).toMatch(/shared pin of id\d+ in room1@server\d+ from room1@server\d+\/user\d+ dropped: the message came sealed, the marker did not$/);
        expect(lines.some((l) => l.endsWith('push: the app is in front, its live session tells of it'))).toBe(true);
        const stanza = lines.find((l) => l.startsWith("<message xmlns='jabber:client'"))!;
        expect(stanza).toMatch(/^<message xmlns='jabber:client' from='room1@server\d+\/user\d+' to='user1@server1\/name\d+' type='groupchat' id='id\d+'><body>…<\/body>/);
    });

    it('a known address behind the Android push hash is that address', async () => {
        const { lines } = await anonymousLines(one(`${T}::tacky::backend.client(ottoline@quill.example).conn: x\n${T}shell.android: notice: withdrawn (acc #${hash('rosalind@quill.example')} chat #${hash('ottoline@quill.example')})`), KNOWN, '');
        const who = /client\((user\d+)@/.exec(lines[0]!)![1];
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
        expect(all.lines.map((l) => l.slice(0, 14))).toEqual(['[+0:00:00.000 ', '[+1:00:00.000 ', '[+2:00:00.000 ', '[+3:00:00.000 ', '    while exec']);
        expect(all.span).toBe('3:00:00');
        expect(all.cut).toBe(false);
        expect((await anonymousLines(one(newer, older), none, '2026-12-24 02:30:00')).lines).toHaveLength(3);
        const small = await anonymousLines(one(newer, older), none, '', 150);
        expect(small.cut).toBe(true);
        expect(small.lines.at(-1)).toContain('while executing');
        expect(logStamp(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02 03:04:05');
    });
});

describe('the anonymous report, the log as libtacky writes it', () => {
    const known: Known = { accounts: ['rosalind@quill.example'], rooms: [], jids: [], names: [] };

    it("the writer of a line is its account under the account's own label, the module beside it", () => {
        const a = new Anonymiser(known);
        expect(a.record('[2026-12-24 04:35:00.123 debug] ::tacky::backend.client(rosalind@quill.example).conn: stanza out')).toBe('[2026-12-24 04:35:00.123 debug] ::tacky::backend.client(user1@server1).conn: stanza out');
        expect(a.record('[2026-12-24 04:35:00.123 info] ::oo::Obj204::backend.client(rosalind@quill.example).omemo: OMEMO: x')).toContain('] ::oo::Obj204::backend.client(user1@server1).omemo: ');
        expect(a.record('[2026-12-24 04:35:00.123 info] ::oo::Obj204::backend.client(Ottoline Vantongeren).omemo: x')).not.toMatch(/ottoline|vantongeren/i);
        expect(a.record('[2026-12-24 04:35:00.123 info] ::oo::Obj204::backend.client(ottoline).omemo: x')).not.toMatch(/ottoline/i);
        expect(a.record('[2026-12-24 04:35:00.123 info] ::oo::Obj31::media: media backend')).toContain('] ::oo::Obj31::media: ');
    });
});

describe('the anonymous report, attacked', () => {
    const T2 = '[2026-12-24 04:35:00.123 info] ::tacky::backend.client(rosalind@quill.example).muc: ';
    const known: Known = { accounts: ['rosalind@quill.example'], rooms: [], jids: [], names: [] };
    const made = (line: string, k: Known = known) => new Anonymiser(k).record(T2 + line).replace(/^\[[^\]]*\] \S+ /, '');

    it('a stranger named as an English word is not the word of the log: Will, May, Mark, Max, Mac', () => {
        for (const nick of ['Will', 'May', 'Mark', 'Max', 'Mac', 'Hope', 'Matrix', 'Main', 'Bob']) {
            expect(made(`tea@muc.thistle.example: a self-presence under ${nick} (id abc123def) while joining as ${nick}`), nick).toMatch(/a self-presence under … \(id id\d+\) while joining as …$/);
            expect(made(`stickers: pack 0a1b2c (${nick}) is hashed with "sha-999", which tacky does not compute`), nick).toMatch(/pack id\d+ \(…\) is hashed/);
            expect(made(`muc: tea@muc.thistle.example: ${nick}`), nick).toMatch(/muc: room\d+@server\d+: …$/);
        }
        // The code's own words in the code's own letters stay.
        expect(made('the proof of work failed')).toBe('the proof of work failed');
    });

    it('one resource has one label wherever it stands, a resource of digits too', () => {
        const a = new Anonymiser(known);
        const res = (line: string) => /user\d+@server\d+\/(res\d+)/.exec(a.record(T2 + line))?.[1];
        const first = res('OMEMO legacy from ottoline@quill.example/1206018415: ok');
        expect(res('OMEMO keytransport from ottoline@quill.example/1206018415')).toBe(first);
        expect(res('x y z OMEMO bundle fetch ottoline@quill.example/1206018415 (v2): ok')).toBe(first);
        expect(res('OMEMO keytransport from ottoline@quill.example/989476894')).not.toBe(first);
    });

    it('a name spelt in XML character references is that name', () => {
        expect(made('the server does not accept the nick &#74;&#111;&#104;&#110; in this room')).not.toMatch(/74|111|104|110|john/i);
        expect(made('got nettle&#64;thistle.example and nettle&amp;#x40;thistle.example')).not.toMatch(/nettle|thistle|64|x40/);
        expect(made('<message type="chat"><body>&#60;b&#62;</body></message>')).toBe("<message type='chat'><body>…</body></message>");
    });

    it('a value in quotes that is cut keeps none of its numbers; a pin said in words goes', () => {
        expect(made('subject is now "transfer 1500 to 4821 at nine"')).not.toMatch(/1500|4821/);
        expect(made('the pin is 4821 and the code: 77123')).not.toMatch(/4821|77123/);
        expect(made('reconnect attempt 3 in 247ms')).toBe('reconnect attempt 3 in 247ms');
    });

    it('a record that closes an element it never opened has no prose in it', () => {
        const a = new Anonymiser(known);
        const out = a.record('[2026-12-24 04:35:00.123 info] x\nthe password is on the phone<br/>the call was ended</p></body></message>');
        expect(out).not.toMatch(/password|phone|call|ended/);
    });

    it('what stands before a file\u2019s first stamp is not read', async () => {
        const text = `the call was ended by the admin and the password is on the phone\nsecond line\n${T}::c: the proof of work failed`;
        const { lines } = await anonymousLines(one(text), known, '');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/the proof of work failed$/);
    });

    it('an account named as a word of the log does not turn that word into its label', () => {
        const k: Known = { accounts: ['chat@quill.example', 'admin@thistle.example'], rooms: [], jids: [], names: [] };
        const a = new Anonymiser(k);
        // "chat" between two values is the log's own word, whoever is named so.
        expect(a.record(`${T}::c: sync: (chat) 3 entries`)).toMatch(/\(chat\) 3 entries$/);
        expect(a.record(`${T}::c: chat@quill.example is user1`)).toContain('user1@server1');
        expect(a.record(`${T}::c: joined as Chat`)).not.toMatch(/chat/i);
        expect(a.record(`${T}::c: joined as admin`)).not.toMatch(/admin/);
    });

    it('a name joined to a key word is no key of the code: annas-phone, moscow-city, jean-luc-file', () => {
        for (const line of ['device annas-phone: connected', 'from zorblax-phone: hi', 'zorblax-name=5', 'zorblax-quux-title "x"', 'sent to moscow-city: 5 new', 'jean-luc-file {a b}', '-zorblax-key value here', '{"zorblax-token": "x"}', 'zorblax_nick=5']) {
            expect(made(line), line).not.toMatch(/anna|zorblax|quux|moscow|jean|luc/);
        }
        // The code's own options and keys stay by name, their values cut.
        expect(made('-file_name {a b} -nick zorblax')).toBe('-file_name … -nick …');
    });

    it('only the platform\u2019s own classes are kept by their dotted name', () => {
        for (const v of ['java.zorblax.Foo', 'android.zorblax', 'kotlin.zorblax.quux', 'java.io.zorblax']) expect(made(`save failed: ${v}: x`), v).not.toMatch(/zorblax|quux/);
        expect(made('save failed: java.io.IOException: x')).toContain('java.io.IOException');
        expect(made('save failed: android.database.sqlite.SQLiteFullException')).toContain('android.database.sqlite.SQLiteFullException');
    });

    it('a sentence made of the log\u2019s own words is not the log: only a whole phrase of a call stays', () => {
        for (const said of ['I left the keys under the mat, do not tell anyone', 'the call was ended by the admin, send the file after the meeting', 'the password is on the phone', 'my new address is 14 Garden Street']) {
            const out = made(`muc: tea@muc.thistle.example: ${said}`);
            expect(out, said).not.toMatch(/keys|mat|call|ended|admin|file|meeting|password|phone|address|garden/i);
        }
        expect(made('tea@muc.thistle.example: the join failed (not-authorized); joining again in 30 s')).toMatch(/^room\d+@server\d+: the join failed \(not-authorized\); joining again in 30 s$/);
        expect(made('pubsub: urn:xmpp:mds:displayed:0 not published: whether the server takes publish-options is not known (its disco#info did not answer)')).toContain('whether the server takes publish-options is not known (its disco#info did not answer)');
    });

    it('times count from the first line: no date, no hour, no time zone, no moment as a number', async () => {
        const at = (s: string) => `[${s} info] ::tacky::backend.client(rosalind@quill.example).conn: `;
        const text = [
            `${at('2026-12-24 23:59:58.500')}the proof of work failed`,
            `${at('2026-12-25 00:00:01.620')}certificate AA:BB:CC:DD:EE:FF:00:11 accepted for quill.example until Thu Dec 24 14:05:00 GMT 2026`,
            `${at('2026-12-26 02:13:04.120')}asked in sight at 2026-12-24T14:05:09.123Z, ms=1798120000123 and 1798120000 s, at 14:05 on 24.12.2026 (+0200), file anotherim-2026-12-24.log`,
            `${at('2026-12-26 02:13:05.120')}stanza in\n<message type='chat'><delay stamp='2026-12-24T14:05:09Z'/><body>at 14:05</body></message>`,
        ].join('\n');
        const { lines, span } = await anonymousLines(one(text), known, '');
        expect(lines.map((l) => /^\[([^\]]*) [a-z]+\] /.exec(l)?.[1] ?? '')).toEqual(['+0:00:00.000', '+0:00:03.120', '+1d 02:13:05.620', '+1d 02:13:06.620', '']);
        expect(span).toBe('1d 02:13:06');
        const all = lines.join('\n');
        expect(all).not.toMatch(/2026|14:05|23:59|Dec|Thu|GMT|0200|17981200/);
        expect(lines[0]).toMatch(/the proof of work failed$/);
    });

    it('a size is told to two digits, a count and a duration as they are', () => {
        expect(made('want: starting bytes=48213 auto=true')).toContain('bytes=48000');
        expect(made('stream limits: 262144 bytes in one element')).toContain('260000 bytes');
        expect(made('fetch: got 1.53MB and 987KB')).toMatch(/1\.5MB and 990KB/);
        expect(made("<file size='48213' count='48213'/>")).toMatch(/size='48000' count='48213'/);
        expect(made('reconnect attempt 3 in 247ms after 15481 ms')).toBe('reconnect attempt 3 in 247ms after 15481 ms');
    });
});
