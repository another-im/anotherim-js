// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIL_BOB, MAIL_DORA, MAIL_ERIN, MAIL_ERIN_CODE, MAIL_ERIN_FPR, MAIL_GATEWAY, MAIL_GATEWAY_2, MAIL_GROUP, MAIL_INVITE } from '../src/protocol/mock/openpgp.js';
import { BackendError } from '../src/protocol/backend.js';
import { noticeWords, type ChatEntry } from '../src/protocol/model.js';
import { previewParts } from '../src/views/chat-list.js';
import { isGatewayUnknown, isNoContactKey, joinWords, mailChats, mailRefusal, parseMailInvite, settleForTest } from '../src/state/chatmail.js';
import { classify } from '../src/state/deep-link.js';
import { authorOf } from '../src/state/authors.js';
import { escapeNode, unescapeNode } from '../src/protocol/jid.js';
import { keyOf } from '../src/protocol/message-key.js';
import { drafts } from '../src/state/drafts.js';
import { decide } from '../src/state/links.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { omemoRooms } from '../src/state/omemo-room.js';
import { encryptionGateway } from '../src/state/gateway-chat.js';
import { sharedPins } from '../src/state/shared-pins.js';
import type { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/encryption-info.js';
import '../src/views/muc-details.js';
import type { AimAppShell } from '../src/views/app-shell.js';
import '../src/views/app-shell.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { menuItems } from '../src/views/menus.js';
import { isMailNotice, messageBody } from '../src/protocol/model.js';
import { selectable } from '../src/state/selection.js';
import { pollsAllowed } from '../src/views/sheets/poll-sheet.js';
import { padlockStarters } from '../src/views/secret-chats.js';
import { ANN, mount, page, settle, until, world } from './sealed-rig.js';

/*
 * Delta Chat in the app (libtacky 1.5's module `chatmail`), over the mock's
 * own (mock/openpgp.ts): whose a chat is, the padlock's words, what is not
 * offered there, the invite both ways, a changed key, a chat that cannot be
 * written to, and groups.
 */

beforeEach(() => localStorage.clear());
afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
});

const ROOM = `${MAIL_GROUP}?join`;

async function mail(on = true) {
    const w = await world({ chatmail: on });
    w.backend.notify('mock', 'mail', {});
    await until(() => w.store.state.chats.some((c) => c.jid === ROOM));
    const m = mailChats(w.store);
    if (on) await until(() => m.gateway(ANN) === MAIL_GATEWAY);
    return { ...w, m };
}

const rowOf = (store: Store, jid: string) => store.state.chats.find((c) => c.jid === jid)!;
/** The list before any encrypted mail came or went: libtacky names no `carrier` yet. */
const withoutCarrier = (store: Store) => {
    for (const c of store.state.chats as Array<ChatEntry & { carrier?: string }>) delete c.carrier;
};

describe('whose a chat is', () => {
    it('is the row’s `carrier`, else the gateway’s domain, on or off', async () => {
        const { store, m, turn } = await mail();
        expect(m.carries(ANN, MAIL_BOB)).toBe(true);
        expect(m.carries(ANN, ROOM)).toBe(true);
        expect(m.carries(ANN, 'pavel@another.im')).toBe(false);
        // The gateway itself is no contact there.
        expect(m.carries(ANN, MAIL_GATEWAY)).toBe(false);
        withoutCarrier(store);
        expect(m.carries(ANN, MAIL_BOB)).toBe(true);
        // A contact of the server's second gateway, with no row yet.
        await until(() => m.carries(ANN, `kim\\40example.org@${MAIL_GATEWAY_2}`));
        turn('chatmail_enabled', false);
        await until(() => !m.on(ANN));
        expect(m.carries(ANN, MAIL_BOB)).toBe(true);
        expect(m.ready(ANN, MAIL_BOB)).toBe(false);
    });

    it('is encrypted by this device: no gateway’s words, no OMEMO of its own to switch', async () => {
        const { store } = await mail();
        expect(encryptionGateway(store, ANN, MAIL_BOB)).toBeNull();
        expect(omemoChats(store).get(ANN, MAIL_BOB)).toMatchObject({ known: true, enabled: true, reason: 'chatmail' });
        expect(omemoRooms(store).get(ANN, ROOM)).toMatchObject({ known: true, enabled: true, reasons: ['chatmail'] });
        expect(omemoRooms(store).gatewayOf(ANN, ROOM)).toBeNull();
    });
});

