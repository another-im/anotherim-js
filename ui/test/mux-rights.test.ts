// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { keyOf } from '../src/protocol/message-key.js';
import { roomOf, type Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { apps } from '../src/state/apps.js';
import { drafts } from '../src/state/drafts.js';
import { forwardPreview } from '../src/state/forward.js';
import { mux } from '../src/state/mux.js';
import { withheld, withheldNow } from '../src/state/mux-rights.js';
import { sharedPins } from '../src/state/shared-pins.js';
import { shareInto } from '../src/state/share-in.js';
import { stickers } from '../src/state/stickers.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import '../src/views/features.js';
import '../src/views/attach-menu.js';
import '../src/views/chat-picker.js';
import '../src/views/chat-view.js';
import '../src/views/media-sheet.js';
import '../src/views/mux.js';
import type { AimChatPicker } from '../src/views/chat-picker.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { retry } from '../src/views/chat-actions.js';
import type { AimComposer } from '../src/views/composer.js';
import { composerGate } from '../src/views/composer-gates.js';
import { askLongWay } from '../src/views/long-message.js';
import { MEDIA_TAB_KEY, type AimMediaSheet } from '../src/views/media-sheet.js';
import { menuItems } from '../src/views/menus.js';
import type { AimMuxRoom } from '../src/views/mux.js';
import { pollsAllowed, type AimPollSheet } from '../src/views/sheets/poll-sheet.js';
import { waitUntil } from './timing.js';

/*
 * What a MUX channel keeps from us (issue #333): files, polls and pins are
 * offered and sent only where its service lets us, a change counts at once,
 * and what is not known holds nobody back.
 */

const ACC = 'ann@another.im';
const DEV = 'another.dev@mux.another.im';
const FILES = 'You may not send files here.';
const png = (n = 'a.png') => new File([new Uint8Array([1, 2, 3])], n, { type: 'image/png' });

const stops: Array<() => unknown> = [];
afterEach(async () => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
    for (const stop of stops.splice(0)) await stop();
});

async function world() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 4000 });
    await backend.start();
    stops.push(() => backend.stop());
    const store = new Store(backend);
    await store.begin();
    const m = mux(store);
    backend.notify('mock', 'mux_room', {});
    await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length >= 3);
    const lobby = () => store.state.chats.find((c) => c.groupchat && roomOf(c.jid) === MUX_ROOM)!;
    const toasts: string[] = [];
    vi.spyOn(store.ui, 'toast').mockImplementation((text: string) => void toasts.push(text));
    const sent: string[] = [];
    const watch = (kind: 'request' | 'notify') => {
        const was = (backend[kind] as (...a: unknown[]) => unknown).bind(backend);
        vi.spyOn(backend, kind).mockImplementation(((...a: unknown[]) => {
            sent.push(`${String(a[0])}.${String(a[1])}`);
            return was(...a);
        }) as never);
    };
    watch('request');
    watch('notify');
    const rights = async (args: { jid?: string; lost?: string[]; unknown?: string[]; mute?: boolean; quiet?: boolean }) => {
        backend.notify('mock', 'mux_rights', { jid: MUX_ROOM, ...args });
        await new Promise((r) => setTimeout(r, 30));
    };
    /** Rights lost and the app knowing it. */
    const lose = async (...lost: string[]) => {
        await rights({ lost });
        await waitUntil(() => lost.every((r) => withheld(store, ACC, lobby().jid, r as never)));
    };
    await store.openChat(lobby().jid);
    return { backend, store, m, lobby, toasts, sent, rights, lose };
}

const attachItems = (w: Awaited<ReturnType<typeof world>>) => menuItems('attach', { acc: ACC, chat: w.lobby(), pickFiles: () => undefined }, w.store);

async function viewOf(w: Awaited<ReturnType<typeof world>>) {
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        view.acc = ACC;
        view.chat = w.lobby();
        view.messages = w.store.state.messages;
        view.uploads = w.store.state.uploads;
    };
    view.store = w.store;
    draw();
    w.store.subscribe(draw);
    document.body.append(view);
    const composer = () => view.shadowRoot!.querySelector('aim-composer') as AimComposer;
    await waitUntil(() => !!composer());
    const settle = async () => {
        await new Promise((r) => setTimeout(r, 20));
        await view.updateComplete;
        await composer().updateComplete;
    };
    await settle();
    return { view, composer, settle };
}

