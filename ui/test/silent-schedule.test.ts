// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { sendOptions } from '../src/protocol/api.js';
import { REPLY_KEEP_MS, drafts } from '../src/state/drafts.js';
import {
    fromLocalInput,
    localInput,
    pickedTimeProblem,
    presetTimes,
    refusalText,
    schedule,
    unsupportedText,
} from '../src/state/schedule.js';
import { Store } from '../src/state/store.js';
import { isService, type Message } from '../src/protocol/model.js';
import { serviceText } from '../src/views/rows/service-row.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/sheet.js';
import '../src/views/schedule-sheet.js';
import '../src/views/scheduled-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { AimComposer, LONG_PRESS_MS, type SendMenuDetail } from '../src/views/composer.js';
import type { AimScheduleSheet } from '../src/views/schedule-sheet.js';
import type { AimScheduledView } from '../src/views/scheduled-view.js';
import { laterDay, laterLabel } from '../src/views/format.js';
import { waitUntil } from './timing.js';
import { httpPut } from '../src/protocol/http.js';

// The page's own upload (a browser's) to the mock's slot: taken, nothing on the network.
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async () => undefined),
}));

/*
 * Silent and scheduled send (the user, 2026-10-26; libtacky 1.1.4's
 * https://ns.another.im/silent/0 and https://ns.another.im/schedule/0): the wire the sends carry,
 * the schedule state against the mock's scheduler, the Send button's menu,
 * the sheet, the chip and the list.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const ROOM = 'tacky@conference.another.im';
const HOUR_US = 3_600_000_000;

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A store on the mock with a chat open, every frame it sends kept. */
async function onMock(chat = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(chat);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}

/** Until `fn` holds, or the test's own timeout. */
async function until(fn: () => boolean) {
    await waitUntil(fn);
    expect(fn()).toBe(true);
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('the send options on the wire', () => {
    it('sends silent and at only when set', () => {
        expect(sendOptions({})).toEqual({});
        expect(sendOptions({ silent: false, at: 0 })).toEqual({});
        expect(sendOptions({ silent: true })).toEqual({ silent: 1 });
        expect(sendOptions({ at: 1.6 })).toEqual({ at: 2 });
        expect(sendOptions({ silent: true, at: 5 })).toEqual({ silent: 1, at: 5 });
    });

    it('sends a message without sound: silent on the frame and on the row', async () => {
        const { backend, store, frames } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'goodnight');
        drafts(store).send(ACC, PAVEL, [], { silent: true });
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'goodnight', silent: 1 }]);
        await until(() => store.state.messages.some((m) => m.content?.body === 'goodnight'));
        expect(store.state.messages.find((m) => m.content?.body === 'goodnight')?.silent).toBe(true);
        await backend.stop();
    });

    it('sends a file and its caption, and an album, without sound or scheduled (libtacky 1.1.5 captions)', async () => {
        const { backend, store, frames } = await onMock();
        const one = vi.spyOn(store, 'sendFile').mockImplementation(() => {});
        const many = vi.spyOn(store, 'sendAlbum').mockImplementation(() => {});
        const d = drafts(store);
        const a = new File(['a'], 'a.txt', { type: 'text/plain' });
        const b = new File(['b'], 'b.txt', { type: 'text/plain' });
        d.attach(ACC, PAVEL, [a]);
        d.setText(ACC, PAVEL, 'under it');
        const at = Date.now() * 1000 + HOUR_US;
        d.send(ACC, PAVEL, [], { at, silent: true });
        expect(one).toHaveBeenCalledWith([a], { caption: 'under it', replyTo: '', mentions: [], at, silent: true });
        d.attach(ACC, PAVEL, [a, b]);
        d.setText(ACC, PAVEL, 'two');
        d.send(ACC, PAVEL, [], { silent: true });
        expect(many).toHaveBeenCalledWith([a, b], 'two', '', [], { silent: true });
        // The words go with the files, never as a message of their own.
        expect(frames('message', 'send')).toEqual([]);
        // And on the wire: send_file and send_album carry them.
        store.api.messageSendFile(ACC, PAVEL, { url: 'https://x/a.txt', name: 'a.txt', caption: 'under it', at, silent: true });
        store.api.messageSendAlbum(ACC, PAVEL, [{ url: 'https://x/a' }, { url: 'https://x/b' }], 'two', '', [], { silent: true });
        expect(frames('message', 'send_file').at(-1)).toMatchObject({ caption: 'under it', at, silent: 1 });
        expect(frames('message', 'send_album').at(-1)).toMatchObject({ caption: 'two', silent: 1 });
        await backend.stop();
    });

    it('schedules a file with its caption on the mock: one row in the list, the caption with it', async () => {
        const { backend, store } = await onMock();
        const s = schedule(store);
        s.list(ACC, PAVEL);
        await settle();
        const at = Date.now() * 1000 + 2 * HOUR_US;
        store.api.messageSendFile(ACC, PAVEL, { url: 'https://x/pond.jpg', name: 'pond.jpg', mime: 'image/jpeg', caption: 'the pond', at });
        await until(() => s.count(ACC, PAVEL) === 1);
        expect(s.list(ACC, PAVEL)[0]).toMatchObject({ scheduled_at: at, content: { type: 'media', caption: 'the pond' } });
        await backend.stop();
    });

    it('leaves a plain send exactly as it was', async () => {
        const { backend, store, frames } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'hi');
        drafts(store).send(ACC, PAVEL);
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'hi' }]);
        await backend.stop();
    });
});

