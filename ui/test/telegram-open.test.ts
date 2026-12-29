// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { drafts } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import { TELEGRAM_LINKED, telegramLinked } from '../src/state/telegram-linked.js';
import { TelegramLinks } from '../src/state/telegram-open.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/chat-actions.js';
import { WAIT } from './timing.js';

/* A Telegram link followed through the gateway (issue #318), on the mock's Telegram: nothing asked, joined or sent without a tap. */

const TG = 'telegram.example.org';
const OPEN = `-1001700100200@${TG}`;

async function boot(o: { linked?: boolean; answers?: Record<string, (a: Args) => unknown> } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const asked: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push([m, n, a ?? {}]);
        const own = o.answers?.[`${m}.${n}`]?.(a ?? {});
        if (own !== undefined) return own instanceof Error ? Promise.reject(own) : Promise.resolve(own as never);
        return request(m, n, a);
    });
    const web: string[] = [];
    const links = store.feature('telegram-links', (s) => new TelegramLinks(s, (url) => (web.push(url), Promise.resolve(true)), 200));
    if (o.linked !== false) telegramLinked(store).watch();
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await shell.updateComplete;
    await until(() => expect(store.state.connState[ACCOUNT]).toBe('connected'));
    if (o.linked !== false) await until(() => expect(telegramLinked(store).any()).toBe(true));
    return { backend, store, shell, sent, asked, web, links };
}

const until = (check: () => void) => vi.waitFor(check, WAIT);

async function question(store: Store, title: string, answer: 'yes' | 'no' | 'other' = 'yes') {
    const d = await vi.waitFor(() => {
        const at = store.ui.state.dialog;
        expect(at?.title).toBe(title);
        return at!;
    }, WAIT);
    if (d.type !== 'confirm') throw new Error('not a question');
    const { text, confirm } = d;
    if (answer === 'other') d.onAlternate!();
    else d.resolve(answer === 'yes');
    return { text, confirm };
}

const translated = (asked: Array<[string, string, Args]>) => asked.filter(([m, n]) => m === 'gateway' && n === 'translate').map(([, , a]) => a.address);
const steps = (asked: Array<[string, string, Args]>) => asked.filter(([m, n, a]) => m === 'adhoc' && n === 'execute' && a.node === 'join').map(([, , a]) => String(a.action ?? 'start'));
const joins = (sent: Array<[string, string, Args]>) => sent.filter((f) => f[0] === 'bookmarks' && f[1] === 'item');
const said = (sent: Array<[string, string, Args]>) => sent.filter((f) => f[0] === 'message' && /^(send|say)/.test(f[1]));

/** A room of the gateway's in the chat list, its archive holding one message. */
function room(store: Store, jid: string, over: Partial<ChatEntry> = {}) {
    const row = { ...store.state.chats.find((c) => c.groupchat)!, room_state: 'joined', jid: `${jid}?join`, acc: ACCOUNT, name: 'A group', ...over } as ChatEntry;
    Object.assign(store.state, { chats: [...store.state.chats, row] });
}

afterEach(() => document.body.replaceChildren());