describe('what counts as withheld', () => {
    it('only what the service knows and does not give; each channel for itself; back at once', async () => {
        const w = await world();
        expect(withheld(w.store, ACC, w.lobby().jid, 'attach')).toBe(false);
        await w.lose('attach', 'send-polls', 'pin');
        expect(withheld(w.store, ACC, DEV, 'attach')).toBe(false);
        expect(withheld(w.store, ACC, 'pavel@another.im', 'attach')).toBe(false);
        await w.rights({ lost: [] });
        expect(withheld(w.store, ACC, w.lobby().jid, 'attach')).toBe(false);
    });

    it('nothing where the rights are not read, not told, or not known to the service', async () => {
        const w = await world();
        const real = w.backend.request.bind(w.backend);
        const req = vi.spyOn(w.backend, 'request').mockImplementation(((mod: string, name: string, a: never) => (mod === 'mux' ? Promise.reject(new Error('offline')) : real(mod, name, a))) as never);
        expect(await withheldNow(w.store, ACC, DEV, 'attach')).toBe(false);
        req.mockRestore();
        // The service never heard of `attach`: it is missing from ours, and from its catalogue.
        await w.rights({ unknown: ['attach'], lost: ['pin'] });
        await waitUntil(() => withheld(w.store, ACC, w.lobby().jid, 'pin'));
        expect(w.m.can(ACC, MUX_ROOM, 'attach')).toBe(false);
        expect(withheld(w.store, ACC, w.lobby().jid, 'attach')).toBe(false);
        // One that tells no rights at all: libtacky's answer is empty, with no version.
        await w.rights({ mute: true });
        expect(w.m.can(ACC, MUX_ROOM, 'send')).toBeUndefined();
        expect(withheld(w.store, ACC, w.lobby().jid, 'pin')).toBe(false);
    });
});

describe('a change the service does not tell (0.4-rc4, our role the same)', () => {
    it('is asked for as the channel is opened and as the window comes back', async () => {
        const w = await world();
        await waitUntil(() => w.m.can(ACC, MUX_ROOM, 'attach') === true);
        await w.rights({ lost: ['attach'], quiet: true });
        expect(withheld(w.store, ACC, w.lobby().jid, 'attach')).toBe(false);
        window.dispatchEvent(new Event('focus'));
        await waitUntil(() => withheld(w.store, ACC, w.lobby().jid, 'attach'));
        await w.rights({ lost: [], quiet: true });
        await w.store.openChat('pavel@another.im');
        await w.store.openChat(w.lobby().jid);
        await waitUntil(() => !withheld(w.store, ACC, w.lobby().jid, 'attach'));
    });

    it('is asked for before a file, a voice message, a sticker, a poll or a pin goes; a service that does not answer holds nobody up for long', async () => {
        const w = await world();
        const v = await viewOf(w);
        // The room is in the clear: a file there is asked about.
        vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
        const jid = w.lobby().jid;
        await waitUntil(() => w.m.can(ACC, MUX_ROOM, 'attach') === true && sharedPins(w.store).canPin(ACC, w.lobby()));
        expect(await v.composer().fileGate!(1, true)).toBe(true);
        await w.rights({ lost: ['attach', 'pin', 'send-polls'], quiet: true });
        expect(await v.composer().fileGate!(1, true)).toBe(false);
        await expect(stickers(w.store).send(ACC, jid, 'p', 's')).rejects.toThrow(FILES);
        await expect(sharedPins(w.store).pin(ACC, jid, 'k' as never)).rejects.toThrow();
        await w.rights({ lost: [], quiet: true });
        expect(await v.composer().fileGate!(1)).toBe(true);
        const real = w.backend.request.bind(w.backend);
        vi.spyOn(w.backend, 'request').mockImplementation(((mod: string, name: string, a: never) => (mod === 'mux' ? new Promise(() => undefined) : real(mod, name, a))) as never);
        const m = w.m.withholdsNow(ACC, MUX_ROOM, MUX_ROOM, 'attach', 50);
        expect(await m).toBe(false);
    });
});

