// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataForm } from '../src/protocol/model.js';
import { androidLink } from '../src/state/apphost-link.js';
import { blocking } from '../src/state/blocking.js';
import { tauriDrops } from '../src/state/file-drop.js';
import { CHANGES_KEY, CHANGES_TAKEN_KEY, FOLDS_KEY, MAIL_GATEWAYS_KEY, OWN_KEYS_KEY, PLAIN_CHATS_KEY, UNFOLDED_KEY, forgetLocal } from '../src/state/local-keys.js';
import { localJson, localSetJson } from '../src/state/local.js';
import { mtproto } from '../src/state/mtproto.js';
import { secretChats } from '../src/state/otr.js';
import { WebAppsHost } from '../src/state/webapps.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/data-form.js';
import type { AimDataForm } from '../src/views/data-form.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * Answers that come refused, late or twice, and what stays behind: small
 * faults of the review before 0.11 (S11, C10, V9, V13), a test each.
 */

const ACC = 'ann@another.im';
const REED = 'reed@example.net';

const listened = vi.hoisted(() => vi.fn(async (_event: string, _fn: unknown, _options?: unknown) => () => undefined));
vi.mock('@tauri-apps/api/event', () => ({ listen: listened }));

afterEach(() => {
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

describe('a refusal is said and taken back', () => {
    it('a block the server refused: not blocked, and why; an unblock the same', async () => {
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: REED })] });
        const toast = vi.spyOn(store.ui, 'toast');
        const b = blocking(store);
        b.block(ACC, `${REED}/phone`);
        expect(b.isBlocked(ACC, REED)).toBe(true);
        transport.fail('blocking', 'block', 'service-unavailable');
        await flush();
        expect(b.isBlocked(ACC, REED)).toBe(false);
        expect(toast).toHaveBeenCalledOnce();
        b.block(ACC, REED);
        transport.answer('blocking', 'block', '');
        await flush();
        b.unblock(ACC, REED);
        transport.fail('blocking', 'unblock', 'service-unavailable');
        await flush();
        expect(b.isBlocked(ACC, REED)).toBe(true);
    });

    it("an answer to a secret chat's question that was refused leaves the question up", async () => {
        const chat = `${REED}/phone`;
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: chat, kind: 'secret', peer: REED, otr_state: 'encrypted' } as never)] });
        vi.spyOn(store.ui, 'toast').mockImplementation(() => undefined);
        const s = secretChats(store);
        transport.event('otr', 'State', { acc: ACC, jid: chat, state: 'encrypted', trust: 'untrusted', smp: 'asked', smp_question: 'Our lake?' });
        expect(s.smp(ACC, chat)).toMatchObject({ phase: 'asked', question: 'Our lake?' });
        s.smpRespond(ACC, chat, 'pond');
        expect(s.smp(ACC, chat).phase).toBe('progress');
        transport.fail('otr', 'smp_respond', 'not now');
        await flush();
        expect(s.smp(ACC, chat)).toMatchObject({ phase: 'asked', question: 'Our lake?' });
    });

    it('an app whose files the Android shell refuses is not opened without them', async () => {
        const open = vi.fn(() => '{"label":"app-1"}');
        const link = androidLink({ appHostFiles: () => 'too many files held', appHostOpen: open, appHostSend: () => undefined, appHostClose: () => undefined }, {});
        await expect(link.open({ instance: 'a'.repeat(32), kind: 'xdc', title: 'Chess', files: [{ name: 'index.html', mime: 'text/html', data: 'AA==' }] } as never)).rejects.toThrow('too many files held');
        expect(open).not.toHaveBeenCalled();
    });
});

describe('a late or a second answer', () => {
    it('an offer accepted that ended meanwhile stays ended', async () => {
        const chat = '100+e2e-1@telegram.example.org';
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: chat, kind: 'mtproto', mtproto_state: 'offered' } as never)] });
        const m = mtproto(store);
        void m.accept(ACC, chat);
        transport.event('mtproto', 'State', { acc: ACC, jid: chat, chat, state: 'ended', reason: 'peer' });
        transport.answer('mtproto', 'accept', '');
        await flush();
        expect(m.info(ACC, chat).state).toBe('ended');
    });

    it('a double press on an app opens it once', async () => {
        const { store, transport } = await seededStore({ [ACC]: [chatRow({ jid: REED })] });
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const link = { kind: 'direct', open: vi.fn(async () => 'app-1'), send: vi.fn(), close: vi.fn(), onMessage: () => () => undefined, onClosed: () => () => undefined };
        const host = new WebAppsHost(store, link as never);
        const target = { acc: ACC, chat: REED, title: 'Shop', ref: 'r' };
        const both = Promise.all([host.open(target), host.open(target)]);
        await vi.waitFor(() => expect(transport.calls('mtproto', 'webapp_open')).toHaveLength(1));
        transport.answer('mtproto', 'webapp_open', { url: 'https://shop.example/', bridge: 'telegram', session: 's', keep: 0 });
        await both;
        expect(confirm).toHaveBeenCalledOnce();
        expect(transport.calls('mtproto', 'webapp_open')).toHaveLength(1);
        expect(link.open).toHaveBeenCalledOnce();
    });
});

