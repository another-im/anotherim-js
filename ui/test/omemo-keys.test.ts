// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { contrast, fromHsl } from '../src/state/accent.js';
import { trustLevel } from '../src/state/omemo.js';
import { installOmemoModeReset, modeResetKey, resetModes } from '../src/state/omemo-mode-reset.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { Store } from '../src/state/store.js';
import { THEMES, type Theme } from '../src/state/theme.js';
import { groupHue, type AimFingerprint } from '../src/views/fingerprint.js';
import { modeWord, trustMenuItems, type AimTrustList } from '../src/views/trust-list.js';
import '../src/views/fingerprint.js';
import '../src/views/trust-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The OMEMO keys window's pieces (the user's mock of 2026-11-01): the
 * versions a key speaks in words, the trust menu's three entries, each
 * fingerprint group's colour and its contrast in both themes, and the
 * once-per-account reset of the chats left on one OMEMO version.
 */

const ACC = 'ann@another.im';
const FP = '5a3e8c917f02b4d6e19a0c3f48b7d2e5c6f01a9b3d7e2c8490ab45f11e6d7c2a';

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the versions a key speaks', () => {
    it('are "Both", "OMEMO 0.9", "OMEMO 0.3 (axolotl)", or nothing', () => {
        expect(modeWord(['v2', 'legacy'])).toBe('Both');
        expect(modeWord(['legacy', 'v2'])).toBe('Both');
        expect(modeWord(['v2'])).toBe('OMEMO 0.9');
        expect(modeWord(['legacy'])).toBe('OMEMO 0.3 (axolotl)');
        expect(modeWord([])).toBe('');
    });
});

describe('a key row', () => {
    it('says its versions after the id, and nothing when none is known', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const el = document.createElement('aim-trust-list') as AimTrustList;
        el.store = store;
        el.acc = ACC;
        el.jid = 'reed@example.net';
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('omemo', 'trust_list', [
            { device: 1, active: true, trust: 'trusted', fingerprint: FP, label: 'Pixel 8', profiles: ['v2', 'legacy'] },
            { device: 2, active: true, trust: 'trusted', fingerprint: FP, profiles: ['v2'] },
            { device: 3, active: true, trust: 'trusted', fingerprint: FP, label: 'Conversations', profiles: ['legacy'] },
            { device: 4, active: true, trust: 'trusted', fingerprint: FP },
        ] as never);
        await flush();
        await el.updateComplete;
        const lines = [...el.shadowRoot!.querySelectorAll('.device .name')].map((n) => n.textContent!.replace(/\s+/g, ' ').trim());
        expect(lines).toEqual(['Pixel 8 #1 · Both', 'Unnamed device #2 · OMEMO 0.9', 'Conversations #3 · OMEMO 0.3 (axolotl)', 'Unnamed device #4']);
    });
});

describe('the trust menu', () => {
    it('has three entries, no Undecided, the current one ticked', () => {
        const picked: string[] = [];
        const items = trustMenuItems('accepted', (l) => picked.push(l));
        expect(items.map((i) => i.label)).toEqual(['Verified', 'Accepted', 'Not trusted']);
        expect(items.map((i) => i.icon)).toEqual(['shieldCheck', 'shield', 'shieldCross']);
        expect(items.map((i) => i.checked)).toEqual([false, true, false]);
        for (const i of items) i.run();
        expect(picked).toEqual(['verified', 'accepted', 'untrusted']);
    });

    it('reads a row as its level: verified, accepted (blind), untrusted, or none', () => {
        expect(trustLevel({ trust: 'trusted', verified: true })).toBe('verified');
        expect(trustLevel({ trust: 'trusted', verified: false })).toBe('accepted');
        expect(trustLevel({ trust: 'untrusted', verified: false })).toBe('untrusted');
        expect(trustLevel({ trust: 'undecided', verified: false })).toBe('');
        expect(trustLevel({ trust: 'compromised', verified: true })).toBe('');
    });
});