describe('a contact nothing has said to be Delta Chat’s yet', () => {
    const KIM = `kim\\40example.org@${MAIL_GATEWAY_2}`;
    beforeEach(() => settleForTest(60));
    afterEach(() => settleForTest());
    const note = () => new File(['for Kim alone'], 'kim.txt', { type: 'text/plain' });

    async function early() {
        const w = await world();
        // The gateway is not found yet, as in a new browser profile's first seconds.
        w.backend.notify('mock', 'mailSettling', { on: true });
        w.turn('chatmail_enabled', true);
        await w.store.api.wire.ox.ensure({ acc: ANN });
        await until(() => mailChats(w.store).on(ANN));
        await w.store.openChat(KIM);
        w.transport.sent = [];
        return { ...w, m: mailChats(w.store) };
    }

    /** What a domain answers to disco#info; nothing at all with `features` null. */
    const says = (store: Store, domain: string, features: string[] | null) => {
        const real = store.api.wire.disco.info.bind(store.api.wire.disco);
        vi.spyOn(store.api.wire.disco, 'info').mockImplementation((async (a: { jid: string }) => {
            if (a.jid !== domain) return real(a as never);
            if (!features) throw new Error('disco info: timeout');
            return { features, identities: [], forms: [] };
        }) as never);
    };
    const clearSends = (t: { calls(m: string, n: string): Record<string, unknown>[] }) => t.calls('message', 'send_file').filter((a) => !a.path);

    it('put in off the network, its file waits for the connection however long, then for the domain’s word', async () => {
        const { store, transport, backend } = await early();
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        store.sendFile([note()]);
        // Longer than every try there is.
        await settle(1500);
        expect(store.state.uploads.at(-1)).toMatchObject({ name: 'kim.txt', error: '', waiting: true });
        expect([transport.calls('message', 'upload_slot'), clearSends(transport)]).toEqual([[], []]);
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await settle(150);
        expect([transport.calls('message', 'upload_slot'), clearSends(transport)]).toEqual([[], []]);
        backend.notify('mock', 'mailSettling', { on: false });
        await until(() => transport.calls('message', 'send_file').length);
        expect(transport.calls('message', 'send_file')[0]!.path).toBeTruthy();
        expect(transport.calls('message', 'upload_slot')).toEqual([]);
    });

    it('asked while the account is still connecting: tries made offline are no answer, nor is the first one online', async () => {
        const { transport, backend, m } = await early();
        transport.event('conn', 'State', { acc: ANN, state: 'connecting' });
        const what = m.decided(ANN, KIM);
        await until(() => transport.calls('chatmail', 'contact').length >= 5);
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        // libtacky knows no gateway yet, though it is connected.
        await settle(150);
        expect(m.undecided(ANN, KIM)).toBe(true);
        backend.notify('mock', 'mailSettling', { on: false });
        expect(await what).toBe('mail');
    });

    it('at a domain that never answers the file fails in words, however long it was asked; nothing was put up, and it can go again', async () => {
        const { store, transport, backend, m } = await early();
        store.sendFile([note()]);
        await until(() => store.state.uploads.some((u) => u.error));
        expect(store.state.uploads.at(-1)).toMatchObject({ name: 'kim.txt', error: 'Could not encrypt', waiting: false });
        expect(await m.decided(ANN, KIM)).toBe('unknown');
        expect(m.undecided(ANN, KIM)).toBe(true);
        expect([transport.calls('message', 'upload_slot'), transport.calls('message', 'send_file')]).toEqual([[], []]);
        backend.notify('mock', 'mailSettling', { on: false });
        await settle(80);
        store.retryUpload(store.state.uploads.at(-1)!.id);
        await until(() => transport.calls('message', 'send_file').length);
        expect(transport.calls('message', 'send_file')[0]!.path).toBeTruthy();
    });

    it('a gateway slower than every try is still a gateway: its domain said so', async () => {
        const { store, transport, m } = await early();
        says(store, MAIL_GATEWAY_2, ['https://ns.another.im/mail/0']);
        store.sendFile([note()]);
        await until(() => store.state.uploads.some((u) => u.error));
        expect(m.undecided(ANN, KIM)).toBe(true);
        expect(transport.calls('message', 'upload_slot')).toEqual([]);
    });

    it('its file waits, nothing goes up in the clear, and it leaves by libtacky once the gateway is known', async () => {
        const { store, transport, backend, m } = await early();
        expect(m.undecided(ANN, KIM)).toBe(true);
        store.sendFile([note()]);
        await settle(90);
        expect([transport.calls('message', 'upload_slot'), transport.calls('message', 'send_file')]).toEqual([[], []]);
        backend.notify('mock', 'mailSettling', { on: false });
        await until(() => transport.calls('message', 'send_file').length);
        expect(transport.calls('message', 'send_file')[0]).toMatchObject({ chat: KIM, name: 'kim.txt' });
        expect(transport.calls('message', 'send_file')[0]!.path).toBeTruthy();
        expect(transport.calls('message', 'upload_slot')).toEqual([]);
    });

    it('a contact that is no gateway’s after all gets the file as anybody does; an ordinary address waits for nothing', async () => {
        const { store, transport, backend, m } = await early();
        backend.notify('mock', 'mailSettling', { on: false });
        const other = 'lee\\40example.org@sms.another.im';
        says(store, 'sms.another.im', ['jabber:iq:gateway']);
        expect(m.undecided(ANN, 'pavel@another.im')).toBe(false);
        expect(await m.decided(ANN, other)).toBe('none');
        expect(m.undecided(ANN, other)).toBe(false);
        await store.openChat(other);
        store.sendFile([note()]);
        await until(() => transport.calls('message', 'upload_slot').length);
    });

    it('"Your server can\'t reach Delta Chat" is said once it was asked long enough, never while it is only not found yet', async () => {
        const { store, backend, m, transport } = await early();
        const el = await mount('aim-openpgp-own', { store, acc: ANN });
        const said = () => !!el.shadowRoot!.querySelector('.no-gateway');
        await until(() => transport.calls('chatmail', 'status').length >= 2);
        expect(said()).toBe(false);
        await until(() => said());
        expect(transport.calls('chatmail', 'status').length).toBeGreaterThanOrEqual(6);
        // Opened again, it is asked again: the server may have one by now.
        backend.notify('mock', 'mailSettling', { on: false });
        el.remove();
        const again = await mount('aim-openpgp-own', { store, acc: ANN });
        await until(() => m.gateway(ANN));
        await settle();
        expect(again.shadowRoot!.querySelector('.no-gateway')).toBeNull();
    });

    it('every gateway is kept on this device: the next start knows a contact of the second one at once, off or on', async () => {
        const first = await mail();
        await until(() => first.m.carries(ANN, KIM));
        await first.backend.stop();
        const next = await world();
        expect(mailChats(next.store).carries(ANN, KIM)).toBe(true);
        expect(mailChats(next.store).carries(ANN, MAIL_DORA)).toBe(true);
    });
});

