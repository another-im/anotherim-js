// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { isBotInfo, matchCommands, slashCommands } from '../src/state/bot-commands.js';
import { botCommands } from '../src/state/bot-commands.js';
import { cardAction } from '../src/state/content.js';
import { drafts } from '../src/state/drafts.js';
import { gatewayChats } from '../src/state/gateway-chat.js';
import { gatewaySeen } from '../src/state/last-activity.js';
import { Store } from '../src/state/store.js';
import { sha256Base64 } from '../src/state/uploads.js';
import { AimComposer } from '../src/views/composer.js';
import '../src/views/composer.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/attach-menu.js';
import '../src/views/chat-actions.js';
import { WAIT } from './timing.js';

/*
 * Sending libtacky 1.1.5's content from the app: captions under files and
 * albums, a caption edited, polls voted in, the attach menu, a bot's
 * commands in the composer, and when a gateway's contact was last online.
 */

const PAVEL = 'pavel@another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

interface Rig {
    store: Store;
    backend: Backend;
    acc: string;
    sent: Array<{ m: string; n: string; a: Args }>;
    stop: () => Promise<void>;
}

async function rig(options: ConstructorParameters<typeof MockTransport>[0] = {}): Promise<Rig> {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Rig['sent'] = [];
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        sent.push({ m, n, a: (a ?? {}) as Args });
        notify(m, n, a);
    };
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a?: Args) => {
        sent.push({ m, n, a: (a ?? {}) as Args });
        return request(m, n, a);
    }) as Backend['request'];
    return { store, backend, acc: store.state.activeAccount, sent, stop: () => backend.stop() };
}

async function until(test: () => boolean, ms = WAIT.timeout): Promise<void> {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

describe('a caption goes under its file', () => {
    it('one file with words is one send_file carrying them as its caption, with the reply', async () => {
        const r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const d = drafts(r.store);
        const target = r.store.state.messages.at(-1)!;
        d.replyTo(r.acc, PAVEL, target);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'the view');
        d.send(r.acc, PAVEL);
        await until(() => r.sent.some((s) => s.n === 'send_file'));
        const files = r.sent.filter((s) => s.n === 'send_file');
        expect(files.length).toBe(1);
        expect(files[0]!.a.caption).toBe('the view');
        expect(files[0]!.a.reply_to_id).toBe(target.id);
        // No words of their own after the file.
        expect(r.sent.some((s) => s.n === 'send' && s.m === 'message')).toBe(false);
        // The row carries the caption, as libtacky folds it.
        await until(() => r.store.state.messages.some((m) => m.content?.type === 'media' && m.content.caption === 'the view'));
        const row = r.store.state.messages.find((m) => m.content?.type === 'media' && m.content.caption === 'the view');
        expect(row?.caption_ts).toBeGreaterThan(0);
        expect(row?.caption_id).toBeTruthy();
        await r.stop();
    });

    it('an album with a reply carries it, and the caption', async () => {
        const r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const d = drafts(r.store);
        const target = r.store.state.messages.at(-1)!;
        d.replyTo(r.acc, PAVEL, target);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'our trip');
        d.send(r.acc, PAVEL);
        await until(() => r.sent.some((s) => s.n === 'send_album'));
        const album = r.sent.find((s) => s.n === 'send_album')!;
        expect(album.a.caption).toBe('our trip');
        expect(album.a.reply_to_id).toBe(target.id);
        await r.stop();
    });

    it('Edit on a file of ours is its caption, sent as set_caption; empty removes it', async () => {
        const r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const d = drafts(r.store);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'first words');
        d.send(r.acc, PAVEL);
        const mine = (m: Message) => m.is_outgoing && m.content?.type === 'media' && m.content.caption === 'first words';
        await until(() => r.store.state.messages.some(mine));
        const row = r.store.state.messages.find(mine)!;
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        // "Edit", not "Edit caption" (#148).
        const edit = menuItems('message', { acc: r.acc, chat, message: row }, r.store).find((i) => i.label === 'Edit');
        expect(edit).toBeDefined();
        edit!.run();
        expect(d.get(r.acc, PAVEL)).toMatchObject({ editing: row.id, caption: true, text: 'first words' });
        expect(d.canSend(r.acc, PAVEL)).toBe(true);
        d.setText(r.acc, PAVEL, '');
        expect(d.canSend(r.acc, PAVEL)).toBe(true);
        d.send(r.acc, PAVEL);
        await until(() => r.sent.some((s) => s.n === 'set_caption'));
        expect(r.sent.find((s) => s.n === 'set_caption')!.a).toMatchObject({ chat: PAVEL, id: row.id, caption: '' });
        expect(r.sent.some((s) => s.n === 'edit')).toBe(false);
        await until(() => r.store.state.messages.find((m) => m.timestamp === row.timestamp)?.content?.caption === '');
        // With none, the menu offers to add one.
        const now = r.store.state.messages.find((m) => m.timestamp === row.timestamp)!;
        expect(menuItems('message', { acc: r.acc, chat, message: now }, r.store).some((i) => i.label === 'Add caption')).toBe(true);
        await r.stop();
    });

    it('hashes the bytes for a share the page uploads', async () => {
        const bytes = new TextEncoder().encode('abc').buffer;
        expect(await sha256Base64(bytes)).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
    });
});