describe('a fingerprint in colour', () => {
    it('takes each group\'s hue from its first byte', () => {
        expect(groupHue('00ffffff')).toBe(0);
        expect(groupHue('ff000000')).toBe(360);
        expect(groupHue('80abcdef')).toBe(181);
        expect(groupHue('')).toBe(0);
    });

    it('draws each group in its own hue, everywhere alike (the owner, 2026-12-14): caption first, the text selectable, a copy button', async () => {
        const el = document.createElement('aim-fingerprint') as AimFingerprint;
        el.value = FP;
        el.colored = true;
        document.body.appendChild(el);
        await el.updateComplete;
        const spans = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.groups span')];
        expect(spans).toHaveLength(8);
        expect(spans.map((s) => s.style.getPropertyValue('--h'))).toEqual(['127deg', '179deg', '318deg', '102deg', '280deg', '86deg', '203deg', '42deg']);
        el.colored = false;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLElement>('.groups span')!.style.getPropertyValue('--h')).toBe('127deg');
        el.note = 'this device';
        await el.updateComplete;
        const first = el.shadowRoot!.firstElementChild!;
        expect(first.classList.contains('caption')).toBe(true);
        expect(first.textContent).toBe('OMEMO fingerprint (this device)');
        expect(el.shadowRoot!.querySelector('.groups')!.closest('button')).toBeNull();
        expect(el.shadowRoot!.querySelector('button.copy')).not.toBeNull();
        el.remove();
    });

    const css = readFileSync(join(process.cwd(), 'src/styles/theme.css'), 'utf8');
    /** A theme's tokens from theme.css, both of Day's blocks merged. */
    function tokens(theme: Theme): Record<string, string> {
        const out: Record<string, string> = {};
        for (const m of css.matchAll(new RegExp(`\\[data-theme='${theme}'\\]\\s*\\{([^}]*)\\}`, 'g'))) {
            for (const d of m[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out[d[1]!] = d[2]!.trim();
        }
        return out;
    }

    for (const theme of THEMES) {
        it(`reads at 3:1 or more on the surface and the window in ${theme}, whatever the group`, () => {
            const t = tokens(theme);
            const s = parseFloat(t['--fingerprint-s']!) / 100;
            const l = parseFloat(t['--fingerprint-l']!) / 100;
            expect(s).toBeGreaterThan(0);
            expect(l).toBeGreaterThan(0);
            let worst = Infinity;
            for (let byte = 0; byte < 256; byte++) {
                const colour = fromHsl(groupHue(byte.toString(16).padStart(2, '0')), s, l);
                for (const ground of [t['--surface']!, t['--background2']!]) worst = Math.min(worst, contrast(colour, ground));
            }
            expect(worst).toBeGreaterThanOrEqual(3);
        });
    }
});

function entry(over: Partial<ChatEntry>): ChatEntry {
    return {
        jid: 'reed@example.net',
        name: 'Reed',
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

const CHATS = [
    entry({}),
    entry({ jid: 'max@example.net', name: 'Max' }),
    entry({ jid: 'tea@rooms.example.net', name: 'Tea', groupchat: true, source: 'bookmark' }),
    entry({ jid: 'kim+e2e-7@tg.example.net', name: 'Kim', kind: 'mtproto' }),
];

/** A store opened over the fake transport with three chats and a Telegram secret chat. */
async function seeded() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', CHATS as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store };
}

/** Answer the newest `setting get` for `key`. */
function answerSetting(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], key: string, value: string) {
    const c = transport.calls('setting', 'get').filter(([a]) => a.key === key).at(-1);
    if (!c) throw new Error(`no setting get for ${key}`);
    transport.deliver(['result', c[1]!, value]);
}

/** Answer every `omemo mode` asked so far that has no answer yet, by JID. */
async function answerModes(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], modes: Record<string, string>) {
    const done = new Set<number>();
    for (let i = 0; i < 10; i++) {
        await flush();
        for (const [args, token] of transport.calls('omemo', 'mode')) {
            if (done.has(token!)) continue;
            done.add(token!);
            transport.deliver(['result', token!, (modes[String(args.jid)] ?? 'auto') as JsonValue]);
        }
        for (const [, token] of transport.calls('omemo', 'set_mode')) {
            if (done.has(token!)) continue;
            done.add(token!);
            transport.deliver(['result', token!, '']);
        }
    }
}