describe('what a person reads of it', () => {
    it('is their mail address, not the gateway’s spelling of it: in the keys window and in a picture’s initials', async () => {
        const { store } = await mail();
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: MAIL_BOB });
        await until(() => el.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading') === 'OpenPGP keys');
        expect((el.shadowRoot!.querySelector('aim-sheet') as unknown as { subheading: string }).subheading).toBe('Bob · bob@example.org');
        const p = await page(store, MAIL_BOB);
        await until(() => p.root.querySelector('aim-message-row'));
        const rows = [...p.root.querySelectorAll<AimMessageRow>('aim-message-row')].filter((r) => !r.message?.is_outgoing);
        expect([...new Set(rows.map((r) => r.author))]).toEqual(['Bob']);
        // With no name at all, the address.
        expect(authorOf({}, MAIL_BOB)).toBe('bob@example.org');
    });

    it('a group’s window says OpenPGP over its state', async () => {
        const { store } = await mail();
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: MAIL_GROUP, room: true });
        await until(() => el.shadowRoot!.querySelector('aim-sheet')?.getAttribute('heading') === 'OpenPGP keys');
        // Its members' OMEMO keys are nothing to review there.
        const bar = await mount('aim-key-review-bar', { store, acc: ANN, jid: ROOM, room: true, name: 'Weekend' });
        await settle(100);
        expect((bar as unknown as { due: boolean }).due).toBe(false);
    });

    it('a sheet opened on somebody’s invite has no empty place for a code of ours', async () => {
        const { store, transport } = await mail();
        const el = await mount('aim-invite-sheet', { store, acc: ANN, uri: MAIL_ERIN_CODE, network: 'chatmail' });
        await until(() => el.shadowRoot!.querySelector('.from'));
        expect(el.shadowRoot!.querySelector('.qr, #invite-link')).toBeNull();
        expect(transport.calls('chatmail', 'invite')).toEqual([]);
        // Asked for with the choice, it is made.
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-network=xmpp]')!.click();
        await settle();
        el.shadowRoot!.querySelector<HTMLButtonElement>('[data-network=chatmail]')!.click();
        await until(() => el.shadowRoot!.querySelector<HTMLInputElement>('#invite-link')?.value.startsWith('https://i.delta.chat/'));
    });
});

describe('the chat', () => {
    it('has the ordinary padlock, closed, and no way to send unencrypted', async () => {
        const { store } = await mail();
        const p = await page(store, MAIL_BOB);
        await until(() => p.lock()?.title === 'OpenPGP · keys verified');
        expect(p.root.querySelector('.plain-card')).toBeNull();
        p.hold();
        // The hold opens the keys, as the tap does: there is nothing to choose.
        expect(store.ui.state.menu).toBeNull();
        expect(store.ui.state.sheets.map((s) => s.kind)).toContain('encryption-info');
        const failed = { timestamp: 5, is_outgoing: true, server_status: 'failed', fail_reason: 'openpgp', encryption: 'openpgp', error: 'no key for bob@example.org', content: { type: 'text', body: 'x' } };
        const labels = menuItems('failed-message', { acc: ANN, chat: rowOf(store, MAIL_BOB), message: failed } as never, store).map((i) => i.label);
        expect(labels.filter((l) => /without encryption/i.test(l))).toEqual([]);
        expect(labels).toContain('Retry');
    });

    it('offers nothing libtacky refuses there: polls, contact cards, apps, quick replies, timers, pins, calls, secret chats', async () => {
        const { store } = await mail();
        for (const jid of [MAIL_BOB, ROOM]) {
            const chat = rowOf(store, jid);
            expect(pollsAllowed(store, ANN, chat)).toBe(false);
            const attach = menuItems('attach', { acc: ANN, chat, pickFiles: () => undefined } as never, store).map((i) => i.label);
            expect(attach.filter((l) => !['File', 'Location'].includes(l))).toEqual([]);
            expect(menuItems('chat-header', { acc: ANN, chat } as never, store).map((i) => i.label).filter((l) => /Disappearing|secret/.test(l))).toEqual([]);
            expect(sharedPins(store).canPin(ANN, chat)).toBe(false);
        }
        expect(padlockStarters(store, ANN, rowOf(store, MAIL_BOB))).toEqual([]);
        expect(store.reachOf(rowOf(store, MAIL_BOB), ANN)).toBe('no');
        // Where libtacky says a call goes there, it is offered.
        expect(store.reachOf({ ...rowOf(store, MAIL_BOB), callable: true }, ANN)).toBe('yes');
    });

    it('its rows wear the shield: verified, or a sender nobody confirmed; one still waiting, for its key or its content, says that it does', async () => {
        const { store } = await mail();
        const p = await page(store, MAIL_BOB);
        await until(() => mailChats(store).contact(ANN, MAIL_BOB)?.verified);
        await settle();
        const rows = [...p.root.querySelectorAll<AimMessageRow>('aim-message-row')];
        const label = (body: string) => rows.find((r) => (r.message?.content?.body ?? r.message?.content?.caption) === body)!.shadowRoot!.querySelector('.meta .omemo')?.getAttribute('aria-label');
        expect(label('Scanned your code, all fine here.')).toBe('Verified (OpenPGP)');
        expect(label('Writing from another computer.')).toBe('Undecided (OpenPGP)');
        const waits = rows.find((r) => r.message?.unreadable === 'waiting')!;
        expect(waits.shadowRoot!.textContent).toContain("This message can't be read yet.");
        expect(rows.some((r) => r.exposed)).toBe(false);
    });

    it('with no key of theirs an invite stands in the composer’s place; while one is exchanged the message waits', async () => {
        const { store, backend, transport } = await mail();
        const p = await page(store, MAIL_ERIN);
        await until(() => p.root.querySelector('aim-sealed-gate'));
        const gate = p.root.querySelector<HTMLElement>('aim-sealed-gate')!;
        expect(gate.getAttribute('why')).toBe('no-key');
        gate.shadowRoot!.querySelector<HTMLButtonElement>('.invite')!.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props.network])).toEqual([['invite', 'chatmail']]);
        backend.notify('mock', 'mailWait', {});
        await until(() => p.root.querySelector('aim-composer'));
        store.send('Hello Erin');
        await until(() => p.root.querySelector<AimMessageRow>('aim-message-row')?.shadowRoot!.querySelector('.failed-line.waits'));
        expect(transport.calls('message', 'send')).toHaveLength(1);
        expect(p.root.querySelector<AimMessageRow>('aim-message-row')!.shadowRoot!.querySelector('.waits')!.textContent).toBe('Waiting for their key');
        expect(p.root.querySelector<AimMessageRow>('aim-message-row')!.shadowRoot!.querySelector('.retry-send')).toBeNull();
    });

    it('a refused text is told and its words put back; while the gateway settles it is only tried again', async () => {
        const { store, backend, transport, m } = await mail();
        const toast = vi.spyOn(store.ui, 'toast');
        await store.openChat(MAIL_ERIN);
        store.send('Are you there?');
        await until(() => toast.mock.calls.length);
        expect(toast.mock.calls[0]![0]).toBe('Not sent: Exchange invites with them first.');
        expect(drafts(store).get(ANN, MAIL_ERIN).text).toBe('Are you there?');
        toast.mockClear();
        backend.notify('mock', 'mailSettling', {});
        let tries = 0;
        vi.useFakeTimers();
        const sent = m.send(ANN, MAIL_BOB, 'Soon', () => {
            tries++;
            return tries < 3 ? Promise.reject(new BackendError('message', 'send', 'x', 'CHATMAIL GATEWAY_UNKNOWN')) : Promise.resolve();
        });
        await vi.advanceTimersByTimeAsync(5000);
        await sent;
        expect(tries).toBe(3);
        expect(toast).not.toHaveBeenCalled();
        expect(transport.calls('message', 'send')).toHaveLength(1);
    });

    it('a refused text comes back before what was typed meanwhile, with the message it answered; two lines keep their order', async () => {
        const { store, transport } = await mail();
        await store.openChat(MAIL_BOB);
        await until(() => store.state.messages.length);
        const d = drafts(store);
        const m = store.state.messages.find((x) => !x.is_outgoing)!;
        let refuse!: (e: unknown) => void;
        vi.spyOn(store.api, 'messageSend').mockImplementationOnce(() => new Promise((_, no) => (refuse = no)) as never);
        store.send('The first words', keyOf(m));
        store.send('The second line');
        await settle();
        expect(transport.calls('message', 'send')).toEqual([]);
        d.setText(ANN, MAIL_BOB, 'typed meanwhile');
        refuse(new BackendError('message', 'send', 'x', 'CHATMAIL NO_KEY bob@example.org'));
        await until(() => d.get(ANN, MAIL_BOB).text.startsWith('The first words'));
        expect(d.get(ANN, MAIL_BOB).text).toBe('The first words\ntyped meanwhile');
        expect(d.get(ANN, MAIL_BOB).reply?.key).toBe(keyOf(m));
        await until(() => transport.calls('message', 'send').length);
        expect(transport.calls('message', 'send')[0]).toMatchObject({ body: 'The second line' });
    });

    it('turned off, the chat stays, readable, and says in one line why nothing can be sent', async () => {
        const { store, turn, transport } = await mail();
        withoutCarrier(store);
        const p = await page(store, MAIL_BOB);
        turn('chatmail_enabled', false);
        await until(() => p.root.querySelector('aim-sealed-gate[why=chatmail-off]'));
        expect(p.root.querySelector('aim-sealed-gate')!.shadowRoot!.querySelector('.why')!.textContent).toBe('You can read this chat. To write, turn Delta Chat on.');
        expect(p.root.querySelectorAll('aim-message-row').length).toBeGreaterThan(3);
        expect(p.root.querySelector('aim-composer')).toBeNull();
        expect(p.lock()!.getAttribute('aria-pressed')).toBe('true');
        transport.sent = [];
        await settle(60);
        expect(transport.sent.filter((f) => f[0] === 'chatmail' || f[0] === 'ox')).toEqual([]);
    });

    it('a browser’s file goes by libtacky, which encrypts its mail, never up from the page', async () => {
        const { store, transport } = await mail();
        await store.openChat(MAIL_BOB);
        store.sendFile([new File(['words'], 'note.txt', { type: 'text/plain' })]);
        await until(() => transport.calls('message', 'send_file').length + transport.calls('message', 'upload_slot').length);
        expect(transport.calls('message', 'upload_slot')).toEqual([]);
        expect(transport.calls('message', 'send_file')[0]).toMatchObject({ chat: MAIL_BOB, name: 'note.txt' });
        expect(transport.calls('message', 'send_file')[0]!.path).toBeTruthy();
    });
});

