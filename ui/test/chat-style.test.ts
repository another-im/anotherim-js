// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { CHAT_STYLE } from '../src/protocol/api.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { setPixelSampler } from '../src/state/accent.js';
import { chatStyles, setWorkspaceLayer, styleJid } from '../src/state/chat-style.js';
import { Store } from '../src/state/store.js';
import { setTileRenderer } from '../src/state/wallpaper-tile.js';
import { setWallpaperKind } from '../src/state/wallpaper.js';
import { menuItems } from '../src/views/menus.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimWallpaperSheet } from '../src/views/wallpaper-sheet.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/wallpaper-sheet.js';
import { waitUntil } from './timing.js';

/*
 * A chat's own wallpaper and accent (r13 lane WP; libtacky 1.3.0 `chats
 * set_style`): the resolution order, the sheet's requests, the chat
 * column repainted by a change from another device, and the one-line
 * refusal when the server keeps no pictures.
 */

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';

beforeEach(() => {
    setTileRenderer(async () => 'blob:tile');
    // A picture's pixels, all one teal: Auto takes that.
    setPixelSampler(async () => new Uint8ClampedArray(Array.from({ length: 64 }, (_, i) => [0x20, 0xa0, 0x90, 255][i % 4]!)));
});

afterEach(() => {
    document.body.innerHTML = '';
    setTileRenderer(null);
    setPixelSampler(null);
    setWallpaperKind('pattern');
    vi.restoreAllMocks();
});

/** A store on the mock that keeps chat styles, every request it sends kept. */
async function onMock(supported = true) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    store.api.chatStyle = supported;
    await store.begin();
    await waitUntil(() => store.state.connState[store.state.activeAccount] === 'connected');
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const styles = chatStyles(store);
    styles.setEncoder(async () => JPEG);
    const acc = store.state.activeAccount;
    const row = (jid: string) => store.state.chats.find((c) => c.jid === jid) as ChatEntry;
    return { backend, store, frames, styles, acc, row };
}

async function sheetFor(store: Store, acc: string, jid: string, groupchat = false) {
    const sheet = document.createElement('aim-wallpaper-sheet') as AimWallpaperSheet;
    sheet.store = store;
    sheet.acc = acc;
    sheet.jid = jid;
    sheet.groupchat = groupchat;
    document.body.appendChild(sheet);
    await sheet.updateComplete;
    const $ = <T extends Element = HTMLElement>(sel: string) => sheet.shadowRoot!.querySelector(sel) as T;
    return { sheet, $ };
}

describe('a chat style', () => {
    it('is off while the pinned libtacky has no chat styles', async () => {
        expect(typeof CHAT_STYLE).toBe('boolean');
        const { store, styles, acc, row } = await onMock(false);
        await store.api.chatSetStyle(acc, { wallpaper: 'plain', accent: '#80cbc4' });
        await styles.refresh(acc);
        expect(styles.styleFor(acc, row(PAVEL)).source).toBe('device');
        expect(menuItems('chat-header', { acc, chat: row(PAVEL) }, store).some((i) => i.label === 'Set wallpaper…')).toBe(false);
    });

    it("resolves the chat's own, then the workspace in front's, then this device's pick; the account's default is in no layer", async () => {
        const { store, styles, acc, row } = await onMock();
        setWallpaperKind('plain');
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'device', wallpaper: 'plain', accent: null });

        // An "all chats" look a 0.9 beta kept on the account: drawn nowhere (it moves into a workspace).
        await store.api.chatSetStyle(acc, { wallpaper: 'pattern', accent: '#c5aef5' });
        await styles.refresh(acc);
        expect(styles.own(acc, null)).toMatchObject({ wallpaper: 'pattern' });
        expect(styles.styleFor(acc, row(PAVEL)).source).toBe('device');

        // The workspace in front's wallpaper.
        setWorkspaceLayer(() => ({ wallpaper: 'pattern' }));
        try {
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'workspace', wallpaper: 'pattern', accent: null });
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // The chat's own comes back on its row (`chatlist <Item>`), and wins.
            await store.api.chatSetStyle(acc, { jid: PAVEL, wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'chat');
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            expect(row(PAVEL).style?.accent).toBe('#80cbc4');
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // A room's style is keyed `room?join`.
            expect(styleJid(row(ROOM))).toBe(`${ROOM}?join`);
            await store.api.chatSetStyle(acc, { jid: `${ROOM}?join`, wallpaper: 'plain' });
            await waitUntil(() => styles.styleFor(acc, row(ROOM)).source === 'chat');
            // No accent of its own: the app's own.
            expect(styles.styleFor(acc, row(ROOM)).accent).toBeNull();

            await store.api.chatClearStyle(acc, PAVEL);
            await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'workspace');
        } finally {
            setWorkspaceLayer(null);
        }
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'device', wallpaper: 'plain' });
    });

    it('draws the pattern while a picture is not fetched, and Auto takes its colour once it is', async () => {
        const { backend, styles, acc, row } = await onMock();
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1, accent: 'auto' });
        await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'chat');
        const first = styles.styleFor(acc, row(PAVEL));
        expect(first.asked).toBe('image');
        expect(first.wallpaper).toBe('pattern');
        await waitUntil(() => styles.styleFor(acc, row(PAVEL)).wallpaper === 'image');
        expect(styles.styleFor(acc, row(PAVEL)).image).toMatch(/^blob:/);
        await waitUntil(() => /^#[0-9a-f]{6}$/.test(styles.styleFor(acc, row(PAVEL)).accent ?? ''));
    });
});