describe('files', () => {
    it('the paperclip opens the menu, where File says why; no App, no mic; a change with the chat open counts at once', async () => {
        const w = await world();
        const v = await viewOf(w);
        expect(v.composer().noFiles).toBe(false);
        expect(attachItems(w).find((i) => i.label === 'File')!.disabled).toBeFalsy();
        await w.lose('attach');
        await v.settle();
        expect(v.composer().noFiles).toBe(true);
        expect(v.composer().voice).toBe(false);
        expect(v.composer().video).toBe(false);
        const items = attachItems(w);
        expect(items.find((i) => i.label === 'File')).toMatchObject({ disabled: true, subtitle: FILES });
        expect(items.some((i) => i.label === 'App…')).toBe(false);
        // A place, a contact and a poll are no files.
        expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['Contact', 'Poll']));
        const picks = vi.fn();
        v.composer().shadowRoot!.querySelector<HTMLInputElement>('input[type=file]')!.click = picks;
        v.composer().shadowRoot!.querySelector<HTMLButtonElement>('button.attach')!.click();
        expect(picks).not.toHaveBeenCalled();
        expect(w.store.ui.state.menu?.items.some((i) => i.label === 'File')).toBe(true);
        await w.rights({ lost: [] });
        await v.settle();
        expect(v.composer().noFiles).toBe(false);
    });

    it('pasted, dropped, shared or put there by an app: said and not taken', async () => {
        const w = await world();
        const v = await viewOf(w);
        await w.lose('attach');
        v.composer().dispatchEvent(new CustomEvent('attach', { detail: { files: [png()], dropped: true }, bubbles: true, composed: true }));
        await shareInto(w.store, ACC, w.lobby().jid, [png()], 'look');
        const d = drafts(w.store).get(ACC, w.lobby().jid);
        expect(d.tray).toEqual([]);
        // The words of the share stay.
        expect(d.text).toBe('look');
        expect(w.toasts).toEqual([FILES, FILES]);
    });

    it('a draft whose files were there before, or came from another device, stays whole, and says why', async () => {
        const w = await world();
        const v = await viewOf(w);
        const d = drafts(w.store);
        const jid = w.lobby().jid;
        d.attach(ACC, jid, [png()]);
        d.setText(ACC, jid, 'caption');
        await w.lose('attach');
        await v.settle();
        expect(v.composer().note).toBe(FILES);
        expect(await v.composer().fileGate!(1)).toBe(false);
        d.send(ACC, jid);
        expect(d.get(ACC, jid)).toMatchObject({ text: 'caption' });
        expect(d.get(ACC, jid).tray).toHaveLength(1);
        expect(w.sent).not.toContain('message.send');
        // The file taken out, the words go.
        d.unattach(ACC, jid, d.get(ACC, jid).tray[0]!.id);
        d.send(ACC, jid);
        await waitUntil(() => w.sent.includes('message.send'));
    });

    it('a voice message, a sticker, an app and a file of the store go nowhere', async () => {
        const w = await world();
        const v = await viewOf(w);
        await w.lose('attach');
        const jid = w.lobby().jid;
        expect(await v.composer().fileGate!(1, true)).toBe(false);
        w.sent.length = 0;
        w.store.sendFile([png()]);
        w.store.sendAlbum([png('b.png'), png('c.png')]);
        await apps(w.store).sendFile(ACC, jid, new File(['x'], 'a.xdc'));
        await expect(stickers(w.store).send(ACC, jid, 'p', 's')).rejects.toThrow(FILES);
        expect(w.store.state.uploads).toEqual([]);
        // One recorded as the right went stays on its row, to be tried again.
        w.store.sendVoice(new Blob(['x'], { type: 'audio/ogg' }), 1000, { acc: ACC, jid });
        expect(w.store.state.uploads[0]).toMatchObject({ error: FILES });
        expect(w.sent.filter((s) => /send_file|send_album|send_app|stickers\.send$|upload/.test(s))).toEqual([]);
    });

    it('in a thread too', async () => {
        const w = await world();
        const th = threads(w.store);
        th.openPane('oid-1', '', { timestamp: 5, message_id: 'm5', is_outgoing: false, content: { type: 'text', body: 'root' } } as unknown as Message);
        await waitUntil(() => !!th.pane);
        await w.lose('attach');
        th.attach([png()]);
        expect(th.tray).toEqual([]);
        expect(w.toasts).toEqual([FILES]);
    });

    it('a row of ours with a file is not tried again', async () => {
        const w = await world();
        await w.lose('attach');
        const m = { timestamp: 5, message_id: 'm5', is_outgoing: true, content: { type: 'media', attachments: [{ type: 'image', url: 'https://x/a.png' }] } } as unknown as Message;
        retry(w.store, ACC, w.lobby().jid, m);
        expect(w.toasts).toEqual([FILES]);
        expect(w.sent).not.toContain('message.resend');
    });

    it('long words go as one message or split, never as a text file', async () => {
        const w = await world();
        expect(await askLongWay(w.store, ACC, 'a'.repeat(5000), 0, true)).toBe('message');
        const confirm = vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
        expect(await askLongWay(w.store, ACC, 'word '.repeat(4000), 9000, true)).toBe('split');
        expect(confirm.mock.calls[0]![0].confirm).toMatch(/^Split into/);
    });

    it('the Media sheet has emoji; the other tabs say why', async () => {
        const w = await world();
        await w.lose('attach');
        localStorage.setItem(MEDIA_TAB_KEY, 'gifs');
        const el = document.createElement('aim-media-sheet') as AimMediaSheet;
        Object.assign(el, { store: w.store, acc: ACC, jid: w.lobby().jid });
        document.body.append(el);
        await el.updateComplete;
        expect(el.shown).toBe('emoji');
        for (const tab of ['stickers', 'gifs', 'apps'] as const) {
            el.show(tab);
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('#panel')!.textContent).toContain('You may not send files here.');
            expect(el.shadowRoot!.querySelector('aim-sticker-picker, .pick')).toBeNull();
        }
        await w.rights({ lost: [] });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.app-file')).not.toBeNull();
    });
});

