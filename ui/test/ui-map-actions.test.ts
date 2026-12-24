// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SECRET_CHAT } from '../src/protocol/mock/mtproto.js';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';
import { blocking } from '../src/state/blocking.js';
import { chatActions } from '../src/state/chat-actions.js';
import { subscriptionRequests, withRequestRows } from '../src/state/requests.js';
import { readerItems, readersOfRow } from '../src/views/room-views.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/chat-view.js';
import '../src/views/contact-info.js';
import '../src/views/quiet-actions.js';
import { calls, rig, tick, until, type Rig } from './views2-cov-helpers.js';

/*
 * Actions that did the wrong thing, found by ui-map's screenshot review
 * (issues #253 and #261): the composer of a contact just blocked, Close chat
 * on a contact request, a call to someone blocked, and who a Telegram
 * secret chat's reader is.
 */

const PAVEL = 'pavel@another.im';

let r: Rig;
beforeEach(async () => {
    r = await rig();
});
afterEach(async () => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    await r.stop();
});

const row = (jid: string) => r.store.state.chats.find((c) => c.jid === jid)!;

async function viewOf(jid: string): Promise<AimChatView> {
    await r.store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    view.store = r.store;
    view.acc = r.acc;
    view.chat = row(jid);
    view.messages = r.store.state.messages;
    document.body.appendChild(view);
    await view.updateComplete;
    return view;
}

describe('a contact blocked while the chat is open', () => {
    it('loses the composer to the Unblock bar at once, and has it back unblocked (issue #253)', async () => {
        const view = await viewOf(PAVEL);
        const gate = () => view.shadowRoot!.querySelector('aim-blocked-gate');
        expect(gate()).toBeNull();
        // Its late reads answered: nothing but the block draws it again.
        await tick(300);
        blocking(r.store).block(r.acc, PAVEL);
        await until(() => !!gate(), 500);
        expect(gate()).not.toBeNull();
        blocking(r.store).unblock(r.acc, PAVEL);
        await until(() => !gate());
        expect(gate()).toBeNull();
    });

    it('has the words typed before in the composer that comes back (issue #253)', async () => {
        const view = await viewOf(PAVEL);
        const area = () => view.shadowRoot!.querySelector('aim-composer')?.shadowRoot?.querySelector('textarea') ?? null;
        await until(() => !!area());
        area()!.value = 'half a line';
        area()!.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        blocking(r.store).block(r.acc, PAVEL);
        await until(() => !area());
        blocking(r.store).unblock(r.acc, PAVEL);
        await until(() => !!area()?.value);
        expect(area()!.value).toBe('half a line');
    });

    it('is offered no call, and is not rung (issue #261)', async () => {
        const callable = { ...row(PAVEL), callable: true };
        expect(r.store.reachOf(callable, r.acc)).toBe('yes');
        blocking(r.store).block(r.acc, PAVEL);
        await until(() => blocking(r.store).isBlocked(r.acc, PAVEL));
        expect(r.store.reachOf(callable, r.acc)).toBe('no');
        r.store.startCall(PAVEL);
        expect(calls(r, 'calls', 'start')).toEqual([]);
    });
});

describe('Close chat on a row that is only a contact request (issue #261)', () => {
    const LENA = 'lena@example.org';

    it('is not offered; a chat of the list still has it', async () => {
        const requests = subscriptionRequests(r.store);
        r.backend.notify('mock', 'emit', { module: 'roster', name: 'Subscribe', args: { acc: r.acc, jid: LENA, type: 'subscribe' } });
        await until(() => requests.pending(r.acc, LENA));
        const asker = withRequestRows(r.store.state.chats, r.acc, requests.rows(r.acc)).find((c) => c.jid === LENA)!;
        expect(chatActions(r.store).closeEntry(r.acc, asker)).toBeNull();
        expect(chatActions(r.store).closeEntry(r.acc, row(PAVEL))!.label).toBe('Close chat');
    });

    it('a chat the list has no row for closes its pane and opens no other', async () => {
        await r.store.openChat(LENA);
        const open = vi.spyOn(r.store, 'openChat');
        chatActions(r.store).close(r.acc, LENA);
        expect(open).not.toHaveBeenCalled();
        expect(r.store.state.openChat).toBe('');
    });
});

describe("a Telegram secret chat's reader (issue #261)", () => {
    it("is the contact, whose page opened over the chat shows the secret chat's lock and key", async () => {
        await r.store.openChat(SECRET_CHAT);
        const m = { id: 'm1', timestamp: 1, is_outgoing: true, remote_status: 'read', server_status: '', content: { type: 'text', body: 'hi' } } as unknown as Message;
        const list = readersOfRow(r.store, r.acc, row(SECRET_CHAT), m);
        expect(list.map((x) => x.real_jid)).toEqual([TELEGRAM_PEER]);
        readerItems(r.store, r.acc, SECRET_CHAT, list)[0]!.run();
        const sheet = [...r.store.ui.state.sheets, ...r.store.ui.state.attached].find((s) => s.kind === 'contact-info')!;
        expect(sheet.props).toMatchObject({ acc: r.acc, jid: TELEGRAM_PEER });

        const page = document.createElement('aim-contact-info') as AimContactInfo;
        page.store = r.store;
        page.acc = r.acc;
        page.jid = TELEGRAM_PEER;
        document.body.appendChild(page);
        await page.updateComplete;
        const tile = () => page.shadowRoot!.querySelector<HTMLButtonElement>('.tile.encryption')!;
        expect(tile().textContent!.trim()).toBe('Telegram secret chat');
        tile().click();
        expect(r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mtproto-key', props: { chat: SECRET_CHAT } });
        // From the ordinary chat the page is about that one.
        await r.store.openChat(TELEGRAM_PEER);
        await page.updateComplete;
        expect(tile().textContent!.trim()).toBe('Not encrypted');
    });
});