describe('the chats left on one OMEMO version', () => {
    it('are put back to auto once, a room by its bare JID, a Telegram secret chat not asked', async () => {
        const { transport, store } = await seeded();
        const run = resetModes(store, ACC);
        await flush();
        answerSetting(transport, modeResetKey(ACC), '');
        await answerModes(transport, { 'reed@example.net': 'legacy', 'tea@rooms.example.net': 'modern' });
        expect(await run).toBe(2);
        expect(transport.calls('omemo', 'mode').map(([a]) => a.jid)).toEqual(['reed@example.net', 'max@example.net', 'tea@rooms.example.net']);
        expect(transport.calls('omemo', 'set_mode').map(([a]) => a)).toEqual([
            { acc: ACC, jid: 'reed@example.net', mode: 'auto' },
            { acc: ACC, jid: 'tea@rooms.example.net', mode: 'auto' },
        ]);
        // What the views would read is auto too.
        expect(omemoChats(store).mode(ACC, 'reed@example.net')).toBe('auto');
        // Remembered, and not done again.
        expect(transport.calls('setting', 'set').map(([a]) => a)).toEqual([{ key: modeResetKey(ACC), value: '1' }]);
        transport.sent = [];
        expect(await resetModes(store, ACC)).toBe(0);
        expect(transport.calls('omemo', 'mode')).toEqual([]);
    });

    it('leaves the mark unset when the session goes part way, and tries again', async () => {
        const { transport, store } = await seeded();
        const run = resetModes(store, ACC);
        await flush();
        answerSetting(transport, modeResetKey(ACC), '');
        await flush();
        transport.fail('omemo', 'mode', 'not connected');
        expect(await run).toBe(0);
        expect(transport.calls('setting', 'set')).toEqual([]);
    });

    it('runs as the account connects, once its chats are listed', async () => {
        const { transport, store } = await seeded();
        const off = installOmemoModeReset(store);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        answerSetting(transport, modeResetKey(ACC), '');
        await answerModes(transport, { 'max@example.net': 'modern' });
        expect(transport.calls('omemo', 'set_mode').map(([a]) => a.jid)).toEqual(['max@example.net']);
        expect(transport.calls('setting', 'set').map(([a]) => a)).toEqual([{ key: modeResetKey(ACC), value: '1' }]);
        off();
    });

    it("never undoes a choice made with the details' modern-only switch, before or during the walk", async () => {
        const { transport, store } = await seeded();
        // Chosen before the reset ran: Reed's modern is the user's, not the old selector's.
        const chose = omemoChats(store).choose(ACC, 'reed@example.net', 'modern');
        await flush();
        transport.answer('omemo', 'set_mode', '');
        await chose;
        transport.sent = [];
        const run = resetModes(store, ACC);
        await flush();
        answerSetting(transport, modeResetKey(ACC), '');
        await flush();
        // Max's mode is asked; the user chooses for Max meanwhile.
        expect(transport.calls('omemo', 'mode').map(([a]) => a.jid)).toEqual(['max@example.net']);
        void omemoChats(store).choose(ACC, 'max@example.net', 'modern');
        await answerModes(transport, { 'max@example.net': 'modern', 'tea@rooms.example.net': 'legacy' });
        expect(await run).toBe(1);
        expect(transport.calls('omemo', 'mode').map(([a]) => a.jid)).toEqual(['max@example.net', 'tea@rooms.example.net']);
        expect(transport.calls('omemo', 'set_mode').map(([a]) => a)).toEqual([
            { acc: ACC, jid: 'max@example.net', mode: 'modern' },
            { acc: ACC, jid: 'tea@rooms.example.net', mode: 'auto' },
        ]);
        expect(omemoChats(store).mode(ACC, 'reed@example.net')).toBe('modern');
        expect(omemoChats(store).mode(ACC, 'max@example.net')).toBe('modern');
        // Done all the same.
        expect(transport.calls('setting', 'set').map(([a]) => a)).toEqual([{ key: modeResetKey(ACC), value: '1' }]);
    });

    it('does nothing for an account already done', async () => {
        const { transport, store } = await seeded();
        const off = installOmemoModeReset(store);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        answerSetting(transport, modeResetKey(ACC), '1');
        await flush();
        await flush();
        expect(transport.calls('omemo', 'mode')).toEqual([]);
        off();
    });
});