describe('forwards and shares into a channel', () => {
    const withFile = { timestamp: 5, message_id: 'm5', is_outgoing: false, content: { type: 'media', attachments: [{ type: 'image', url: 'https://x/a.png', mime: 'image/png' }] } } as unknown as Message;
    const words = { timestamp: 6, message_id: 'm6', is_outgoing: false, content: { type: 'text', body: 'hi' } } as unknown as Message;

    async function picker(w: Awaited<ReturnType<typeof world>>, m: Message, targets: string[]) {
        const el = document.createElement('aim-chat-picker') as AimChatPicker;
        Object.assign(el, { store: w.store, acc: ACC, mode: 'forward', chat: 'pavel@another.im', messageKey: keyOf(m), preview: forwardPreview(w.store, ACC, 'pavel@another.im', [m]) });
        document.body.append(el);
        await el.updateComplete;
        (el as unknown as { picked: string[] }).picked = targets;
        await el.updateComplete;
        const closed = vi.fn();
        el.addEventListener('close', closed);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.picker-action:last-of-type')!.click();
        return { el, closed };
    }

    it('a file is refused with the name of the chat, one never looked at included; words go', async () => {
        const w = await world();
        await w.rights({ jid: DEV, lost: ['attach'] });
        const dev = w.store.state.chats.find((c) => roomOf(c.jid) === DEV)!.jid;
        const p = await picker(w, withFile, [dev, w.lobby().jid]);
        await waitUntil(() => w.toasts.length > 0);
        expect(w.toasts[0]).toContain(FILES);
        expect(p.closed).not.toHaveBeenCalled();
        expect(w.sent).not.toContain('message.forward');
        const q = await picker(w, words, [dev, w.lobby().jid]);
        await waitUntil(() => q.closed.mock.calls.length > 0);
        expect(w.sent.filter((s) => s === 'message.forward')).toHaveLength(2);
    });

    it('one waiting over the composer stays there', async () => {
        const w = await world();
        const jid = w.lobby().jid;
        const d = drafts(w.store);
        d.forward(ACC, jid, 'pavel@another.im', [keyOf(withFile)], forwardPreview(w.store, ACC, 'pavel@another.im', [withFile]));
        await w.lose('attach');
        d.send(ACC, jid);
        expect(d.get(ACC, jid).forward).toBeTruthy();
        expect(w.sent).not.toContain('message.forward');
        await w.rights({ lost: [] });
        d.send(ACC, jid);
        expect(w.sent).toContain('message.forward');
    });
});

describe('polls and pins', () => {
    it('a poll is not offered; one being written is not sent', async () => {
        const w = await world();
        expect(pollsAllowed(w.store, ACC, w.lobby())).toBe(true);
        const el = document.createElement('aim-poll-sheet') as AimPollSheet;
        Object.assign(el, { store: w.store, acc: ACC, jid: w.lobby().jid });
        document.body.append(el);
        await el.updateComplete;
        const el2 = el as unknown as { draft: { question: string; options: string[] } };
        el2.draft = { ...el2.draft, question: 'Tea?', options: ['Yes', 'No'] };
        await w.lose('send-polls');
        expect(attachItems(w).some((i) => i.label === 'Poll')).toBe(false);
        expect(attachItems(w).find((i) => i.label === 'File')!.disabled).toBeFalsy();
        el.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await waitUntil(() => !!el.shadowRoot!.textContent?.includes('You may not send polls here.'));
        expect(w.sent).not.toContain('polls.send');
    });

    it('a moderator without the right `pin` pins for nobody else, from an open menu neither', async () => {
        const w = await world();
        const sp = sharedPins(w.store);
        await waitUntil(() => sp.canPin(ACC, w.lobby()));
        const drawn = vi.fn();
        sp.subscribe(drawn);
        await w.lose('pin');
        expect(drawn).toHaveBeenCalled();
        expect(sp.canPin(ACC, w.lobby())).toBe(false);
        await expect(sp.pin(ACC, w.lobby().jid, 'k' as never)).rejects.toThrow('You may not pin messages here.');
        await expect(sp.unpin(ACC, w.lobby().jid, 'k' as never)).rejects.toThrow();
        expect(w.sent).not.toContain('chats.pin_shared');
        await w.rights({ lost: [] });
        expect(sp.canPin(ACC, w.lobby())).toBe(true);
    });
});