describe('cards and the attach menu', () => {
    it('a vote goes to polls vote, and the row comes back counted', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        const ts = await r.store.api.wire.polls.send({ acc: r.acc, jid: PAVEL, question: 'Lunch?', options: ['Pizza', 'Ramen'], allow_multiple: 0 });
        await until(() => r.store.state.messages.some((m) => m.timestamp === ts));
        const row = r.store.state.messages.find((m) => m.timestamp === ts)!;
        await cardAction(r.store, r.acc, PAVEL, row, { action: 'vote', choices: [1] });
        await until(() => (r.store.state.messages.find((m) => m.timestamp === ts)?.content?.poll?.total ?? 0) === 1);
        const p = r.store.state.messages.find((m) => m.timestamp === ts)!.content!.poll!;
        expect(p.my_choices).toEqual([1]);
        expect(p.options.map((o) => o.count)).toEqual([0, 1]);
        expect(r.sent.find((s) => s.m === 'polls' && s.n === 'vote')!.a).toMatchObject({ jid: PAVEL, id: p.id, choices: [1] });
        await r.stop();
    });

    it('a contact card and a place go out through their sends', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        const api = r.store.api.wire.message;
        // Both in one millisecond, as a fast machine sends them: each row
        // still has a timestamp of its own (unique within a chat, as
        // libtacky's store keys it).
        const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        const c = await api.send_contact({ acc: r.acc, jid: PAVEL, contact_jid: 'lena@example.org', name: 'Lena' });
        const l = await api.send_location({ acc: r.acc, jid: PAVEL, lat: 59.43, lon: 24.75, name: 'Office' });
        now.mockRestore();
        expect(l).not.toBe(c);
        await until(() => [c, l].every((ts) => r.store.state.messages.some((m) => m.timestamp === ts)));
        const by = (ts: number) => r.store.state.messages.find((m) => m.timestamp === ts)!.content!;
        expect(by(c)).toMatchObject({ type: 'contact', jid: 'lena@example.org', name: 'Lena' });
        expect(by(l)).toMatchObject({ type: 'location', name: 'Office' });
        await r.stop();
    });

    it('offers File and Contact, no Poll and no Dice; a Telegram secret chat files alone', async () => {
        const r = await rig();
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        let picked = 0;
        const labels = menuItems('attach', { acc: r.acc, chat, pickFiles: () => picked++ }, r.store).map((i) => i.label);
        expect(labels).toEqual(expect.arrayContaining(['File', 'Contact']));
        expect(labels).not.toContain('Poll');
        expect(labels).not.toContain('Dice');
        menuItems('attach', { acc: r.acc, chat, pickFiles: () => picked++ }, r.store)[0]!.run();
        expect(picked).toBe(1);
        const secret = { ...chat, kind: 'mtproto' as const };
        expect(menuItems('attach', { acc: r.acc, chat: secret, pickFiles: () => {} }, r.store).map((i) => i.label)).toEqual(['File']);
        await r.stop();
    });

    it('no Edit on a card, which may still be deleted', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        const ts = await r.store.api.wire.message.send_contact({ acc: r.acc, jid: PAVEL, contact_jid: 'lena@example.org', name: 'Lena' });
        await until(() => r.store.state.messages.some((m) => m.timestamp === ts));
        const row = r.store.state.messages.find((m) => m.timestamp === ts) as Message;
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        const labels = menuItems('message', { acc: r.acc, chat, message: row }, r.store).map((i) => i.label);
        expect(labels).not.toContain('Edit');
        expect(labels).toContain('Delete…');
        await r.stop();
    });
});