describe('scheduled messages against the mock', () => {
    it('says which chats can be scheduled, and why not', async () => {
        const { backend, store } = await onMock();
        const s = schedule(store);
        const pavel = await s.supported(ACC, PAVEL);
        expect(pavel.supported).toBe(true);
        expect(pavel.max_at).toBeGreaterThan(Date.now() * 1000 + 364 * 24 * HOUR_US);
        const room = await s.supported(ACC, ROOM);
        expect(room).toMatchObject({ supported: false, reason: 'not_subscribed' });
        expect(unsupportedText(room)).toBe('Subscribed rooms only');
        expect((await s.supported(ACC, `${ROOM}/Kalev`)).reason).toBe('pm');
        expect(s.support(ACC, PAVEL)).toEqual(pavel);
        expect(unsupportedText(null)).toMatch(/Checking/);
        expect(unsupportedText({ supported: false, max_at: 0, reason: 'secret' })).toBe('Secret chats cannot be scheduled');
        expect(unsupportedText({ supported: false, max_at: 0, reason: 'offline' })).toBe('Available once you are online');
        expect(unsupportedText({ supported: false, max_at: 0, reason: 'unsupported' })).toBe('Your server cannot schedule messages');
        expect(unsupportedText(pavel)).toBe('');
        await backend.stop();
    });

    it('lists a chat by time, silent ones marked', async () => {
        const { backend, store } = await onMock(MIRA);
        const s = schedule(store);
        expect(s.list(ACC, MIRA)).toEqual([]);
        await until(() => s.count(ACC, MIRA) === 2);
        const [first, second] = s.list(ACC, MIRA);
        expect(first!.scheduled_at!).toBeLessThan(second!.scheduled_at!);
        expect(first!.silent).toBe(false);
        expect(second!.silent).toBe(true);
        expect(second!.server_status).toBe('scheduled');
        await backend.stop();
    });

    it('schedules a send: at on the frame, nothing in the history, one more in the list', async () => {
        const { backend, store, frames } = await onMock();
        const s = schedule(store);
        s.list(ACC, PAVEL);
        await settle();
        const before = store.state.messages.length;
        const at = Date.now() * 1000 + 8 * HOUR_US;
        drafts(store).setText(ACC, PAVEL, 'later, quietly');
        drafts(store).send(ACC, PAVEL, [], { at, silent: true });
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'later, quietly', silent: 1, at }]);
        await until(() => s.count(ACC, PAVEL) === 1);
        expect(store.state.messages.length).toBe(before);
        expect(s.list(ACC, PAVEL)[0]).toMatchObject({ scheduled_at: at, silent: true, content: { body: 'later, quietly' } });
        // The draft went, as for any send.
        expect(drafts(store).get(ACC, PAVEL).text).toBe('');
        await backend.stop();
    });

    it('sends one now: it leaves the list and arrives in the history', async () => {
        const { backend, store, frames } = await onMock(MIRA);
        const s = schedule(store);
        await until(() => s.count(ACC, MIRA) === 2);
        const m = s.list(ACC, MIRA)[0]!;
        await s.sendNow(ACC, MIRA, m.timestamp);
        expect(frames('schedule', 'send_now')).toEqual([{ acc: ACC, chat: MIRA, timestamp: m.timestamp }]);
        await until(() => s.count(ACC, MIRA) === 1);
        await until(() => store.state.messages.some((x) => x.content?.body === m.content?.body));
        await backend.stop();
    });

    it('changes the time, the words, and deletes', async () => {
        const { backend, store, frames } = await onMock(MIRA);
        const s = schedule(store);
        await until(() => s.count(ACC, MIRA) === 2);
        const [a, b] = s.list(ACC, MIRA);
        // b to before a: the list is in time order again.
        const at = a!.scheduled_at! - HOUR_US;
        await s.reschedule(ACC, MIRA, b!.timestamp, at);
        expect(frames('schedule', 'edit')).toEqual([{ acc: ACC, chat: MIRA, timestamp: b!.timestamp, at }]);
        await until(() => s.list(ACC, MIRA)[0]?.timestamp === b!.timestamp);

        // Edit: the words go into the composer as an edit, Send saves them.
        const d = drafts(store);
        d.editScheduled(ACC, MIRA, a!);
        expect(d.get(ACC, MIRA)).toMatchObject({ editing: `@${a!.timestamp}`, scheduled: true, text: a!.content!.body });
        d.setText(ACC, MIRA, 'Bring the oats instead');
        d.send(ACC, MIRA);
        expect(frames('schedule', 'edit').at(-1)).toEqual({ acc: ACC, chat: MIRA, timestamp: a!.timestamp, body: 'Bring the oats instead' });
        expect(frames('message', 'edit')).toEqual([]);
        expect(d.get(ACC, MIRA)).toMatchObject({ editing: '', scheduled: false });
        await until(() => s.list(ACC, MIRA).some((m) => m.content?.body === 'Bring the oats instead'));

        await s.cancel(ACC, MIRA, a!.timestamp);
        await until(() => s.count(ACC, MIRA) === 1);
        expect(frames('schedule', 'cancel')).toEqual([{ acc: ACC, chat: MIRA, timestamp: a!.timestamp }]);
        await backend.stop();
    });

    it('says a refusal in a toast: too far ahead, in a room not subscribed to', async () => {
        const { backend, store } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'in two years');
        schedule(store);
        drafts(store).send(ACC, PAVEL, [], { at: Date.now() * 1000 + 2 * 365 * 24 * HOUR_US });
        await until(() => store.ui.state.toast !== '');
        expect(store.ui.state.toast).toBe('That time is too far ahead to schedule. The message is back in the field.');
        expect(drafts(store).get(ACC, PAVEL).text).toBe('in two years');
        expect(refusalText(new Error('the chat has as many scheduled messages as the scheduler takes (100)'))).toBe(
            'Too many scheduled messages already.',
        );
        expect(refusalText(new Error('a message to a room is scheduled only while we are its MUC/Sub subscriber'))).toMatch(/subscribed/);
        expect(refusalText(new Error('boom'))).toBe('Could not schedule the message: boom');
        await backend.stop();
    });

    it('puts a refused message back into the composer: words and reply, a file and its caption, an album (the audit of 2026-10-26, finding 8)', async () => {
        const tooFar = () => Date.now() * 1000 + 2 * 365 * 24 * HOUR_US;
        for (const hostUploads of [false, true]) {
            const backend = new Backend(new MockTransport({ autoScript: false, hostUploads }), { timeoutMs: 2000 });
            await backend.start();
            const store = new Store(backend);
            await store.begin();
            await store.openChat(PAVEL);
            schedule(store);
            const d = drafts(store);
            const back = async () => {
                await until(() => store.ui.state.toast !== '');
                expect(store.ui.state.toast).toBe('That time is too far ahead to schedule. The message is back in the field.');
                store.ui.state.toast = '';
            };

            // Words, with the reply banner they had.
            const answered = store.state.messages.at(-1)!;
            d.replyTo(ACC, PAVEL, answered);
            const banner = d.get(ACC, PAVEL).reply;
            d.setText(ACC, PAVEL, 'a long message');
            d.send(ACC, PAVEL, [], { at: tooFar() });
            expect(d.get(ACC, PAVEL).text).toBe('');
            await back();
            expect(d.get(ACC, PAVEL)).toMatchObject({ text: 'a long message', reply: banner });
            d.setText(ACC, PAVEL, '');
            d.cancelReply(ACC, PAVEL);

            // A file and its caption; the words typed meanwhile are kept after them.
            const pond = new File(['pond'], 'pond.jpg', { type: 'image/jpeg' });
            d.attach(ACC, PAVEL, [pond]);
            d.setText(ACC, PAVEL, 'the pond');
            d.send(ACC, PAVEL, [], { at: tooFar() });
            expect(d.get(ACC, PAVEL).tray).toEqual([]);
            d.setText(ACC, PAVEL, 'and more');
            await back();
            expect(d.get(ACC, PAVEL).text).toBe('the pond\nand more');
            expect(d.get(ACC, PAVEL).tray.map((f) => f.file)).toEqual([pond]);
            expect(store.state.uploads).toEqual([]);
            d.unattach(ACC, PAVEL, d.get(ACC, PAVEL).tray[0]!.id);
            d.setText(ACC, PAVEL, '');

            // An album: every file and the caption.
            const a = new File(['a'], 'a.jpg', { type: 'image/jpeg' });
            const b = new File(['b'], 'b.jpg', { type: 'image/jpeg' });
            d.attach(ACC, PAVEL, [a, b]);
            d.setText(ACC, PAVEL, 'two');
            d.send(ACC, PAVEL, [], { at: tooFar() });
            await back();
            expect(d.get(ACC, PAVEL).text).toBe('two');
            expect(d.get(ACC, PAVEL).tray.map((f) => f.file)).toEqual([a, b]);
            expect(store.state.uploads).toEqual([]);
            // Nothing went into the scheduled list.
            expect(schedule(store).count(ACC, PAVEL)).toBe(0);
            await backend.stop();
        }
        expect(httpPut).toHaveBeenCalled();
    });

    it('forgets an accepted scheduled reply\u2019s banner once no refusal can come (the audit of 2026-10-27, U5)', async () => {
        const { backend, store } = await onMock(PAVEL);
        const d = drafts(store);
        const answered = store.state.messages.at(-1)!;
        d.replyTo(ACC, PAVEL, answered);
        const banner = d.get(ACC, PAVEL).reply!;
        d.setText(ACC, PAVEL, 'later');
        d.send(ACC, PAVEL, [], { at: Date.now() * 1000 + HOUR_US });
        await settle();
        const now = Date.now();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + REPLY_KEEP_MS + 1);
        try {
            // The next send sweeps it: a refusal that came now would get no banner of its own.
            d.setText(ACC, PAVEL, 'another');
            d.send(ACC, PAVEL, [], { at: (now + REPLY_KEEP_MS) * 1000 + HOUR_US });
            await settle();
            d.restore({ acc: ACC, chat: PAVEL, body: 'later', replyTo: banner.key, files: [] });
            expect(d.get(ACC, PAVEL).reply).toEqual({ key: banner.key, body: '', outgoing: false, author: '' });
        } finally {
            clock.mockRestore();
        }
        await backend.stop();
    });

    it('reads a chat again on schedule <Changed>, and empties it at a count of 0', async () => {
        const { backend, store } = await onMock(MIRA);
        const s = schedule(store);
        await until(() => s.count(ACC, MIRA) === 2);
        const listed = vi.spyOn(store.api, 'scheduleList');
        await s.cancel(ACC, MIRA, s.list(ACC, MIRA)[0]!.timestamp);
        await until(() => s.count(ACC, MIRA) === 1);
        expect(listed).toHaveBeenCalled();
        await backend.stop();
    });
});