describe('a Telegram link clicked in the app', () => {
    it('opens the person the gateway names, with no question', async () => {
        const { backend, store, shell, asked, links } = await boot();
        expect(links.takes('https://t.me/alice_example')).toBe(true);
        // Merely shown, nothing was asked.
        expect(translated(asked)).toEqual([]);
        shell.followUri('https://t.me/alice_example', ACCOUNT);
        await until(() => expect(store.state.openChat).toBe(`100200300@${TG}`));
        expect(translated(asked)).toEqual(['@alice_example']);
        expect(store.ui.state.dialog).toBeNull();
        await backend.stop();
    });

    it('puts a bot\'s start parameter in the empty field and sends nothing; a draft stays', async () => {
        const { backend, store, shell, sent } = await boot();
        shell.followUri('https://t.me/alice_example?start=ref_1', ACCOUNT);
        const jid = `100200300@${TG}`;
        await until(() => expect(drafts(store).get(ACCOUNT, jid).text).toBe('/start ref_1'));
        expect(said(sent)).toEqual([]);
        drafts(store).setText(ACCOUNT, jid, 'mine');
        shell.followUri('https://t.me/alice_example?start=ref_2', ACCOUNT);
        await new Promise((r) => setTimeout(r, 100));
        expect(drafts(store).get(ACCOUNT, jid).text).toBe('mine');
        await backend.stop();
    });

    it('asks to join a group the user is not in, and joins on yes alone', async () => {
        const { backend, store, shell, asked, sent } = await boot();
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        const q = await question(store, 'Join this Telegram chat?', 'no');
        expect(q).toEqual({ text: 'Join the Telegram group “Tallinn Open” (214 members)?', confirm: 'Join' });
        await new Promise((r) => setTimeout(r, 50));
        expect([steps(asked), joins(sent), store.state.openChat]).toEqual([['start', 'next'], [], '']);
        shell.followUri('https://t.me/+TallinnOpen1', ACCOUNT);
        await question(store, 'Join this Telegram chat?');
        await until(() => expect(store.state.openChat).toBe(`${OPEN}?join`));
        expect(steps(asked).slice(2)).toEqual(['start', 'next', 'complete']);
        await backend.stop();
    });

    it('says when Telegram knows no such name, and offers the browser', async () => {
        const { backend, store, shell, web } = await boot();
        shell.followUri('tg://resolve?domain=nobody_here', ACCOUNT);
        const q = await question(store, 'Telegram did not find it.');
        expect(q).toEqual({ text: 'This opens https://t.me/nobody_here on t.me in your browser.', confirm: 'Open' });
        await until(() => expect(web).toEqual(['https://t.me/nobody_here']));
        shell.followUri('https://t.me/+NoSuchInvite', ACCOUNT);
        const why = await question(store, 'Telegram did not open it.', 'no');
        expect(why.text).toBe('That invite link is not valid any more.\nThis opens https://t.me/+NoSuchInvite on t.me in your browser.');
        await new Promise((r) => setTimeout(r, 20));
        expect(web).toHaveLength(1);
        await backend.stop();
    });

    it('goes to the message in a group the user is in, asked of the archive when it is not stored', async () => {
        let stored = false;
        const { backend, store, shell, asked } = await boot({
            answers: {
                'message.goto_reply': () => (stored ? { messages: [{ timestamp: 77, own_id: 'x', server_id: '55', content: { type: 'text', body: 'here' } }], anchor: 77 } : { messages: [], anchor: '' }),
                'message.fetch': () => (stored = true),
            },
        });
        room(store, `-1001234567890@${TG}`);
        shell.followUri('https://t.me/c/1234567890/55', ACCOUNT);
        await until(() => expect(store.history.state.messages.map((m) => m.server_id)).toEqual(['55']));
        expect(asked.filter(([m, n]) => m === 'message' && n === 'fetch').map(([, , a]) => [a.jid, a.id])).toEqual([[`-1001234567890@${TG}?join`, '55']]);
        expect(translated(asked)).toEqual([]);
        await backend.stop();
    });

    it('goes to the topic\'s own room where the app has it', async () => {
        const { backend, store, shell } = await boot();
        room(store, `-1001234567890@${TG}`);
        room(store, `-1001234567890.7@${TG}`);
        shell.followUri('https://t.me/c/1234567890/7', ACCOUNT);
        await until(() => expect(store.state.openChat).toBe(`-1001234567890.7@${TG}?join`));
        shell.followUri('https://t.me/c/1234567890/9', ACCOUNT);
        await until(() => expect(store.state.openChat).toBe(`-1001234567890@${TG}?join`));
        await until(() => expect(store.ui.state.toast).toBe('The message was not found.'));
        await backend.stop();
    });

    it('says the user is not in a private chat', async () => {
        const { backend, store, shell } = await boot();
        shell.followUri('https://t.me/c/999/5', ACCOUNT);
        await question(store, 'You are not in this Telegram chat.', 'no');
        expect(store.state.openChat).toBe('');
        await backend.stop();
    });

    it('with no account linked is the browser\'s, as ever', async () => {
        const { backend, links } = await boot({ linked: false });
        expect(links.takes('https://t.me/alice_example')).toBe(false);
        expect(links.browserAddress('https://t.me/alice_example')).toBe('');
        await backend.stop();
    });

    it('can go to the browser from the message\'s menu, one the app does not take cannot', async () => {
        const { backend, store, web } = await boot();
        const chat = store.state.chats.find((c) => !c.groupchat)!;
        const menu = (body: string, link?: string) =>
            menuItems('message', { acc: ACCOUNT, chat, message: { timestamp: 1, content: { type: 'text', body } } as never, ...(link ? { link } : {}) }, store).find((i) => i.label === 'Open in browser');
        expect(menu('see https://example.com/')).toBeUndefined();
        menu('see https://t.me/durov/5 and https://example.com/')!.run!();
        expect(web).toEqual(['https://t.me/durov/5']);
        expect(menu('see https://t.me/durov/5 and https://example.com/', 'https://example.com/')).toBeUndefined();
        await backend.stop();
    });
});