describe('a big file, announced before it is here', () => {
    const DAY = 24 * 60 * 60_000;
    async function chat() {
        const w = await mail();
        const p = await page(w.store, MAIL_BOB);
        await settle();
        const row = (name: string) => [...p.root.querySelectorAll<AimMessageRow>('aim-message-row')].find((r) => r.message?.content?.attachments?.some((a) => a.name === name))!;
        return { ...w, ...p, row };
    }

    it('is one row that says what is to come; past two days, that it did not', async () => {
        const { row } = await chat();
        const tile = (name: string) => row(name).shadowRoot!.querySelector<HTMLElement>('.attachment--pending')!;
        expect(tile('route.gpx').textContent!.replace(/\s+/g, ' ')).toContain('route.gpx 300 KB Waiting for the file…');
        expect(tile('old-map.pdf').textContent).toContain('The file did not come');
        for (const n of ['route.gpx', 'old-map.pdf']) expect(tile(n).querySelector('button, a, progress, aim-transfer-ring')).toBeNull();
        // The words follow the clock at the next draw.
        vi.useFakeTimers({ now: Date.now() + 2 * DAY, toFake: ['Date'] });
        row('route.gpx').requestUpdate();
        await row('route.gpx').updateComplete;
        expect(tile('route.gpx').textContent).toContain('The file did not come');
    });

    it('is filled in place when it comes: no "edited", nothing new, nothing told, whatever its age', async () => {
        const { row, backend, store } = await chat();
        const toast = vi.spyOn(store.ui, 'toast');
        const n = store.state.messages.length;
        const el = row('route.gpx');
        backend.notify('mock', 'mailFile', {});
        await until(() => el.message?.content?.attachments?.[0]?.url);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[data-pending]')).toBeNull();
        expect(el.shadowRoot!.querySelector('.attachment')!.textContent).toContain('route.gpx');
        expect(el.message!.edited).toBe(false);
        expect(el.shadowRoot!.querySelector('.edited')).toBeNull();
        expect(store.state.messages).toHaveLength(n);
        expect(toast).not.toHaveBeenCalled();
        backend.notify('mock', 'mailFile', {});
        await until(() => row('old-map.pdf').message?.content?.attachments?.[0]?.url);
        await row('old-map.pdf').updateComplete;
        expect(row('old-map.pdf').shadowRoot!.textContent).not.toContain('did not come');
    });

    it('cannot be forwarded while it is not here, and says so; in the list, a reply and a notice it is its words, else its name', async () => {
        const { row, backend, store } = await chat();
        const forward = (name: string) => menuItems('message', { acc: ANN, chat: rowOf(store, MAIL_BOB), message: row(name).message! } as never, store).find((i) => i.label === 'Forward…')!;
        expect(forward('route.gpx')).toMatchObject({ disabled: true, subtitle: 'The file is not here yet' });
        expect(previewParts(row('route.gpx').message!, false).words).toBe('The whole route, a big one');
        expect(previewParts(row('old-map.pdf').message!, false).words).toBe('old-map.pdf');
        expect(noticeWords('', row('old-map.pdf').message!)).toBe('old-map.pdf');
        backend.notify('mock', 'mailFile', {});
        await until(() => row('route.gpx').message?.content?.attachments?.[0]?.url);
        expect(forward('route.gpx').disabled).toBeFalsy();
    });

    it('a picture of no known size holds one box until it is here', async () => {
        const { row } = await chat();
        const pic = row('image_2026-12-24_12-24-17.png');
        const m = pic.message!;
        const bare = await mount<AimMessageRow>('aim-message-row', { message: m });
        const box = bare.shadowRoot!.querySelector<HTMLElement>('.shot--waiting')!;
        expect(box.getAttribute('style') ?? '').toBe('');
        (bare as unknown as { transfers: object }).transfers = { [m.content!.attachments![0]!.url]: { state: 'active', loaded: 10, total: 100, src: '', error: '' } };
        await bare.updateComplete;
        const moving = bare.shadowRoot!.querySelector<HTMLElement>('.shot--waiting')!;
        expect(moving.getAttribute('style') ?? '').toBe('');
        (bare as unknown as { transfers: object }).transfers = { [m.content!.attachments![0]!.url]: { state: 'done', loaded: 100, total: 100, src: 'data:image/png;base64,AA==', width: 240, height: 180, error: '' } };
        await bare.updateComplete;
        expect(bare.shadowRoot!.querySelector<HTMLElement>('img.shot')!.getAttribute('style')).toContain('aspect-ratio');
    });
});