describe('the times', () => {
    it('makes the presets from now', () => {
        const now = new Date(2026, 9, 26, 22, 15, 0).getTime();
        const p = presetTimes(now);
        expect(p.hour).toBe((now + 3_600_000) * 1000);
        expect(p.eight).toBe((now + 8 * 3_600_000) * 1000);
        expect(new Date(p.tomorrow / 1000)).toEqual(new Date(2026, 9, 27, 9, 0, 0));
    });

    it('reads and writes the picker local time', () => {
        const us = new Date(2026, 11, 31, 7, 5).getTime() * 1000;
        expect(localInput(us)).toBe('2026-12-31T07:05');
        expect(fromLocalInput('2026-12-31T07:05')).toBe(us);
        expect(fromLocalInput('')).toBe(0);
        expect(fromLocalInput('tomorrow')).toBe(0);
    });

    it('refuses a time in the past, past the horizon, or none', () => {
        const now = Date.now();
        expect(pickedTimeProblem(0, now, 0)).toBe('Pick a date and a time.');
        expect(pickedTimeProblem((now - 60_000) * 1000, now, 0)).toBe('Pick a time in the future.');
        expect(pickedTimeProblem((now + 60_000) * 1000, now, (now + 30_000) * 1000)).toBe('That time is too far ahead to schedule.');
        expect(pickedTimeProblem((now + 60_000) * 1000, now, 0)).toBe('');
    });

    it('says when, today, tomorrow or a day', () => {
        const now = new Date(2026, 9, 26, 22, 0).getTime();
        expect(laterLabel(new Date(2026, 9, 26, 23, 0).getTime() * 1000, now)).toMatch(/^Today at (23[:.]00|11:00\sPM)$/);
        expect(laterLabel(new Date(2026, 9, 27, 9, 0).getTime() * 1000, now)).toMatch(/^Tomorrow at (09[:.]00|09:00\sAM)$/);
        expect(laterLabel(new Date(2026, 9, 30, 9, 0).getTime() * 1000, now)).toMatch(/^Fri.*Oct.* at (09[:.]00|09:00\sAM)$/);
        expect(laterLabel(new Date(2027, 0, 4, 9, 0).getTime() * 1000, now)).toMatch(/2027 at/);
        expect(laterDay(new Date(2026, 9, 27, 9, 0).getTime() * 1000, now)).toBe('Tomorrow');
        expect(laterDay(new Date(2026, 9, 26, 23, 0).getTime() * 1000, now)).toBe('Today');
    });
});