describe('the channels we see', () => {
    it('are read again, once, as a right moves: services up to 0.4-rc4 say it nowhere else', async () => {
        const w = await world();
        const listed = () => w.m.channels(ACC, MUX_ROOM)?.some((c) => c.jid === DEV);
        await waitUntil(() => listed() === true);
        w.m.permissions(ACC, DEV);
        await waitUntil(() => w.m.can(ACC, DEV, 'view') === true);
        w.sent.length = 0;
        await w.rights({ jid: DEV, lost: ['view'] });
        await waitUntil(() => listed() === false);
        expect(w.sent.filter((x) => x === 'mux.channels')).toHaveLength(1);
        await w.rights({ jid: DEV, lost: [] });
        await waitUntil(() => listed() === true);
    });
});

describe('a channel gone from our sight', () => {
    it('counts nothing and gives the room no line; its lines stay, words in place of the composer; given back it is joined and counts again', async () => {
        const w = await world();
        const dev = () => w.store.state.chats.find((c) => roomOf(c.jid) === DEV)!;
        const room = () => w.m.flat(w.store.state.chats, () => ACC).find((x) => (x as { jid: string }).jid === w.lobby().jid) as { unread: number; last_message?: { content?: { body?: string } } };
        await waitUntil(() => !!w.m.channels(ACC, MUX_ROOM));
        expect(dev().unread).toBe(2);
        expect(room().unread).toBe(2);
        expect(room().last_message?.content?.body).toBe('Tagging after lunch.');
        w.m.permissions(ACC, DEV);
        await waitUntil(() => w.m.can(ACC, DEV, 'view') === true);
        await w.rights({ jid: DEV, lost: ['view'] });
        await waitUntil(() => !!dev().mux_ended);
        // Every sum is made of the rows (state/unread.ts, state/tray.ts, the workspaces').
        expect(dev()).toMatchObject({ unread: 0, unread_mentions: 0 });
        expect(room().unread).toBe(0);
        expect(room().last_message?.content?.body).not.toBe('Tagging after lunch.');
        const gate = composerGate({ store: w.store, acc: ACC, chat: dev(), messages: [] });
        expect(gate!.values).toContain('You can no longer see this channel.');
        w.sent.length = 0;
        await w.rights({ jid: DEV, lost: [] });
        await waitUntil(() => !dev().mux_ended);
        expect(dev().unread).toBe(2);
        expect(w.sent.filter((x) => x === 'muc.join')).toHaveLength(1);
    });

    it('is not a channel merely left, nor one of a list not read', async () => {
        const w = await world();
        const row = { ...w.store.state.chats.find((c) => roomOf(c.jid) === DEV)!, room_state: 'disconnected', unread: 0 };
        expect(w.m.sighted([row])[0]).toBe(row);
        await waitUntil(() => !!w.m.channels(ACC, MUX_ROOM));
        expect(w.m.sighted([row])[0]).toBe(row);
        const other = { ...row, jid: 'another.gone@mux.another.im?join' };
        expect(w.m.sighted([other])[0]!.mux_ended).toBeTruthy();
        expect(w.m.sighted([{ ...other, room_state: 'joined' }])[0]!.mux_ended).toBeUndefined();
    });
});

describe("the room's page", () => {
    it('names the rights its service knows, and none it left out', async () => {
        const w = await world();
        const page = async () => {
            const el = document.createElement('aim-mux-room') as AimMuxRoom;
            Object.assign(el, { store: w.store, acc: ACC, jid: MUX_ROOM });
            document.body.append(el);
            await waitUntil(() => !!el.shadowRoot?.querySelector('.perms .chip:nth-child(2)'));
            await new Promise((r) => setTimeout(r, 30));
            await el.updateComplete;
            const out = [...el.shadowRoot!.querySelectorAll('.perms .chip')].map((c) => c.textContent!.trim());
            el.remove();
            return out;
        };
        const before = await page();
        expect(before).toEqual(expect.arrayContaining(['Send files', 'Send polls', 'Pin messages', 'timeout']));
        await w.rights({ unknown: ['timeout'], lost: ['attach'] });
        const after = await page();
        expect(after).not.toContain('timeout');
        expect(after).not.toContain('Send files');
        expect(after).toContain('Send polls');
    });
});