describe('the wallpaper sheet', () => {
    it("is in the chat's menu and contact info's More", async () => {
        const { store, acc, row } = await onMock();
        expect(menuItems('chat-header', { acc, chat: row(PAVEL) }, store).some((i) => i.label === 'Set wallpaper…')).toBe(true);
        const ctx = { acc, jid: PAVEL, chat: row(PAVEL), kind: 'contact' as const, address: PAVEL };
        const item = menuItems('contact-info', ctx, store).find((i) => i.label === 'Set wallpaper…');
        expect(item).toBeTruthy();
        item!.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'chat-wallpaper', props: { acc, jid: PAVEL } });
    });

    it('sends the chat with -jid (a room as room?join) and a picture by -image', async () => {
        const { store, frames, styles, acc } = await onMock();
        const { sheet, $ } = await sheetFor(store, acc, ROOM, true);
        $('[data-accent="teal"]').click();
        const dim = $<HTMLInputElement>('input.dim');
        dim.value = '0.4';
        dim.dispatchEvent(new Event('input'));
        $('[data-group="chat-wallpaper"] [data-value="plain"]').click();
        await sheet.updateComplete;
        $('button.apply').click();
        await waitUntil(() => frames('chats', 'set_style').length === 1 && !!styles.own(acc, `${ROOM}?join`));
        expect(frames('chats', 'set_style')[0]).toEqual({ acc, jid: `${ROOM}?join`, wallpaper: 'plain', accent: '#80cbc4', dim: 0.4 });
        await waitUntil(() => store.ui.state.sheets.every((s) => s.kind !== 'chat-wallpaper'));

        // Again, with a picture: still the room's own; no "for all chats" any more (a workspace's Appearance is that).
        const again = await sheetFor(store, acc, ROOM, true);
        expect(again.sheet.accent).toBe('#80cbc4');
        expect(again.$('button.for-all')).toBeNull();
        again.sheet.takePicture(new Blob(['png'], { type: 'image/png' }));
        await again.sheet.updateComplete;
        again.$('[data-accent="auto"]').click();
        again.$('button.apply').click();
        await waitUntil(() => frames('chats', 'set_style').length === 2);
        const sent = frames('chats', 'set_style')[1]!;
        expect(sent).toMatchObject({ acc, jid: `${ROOM}?join`, wallpaper: 'image', accent: 'auto' });
        expect(String(sent.image)).toMatch(/wallpaper\.jpg$/);
        expect(frames('chats', 'clear_style')).toEqual([]);
        await waitUntil(() => !!styles.own(acc, `${ROOM}?join`)?.image?.path);
    });

    it('Reset drops the chat\'s own style', async () => {
        const { store, frames, styles, acc } = await onMock();
        await store.api.chatSetStyle(acc, { jid: PAVEL, wallpaper: 'plain' });
        await styles.refresh(acc);
        const { $ } = await sheetFor(store, acc, PAVEL);
        expect($<HTMLButtonElement>('button.reset').disabled).toBe(false);
        $('button.reset').click();
        await waitUntil(() => frames('chats', 'clear_style').length === 1 && !styles.own(acc, PAVEL));
        expect(frames('chats', 'clear_style')[0]).toEqual({ acc, jid: PAVEL });
    });

    it('says in one line that the server keeps no pictures, and keeps the rest', async () => {
        const { backend, store, styles, acc } = await onMock();
        await backend.request('mock', 'chatStyleNoStorage', { on: 1 });
        const { sheet, $ } = await sheetFor(store, acc, PAVEL);
        sheet.takePicture(new Blob(['png'], { type: 'image/png' }));
        $('[data-accent="pink"]').click();
        await sheet.updateComplete;
        $('button.apply').click();
        await waitUntil(() => !!sheet.error);
        await sheet.updateComplete;
        expect($('.error').textContent?.trim()).toBe('No storage for pictures on your server; the rest was saved.');
        expect(sheet.isConnected).toBe(true);
        expect(styles.own(acc, PAVEL)).toMatchObject({ accent: '#f5a9d0' });
        expect(styles.own(acc, PAVEL)?.image).toBeUndefined();
    });
});

describe('the chat column', () => {
    it("repaints on another device's <ChatStyles>: the chat's accent on the column only, its wallpaper behind", async () => {
        const { backend, store, acc } = await onMock();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = acc;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        store.subscribe(() => {
            view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        });
        document.body.appendChild(view);
        await view.updateComplete;
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        expect(paper().dataset.source).toBe('device');
        expect(view.style.getPropertyValue('--chat-accent')).toBe('');

        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, wallpaper: 'plain', accent: '#f5a9d0', dim: 0.25 });
        await waitUntil(() => paper()?.dataset.source === 'chat');
        expect(paper().dataset.kind).toBe('plain');
        expect(view.style.getPropertyValue('--chat-accent')).not.toBe('');
        expect(view.hasAttribute('own-accent')).toBe(true);
        expect(view.shadowRoot!.querySelector<HTMLElement>('.wallpaper-dim')!.style.opacity).toBe('0.25');
        // The window's own accent is untouched.
        expect(document.documentElement.style.getPropertyValue('--chat-accent')).toBe('');

        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => paper()?.dataset.kind === 'image');
        expect(paper().style.backgroundImage).toMatch(/blob:/);
        expect(view.hasAttribute('own-accent')).toBe(false);
    });

    it('draws a picture the file store keeps encrypted at rest (no path, read by url)', async () => {
        const { backend, store, acc } = await onMock();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = acc;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        store.subscribe(() => {
            view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        });
        document.body.appendChild(view);
        await view.updateComplete;
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        await backend.request('mock', 'chatStyleAtRest', { on: 1 });
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => paper()?.dataset.kind === 'image');
        expect(paper().style.backgroundImage).toMatch(/blob:/);
    });
});