// -- the composer's Send menu ------------------------------------------------

async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, { sendMenu: true, ...init });
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function type(c: AimComposer, text: string) {
    const a = c.shadowRoot!.querySelector('textarea')!;
    a.value = text;
    a.dispatchEvent(new Event('input', { bubbles: true }));
}

const sendButton = (c: AimComposer) => c.shadowRoot!.querySelector<HTMLButtonElement>('button.send')!;
const down = (b: HTMLElement, button = 0) =>
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, button, clientX: 300, clientY: 500 }));
const up = (b: HTMLElement) => b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, cancelable: true }));
const click = (b: HTMLElement) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, detail: 1 }));

describe('the Send button menu', () => {
    it('opens on a held press, and its release sends nothing', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const c = await composer();
        type(c, 'hello');
        await c.updateComplete;
        const menus: SendMenuDetail[] = [];
        const composed: unknown[] = [];
        c.addEventListener('send-menu', (e) => menus.push((e as CustomEvent<SendMenuDetail>).detail));
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const b = sendButton(c);
        down(b);
        vi.advanceTimersByTime(LONG_PRESS_MS - 1);
        expect(menus).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(menus).toHaveLength(1);
        expect(menus[0]).toMatchObject({ x: 300, y: 500 });
        up(b);
        click(b);
        expect(composed).toEqual([]);
        // The menu's pick sends with its options.
        menus[0]!.send({ silent: true });
        expect(composed).toEqual([{ body: 'hello', mentions: [], silent: true }]);
    });

    it('a short tap is a send, no menu', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const c = await composer();
        type(c, 'hi');
        await c.updateComplete;
        const menus: unknown[] = [];
        c.addEventListener('send-menu', (e) => menus.push(e));
        const composed: unknown[] = [];
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const b = sendButton(c);
        down(b);
        vi.advanceTimersByTime(100);
        up(b);
        vi.advanceTimersByTime(LONG_PRESS_MS);
        // happy-dom submits the form on a click on its submit button.
        c.shadowRoot!.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(menus).toEqual([]);
        expect(composed).toEqual([{ body: 'hi', mentions: [] }]);
    });

    it('opens on a right click, with a schedule time going along', async () => {
        const c = await composer();
        type(c, 'at nine');
        await c.updateComplete;
        const menus: SendMenuDetail[] = [];
        c.addEventListener('send-menu', (e) => menus.push((e as CustomEvent<SendMenuDetail>).detail));
        const composed: unknown[] = [];
        c.addEventListener('compose', (e) => composed.push((e as CustomEvent).detail));
        const ctx = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 20 });
        sendButton(c).dispatchEvent(ctx);
        expect(ctx.defaultPrevented).toBe(true);
        expect(menus).toHaveLength(1);
        menus[0]!.send({ at: 123 });
        expect(composed).toEqual([{ body: 'at nine', mentions: [], at: 123 }]);
    });

    it('has no menu in an edit, without the host asking, or with nothing to send', async () => {
        const menus: unknown[] = [];
        const listen = (c: AimComposer) => c.addEventListener('send-menu', (e) => menus.push(e));
        const ctx = () => new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true });

        const editing = await composer({ editing: true });
        listen(editing);
        type(editing, 'fix');
        await editing.updateComplete;
        sendButton(editing).dispatchEvent(ctx());

        const off = await composer({ sendMenu: false });
        listen(off);
        type(off, 'words');
        await off.updateComplete;
        sendButton(off).dispatchEvent(ctx());

        const empty = await composer();
        listen(empty);
        sendButton(empty).dispatchEvent(ctx());
        expect(menus).toEqual([]);
    });
});