describe('what a removed account leaves', () => {
    it("no room of its in the browser's storage: the folded categories and the unfolded spaces", () => {
        localSetJson(FOLDS_KEY, { [`${ACC} pond@mux.example`]: ['a'], 'work@x.example pond@mux.example': ['b'] });
        localSetJson(UNFOLDED_KEY, [`${ACC} pond@mux.example`, 'work@x.example pond@mux.example']);
        forgetLocal(ACC);
        expect(localJson(FOLDS_KEY)).toEqual({ 'work@x.example pond@mux.example': ['b'] });
        expect(localJson(UNFOLDED_KEY)).toEqual(['work@x.example pond@mux.example']);
        forgetLocal();
        expect(localJson(FOLDS_KEY)).toBeNull();
        expect(localJson(UNFOLDED_KEY)).toBeNull();
    });

    it('no address in what waits to go, the chats written in the clear, its keys and its gateways', () => {
        const OTHER = 'work@x.example';
        localSetJson(CHANGES_KEY, { [`${ACC}\n${REED}`]: { r1: { m: 'e' } }, [`${OTHER}\n${REED}`]: { r2: { m: 'r' } } });
        localSetJson(CHANGES_TAKEN_KEY, { row: `${ACC}\n${REED}\nr1`, at: 1 });
        localSetJson(PLAIN_CHATS_KEY, [`${ACC}\n${REED}`, `${OTHER}\n${REED}`]);
        localSetJson(OWN_KEYS_KEY, { [ACC]: ['A1'], [OTHER]: ['B2'] });
        localSetJson(MAIL_GATEWAYS_KEY, { [ACC]: 'mail.example', [OTHER]: 'mail.example' });
        forgetLocal(ACC);
        expect(JSON.stringify({ ...localStorage })).not.toContain(ACC);
        expect(localJson(CHANGES_KEY)).toEqual({ [`${OTHER}\n${REED}`]: { r2: { m: 'r' } } });
        expect(localJson(PLAIN_CHATS_KEY)).toEqual([`${OTHER}\n${REED}`]);
        expect([localJson(OWN_KEYS_KEY), localJson(MAIL_GATEWAYS_KEY)]).toEqual([{ [OTHER]: ['B2'] }, { [OTHER]: 'mail.example' }]);
    });

    it('nothing under any `aim.` key the sources name, once everything is started over', () => {
        const read = (dir: string): string[] =>
            readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
                e.isDirectory() ? (['mock', 'i18n', 'generated', 'vendor'].includes(e.name) ? [] : read(join(dir, e.name))) : e.name.endsWith('.ts') && e.name !== 'report-words.ts' ? [readFileSync(join(dir, e.name), 'utf8')] : [],
            );
        const keys = new Set(read(join(import.meta.dirname, '..', 'src')).flatMap((s) => [...s.matchAll(/['"`](aim\.[a-z][\w.-]*)['"`]/g)].map((m) => m[1]!)));
        expect(keys).toContain(CHANGES_KEY);
        for (const k of keys) localStorage.setItem(k, '1');
        forgetLocal();
        // A switch with no name in it, and the keys of older versions, dropped at the start.
        expect([...keys].filter((k) => localStorage.getItem(k) !== null).sort()).toEqual(['aim.mux.collapsed', 'aim.mux.expanded', 'aim.mux.lobby', 'aim.mux.open', 'aim.mux.panels']);
        for (const k of keys) localStorage.removeItem(k);
    });
});

describe('typing', () => {
    it("the Enter that picks an input method's word sends nothing (WebKit: code 229, the composition over)", async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        el.value = 'nihao';
        document.body.append(el);
        await el.updateComplete;
        const sent = vi.fn();
        el.addEventListener('compose', sent);
        const area = el.shadowRoot!.querySelector('textarea')!;
        const enter = (keyCode: number) => {
            const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true });
            Object.defineProperty(e, 'keyCode', { value: keyCode });
            area.dispatchEvent(e);
        };
        enter(229);
        expect(sent).not.toHaveBeenCalled();
        enter(13);
        expect(sent).toHaveBeenCalledOnce();
    });

    it('a text of several lines in a form keeps its blank lines and indents; addresses go without blanks', async () => {
        const el = document.createElement('aim-data-form') as AimDataForm;
        el.form = { type: 'form', fields: [{ var: 'news', type: 'text-multi', label: 'News', value: [] }, { var: 'who', type: 'jid-multi', label: 'Who', value: [] }] } as unknown as DataForm;
        document.body.append(el);
        await el.updateComplete;
        const [news, who] = [...el.shadowRoot!.querySelectorAll('textarea')];
        const type = (a: HTMLTextAreaElement, v: string) => {
            a.value = v;
            a.dispatchEvent(new Event('input'));
        };
        type(news!, 'One\n\n  two\n');
        type(who!, ' a@x \n\nb@x\n');
        await el.updateComplete;
        expect(news!.value).toBe('One\n\n  two\n');
        expect(el.answers).toEqual({ news: ['One', '', '  two', ''], who: ['a@x', 'b@x'] });
        type(news!, ' \n');
        expect(el.answers.news).toEqual([]);
    });
});

describe('a file dropped on one window', () => {
    it("is not heard by another: the shell's event is listened to by this window's name", async () => {
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = { metadata: { currentWebview: { label: 'main-2' } } };
        tauriDrops.onDrop(() => undefined);
        await vi.waitFor(() => expect(listened).toHaveBeenCalled());
        expect(listened).toHaveBeenCalledWith('file-drop', expect.any(Function), { target: { kind: 'AnyLabel', label: 'main-2' } });
    });
});