describe("a gateway's contact", () => {
    it('reads a bot’s commands for the composer and the rest for its page', () => {
        const items = [
            { node: 'bot:start', name: '/start — Start the bot', jid: 'b@g' },
            { node: 'bot:help', name: '/help', jid: 'b@g' },
            { node: 'block', name: 'Block', jid: 'b@g' },
        ];
        expect(slashCommands(items)).toEqual([
            { command: '/start', description: 'Start the bot' },
            { command: '/help', description: '' },
        ]);
        expect(matchCommands(slashCommands(items), '/st').map((c) => c.command)).toEqual(['/start']);
        expect(matchCommands(slashCommands(items), '').length).toBe(2);
        expect(isBotInfo({ identities: [{ category: 'client', type: 'bot' }] })).toBe(true);
        expect(isBotInfo({ identities: [{ category: 'client', type: 'pc' }] })).toBe(false);
    });

    it('is a bot with commands once the gateway says so', async () => {
        const r = await rig();
        await r.backend.request('mock', 'bot', {});
        await gatewayChats(r.store).gatewayOf(r.acc, TELEGRAM_PEER);
        const b = botCommands(r.store);
        b.isBot(r.acc, TELEGRAM_PEER);
        await until(() => b.isBot(r.acc, TELEGRAM_PEER));
        expect(b.slash(r.acc, TELEGRAM_PEER).map((c) => c.command)).toEqual(['/start', '/today', '/week']);
        expect(b.others(r.acc, TELEGRAM_PEER).map((c) => c.name)).toEqual(['Block', 'Refresh profile', 'Restart']);
        // A plain contact is never asked.
        expect(b.isBot(r.acc, PAVEL)).toBe(false);
        expect(r.sent.some((s) => s.n === 'list' && s.a.jid === PAVEL)).toBe(false);
        await r.stop();
    });

    it('offline with no words says when the gateway saw them last', async () => {
        const r = await rig();
        await gatewayChats(r.store).gatewayOf(r.acc, TELEGRAM_PEER);
        const seen = (show: string, status: string) => gatewaySeen(r.store, r.acc, TELEGRAM_PEER, show, status, 0)?.text ?? '';
        expect(seen('offline', '')).toBe('');
        await until(() => seen('offline', '') !== '');
        expect(seen('offline', '')).toBe('Last seen 3 hours ago');
        // Their own words stay theirs; online by the gateway is Online.
        expect(gatewaySeen(r.store, r.acc, TELEGRAM_PEER, 'offline', 'On holiday', 0)).toBeNull();
        expect(gatewaySeen(r.store, r.acc, TELEGRAM_PEER, 'available', '', 0)).toEqual({ text: 'Online', show: 'available' });
        expect(gatewaySeen(r.store, r.acc, PAVEL, 'offline', '', 0)).toBeNull();
        await r.stop();
    });
});

describe("the composer's / for a bot", () => {
    const commands = [
        { command: '/start', description: 'Start the bot' },
        { command: '/today', description: 'The weather today' },
    ];

    async function composer(): Promise<AimComposer> {
        const el = document.createElement('aim-composer') as AimComposer;
        el.commands = commands;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

    function type(c: AimComposer, text: string) {
        const a = area(c);
        a.value = text;
        a.dispatchEvent(new Event('input', { bubbles: true }));
    }

    it('"/" at the start opens the list, filtered as typed; Enter types the command', async () => {
        const c = await composer();
        type(c, '/');
        await c.updateComplete;
        const lines = () => [...c.shadowRoot!.querySelectorAll('#command-picker li')].map((li) => li.querySelector('strong')!.textContent);
        expect(lines()).toEqual(['/start', '/today']);
        type(c, '/to');
        await c.updateComplete;
        expect(lines()).toEqual(['/today']);
        area(c).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, composed: true }));
        await c.updateComplete;
        expect(area(c).value).toBe('/today ');
        expect(c.shadowRoot!.querySelector('#command-picker')).toBeNull();
    });

    it('the / button lists them all, and a pick goes in front of the words', async () => {
        const c = await composer();
        type(c, 'Tallinn');
        c.shadowRoot!.querySelector<HTMLButtonElement>('button.commands')!.click();
        await c.updateComplete;
        c.shadowRoot!.querySelectorAll<HTMLElement>('#command-picker li')[0]!.click();
        await c.updateComplete;
        expect(area(c).value).toBe('/start Tallinn');
    });

    it('no button and no list without commands', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button.commands')).toBeNull();
        type(el, '/');
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('#command-picker')).toBeNull();
    });
});