// -- the chat page -----------------------------------------------------------

async function page(jid = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const composerEl = async () => {
        await view.updateComplete;
        const c = view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        await c.updateComplete;
        return c;
    };
    return { backend, store, view, composerEl };
}

describe('the chat page', () => {
    it('shows the chip while the chat has scheduled messages, and opens their list', async () => {
        const { backend, store, view } = await page(MIRA);
        await until(() => !!view.shadowRoot!.querySelector('.scheduled-chip'));
        const chip = view.shadowRoot!.querySelector<HTMLButtonElement>('.scheduled-chip')!;
        expect(chip.textContent!.trim()).toBe('2 scheduled');
        chip.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'scheduled-messages', props: { acc: ACC, jid: MIRA } });
        await backend.stop();
    });

    it('has no chip where nothing is scheduled', async () => {
        const { backend, view } = await page(PAVEL);
        await settle(60);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('.scheduled-chip')).toBeNull();
        await backend.stop();
    });

    it('offers both items for a contact, and schedules through the sheet', async () => {
        const { backend, store, composerEl, view } = await page(PAVEL);
        await until(() => schedule(store).support(ACC, PAVEL) !== null);
        await view.updateComplete;
        const c = await composerEl();
        type(c, 'see you');
        await c.updateComplete;
        sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 }));
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => [i.label, !!i.inactive])).toEqual([
            ['Send without sound', false],
            ['Schedule message…', false],
        ]);
        menu.items[1]!.run();
        const sheet = store.ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('schedule-message');
        const at = Date.now() * 1000 + HOUR_US;
        (sheet.props.pick as (at: number, silent: boolean) => void)(at, true);
        await until(() => schedule(store).count(ACC, PAVEL) === 1);
        expect(schedule(store).list(ACC, PAVEL)[0]).toMatchObject({ silent: true, content: { body: 'see you' } });
        await backend.stop();
    });

    it('greys Schedule in a room it is not subscribed to, with the reason; Send without sound stays', async () => {
        const { backend, store, composerEl } = await page(ROOM);
        await until(() => schedule(store).support(ACC, ROOM) !== null);
        const c = await composerEl();
        type(c, 'hi all');
        await c.updateComplete;
        sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        const items = store.ui.state.menu!.items;
        expect(items[0]).toMatchObject({ label: 'Send without sound' });
        expect(items[0]!.disabled).toBeFalsy();
        expect(items[1]).toMatchObject({ label: 'Schedule message…', inactive: true, subtitle: 'Subscribed rooms only' });
        expect(items[1]!.disabled).toBeFalsy();
        await backend.stop();
    });

    it('greys Schedule in a room MLS seals with the reason, asking again at its <Status>; Send without sound stays (libtacky 1.3.0, mls-0 §5, interop #39 s11)', async () => {
        const { backend, store, composerEl } = await page(ROOM);
        await until(() => schedule(store).support(ACC, ROOM)?.reason === 'not_subscribed');
        backend.notify('mock', 'mls_room', { jid: ROOM });
        await until(() => schedule(store).support(ACC, ROOM)?.reason === 'mls');
        const chat = store.state.chats.find((c) => c.jid === ROOM)!;
        expect(schedule(store).mlsSeals(ACC, chat)).toBe(true);
        const c = await composerEl();
        type(c, 'sealed');
        await c.updateComplete;
        sendButton(c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => [i.label, !!i.inactive])).toEqual([
            ['Send without sound', false],
            ['Schedule message…', true],
        ]);
        expect(items[1]).toMatchObject({ subtitle: 'Messages cannot be scheduled where MLS is on' });
        await backend.stop();
    });

    it('says why in words: the menu reason and a refusal (SCHEDULE MLS)', () => {
        expect(unsupportedText({ supported: false, max_at: 0, reason: 'mls' })).toBe('Messages cannot be scheduled where MLS is on');
        expect(refusalText(new Error('a message to a room or channel MLS seals cannot be scheduled: the scheduler would send it unencrypted'))).toBe(
            'Messages cannot be scheduled where MLS is on',
        );
    });

    it('draws the notice of messages MLS cancelled as one centred line, one and many', () => {
        const row = (count: number): Message =>
            ({ timestamp: 1, from_jid: '', is_outgoing: false, content: { type: 'schedule_cancelled', count, reason: 'mls', body: 'x' } }) as unknown as Message;
        expect(isService(row(1))).toBe(true);
        expect(serviceText(row(1), '', false)).toBe('Scheduled message cancelled: it would have gone unencrypted');
        expect(serviceText(row(3), '', false)).toBe('3 scheduled messages cancelled: they would have gone unencrypted');
    });

    it('marks a silent message with a bell-off by its time', async () => {
        const { backend, view } = await page(MIRA);
        await until(() => [...view.shadowRoot!.querySelectorAll('aim-message-row')].some((r) => !!r.shadowRoot?.querySelector('.meta .silent')));
        const marked = [...view.shadowRoot!.querySelectorAll('aim-message-row')].filter((r) => !!r.shadowRoot?.querySelector('.meta .silent'));
        expect(marked).toHaveLength(1);
        expect(marked[0]!.shadowRoot!.querySelector('.meta .silent svg')!.getAttribute('data-icon')).toBe('notificationsOff');
        await backend.stop();
    });

    it('says an edit of a scheduled message on the banner', async () => {
        const { backend, store, view, composerEl } = await page(MIRA);
        await until(() => schedule(store).count(ACC, MIRA) === 2);
        drafts(store).editScheduled(ACC, MIRA, schedule(store).list(ACC, MIRA)[0]!);
        await view.updateComplete;
        const c = await composerEl();
        expect(c.banner?.title).toBe('Editing scheduled message');
        expect(c.editing).toBe(true);
        await backend.stop();
    });
});