describe('a group that was left, its row still in the list (issue #343)', () => {
    const LEFT = { room_state: 'idle', autojoin: false } as Partial<ChatEntry>;

    it.each([
        ['left', LEFT],
        ['refused', { room_state: 'error', room_error: 'forbidden', autojoin: true } as Partial<ChatEntry>],
    ])('is joined by its link through the gateway: %s', async (_, over) => {
        const { backend, store, shell, asked, sent } = await boot();
        room(store, OPEN, over);
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        await question(store, 'Join this Telegram chat?', 'no');
        await new Promise((r) => setTimeout(r, 50));
        expect([joins(sent), store.state.openChat]).toEqual([[], '']);
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        await question(store, 'Join this Telegram chat?');
        await until(() => expect(store.state.openChat).toBe(`${OPEN}?join`));
        expect(steps(asked)).toEqual(['start', 'next', 'start', 'next', 'complete']);
        expect(joins(sent).map(([, , a]) => [a.jid, a.autojoin])).toEqual([[OPEN, 1]]);
        await backend.stop();
    });

    it.each([
        ['in it', { room_state: 'joined' }],
        ['on the way in', { room_state: 'idle', autojoin: true }],
    ])('opens as before while the user is %s, nothing asked or joined', async (_, over) => {
        const { backend, store, shell, asked, sent } = await boot();
        room(store, OPEN, over as Partial<ChatEntry>);
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        await until(() => expect(store.state.openChat).toBe(`${OPEN}?join`));
        expect([steps(asked), joins(sent), store.ui.state.dialog]).toEqual([[], [], null]);
        await backend.stop();
    });

    const join = (store: Store) => {
        const chat = store.state.chats.find((c) => c.jid === `${OPEN}?join`)!;
        menuItems('chat-row', { acc: ACCOUNT, chat } as never, store).find((i) => i.label === 'Join')!.run!();
    };

    it('Join on the row goes the same way where a link has named the group', async () => {
        const { backend, store, shell, asked } = await boot();
        room(store, OPEN, LEFT);
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        await question(store, 'Join this Telegram chat?', 'no');
        join(store);
        await question(store, 'Join this Telegram chat?');
        await until(() => expect(steps(asked).slice(2)).toEqual(['start', 'next', 'complete']));
        await backend.stop();
    });

    it('Join on the row is the room\'s to answer where no name is known, or the name is another\'s now', async () => {
        let whose = OPEN;
        const { backend, store, shell, asked, sent } = await boot({ answers: { 'gateway.translate': () => whose } });
        room(store, OPEN, LEFT);
        join(store);
        await until(() => expect(joins(sent)).toHaveLength(1));
        expect(translated(asked)).toEqual([]);
        shell.followUri('https://t.me/tallinn_open', ACCOUNT);
        await question(store, 'Join this Telegram chat?', 'no');
        whose = `-1009999@${TG}`;
        // The first Join put it on its way in.
        Object.assign(store.state, { chats: store.state.chats.map((c) => (c.jid === `${OPEN}?join` ? { ...c, ...LEFT } : c)) });
        join(store);
        await until(() => expect(joins(sent)).toHaveLength(2));
        expect(steps(asked)).toEqual(['start', 'next']);
        await backend.stop();
    });
});

describe('a Telegram link from outside', () => {
    it('is asked about before Telegram is', async () => {
        const { backend, store, shell, asked } = await boot();
        shell.followUri('tg://resolve?domain=alice_example');
        const q = await question(store, 'Open link?', 'no');
        expect(q.text).toBe('This opens https://t.me/alice_example in this app.');
        await new Promise((r) => setTimeout(r, 20));
        expect(translated(asked)).toEqual([]);
        shell.followUri('tg://resolve?domain=alice_example');
        await question(store, 'Open link?');
        await until(() => expect(store.state.openChat).toBe(`100200300@${TG}`));
        await backend.stop();
    });

    it('that signs in or sets a proxy is not taken, nor shown', async () => {
        const { backend, store, shell, asked, web } = await boot();
        shell.followUri('tg://login?token=secret');
        await until(() => expect(store.ui.state.toast).toBe('This link opens only in Telegram.'));
        expect([store.ui.state.dialog, translated(asked), web]).toEqual([null, [], []]);
        await backend.stop();
    });

    it('says when no linked account is connected, and asks nobody', async () => {
        const { backend, store, shell, asked } = await boot();
        Object.assign(store.state.connState, { [ACCOUNT]: 'waiting' });
        shell.followUri('tg://join?invite=TallinnOpen1');
        const q = await question(store, 'Telegram did not open it.', 'no');
        expect(q.text).toBe('Not connected.\nThis opens https://t.me/+TallinnOpen1 on t.me in your browser.');
        expect(steps(asked)).toEqual([]);
        await backend.stop();
    });

    it('with no account linked says so, and has the browser', async () => {
        const { backend, store, shell, web } = await boot({ linked: false });
        expect(store.settings.get(TELEGRAM_LINKED)).toBe('');
        shell.followUri('tg://resolve?domain=alice_example');
        const q = await question(store, 'Telegram is not linked');
        expect(q.confirm).toBe('Open in browser');
        await until(() => expect(web).toEqual(['https://t.me/alice_example']));
        await backend.stop();
    });
});