it('escapes a local part as XEP-0106 does, there and back', () => {
    for (const [plain, node] of [['bob@example.org', 'bob\\40example.org'], ["o'neil@x", 'o\\27neil\\40x'], ['a\\b', 'a\\b'], ['a\\40b', 'a\\5c40b']] as const) {
        expect(escapeNode(plain)).toBe(node);
        expect(unescapeNode(node)).toBe(plain);
    }
});

describe('the invite', () => {
    it('reads a code in either form, and nothing else', () => {
        expect(parseMailInvite(MAIL_ERIN_CODE)).toMatchObject({ fpr: MAIL_ERIN_FPR, addr: 'erin@example.org', name: 'Erin', group: '' });
        expect(parseMailInvite(`  ${MAIL_INVITE.link}&g=Weekend+trip&x=abc `)).toMatchObject({ addr: ANN, name: 'Ann', group: 'Weekend trip' });
        for (const no of ['', 'https://i.delta.chat/', 'https://i.delta.chat.evil.example/#' + MAIL_ERIN_FPR + '&a=a%40b', 'xmpp:a@b', `OPENPGP4FPR:${MAIL_ERIN_FPR}`, `OPENPGP4FPR:${MAIL_ERIN_FPR.slice(1)}#a=a%40b`]) expect(parseMailInvite(no)).toBeNull();
    });

    it('a link to one is the app’s only while an account has Delta Chat on', async () => {
        const a = document.createElement('a');
        a.href = MAIL_INVITE.link;
        a.target = '_blank';
        a.dataset.ask = '';
        expect(decide(a, false).what).toBe('open');
        expect(decide(a, false, (u) => !!parseMailInvite(u)).what).toBe('xmpp');
        expect(classify(MAIL_INVITE.link)).toEqual({ kind: 'mail-invite', uri: MAIL_INVITE.link });
        expect(classify('xmpp:pavel@another.im').kind).toBe('chat');
        const off = await world();
        expect(mailChats(off.store).account(ANN)).toBe('');
    });

    async function sheet(props: Record<string, unknown> = {}) {
        const w = await mail();
        const el = await mount('aim-invite-sheet', { store: w.store, acc: ANN, network: 'chatmail', ...props });
        const q = <E extends HTMLElement = HTMLElement>(s: string) => el.shadowRoot!.querySelector<E>(s);
        const use = async (text: string) => {
            const input = q<HTMLInputElement>('#invite-paste')!;
            input.value = text;
            input.dispatchEvent(new Event('input'));
            await (el as unknown as { updateComplete: Promise<void> }).updateComplete;
            q<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        };
        return { ...w, el, q, use };
    }

    it('is the app’s own sheet, as it was while Delta Chat is off; on, a choice whose code is shown', async () => {
        const off = await world({ openpgp: true });
        const plain = await mount('aim-invite-sheet', { store: off.store, acc: ANN });
        await until(() => plain.shadowRoot!.querySelector('aim-qr-code'));
        expect(plain.shadowRoot!.querySelector('.segmented')).toBeNull();
        const { q, transport } = await sheet({ network: 'xmpp' });
        await until(() => q('aim-qr-code'));
        expect(q<HTMLInputElement>('#invite-link')!.value).toMatch(/^xmpp:/);
        expect(transport.calls('chatmail', 'invite')).toEqual([]);
        q('[data-network=chatmail]')!.click();
        await until(() => q<HTMLInputElement>('#invite-link')!.value === MAIL_INVITE.link);
        q('[data-network=xmpp]')!.click();
        await until(() => /^xmpp:/.test(q<HTMLInputElement>('#invite-link')!.value));
    });

    it('shows the same code again while it holds, and who takes it', async () => {
        const { q, backend, transport, store } = await sheet();
        await until(() => q('aim-qr-code'));
        await mount('aim-invite-sheet', { store, acc: ANN, network: 'chatmail' });
        await settle(40);
        expect(transport.calls('chatmail', 'invite')).toHaveLength(1);
        backend.notify('mock', 'mailScanned', {});
        await until(() => q('.step[data-step=done]'));
        expect(q('.step .words')!.textContent).toBe('You and Dora have verified each other.');
        expect(mailChats(store).carries(ANN, MAIL_DORA)).toBe(true);
    });

    it('says whose a pasted one is, uses it on Accept, and tells the steps', async () => {
        const { q, use, transport } = await sheet({ uri: MAIL_ERIN_CODE });
        await until(() => q('.from'));
        expect(q('.from')!.textContent).toBe('From Erin, erin@example.org');
        // Handed in by a link: nothing is done, nor a code of ours made, before the button.
        await settle(60);
        expect(transport.sent.filter((f) => f[0] === 'chatmail' && (f[1] === 'join' || f[1] === 'invite'))).toEqual([]);
        await use(MAIL_ERIN_CODE);
        await until(() => q('.step[data-step=request]'));
        await until(() => q('.step[data-step=request-with-auth]'));
        await until(() => q('.step[data-step=done]'));
        expect(transport.calls('chatmail', 'join')).toEqual([{ acc: ANN, code: MAIL_ERIN_CODE }]);
    });

    it('one that names another key than the verified one is a warning; only a yes replaces it', async () => {
        const { q, use, store, transport } = await sheet();
        const code = MAIL_ERIN_CODE.replace('erin%40', 'bob%40').replace('Erin', 'Bob');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false);
        await use(code);
        await until(() => ask.mock.calls.length);
        expect(ask.mock.calls[0]![0]).toMatchObject({ danger: true, safeFocus: true });
        await settle(40);
        expect(transport.calls('chatmail', 'join')).toHaveLength(1);
        expect(q('.join-error')).toBeNull();
        ask.mockResolvedValueOnce(true);
        await use(code);
        await until(() => transport.calls('chatmail', 'join').length === 3);
        expect(transport.calls('chatmail', 'join').at(-1)).toEqual({ acc: ANN, code, replace_key: true });
    });

    it('says what is wrong with our own; what is no Delta Chat invite is an XMPP one, as before', async () => {
        const { q, use, transport } = await sheet();
        await use(MAIL_INVITE.code);
        await until(() => q('.join-error'));
        expect(q('.join-error')!.textContent).toBe('This is your own invite.');
        await use('xmpp:carol@example.org?roster;preauth=T1');
        await until(() => transport.calls('roster', 'accept_invite').length);
        expect(transport.calls('chatmail', 'join')).toHaveLength(1);
    });

    it('one scanned says whose it is and waits for Accept, a Delta Chat code and an XMPP one alike', async () => {
        for (const code of [MAIL_ERIN_CODE, 'xmpp:nadia@example.org?roster;preauth=abc']) {
            const { store, transport } = await mail();
            vi.stubGlobal('BarcodeDetector', class { detect = async () => [{ rawValue: code }]; });
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => Object.assign(new MediaStream(), { getTracks: () => [{ stop() {} }] }) } });
            vi.spyOn(HTMLVideoElement.prototype, 'readyState', 'get').mockReturnValue(4);
            const el = await mount('aim-invite-sheet', { store, acc: ANN, network: 'chatmail' });
            await until(() => el.shadowRoot!.querySelector('.scan'));
            transport.sent = [];
            el.shadowRoot!.querySelector<HTMLButtonElement>('.scan')!.click();
            await until(() => el.shadowRoot!.querySelector<HTMLInputElement>('#invite-paste')!.value === code);
            await settle(60);
            expect(transport.sent.filter((f) => f[1] === 'join' || f[0] === 'roster' || f[0] === 'invite')).toEqual([]);
            if (code === MAIL_ERIN_CODE) {
                expect(el.shadowRoot!.querySelector('.from')!.textContent).toContain('erin@example.org');
                el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
                await until(() => transport.calls('chatmail', 'join').length);
            }
            el.remove();
        }
        vi.unstubAllGlobals();
    });

    it('one tapped in a chat is for that chat’s account alone; a build without Delta Chat does not speak of it', async () => {
        const follow = async (w: { store: Store }, on = '') => {
            const toast = vi.spyOn(w.store.ui, 'toast');
            const shell = await mount<AimAppShell>('aim-app-shell', { store: w.store });
            shell.followUri(MAIL_INVITE.link, on);
            await until(() => toast.mock.calls.length || w.store.ui.state.sheets.length);
            const said = [toast.mock.calls.map(([x]) => String(x).slice(0, 40)), w.store.ui.state.sheets.map((x) => [x.kind, x.props.acc])];
            shell.remove();
            toast.mockRestore();
            return said;
        };
        const off = await world();
        const other = 'ann.work@another.im';
        off.store.api.wire.account.add({ acc: other, password: 'x' } as never);
        off.backend.notify('account', 'enable', { acc: other });
        await until(() => off.store.state.accounts.includes(other));
        expect(await follow(off, ANN)).toEqual([['Turn on Delta Chat in My keys first.'], []]);
        off.store.api.wire.setting.set({ acc: other, key: 'chatmail_enabled', value: '1' });
        await until(() => mailChats(off.store).on(other));
        expect(await follow(off, ANN)).toEqual([['Turn on Delta Chat in My keys first.'], []]);
        expect(await follow(off)).toEqual([[], [['invite', other]]]);
        const bare = await world({ without: ['openpgp', 'chatmail'] });
        expect(await follow(bare, ANN)).toEqual([['The link is not one this app can open: h'], []]);
    });

    it('one pasted into Add contact leads there', async () => {
        const { store } = await mail();
        const el = await mount('aim-add-contact-sheet', { store, acc: ANN });
        const input = el.shadowRoot!.querySelector<HTMLInputElement>('#add-text')!;
        input.value = MAIL_ERIN_CODE;
        input.dispatchEvent(new Event('input'));
        await until(() => el.shadowRoot!.querySelector('.mail-invite .add'));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mail-invite .add')!.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props.uri])).toEqual([['invite', MAIL_ERIN_CODE]]);
    });

    it('one with another key asks with both keys to compare, the safe answer in front', async () => {
        const { store, transport } = await mail();
        const real = store.api.wire.chatmail.contact.bind(store.api.wire.chatmail);
        vi.spyOn(store.api.wire.chatmail, 'contact').mockImplementation(async (a) => (a.jid === MAIL_ERIN ? { ...((await real(a)) as object), fpr: 'AB'.repeat(20) } : await real(a)) as never);
        vi.spyOn(store.api.wire.chatmail, 'join').mockRejectedValueOnce(new BackendError('chatmail', 'join', 'x', `CHATMAIL KEY_DIFFERS ${MAIL_ERIN_FPR}`));
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        const el = await mount('aim-invite-sheet', { store, acc: ANN, uri: MAIL_ERIN_CODE, network: 'chatmail' });
        await until(() => mailChats(store).gateway(ANN) && el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')?.disabled === false);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        await until(() => ask.mock.calls.length);
        const spaced = (f: string) => f.match(/.{1,8}/g)!.join(' ');
        expect(ask.mock.calls[0]![0]).toMatchObject({ danger: true, safeFocus: true, list: [`In the invite: ${spaced(MAIL_ERIN_FPR)}`, `Known so far: ${spaced('AB'.repeat(20))}`] });
        expect(transport.calls('chatmail', 'join')).toEqual([]);
    });

    it('the key known so far is asked under the address the contact really has, else under every gateway; with none it says so', async () => {
        const { store, m } = await mail();
        await until(() => m.carries(ANN, `kim\\40example.org@${MAIL_GATEWAY_2}`));
        const keys: Record<string, string> = { [`kim\\40example.org@${MAIL_GATEWAY_2}`]: 'CD'.repeat(20), [`o\\27neil\\40example.org@${MAIL_GATEWAY}`]: 'EF'.repeat(20) };
        const asked: string[] = [];
        vi.spyOn(store.api.wire.chatmail, 'contact').mockImplementation((async (a: { jid: string }) => (asked.push(a.jid), { fpr: keys[a.jid] ?? '' })) as never);
        expect(await m.knownKey(ANN, 'kim@example.org')).toBe('CD'.repeat(20));
        expect(await m.knownKey(ANN, "O'Neil@example.org")).toBe('EF'.repeat(20));
        // A contact whose chat is there: that address first.
        asked.length = 0;
        await m.knownKey(ANN, 'bob@example.org');
        expect(asked[0]).toBe(MAIL_BOB);
        vi.spyOn(store.api.wire.chatmail, 'join').mockRejectedValueOnce(new BackendError('chatmail', 'join', 'x', `CHATMAIL KEY_DIFFERS ${MAIL_ERIN_FPR}`));
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        const el = await mount('aim-invite-sheet', { store, acc: ANN, uri: MAIL_ERIN_CODE, network: 'chatmail' });
        await until(() => el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')?.disabled === false);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        await until(() => ask.mock.calls.length);
        expect((ask.mock.calls[0]![0] as { list: string[] }).list.at(-1)).toBe('The key known so far could not be read.');
    });

    it('words every refusal, by its code or by its text', () => {
        const err = (code: string, text = 'x') => new BackendError('chatmail', 'join', text, code);
        const both: Array<[string, string, string]> = [
            ['CHATMAIL SECUREJOIN BAD_CODE', 'not a Delta Chat invite: why', 'This is not an invite.'],
            ['CHATMAIL REFUSED v3', 'this invite needs a newer SecureJoin than this version speaks', 'This invite is too new for this app.'],
            ['CHATMAIL KEY_DIFFERS', 'this invite names another key for a@b than the one verified before', 'This invite has another key than the one known so far.'],
            ['CHATMAIL NO_GATEWAY', 'no Delta Chat gateway on this server', "Your server can't reach Delta Chat."],
            ['CHATMAIL NO_MEMBER_KEY', 'no key yet for a@b: exchange a message or an invite first', 'Exchange invites with them first.'],
            ['CHATMAIL NOT_MEMBER', 'we are not in this group (any more)', 'You are not in this group.'],
            ['CHATMAIL GROUP_UNKNOWN', 'nobody known here says who is in this group: write to a member first, or join by an invite', 'Nobody you know has written in this group yet.'],
        ];
        for (const [code, text, words] of both) {
            expect(mailRefusal(err(code)), code).toBe(words);
            expect(mailRefusal(err('', text)), text).toBe(words);
        }
        expect(mailRefusal(err('CHATMAIL NO_KEY', 'no OpenPGP key yet: ox ensure first'))).toBe('Set up your OpenPGP key first.');
        expect(mailRefusal(err('CHATMAIL NO_KEY', 'no key is known for a@b'))).toBe('Exchange invites with them first.');
        // libtacky's own texts, from one started without -error-detail: the page acts on them all the same.
        const noKey = err('', 'no Delta Chat key is known for a@b: exchange invites with them first (chatmail invite, join); an ordinary mail address is not written to from here');
        expect([isNoContactKey(noKey), mailRefusal(noKey)]).toEqual([true, 'Exchange invites with them first.']);
        expect(isNoContactKey(err('CHATMAIL NO_KEY a@b'))).toBe(true);
        expect(isNoContactKey(err('CHATMAIL NO_KEY', 'no OpenPGP key yet: ox ensure first'))).toBe(false);
        const settling = err('', 'whether mail.b is a mail gateway is not known yet: try again in a moment');
        expect([isGatewayUnknown(settling), mailRefusal(settling)]).toEqual([true, 'Try again in a moment.']);
    });

    it('an exchange known only from the contact (after a restart) stands where it stood, and is not said to have failed', async () => {
        const says = async (joining: string) => {
            const w = await mail();
            const real = w.store.api.wire.chatmail.contact.bind(w.store.api.wire.chatmail);
            vi.spyOn(w.store.api.wire.chatmail, 'contact').mockImplementation(async (a) => ({ ...((await real(a)) as object), joining }) as never);
            w.transport.event('chatmail', 'Verified', { acc: ANN, jid: MAIL_DORA, fpr: '' }); // read again
            const m = mailChats(w.store);
            m.contact(ANN, MAIL_DORA);
            await until(() => m.contact(ANN, MAIL_DORA) && m.joining(ANN, MAIL_DORA));
            return joinWords(m.joining(ANN, MAIL_DORA)!, 'Dora');
        };
        expect(await says('requested')).toBe('Waiting for Dora…');
        expect(await says('auth-sent')).toBe('Checking the keys…');
        expect(await says('failed')).toBe('The keys did not match. Ask Dora for a new invite.');
    });

    it('an invite nobody answered in its time has expired: no word of keys', () => {
        expect(joinWords({ acc: ANN, jid: MAIL_DORA, group: '', role: 'joiner', step: 'failed', reason: 'expired' }, 'Dora')).toBe('The invite has expired. Ask Dora for a new one.');
    });

    it('a change taken and then not sent says so, by its kind', async () => {
        const { store, transport } = await mail();
        const toast = vi.spyOn(store.ui, 'toast');
        for (const kind of ['edit', 'retraction', 'reaction']) transport.event('chatmail', 'ChangeFailed', { acc: ANN, jid: MAIL_BOB, id: 'x', kind, reason: 'the edit cannot be sent: no key here for bob@example.org' });
        expect(toast.mock.calls.map(([w]) => w)).toEqual(['Edit not sent: Exchange invites with them first.', 'Message not deleted: Exchange invites with them first.', 'Reaction not sent: Exchange invites with them first.']);
    });
});