// -- the sheets --------------------------------------------------------------

describe('the schedule sheet', () => {
    it('picks a preset, with the switch', async () => {
        const picked: Array<[number, boolean]> = [];
        const el = document.createElement('aim-schedule-sheet') as AimScheduleSheet;
        el.pick = (at, silent) => picked.push([at, silent]);
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect([...root.querySelectorAll('.preset')].map((b) => b.querySelector('.text > span')!.textContent)).toEqual([
            'In 1 hour',
            'In 8 hours',
            'Tomorrow at 9:00',
        ]);
        root.querySelector<HTMLButtonElement>('.schedule-silent')!.click();
        await el.updateComplete;
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const before = Date.now();
        root.querySelector<HTMLButtonElement>('.preset.in-eight')!.click();
        expect(picked).toHaveLength(1);
        expect(picked[0]![1]).toBe(true);
        expect(picked[0]![0]).toBeGreaterThanOrEqual((before + 8 * 3_600_000 - 1000) * 1000);
        expect(closed).toBe(1);
    });

    it('greys a preset past the horizon and refuses a past time', async () => {
        const el = document.createElement('aim-schedule-sheet') as AimScheduleSheet;
        el.maxAt = (Date.now() + 2 * 3_600_000) * 1000;
        const picked: number[] = [];
        el.pick = (at) => picked.push(at);
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector<HTMLButtonElement>('.preset.in-hour')!.disabled).toBe(false);
        expect(root.querySelector<HTMLButtonElement>('.preset.in-eight')!.disabled).toBe(true);
        const input = root.querySelector<HTMLInputElement>('#schedule-at')!;
        input.value = '2020-01-01T09:00';
        input.dispatchEvent(new Event('input'));
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(picked).toEqual([]);
        expect(root.querySelector('.problem')!.textContent).toBe('Pick a time in the future.');
    });

    it('has no switch when only the time changes', async () => {
        const el = document.createElement('aim-schedule-sheet') as AimScheduleSheet;
        el.mode = 'change';
        el.at = new Date(2030, 0, 2, 10, 30).getTime() * 1000;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.schedule-silent')).toBeNull();
        expect(el.shadowRoot!.querySelector<HTMLInputElement>('#schedule-at')!.value).toBe('2030-01-02T10:30');
    });
});

