// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry, Message, Occupant } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { setLanguage, SUPPORTED } from '../src/i18n/index.js';
import type { AimChatList } from '../src/views/chat-list.js';
import type { AimChatPicker } from '../src/views/chat-picker.js';
import type { PendingUpload } from '../src/state/uploads.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import '../src/views/chat-list.js';
import '../src/views/chat-picker.js';
import '../src/views/message-row.js';
import '../src/views/muc-details.js';
import { callWindow } from './views1-cov-call-helpers.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The stable hooks the QA team's Playwright tests find things by (issue
 * #68): data-testid where an element has no role (a message row and its
 * bubble, the room's members pane, the call screen), data-sheet on every
 * <aim-sheet>, and the state a row shows only as an icon as attributes
 * that follow it on every render -- a message's direction and delivery
 * status with its tick's localised aria-label, and a chat row's pinned,
 * muted (with nothing unread too) and unread count.
 */

/** ui/src, from this file (happy-dom's URL takes no file: base). */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

afterEach(async () => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    await setLanguage('en');
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'reed@another.im',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

async function row(m: Message): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('a message row', () => {
    const r = (el: AimMessageRow) => el.shadowRoot!.querySelector<HTMLElement>('[data-testid=message]')!;

    it('is data-testid=message with its bubble message-bubble, in: data-direction=in and no status', async () => {
        const el = await row(msg());
        expect(r(el)).not.toBeNull();
        expect(r(el).classList.contains('row')).toBe(true);
        expect(r(el).dataset.direction).toBe('in');
        expect(r(el).hasAttribute('data-status')).toBe(false);
        const bubble = r(el).querySelector<HTMLElement>('[data-testid=message-bubble]')!;
        expect(bubble.classList.contains('bubble')).toBe(true);
    });

    it('ours: data-direction=out and data-status following the message from sending to read, and failed', async () => {
        const el = await row(msg({ is_outgoing: true, from_jid: ACC, server_status: 'pending' }));
        const tickLabel = () => r(el).querySelector('.meta [role=img]')?.getAttribute('aria-label');
        expect(r(el).dataset.direction).toBe('out');
        expect(r(el).dataset.status).toBe('sending');
        expect(tickLabel()).toBe('Sending');
        const steps: Array<[Partial<Message>, string, string]> = [
            [{ server_status: 'uploading' }, 'sending', 'Uploading'],
            [{ server_status: '' }, 'sent', 'Sent'],
            [{ server_status: '', remote_status: 'delivered' }, 'delivered', 'Delivered'],
            [{ server_status: '', remote_status: 'read' }, 'read', 'Read'],
            [{ server_status: 'failed', remote_status: undefined, error: 'service-unavailable' }, 'failed', 'Not sent'],
        ];
        for (const [over, status, label] of steps) {
            el.message = { ...el.message!, ...over };
            await el.updateComplete;
            expect(r(el).dataset.status).toBe(status);
            expect(tickLabel()).toBe(label);
        }
        // The visible title stays what it was: the error's words on a failed send.
        expect(r(el).querySelector('.meta .failed')!.getAttribute('title')).toBe('service-unavailable');
        expect(r(el).querySelector('.meta .failed')!.textContent).toBe('!');
    });

    it('the tick classes and titles are unchanged, the aria-label beside them', async () => {
        const el = await row(msg({ is_outgoing: true, from_jid: ACC, remote_status: 'delivered' }));
        const t = r(el).querySelector('.tick--delivered')!;
        expect(t.getAttribute('title')).toBe('Delivered');
        expect(t.getAttribute('aria-label')).toBe('Delivered');
        expect(t.getAttribute('role')).toBe('img');
    });

    it("the tick's aria-label is localised in all five catalogues", async () => {
        expect([...SUPPORTED].sort()).toEqual(['en', 'es', 'et', 'ru', 'uk']);
        for (const loc of SUPPORTED) {
            const cat = JSON.parse(readFileSync(join(SRC, 'i18n', `${loc}.json`), 'utf8')) as Record<string, string>;
            await setLanguage(loc);
            const el = await row(msg({ is_outgoing: true, from_jid: ACC, server_status: 'pending' }));
            const label = () => r(el).querySelector('.meta [role=img]')!.getAttribute('aria-label');
            for (const [over, key] of [
                [{ server_status: 'pending' }, 'Sending'],
                [{ server_status: '' }, 'Sent'],
                [{ server_status: '', remote_status: 'delivered' }, 'Delivered'],
                [{ server_status: '', remote_status: 'read' }, 'Read'],
                [{ server_status: 'failed', remote_status: undefined }, 'Not sent'],
            ] as Array<[Partial<Message>, string]>) {
                el.message = { ...el.message!, ...over };
                await el.updateComplete;
                const want = loc === 'en' ? key : cat[key];
                expect(want, `${loc}: ${key}`).toBeTypeOf('string');
                expect(label(), `${loc}: ${key}`).toBe(want);
            }
            el.remove();
        }
    });

    it('a pending upload is a message row too: out, sending', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.upload = { id: 'u1', url: '', chat: 'reed@another.im', name: 'a.txt', size: 3, mime: 'text/plain', preview: '', loaded: 1, total: 3, error: '' } satisfies PendingUpload;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(r(el).dataset.direction).toBe('out');
        expect(r(el).dataset.status).toBe('sending');
        expect(r(el).querySelector('[data-testid=message-bubble]')).not.toBeNull();
    });
});

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

describe('a chat-list row', () => {
    it('carries data-pinned, data-muted (with nothing unread too) and data-unread, and follows a change', async () => {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.acc = ACC;
        el.chats = [
            chat({ jid: 'plain@x' }),
            chat({ jid: 'pinned@x', pinned: 1, unread: 3 }),
            chat({ jid: 'quiet@x', muted: 1, unread: 0 }),
        ];
        document.body.append(el);
        await el.updateComplete;
        const li = (jid: string) => el.shadowRoot!.querySelector<HTMLElement>(`li[data-jid="${jid}"]`)!;
        expect(li('plain@x').hasAttribute('data-pinned')).toBe(false);
        expect(li('plain@x').hasAttribute('data-muted')).toBe(false);
        expect(li('plain@x').dataset.unread).toBe('0');
        expect(li('pinned@x').getAttribute('data-pinned')).toBe('');
        expect(li('pinned@x').dataset.unread).toBe('3');
        // Muted with nothing unread: no badge to read it from, the attribute still there.
        expect(li('quiet@x').hasAttribute('data-muted')).toBe(true);
        expect(li('quiet@x').querySelector('.badge')).toBeNull();
        expect(li('quiet@x').dataset.unread).toBe('0');

        el.chats = [chat({ jid: 'plain@x', pinned: 1, muted: 1, unread: 120 }), chat({ jid: 'pinned@x', unread: 0 }), chat({ jid: 'quiet@x' })];
        await el.updateComplete;
        expect(li('plain@x').hasAttribute('data-pinned')).toBe(true);
        expect(li('plain@x').hasAttribute('data-muted')).toBe(true);
        expect(li('plain@x').dataset.unread).toBe('120');
        expect(li('pinned@x').hasAttribute('data-pinned')).toBe(false);
        expect(li('pinned@x').dataset.unread).toBe('0');
        expect(li('quiet@x').hasAttribute('data-muted')).toBe(false);
    });
});

describe('the room pages and the call screen', () => {
    const NONE = { kick: false, ban: false, make_moderator: false, grant_voice: false, revoke_voice: false, grant_membership: false, revoke_membership: false };
    const occ = (nick: string): Occupant => ({ nick, role: 'participant', affiliation: 'none', show: '', status: '', caps: { ...NONE } });

    async function room(people: boolean) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const el = document.createElement('aim-muc-details') as AimMucDetails;
        el.people = people;
        el.store = store;
        el.acc = ACC;
        el.jid = ROOM;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('muc', 'occupants', [occ('ann'), occ('reed')] as unknown as JsonValue);
        transport.answer('muc', 'get_subject', '');
        transport.answer('muc', 'my_nick', 'ann');
        transport.answer('muc', 'is_joined', true);
        await flush();
        await el.updateComplete;
        return el;
    }

    it('room details: data-sheet=room-details; the members pane: data-testid and data-sheet room-members', async () => {
        const details = await room(false);
        expect(details.shadowRoot!.querySelector('aim-sheet')!.getAttribute('data-sheet')).toBe('room-details');
        expect(details.shadowRoot!.querySelector('[data-testid=room-members]')).toBeNull();
        details.remove();
        const members = await room(true);
        const pane = members.shadowRoot!.querySelector('[data-testid=room-members]')!;
        expect(pane.tagName).toBe('AIM-SHEET');
        expect(pane.getAttribute('data-sheet')).toBe('room-members');
        // Flipping the page re-renders the hooks with it.
        members.people = false;
        await members.updateComplete;
        expect(members.shadowRoot!.querySelector('aim-sheet')!.getAttribute('data-sheet')).toBe('room-details');
    });

    it('the call: its sheet data-sheet=call, its screen data-testid=call', async () => {
        const w = await callWindow('remote');
        await w.connected();
        expect(w.overlays.shadowRoot!.querySelector('[data-kind=call] aim-sheet')!.getAttribute('data-sheet')).toBe('call');
        expect(w.root().querySelector('[data-testid=call]')!.classList.contains('stage')).toBe(true);
    });

    it("the chat picker's sheet names its mode, and follows a change of mode", async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const el = document.createElement('aim-chat-picker') as AimChatPicker;
        el.mode = 'new-chat';
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const kind = () => el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('data-sheet');
        expect(kind()).toBe('new-chat');
        for (const [mode, want] of [['forward', 'forward'], ['share', 'share-to'], ['invite', 'muc-invite']] as const) {
            el.mode = mode;
            await el.updateComplete;
            expect(kind()).toBe(want);
        }
    });
});

describe('every <aim-sheet> in the sources', () => {
    const files = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : []));

    it('carries data-sheet with a kebab-case kind', () => {
        const found: string[] = [];
        const bare: string[] = [];
        for (const f of files(SRC)) {
            const s = readFileSync(f, 'utf8');
            for (const m of s.matchAll(/html`<aim-sheet\b([^>]*)>/g)) {
                const kind = /data-sheet=(?:"([a-z0-9-]+)"|(\$\{[^}]+\}))/.exec(m[1]!);
                if (!kind) bare.push(`${f.slice(SRC.length + 1)}: ${m[0].slice(0, 60)}`);
                else found.push(kind[1] ?? kind[2]!);
            }
        }
        expect(bare).toEqual([]);
        expect(found.length).toBeGreaterThanOrEqual(55);
        for (const k of ['contact-info', 'encryption-info', 'room-details', 'room-members', 'preferences', 'call']) expect(found).toContain(k);
    });
});