describe('a contact’s other key', () => {
    it('warns in the chat and waits: taken only when the user says so', async () => {
        const { store, backend, transport, m } = await mail();
        const p = await page(store, MAIL_BOB);
        backend.notify('mock', 'mailKeyChanged', {});
        await until(() => /a key that changed/.test(p.lock()?.title ?? ''));
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: MAIL_BOB });
        const list = el.shadowRoot!.querySelector('aim-trust-list.theirs')!.shadowRoot!;
        const use = () => list.querySelector<HTMLButtonElement>('.accept-key');
        await until(use);
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false);
        use()!.click();
        await settle();
        expect(ask.mock.calls[0]![0]).toMatchObject({ safeFocus: true });
        expect(transport.calls('chatmail', 'accept_key')).toEqual([]);
        ask.mockResolvedValueOnce(true);
        const fpr = m.offer(ANN, MAIL_BOB)!.fpr;
        use()!.click();
        await until(() => !use());
        expect(transport.calls('chatmail', 'accept_key')).toEqual([{ acc: ANN, jid: MAIL_BOB, fpr }]);
        expect(m.contact(ANN, MAIL_BOB)).not.toBeNull();
    });
});

describe('groups', () => {
    it('its page says how it is encrypted, and its menu has only what goes to its members as mail', async () => {
        const { store, transport } = await mail();
        const el = await mount('aim-muc-details', { store, acc: ANN, jid: ROOM });
        await until(() => el.shadowRoot!.querySelector('.encryption-state'));
        expect(el.shadowRoot!.querySelector('.encryption-state')!.textContent).toBe('Encrypted with OpenPGP');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tile.more')!.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Invite…', expect.any(String), 'Leave room']);
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
        items.at(-1)!.run();
        await settle();
        expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Leave room', danger: true });
        expect(transport.calls('chatmail', 'remove_member')).toEqual([]);
        items.at(-1)!.run();
        await until(() => transport.calls('chatmail', 'remove_member').length);
        expect(transport.calls('chatmail', 'remove_member')).toEqual([{ acc: ANN, room: MAIL_GROUP, jid: ANN }]);
        // Invite… is the app's own picker, what is picked added by mail.
        items[0]!.run();
        const sheet = store.ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('muc-invite');
        (sheet.props.onPicked as (jids: string[]) => void)([MAIL_BOB]);
        await until(() => transport.calls('chatmail', 'add_member').length);
        expect(transport.calls('chatmail', 'add_member')).toEqual([{ acc: ANN, room: MAIL_GROUP, jid: MAIL_BOB }]);
    });
});