describe('the scheduled list', () => {
    it('draws them by day with when they go, and a bell-off for the silent one; a tap has the four actions', async () => {
        const { backend, store } = await onMock(MIRA);
        await until(() => schedule(store).count(ACC, MIRA) === 2);
        const el = document.createElement('aim-scheduled-view') as AimScheduledView;
        el.store = store;
        el.acc = ACC;
        el.jid = MIRA;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const items = [...root.querySelectorAll<HTMLButtonElement>('.item')];
        expect(items).toHaveLength(2);
        expect(items[0]!.textContent).toMatch(/Sends (Today|Tomorrow) at/);
        expect(items.map((i) => !!i.querySelector('.meta .silent'))).toEqual([false, true]);
        expect(root.querySelectorAll('.day').length).toBeGreaterThanOrEqual(1);
        items[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 40, clientY: 50 }));
        expect(store.ui.state.menu!.items.map((i) => i.label)).toEqual(['Send now', 'Edit', 'Change time', 'Delete']);
        // Edit puts it into the composer.
        store.ui.state.menu!.items[1]!.run();
        expect(drafts(store).get(ACC, MIRA)).toMatchObject({ scheduled: true, editing: items[0] ? `@${items[0].dataset.ts}` : '' });
        await backend.stop();
    });

    it('shows a failed one in red with its error', async () => {
        const { backend, store } = await onMock(MIRA);
        await until(() => schedule(store).count(ACC, MIRA) === 2);
        const s = schedule(store);
        // As libtacky lists one the scheduler refused.
        vi.spyOn(store.api, 'scheduleList').mockResolvedValue([
            { ...s.list(ACC, MIRA)[0]!, server_status: 'failed', error: 'blocked' },
        ]);
        await s.cancel(ACC, MIRA, s.list(ACC, MIRA)[1]!.timestamp);
        await until(() => s.count(ACC, MIRA) === 1);
        const el = document.createElement('aim-scheduled-view') as AimScheduledView;
        el.store = store;
        el.acc = ACC;
        el.jid = MIRA;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.error')!.textContent).toBe('Not scheduled: blocked');
        expect(el.shadowRoot!.querySelector('.bubble--failed')).not.toBeNull();
        await backend.stop();
    });
});