describe('the gaps closed', () => {
    const MENTION = { begin: 4, end: 9, uri: 'xmpp:pavel@another.im' };

    it("a caption's mentions ride with the file, an album and set_caption", async () => {
        const r = await rig({ hostUploads: true });
        await r.store.openChat(PAVEL);
        const d = drafts(r.store);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'for @Pavel');
        d.send(r.acc, PAVEL, [MENTION]);
        await until(() => r.sent.some((s) => s.n === 'send_file'));
        expect(r.sent.find((s) => s.n === 'send_file')!.a.mentions).toEqual([MENTION]);
        d.attach(r.acc, PAVEL, [new File(['a'], 'a.png', { type: 'image/png' }), new File(['b'], 'b.png', { type: 'image/png' })]);
        d.setText(r.acc, PAVEL, 'for @Pavel');
        d.send(r.acc, PAVEL, [MENTION, { begin: 0, end: 99, uri: 'xmpp:x@y' }]);
        await until(() => r.sent.some((s) => s.n === 'send_album'));
        // One that does not fit the caption is left out.
        expect(r.sent.find((s) => s.n === 'send_album')!.a.mentions).toEqual([MENTION]);
        const row = r.store.state.messages.find((m) => m.is_outgoing && m.content?.type === 'media')!;
        d.editCaption(r.acc, PAVEL, row);
        d.setText(r.acc, PAVEL, 'see @Pavel');
        d.send(r.acc, PAVEL, [MENTION]);
        await until(() => r.sent.some((s) => s.n === 'set_caption'));
        expect(r.sent.find((s) => s.n === 'set_caption')!.a.mentions).toEqual([MENTION]);
        await r.stop();
    });

    it("an album's caption is drawn under its pending rows while the page uploads", async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        r.store.sendAlbum([new File(['a'], 'a.txt', { type: 'text/plain' }), new File(['b'], 'b.txt', { type: 'text/plain' })], 'our trip');
        const ups = r.store.state.uploads;
        expect(ups.map((u) => u.caption ?? '')).toEqual(['', 'our trip']);
        await r.stop();
    });

    it("Share contact… on a contact's page sends their card to a chat picked", async () => {
        const { shareTargets } = await import('../src/views/sheets/share-contact.js');
        await import('../src/views/contact-info.js');
        const r = await rig();
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        const item = menuItems('contact-info', { acc: r.acc, jid: PAVEL, chat, kind: 'contact', address: PAVEL }, r.store).find((i) => i.label === 'Share contact…');
        expect(item).toBeDefined();
        const targets = shareTargets(r.store.state.chats, r.acc, '', PAVEL);
        expect(targets.some((c) => c.jid === PAVEL)).toBe(false);
        expect(targets.length).toBeGreaterThan(0);
        expect(targets.every((c) => c.kind !== 'mtproto')).toBe(true);
        await r.stop();
    });
});

describe('Location on Android', () => {
    it("asks the shell, which answers through __anotherLocation", async () => {
        const { canLocate, shellLocate } = await import('../src/views/sheets/send-location.js');
        const win: { __anotherLocation?: (a: Record<string, unknown>) => void } = {};
        const shell = { locate: () => setTimeout(() => win.__anotherLocation?.({ lat: 59.43, lon: 24.75, accuracy: 12.4 }), 1) };
        expect(canLocate({}, shell)).toBe(true);
        expect(canLocate({}, {})).toBe(false);
        await expect(shellLocate(shell, win)).resolves.toEqual({ lat: 59.43, lon: 24.75, accuracy: 12 });
        expect(win.__anotherLocation).toBeUndefined();
        const denied = { locate: () => setTimeout(() => win.__anotherLocation?.({ error: 'denied' }), 1) };
        await expect(shellLocate(denied, win)).rejects.toThrow('Location is turned off for this app.');
        await expect(shellLocate({ locate: () => {} }, win, 20)).rejects.toThrow('took too long');
    });
});