describe('a mail in a contact’s name that nobody vouches for (libtacky 1.5)', () => {
    it('is a notice in our words, with nothing to answer, pass on or react to; one still to come is not', async () => {
        const { store, backend } = await mail();
        const p = await page(store, MAIL_BOB);
        backend.notify('mock', 'mailUnsigned', {});
        await until(() => store.state.messages.some((m) => isMailNotice(m)));
        const m = store.state.messages.findLast((x) => isMailNotice(x))!;
        const chat = rowOf(store, MAIL_BOB);
        const words = 'Not shown: this message could not be checked or opened';
        expect(messageBody(m)).toBe(words);
        await until(() => [...p.root.querySelectorAll('aim-message-row')].some((r) => r.shadowRoot!.textContent!.includes(words)));
        const labels = menuItems('message', { acc: ANN, chat, message: m } as never, store).map((i) => i.label);
        for (const no of ['Reply', 'Reply in thread', 'Forward…', 'Edit', 'Select', 'Pin…', 'Pin for me']) expect(labels).not.toContain(no);
        expect(labels).toEqual(expect.arrayContaining(['View XML', 'Delete locally']));
        expect(selectable(m)).toBe(false);
        // Nor by the swipe or the double click.
        const { drafts } = await import('../src/state/drafts.js');
        p.root.querySelector('aim-message-row')!.dispatchEvent(new CustomEvent('swipe-reply', { bubbles: true, composed: true, detail: { key: keyOf(m) } }));
        expect(drafts(store).get(ANN, MAIL_BOB).reply).toBeFalsy();
        const later = store.state.messages.find((x) => x.unreadable === 'waiting')!;
        expect(isMailNotice(later)).toBe(false);
    });
});
