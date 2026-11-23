// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { SAMPLE } from '../src/protocol/mock/whiteboard.js';
import { WHITEBOARD_ENABLED } from '../src/state/preferences.js';
import { boardInClear, whiteboards } from '../src/state/whiteboard.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { omemoRooms } from '../src/state/omemo-room.js';
import { menuItems } from '../src/views/menus.js';
import { boardChat, boardShown, type AimWhiteboardBar } from '../src/views/whiteboard-bar.js';
import { paperBox, shapeOp, strokePath, type AimWhiteboardView } from '../src/views/whiteboard-view.js';
import { allowedValue, BoardLayer, ELEMENTS, MAX_COORD, MAX_GIF_BLOCKS, MAX_DRAWN_CHARS, MAX_DRAWN_PIXELS, MAX_VALUE, pictureSize } from '../src/views/whiteboard-svg.js';
import type { WhiteboardOp } from '../src/protocol/whiteboard.js';
import { BoardDoc } from '../src/state/whiteboard-doc.js';
import '../src/views/whiteboard-bar.js';
import '../src/views/preferences.js';
import { overlaysFor, rig, sheetEl, tick, until, type Rig } from './views2-cov-helpers.js';
import { WAIT } from './timing.js';

/*
 * The shared whiteboard (state/whiteboard.ts, views/whiteboard-*.ts) on the
 * mock's `whiteboard` module: hidden until Expert settings' switch is on;
 * the chat menu's Whiteboard starting a board the contact takes; a
 * contact's invitation answered from the bar; our strokes, shapes, text
 * and eraser as one edit each, undone and redone; a peer's drawing built
 * from the model alone, anything that reaches outside the board dropped.
 */

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function on(r?: Rig): Promise<Rig> {
    const x = r ?? (await rig());
    x.store.api.whiteboard = true;
    x.store.settings.set(WHITEBOARD_ENABLED, '1');
    return x;
}

const chat = (jid: string) => CHATS.find((c) => c.jid === jid)!;
const edits = (r: Rig) => r.sent.filter((s) => s.m === 'whiteboard' && s.n === 'edit');

async function openView(r: Rig, sid: string, jid = PAVEL): Promise<{ el: AimWhiteboardView; root: ShadowRoot }> {
    const overlays = await overlaysFor(r.store);
    whiteboards(r.store).open(r.acc, jid, sid);
    const el = await sheetEl<AimWhiteboardView>(overlays, 'aim-whiteboard-view');
    await until(() => el.board.loaded);
    await el.updateComplete;
    return { el, root: el.shadowRoot! };
}

describe('the switch', () => {
    it('hides everything while off: no menu entry, no bar, no sessions asked', async () => {
        const r = await rig();
        r.store.api.whiteboard = true;
        const wb = whiteboards(r.store);
        expect(wb.enabled).toBe(false);
        expect(menuItems('chat-header', { acc: r.acc, chat: chat(PAVEL) }, r.store).map((i) => i.label)).not.toContain('Whiteboard');
        await r.backend.request('mock', 'whiteboard_invite', { jid: PAVEL });
        const bar = document.createElement('aim-whiteboard-bar') as AimWhiteboardBar;
        Object.assign(bar, { store: r.store, acc: r.acc, chat: chat(PAVEL) });
        document.body.append(bar);
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.bar')).toBeNull();
        await tick(20);
        expect(r.sent.some((s) => s.m === 'whiteboard' && s.n === 'sessions')).toBe(false);
        await r.stop();
    });

    it('is offered in Expert settings only where libtacky has the module, off by default, and writes whiteboard_enabled', async () => {
        const r = await rig();
        r.store.api.whiteboard = false;
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('preferences', { section: 'expert' });
        let prefs = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-preferences');
        await prefs.updateComplete;
        expect(prefs.shadowRoot!.querySelector('.experimental .switch.whiteboard-enabled')).toBeNull();
        r.store.ui.close();
        r.store.api.whiteboard = true;
        r.store.ui.open('preferences', { section: 'expert' });
        prefs = await sheetEl(overlays, 'aim-preferences');
        await prefs.updateComplete;
        const sw = () => prefs.shadowRoot!.querySelector<HTMLButtonElement>('.experimental .switch.whiteboard-enabled')!;
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect(sw().closest('.row')!.textContent).toContain('Whiteboard');
        sw().click();
        await vi.waitFor(async () => expect(await r.store.api.settingGet(WHITEBOARD_ENABLED)).toBe('1'), WAIT);
        expect(whiteboards(r.store).enabled).toBe(true);
        await r.stop();
    });
});

describe('a board of ours', () => {
    it('is in the chat menu of a contact and a room, not of a secret chat or oneself', async () => {
        const r = await on();
        const label = (c: Parameters<typeof boardChat>[1]) => menuItems('chat-header', { acc: r.acc, chat: c! }, r.store).some((i) => i.label === 'Whiteboard');
        expect(label(chat(PAVEL))).toBe(true);
        expect(label(chat(ROOM))).toBe(true);
        expect(boardChat(r.acc, { ...chat(PAVEL), kind: 'secret' } as never)).toBe(false);
        expect(boardChat(r.acc, { ...chat(PAVEL), jid: r.acc })).toBe(false);
        await r.stop();
    });

    it('starts from the menu: invited, waiting, then open once the contact takes it', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const item = menuItems('chat-header', { acc: r.acc, chat: chat(PAVEL) }, r.store).find((i) => i.label === 'Whiteboard')!;
        item.run!();
        await until(() => !!wb.active(r.acc, PAVEL));
        const s = wb.active(r.acc, PAVEL)!;
        expect(s).toMatchObject({ mine: true, state: 'pending' });
        expect(r.store.ui.state.sheets.at(-1)?.kind).toBe('whiteboard');
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        expect(wb.active(r.acc, PAVEL)!.editable).toBe(true);
        // The menu again opens the same board rather than a second one.
        r.store.ui.close();
        item.run!();
        await tick(10);
        expect(r.sent.filter((x) => x.m === 'whiteboard' && x.n === 'invite')).toHaveLength(1);
        await r.stop();
    });

    it('draws a stroke, a shape, a text and erases, each one edit, and undoes and redoes them', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        await wb.start(r.acc, PAVEL);
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        const sid = wb.active(r.acc, PAVEL)!.sid;
        const { el, root } = await openView(r, sid);
        el.tool = 'pen';
        await el.updateComplete;
        const stage = root.querySelector<HTMLElement>('.stage')!;
        const pt = (type: string, x: number, y: number, id = 1) =>
            stage.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, button: 0, pointerId: id, clientX: x, clientY: y }));
        pt('pointerdown', 10, 10);
        pt('pointermove', 20, 15);
        pt('pointermove', 30, 25);
        pt('pointerup', 40, 30);
        await until(() => edits(r).length === 1);
        const stroke = (edits(r)[0]!.a.ops as JsonValue[])[0] as Record<string, JsonValue>;
        expect(stroke).toMatchObject({ op: 'add', name: 'path', attrs: { fill: 'none', stroke: '#212121', 'stroke-width': '5' } });
        expect(String((stroke.attrs as Record<string, string>).d)).toMatch(/^M [\d.-]+ [\d.-]+( L [\d.-]+ [\d.-]+){3,}$/);

        el.tool = 'rect';
        el.colour = '#c62828';
        await el.updateComplete;
        pt('pointerdown', 50, 50);
        pt('pointermove', 90, 80);
        pt('pointerup', 120, 100);
        await until(() => edits(r).length === 2);
        expect((edits(r)[1]!.a.ops as JsonValue[])[0]).toMatchObject({ op: 'add', name: 'rect', attrs: { stroke: '#c62828', fill: 'none' } });

        // A click with a shape tool makes nothing.
        pt('pointerdown', 5, 5);
        pt('pointerup', 5, 5);
        await tick(10);
        expect(edits(r)).toHaveLength(2);

        el.tool = 'text';
        await el.updateComplete;
        pt('pointerdown', 200, 100);
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.text')!;
        input.value = 'hello';
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
        await until(() => edits(r).length === 3);
        expect((edits(r)[2]!.a.ops as JsonValue[])[0]).toMatchObject({ op: 'add', name: 'text', text: 'hello' });

        await el.updateComplete;
        expect(root.querySelector('g.doc')!.children).toHaveLength(3);
        expect(root.querySelector('g.doc text')!.textContent).toBe('hello');

        // Undo takes the text away, redo brings it back under a new id.
        const textId = String(((edits(r)[2]!.a.ops as JsonValue[])[0] as Record<string, JsonValue>).id);
        await el.undo();
        expect((edits(r)[3]!.a.ops as JsonValue[])[0]).toEqual({ op: 'remove', id: textId });
        await el.redo();
        const back = (edits(r)[4]!.a.ops as JsonValue[])[0] as Record<string, JsonValue>;
        expect(back).toMatchObject({ op: 'add', name: 'text', text: 'hello' });
        expect(back.id).not.toBe(textId);
        expect(back).not.toHaveProperty('was');
        // Ctrl+Z from the keyboard.
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, composed: true }));
        await until(() => edits(r).length === 6);
        expect((edits(r)[5]!.a.ops as JsonValue[])[0]).toEqual({ op: 'remove', id: back.id });

        // The eraser: what the pointer passes over goes in one edit.
        el.tool = 'eraser';
        await el.updateComplete;
        const rect = root.querySelector('g.doc rect')!;
        (root as ShadowRoot & { elementFromPoint: unknown }).elementFromPoint = () => rect;
        pt('pointerdown', 60, 60);
        pt('pointermove', 61, 61);
        pt('pointerup', 62, 62);
        await until(() => edits(r).length === 7);
        const erased = edits(r)[6]!.a.ops as Array<Record<string, JsonValue>>;
        expect(erased).toHaveLength(1);
        expect(erased[0]!.op).toBe('remove');
        await el.updateComplete;
        expect(root.querySelector('g.doc rect')).toBeNull();
        await r.stop();
    });

    it('rests the tools while waiting and says so; zoom and fit still work', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const sid = await wb.startNew(r.acc, PAVEL);
        const { el, root } = await openView(r, sid);
        expect(root.querySelector('.status')!.textContent).toContain('Waiting for Pavel');
        expect(root.querySelector<HTMLButtonElement>('.tool.t-pen')!.disabled).toBe(true);
        expect(root.querySelector<HTMLButtonElement>('.tool.t-pan')!.disabled).toBe(false);
        const before = el.scale;
        root.querySelector<HTMLButtonElement>('.zoom-in')!.click();
        expect(el.scale).toBeCloseTo(before * 1.25);
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        await el.updateComplete;
        expect(root.querySelector('.status:not(.clear)')).toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.tool.t-pen')!.disabled).toBe(false);
        await r.stop();
    });
});

describe("a contact's board", () => {
    it('comes as a bar in the chat; Join opens it with their drawing; their strokes arrive; Leave ends it', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const sid = await r.backend.request<string>('mock', 'whiteboard_invite', { jid: PAVEL });
        await until(() => wb.active(r.acc, PAVEL)?.state === 'invited');
        const bar = document.createElement('aim-whiteboard-bar') as AimWhiteboardBar;
        Object.assign(bar, { store: r.store, acc: r.acc, chat: chat(PAVEL) });
        document.body.append(bar);
        await bar.updateComplete;
        const b = bar.shadowRoot!;
        expect(b.querySelector('.what')!.textContent).toBe('Pavel invites you to draw.');
        const overlays = await overlaysFor(r.store);
        document.body.append(bar);
        b.querySelector<HTMLButtonElement>('.join')!.click();
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        const el = await sheetEl<AimWhiteboardView>(overlays, 'aim-whiteboard-view');
        await until(() => el.board.doc.size === SAMPLE.length);
        await el.updateComplete;
        // The joined drawing came as one <Edit> with reset and the root it has.
        expect(el.board.doc.rootAttrs.viewBox).toBe('0 0 600 400');
        const docEl = el.shadowRoot!.querySelector('g.doc')!;
        expect([...docEl.children].map((c) => c.localName)).toEqual(['rect', 'polyline', 'ellipse', 'path', 'text']);
        expect([...docEl.children].every((c) => c.namespaceURI === 'http://www.w3.org/2000/svg')).toBe(true);
        expect(docEl.querySelector('ellipse')!.getAttribute('fill-opacity')).toBe('0.6');
        await r.backend.request('mock', 'whiteboard_draw', { jid: PAVEL, sid });
        await until(() => el.board.doc.size === SAMPLE.length + 1);
        await el.updateComplete;
        expect(docEl.children).toHaveLength(SAMPLE.length + 1);
        await bar.updateComplete;
        expect(b.querySelector('.what')!.textContent).toBe('Whiteboard is open');
        b.querySelector<HTMLButtonElement>('.leave')!.click();
        await until(() => !wb.active(r.acc, PAVEL));
        await bar.updateComplete;
        expect(b.querySelector('.bar')).toBeNull();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.status')!.textContent).toContain('This board has ended.');
        await r.stop();
    });

    it('Decline answers the invitation and the bar goes', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        await r.backend.request<string>('mock', 'whiteboard_invite', { jid: PAVEL });
        await until(() => wb.active(r.acc, PAVEL)?.state === 'invited');
        const s = wb.active(r.acc, PAVEL)!;
        await wb.decline(r.acc, PAVEL, s.sid);
        await until(() => !wb.active(r.acc, PAVEL));
        expect(wb.session(r.acc, PAVEL, s.sid)).toMatchObject({ state: 'closed', reason: 'declined' });
        await r.stop();
    });

    // WBR-REVIEW.md M5: Psi's #omemo is not spoken, so a board in an encrypted chat goes in the clear.
    it("says on the board that it isn't end-to-end encrypted when the chat is (M5)", async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const sid = await wb.startNew(r.acc, PAVEL);
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        const { el, root } = await openView(r, sid);
        const chats = omemoChats(r.store);
        const real = chats.get.bind(chats);
        let omemo = false;
        vi.spyOn(chats, 'get').mockImplementation((acc, jid) => ({ ...real(acc, jid), known: true, enabled: omemo }));
        el.requestUpdate();
        await el.updateComplete;
        expect(root.querySelector('.status.clear')).toBeNull();
        omemo = true;
        el.requestUpdate();
        await el.updateComplete;
        expect(root.querySelector('.status.clear')!.textContent!.trim()).toBe("This board isn't end-to-end encrypted.");
        expect(boardInClear(r.store, r.acc, PAVEL)).toBe(true);
        // A room reads the room's padlock.
        const rooms = omemoRooms(r.store);
        let roomOn = false;
        vi.spyOn(rooms, 'get').mockImplementation(() => ({ enabled: roomOn }) as never);
        expect(boardInClear(r.store, r.acc, `${ROOM}?join`)).toBe(false);
        roomOn = true;
        expect(boardInClear(r.store, r.acc, `${ROOM}?join`)).toBe(true);
        expect(boardInClear(r.store, r.acc, ROOM)).toBe(true);
        omemo = false;
        expect(boardInClear(r.store, r.acc, PAVEL)).toBe(false);
        // libtacky's own word on the session (clear_in_encrypted_chat), where it gives one, outranks the padlock.
        await r.backend.request('mock', 'whiteboard_clear', { jid: PAVEL, sid, clear: true });
        await until(() => wb.session(r.acc, PAVEL, sid)?.clearInEncryptedChat === true);
        await el.updateComplete;
        expect(root.querySelector('.status.clear')).not.toBeNull();
        omemo = true;
        await r.backend.request('mock', 'whiteboard_clear', { jid: PAVEL, sid, clear: false });
        await until(() => wb.session(r.acc, PAVEL, sid)?.clearInEncryptedChat === false);
        await el.updateComplete;
        expect(root.querySelector('.status.clear')).toBeNull();
        await r.stop();
    });

    // WBR-REVIEW.md M6: libtacky keys a board a room occupant starts with us directly to `room/nick`.
    it("a room occupant's own board shows in the PM with them, not the room, and Join takes it there (M6)", async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const pmJid = `${ROOM}/mira`;
        const sid = await r.backend.request<string>('mock', 'whiteboard_invite', { jid: pmJid });
        await until(() => wb.active(r.acc, pmJid)?.state === 'invited');
        expect(wb.active(r.acc, ROOM)).toBeUndefined();
        expect(wb.active(r.acc, `${ROOM}?join`)).toBeUndefined();
        const pm = { jid: pmJid, groupchat: false, pm: true, name: 'mira' } as ChatEntry;
        expect(boardChat(r.acc, pm)).toBe(false);
        expect(boardShown(r.acc, pm)).toBe(true);
        expect(menuItems('chat-header', { acc: r.acc, chat: pm }, r.store).some((i) => i.label === 'Whiteboard')).toBe(true);
        expect(menuItems('chat-header', { acc: r.acc, chat: { ...pm, jid: `${ROOM}/other` } }, r.store).some((i) => i.label === 'Whiteboard')).toBe(false);
        const bar = document.createElement('aim-whiteboard-bar') as AimWhiteboardBar;
        Object.assign(bar, { store: r.store, acc: r.acc, chat: pm });
        document.body.append(bar);
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.join')).not.toBeNull();
        await overlaysFor(r.store);
        bar.shadowRoot!.querySelector<HTMLButtonElement>('.join')!.click();
        await until(() => wb.active(r.acc, pmJid)?.state === 'open');
        expect(r.sent.find((x) => x.m === 'whiteboard' && x.n === 'accept')!.a.jid).toBe(pmJid);
        expect(wb.session(r.acc, pmJid, sid)).toMatchObject({ jid: pmJid, kind: 'private' });
        await r.stop();
    });

    it('a refused edit says why and reads the drawing again', async () => {
        const r = await on();
        const wb = whiteboards(r.store);
        const sid = await wb.startNew(r.acc, PAVEL);
        await until(() => wb.active(r.acc, PAVEL)?.state === 'open');
        r.answer('whiteboard', 'edit', () => {
            throw new Error('WHITEBOARD FROZEN: view only');
        });
        const toast = vi.spyOn(r.store.ui, 'toast');
        expect(await wb.edit(r.acc, PAVEL, sid, [{ op: 'add', name: 'rect', attrs: {} }])).toBe(false);
        expect(toast).toHaveBeenCalled();
        await until(() => wb.board(r.acc, PAVEL, sid).loaded);
        expect(wb.board(r.acc, PAVEL, sid).doc.size).toBe(0);
        // Refused as frozen (a room visitor's edits): view only here too, the tools at rest.
        expect(wb.session(r.acc, PAVEL, sid)!.editable).toBe(false);
        const { el, root } = await openView(r, sid);
        expect(el.editable).toBe(false);
        expect(root.querySelector('.status:not(.clear)')!.textContent).toContain('View only');
        expect(root.querySelector<HTMLButtonElement>('.tool.t-pen')!.disabled).toBe(true);
        await r.stop();
    });
});

/** A data: URI whose header says `w`×`h` pixels, for each raster type the board draws. */
function picture(kind: 'png' | 'gif' | 'jpeg' | 'webp' | 'webpl' | 'webpx', w: number, h: number): string {
    const be32 = (n: number) => String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
    const be16 = (n: number) => String.fromCharCode((n >> 8) & 255, n & 255);
    const le16 = (n: number) => String.fromCharCode(n & 255, (n >> 8) & 255);
    const le24 = (n: number) => String.fromCharCode(n & 255, (n >> 8) & 255, (n >> 16) & 255);
    let bin: string;
    let mime = kind.startsWith('webp') ? 'webp' : kind;
    switch (kind) {
        case 'png':
            bin = '\x89PNG\r\n\x1a\n' + be32(13) + 'IHDR' + be32(w) + be32(h) + '\x08\x06\x00\x00\x00' + '\0\0\0\0';
            break;
        case 'gif':
            // Screen w×h with a 2-colour global table, a graphic control extension, then a w×h frame.
            bin = 'GIF89a' + le16(w) + le16(h) + '\x80\0\0' + '\0\0\0\xff\xff\xff' + '\x21\xf9\x04\x01\0\0\0\0' + '\x2c' + le16(0) + le16(0) + le16(w) + le16(h) + '\0\x02\x02\x44\x01\0\x3b';
            break;
        case 'jpeg':
            // SOI, an APP0 segment, then SOF0 with the size.
            bin = '\xff\xd8' + '\xff\xe0' + be16(16) + 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0' + '\xff\xc0' + be16(17) + '\x08' + be16(h) + be16(w) + '\x03' + '\0'.repeat(9);
            mime = 'jpeg';
            break;
        case 'webp':
            bin = 'RIFF\0\0\0\0WEBPVP8 ' + '\0\0\0\0' + '\0\0\0' + '\x9d\x01\x2a' + le16(w) + le16(h) + '\0\0';
            break;
        case 'webpl': {
            const a = w - 1;
            const b = h - 1;
            bin = 'RIFF\0\0\0\0WEBPVP8L' + '\0\0\0\0' + '\x2f' + String.fromCharCode(a & 255, ((a >> 8) & 0x3f) | ((b & 3) << 6), (b >> 2) & 255, (b >> 10) & 0xf) + '\0\0\0\0\0';
            break;
        }
        default:
            bin = 'RIFF\0\0\0\0WEBPVP8X' + '\0\0\0\0' + '\0\0\0\0' + le24(w - 1) + le24(h - 1) + '\0\0';
    }
    return `data:image/${mime};base64,${btoa(bin)}`;
}

describe('drawing only the board', () => {
    it("draws Psi's elements alone and drops attributes and values that reach outside the board", () => {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const layer = new BoardLayer(g);
        const d = new BoardDoc();
        const png = picture('png', 2, 2);
        d.apply([
            { op: 'add', id: 'ok', name: 'rect', attrs: { x: '1', fill: 'url(#grad)', stroke: '#1565c0', onclick: 'alert(1)', style: 'x' } },
            { op: 'add', id: 'bad', name: 'script', text: 'alert(1)' },
            { op: 'add', id: 'fo', name: 'foreignObject' },
            { op: 'add', id: 'in', name: 'circle', parent: 'fo' },
            { op: 'add', id: 'img', name: 'image', attrs: { 'xlink:href': 'https://evil.example/x.png', width: '9' } },
            { op: 'add', id: 'img2', name: 'image', attrs: { href: png } },
            { op: 'add', id: 'u', name: 'use', attrs: { href: '#ok' } },
            { op: 'add', id: 'grp', name: 'g', attrs: { transform: 'matrix(1 0 0 1 10 20)' } },
            { op: 'add', id: 'p', name: 'path', parent: 'grp', attrs: { d: 'M 1 2 L 3 4', mask: 'url(#m)', 'clip-path': 'url(#c)', 'marker-end': 'url(#k)' } },
        ]);
        layer.sync(d, 100);
        expect([...g.children].map((c) => c.localName)).toEqual(['rect', 'image', 'image', 'g']);
        const rect = g.children[0]!;
        // No in-board references either: nothing on the board can be referred to.
        expect(rect.hasAttribute('fill')).toBe(false);
        expect(rect.getAttribute('stroke')).toBe('#1565c0');
        expect(rect.hasAttribute('onclick')).toBe(false);
        expect(rect.hasAttribute('style')).toBe(false);
        expect(g.children[1]!.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBeNull();
        expect(g.children[1]!.getAttribute('width')).toBe('9');
        expect(g.children[2]!.getAttribute('href')).toBe(png);
        const path = g.children[3]!.firstElementChild!;
        expect(g.children[3]!.getAttribute('transform')).toBe('matrix(1 0 0 1 10 20)');
        expect(path.getAttribute('d')).toBe('M 1 2 L 3 4');
        expect(['mask', 'clip-path', 'marker-end'].some((a) => path.hasAttribute(a))).toBe(false);
        expect(layer.topId(rect)).toBe('ok');
        expect(layer.topId(path)).toBe('grp');
        // A change redraws in place; a removal takes the node away.
        d.apply([{ op: 'set', id: 'ok', attrs: { x: '5' } }, { op: 'remove', id: 'img' }, { op: 'move', id: 'grp', before: 'ok' }]);
        layer.sync(d, 100);
        expect(g.children[1]).toBe(rect);
        expect(rect.getAttribute('x')).toBe('5');
        expect([...g.children].map((c) => c.localName)).toEqual(['g', 'rect', 'image']);
        // At most `limit` elements are drawn, and the layer says some are not.
        expect(layer.truncated).toBe(false);
        layer.sync(d, 1);
        expect(g.children).toHaveLength(1);
        expect(layer.truncated).toBe(true);
    });

    // WBR-REVIEW.md C1: the CSS parser reads presentation attributes, escapes and image functions included.
    it('takes no value that could name a URL, however it is spelt (C1)', () => {
        const vectors = [
            'u\\rl(https://evil.example/t.png)',
            '\\75 rl(https://evil.example/t.png)',
            '\\55 RL(https://evil.example/t.png)',
            "image-set('https://evil.example/t.png' 1x)",
            'image-set("https://evil.example/t.png" 1x)',
            "-webkit-image-set('https://evil.example/t.png' 1x)",
            "cross-fade('https://evil.example/a.png', 'https://evil.example/b.png', 50%)",
            "src('https://evil.example/t.png')",
            'URL(https://evil.example/t.png)',
            'url (https://evil.example/t.png)',
            'url(#ok)',
            "url('#ok')",
            'url(https://evil.example/t.png)',
            '#fff url(https://evil.example/t.png)',
            'red\;',
            "'x'",
            'expression(alert(1))',
        ];
        for (const attr of ['fill', 'stroke', 'color', 'mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end', 'filter', 'cursor', 'transform', 'd', 'points', 'stroke-width', 'font-family', 'x', 'opacity']) {
            for (const v of vectors) expect(allowedValue('rect', attr, v), `${attr}=${v}`).toBe(false);
        }
        for (const attr of ['mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end', 'style', 'filter']) {
            expect(allowedValue('path', attr, 'none'), attr).toBe(false);
        }
        // Each grammar's own values pass.
        const good: Array<[string, string, string]> = [
            ['rect', 'fill', '#c62828'],
            ['rect', 'fill', '#FFF'],
            ['rect', 'fill', 'none'],
            ['rect', 'stroke', 'currentColor'],
            ['rect', 'stroke', 'red'],
            ['rect', 'stroke-width', '2.5'],
            ['rect', 'x', '-1e3'],
            ['rect', 'width', '50%'],
            ['rect', 'fill-opacity', '0.6'],
            ['path', 'd', 'M 60 340 C 140 300 220 380 300 340 S 460 300 540 340 Z'],
            ['polyline', 'points', '110,185 200,110 290,185'],
            ['g', 'transform', 'matrix(1 0 0 1 10 20)'],
            ['g', 'transform', 'translate(10,20) rotate(45) scale(2)'],
            ['path', 'stroke-linecap', 'round'],
            ['text', 'font-family', 'DejaVu Sans, sans-serif'],
            ['rect', 'id', 'e1b2-c3'],
        ];
        for (const [el, a, v] of good) expect(allowedValue(el, a, v), `${el} ${a}=${v}`).toBe(true);
        expect(allowedValue('g', 'transform', 'matrix(1 0 0 1 10 \\32 0)')).toBe(false);
        expect(allowedValue('g', 'transform', 'translate(10 20) url(#x)')).toBe(false);
        expect(allowedValue('path', 'd', 'M 1 2 L url(#x)')).toBe(false);
        expect(allowedValue('rect', 'fill', '#c62828"')).toBe(false);
        expect(allowedValue('path', 'd', 'M'.repeat(300 * 1024))).toBe(false);
        expect(allowedValue('rect', 'id', 'a b')).toBe(false);
        expect(allowedValue('rect', 'HREF', 'https://evil.example/x')).toBe(false);
        // Each element its own attributes, by exact name, as libtacky lists them.
        expect(allowedValue('path', 'vector-effect', 'non-scaling-stroke')).toBe(true);
        expect(allowedValue('rect', 'fill', '#c6282880')).toBe(true);
        expect(allowedValue('rect', 'd', 'M 1 1')).toBe(false);
        expect(allowedValue('path', 'x', '1')).toBe(false);
        expect(allowedValue('rect', 'font-size', '12')).toBe(false);
        expect(allowedValue('text', 'font-size', '12')).toBe(true);
        expect(allowedValue('rect', 'Fill', '#fff')).toBe(false);
        // libtacky's colours exactly (WBR2 L-d): CSS names and currentColor in any case, no other word.
        expect(allowedValue('rect', 'fill', 'RebeccaPurple')).toBe(true);
        expect(allowedValue('rect', 'fill', 'transparent')).toBe(true);
        expect(allowedValue('rect', 'fill', 'currentcolor')).toBe(true);
        for (const v of ['inherit', 'revert', 'unset', 'initial', 'reddish', 'red\n']) expect(allowedValue('rect', 'fill', v), v).toBe(false);
        // The rest as libtacky d995948a takes it (checked untrimmed on both sides).
        expect(allowedValue('rect', 'opacity', '50%')).toBe(true);
        expect(allowedValue('path', 'stroke-linejoin', 'arcs')).toBe(true);
        expect(allowedValue('path', 'fill-rule', 'inherit')).toBe(true);
        expect(allowedValue('text', 'font-family', 'x'.repeat(101))).toBe(false);
        expect(allowedValue('rect', 'id', 'x\n')).toBe(false);
        expect(allowedValue('g', 'transform', 'translate(1 1) '.repeat(400))).toBe(false);
    });

    // WBR-REVIEW.md H1: <use> nests into 10^N copies; nothing that draws another part of the document is drawn.
    it('draws no use, symbol, pattern, marker, mask or clipPath, so no nesting multiplies (H1)', () => {
        for (const el of ['use', 'symbol', 'pattern', 'marker', 'mask', 'clipPath', 'defs', 'linearGradient', 'radialGradient', 'stop', 'tspan', 'foreignObject', 'svg', 'a', 'animate', 'set', 'style', 'filter', 'feImage']) {
            expect(ELEMENTS.has(el), el).toBe(false);
            expect(allowedValue(el, 'x', '1'), el).toBe(false);
        }
        expect([...ELEMENTS].sort()).toEqual(['circle', 'ellipse', 'g', 'image', 'line', 'path', 'polygon', 'polyline', 'rect', 'text']);
        expect(allowedValue('use', 'href', '#a')).toBe(false);
        expect(allowedValue('image', 'href', '#a')).toBe(false);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const layer = new BoardLayer(g);
        const d = new BoardDoc();
        const ops: WhiteboardOp[] = [{ op: 'add', id: 'l0', name: 'g' }, { op: 'add', id: 'r0', name: 'rect', parent: 'l0', attrs: { width: '1', height: '1' } }];
        for (let i = 1; i <= 8; i++) {
            ops.push({ op: 'add', id: `l${i}`, name: 'g' });
            for (let k = 0; k < 10; k++) ops.push({ op: 'add', id: `u${i}-${k}`, name: 'use', parent: `l${i}`, attrs: { href: `#l${i - 1}`, 'xlink:href': `#l${i - 1}`, x: String(k) } });
        }
        d.apply(ops);
        layer.sync(d, 5000);
        expect(g.querySelectorAll('use, symbol, pattern, marker, mask, clipPath')).toHaveLength(0);
        expect(g.querySelectorAll('*')).toHaveLength(10);
        expect(layer.count).toBe(10);
    });

    it('draws within its bounds: characters, pixels and a time budget a sync', () => {
        const svg = (n: string) => document.createElementNS('http://www.w3.org/2000/svg', n);
        // Characters: one long stroke's d, reused, over MAX_DRAWN_CHARS (a clock that stands still: no time budget).
        const long = 'M 1 1 L' + ' 1 1 L'.repeat((MAX_VALUE - 10) / 6);
        const n = Math.ceil(MAX_DRAWN_CHARS / long.length) + 2;
        const d1 = new BoardDoc();
        d1.apply(Array.from({ length: n }, (_, i) => ({ op: 'add', id: `s${i}`, name: 'path', attrs: { d: long } }) as WhiteboardOp));
        const l1 = new BoardLayer(svg('g') as SVGGElement, () => 0);
        l1.sync(d1, 5000);
        expect(l1.count).toBe(Math.floor(MAX_DRAWN_CHARS / long.length));
        expect(l1.count).toBeLessThan(n);
        expect(l1.truncated).toBe(true);
        // Pixels: pictures of 4096 a side, two of them fill MAX_DRAWN_PIXELS.
        const big = picture('png', 4096, 4096);
        const d2 = new BoardDoc();
        d2.apply([0, 1, 2].map((i) => ({ op: 'add', id: `p${i}`, name: 'image', attrs: { href: big, width: '10', height: '10' } }) as WhiteboardOp));
        const l2 = new BoardLayer(svg('g') as SVGGElement, () => 0);
        l2.sync(d2, 5000);
        expect(l2.count).toBe(Math.floor(MAX_DRAWN_PIXELS / (4096 * 4096)));
        expect(l2.truncated).toBe(true);
        // Time: a clock that moves 40 ms a look builds a few new elements a sync, the rest on the next.
        let now = 0;
        const g3 = svg('g') as SVGGElement;
        const l3 = new BoardLayer(g3, () => (now += 40));
        const d3 = new BoardDoc();
        d3.apply(Array.from({ length: 10 }, (_, i) => ({ op: 'add', id: `r${i}`, name: 'rect', attrs: { width: '1' } }) as WhiteboardOp));
        l3.sync(d3, 5000);
        expect(l3.unfinished).toBe(true);
        expect(l3.count).toBeGreaterThan(0);
        expect(l3.count).toBeLessThan(10);
        for (let i = 0; i < 10 && l3.unfinished; i++) l3.sync(d3, 5000);
        expect(l3.unfinished).toBe(false);
        expect([...g3.children].map((c) => c.getAttribute('width'))).toHaveLength(10);
        expect(l3.truncated).toBe(false);
    });

    // WBR-REVIEW.md L3: a picture's size is read from its header before it is ever decoded.
    it('takes only raster pictures whose header says at most 4096 pixels a side (L3)', () => {
        for (const kind of ['png', 'gif', 'jpeg', 'webp', 'webpl', 'webpx'] as const) {
            expect(pictureSize(picture(kind, 640, 480)), kind).toEqual({ w: 640, h: 480 });
            expect(allowedValue('image', 'href', picture(kind, 640, 480)), kind).toBe(true);
            expect(allowedValue('image', 'xlink:href', picture(kind, 4096, 4096)), kind).toBe(true);
            expect(allowedValue('image', 'href', picture(kind, 4097, 10)), kind).toBe(false);
            expect(allowedValue('image', 'href', picture(kind, 10, 4097)), kind).toBe(false);
        }
        // The decompression bomb: a few bytes that would decode to gigabytes.
        expect(allowedValue('image', 'href', picture('png', 30000, 30000))).toBe(false);
        // No header, no picture; nor another type, nor a remote one.
        expect(allowedValue('image', 'xlink:href', 'data:image/jpeg;base64,AAAA')).toBe(false);
        expect(allowedValue('image', 'href', picture('png', 2, 2).replace('image/png', 'image/svg+xml'))).toBe(false);
        expect(allowedValue('image', 'href', 'https://evil.example/x.png')).toBe(false);
        expect(allowedValue('rect', 'href', picture('png', 2, 2))).toBe(false);
    });
});

describe('the second review (WBR2)', () => {
    // H-B: stroke-dasharray='0.02' makes one path ~5x10^5 dashes to paint, every repaint.
    it('draws no dashes: stroke-dasharray and stroke-dashoffset are on no element (H-B)', () => {
        for (const el of ELEMENTS) {
            for (const v of ['0.02', '4 2', 'none', '1,1']) expect(allowedValue(el, 'stroke-dasharray', v), `${el} ${v}`).toBe(false);
            expect(allowedValue(el, 'stroke-dashoffset', '1'), el).toBe(false);
        }
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const d = new BoardDoc();
        d.apply([{ op: 'add', id: 'z', name: 'path', attrs: { d: 'M 0 0 L 600 400 L 0 400', stroke: '#000', 'stroke-dasharray': '0.02', 'stroke-dashoffset': '0.01' } }]);
        new BoardLayer(g).sync(d, 10);
        expect(g.children[0]!.hasAttribute('stroke-dasharray')).toBe(false);
        expect(g.children[0]!.hasAttribute('stroke-dashoffset')).toBe(false);
        expect(g.children[0]!.getAttribute('stroke')).toBe('#000');
    });

    // H-C: the engines enlarge a GIF to its first frame, whatever the screen says.
    it("sizes a GIF by its first frame as well as its screen, and refuses one that says no frame (H-C)", () => {
        const le16 = (n: number) => String.fromCharCode(n & 255, (n >> 8) & 255);
        const gif = (sw: number, sh: number, left: number, top: number, fw: number, fh: number, opts: { table?: boolean; ext?: string } = {}) =>
            'data:image/gif;base64,' +
            btoa(
                'GIF89a' + le16(sw) + le16(sh) + (opts.table === false ? '\0' : '\x80') + '\0\0' + (opts.table === false ? '' : '\0\0\0\xff\xff\xff') +
                    (opts.ext ?? '') + '\x2c' + le16(left) + le16(top) + le16(fw) + le16(fh) + '\0\x02\x02\x44\x01\0\x3b',
            );
        // The review's file: a 1×1 screen over a 16000×16000 frame.
        const lying = gif(1, 1, 0, 0, 16000, 16000);
        expect(pictureSize(lying)).toEqual({ w: 16000, h: 16000 });
        expect(allowedValue('image', 'href', lying)).toBe(false);
        expect(allowedValue('image', 'xlink:href', lying)).toBe(false);
        // The frame's offset counts too.
        expect(pictureSize(gif(100, 100, 4090, 0, 10, 10))).toEqual({ w: 4100, h: 100 });
        expect(allowedValue('image', 'href', gif(100, 100, 4090, 0, 10, 10))).toBe(false);
        // Extensions (an application block of several sub-blocks, a comment) are skipped; no global table either.
        const app = '\x21\xff\x0bNETSCAPE2.0\x03\x01\0\0\0';
        const comment = '\x21\xfe\x05hello\x03abc\0';
        expect(pictureSize(gif(20, 10, 0, 0, 5000, 5, { table: false, ext: app + comment }))).toEqual({ w: 5000, h: 10 });
        expect(allowedValue('image', 'href', gif(640, 480, 0, 0, 640, 480, { ext: app + comment }))).toBe(true);
        // Every frame counts, not the first alone: a later 16000-wide frame is refused too.
        const two =
            'data:image/gif;base64,' +
            btoa(
                'GIF89a' + le16(10) + le16(10) + '\0\0\0' +
                    '\x2c' + le16(0) + le16(0) + le16(10) + le16(10) + '\0\x02\x02\x44\x01\0' +
                    '\x21\xf9\x04\x01\0\0\0\0' +
                    '\x2c' + le16(0) + le16(0) + le16(16000) + le16(16000) + '\x80' + '\0'.repeat(6) + '\x02\x02\x44\x01\0\x3b',
            );
        expect(pictureSize(two)).toEqual({ w: 16000, h: 16000 });
        expect(allowedValue('image', 'href', two)).toBe(false);
        // A frame far into the file (past what a header read would see) still counts.
        const far =
            'data:image/gif;base64,' +
            btoa(
                'GIF89a' + le16(10) + le16(10) + '\0\0\0' + ('\x21\xfe' + ('\xff' + 'x'.repeat(255)).repeat(600) + '\0') +
                    '\x2c' + le16(0) + le16(0) + le16(9000) + le16(9) + '\0\x02\x02\x44\x01\0\x3b',
            );
        expect(pictureSize(far)).toEqual({ w: 9000, h: 10 });
        // A file cut off after a frame keeps that frame's size.
        expect(pictureSize(gif(10, 10, 0, 0, 20, 30).replace(/..$/, '')!)).not.toBeNull();
        // No frame: refused.
        expect(pictureSize('data:image/gif;base64,' + btoa('GIF89a' + le16(1) + le16(1) + '\0\0\0\x3b'))).toBeNull();
        expect(pictureSize('data:image/gif;base64,' + btoa('GIF89a' + le16(1) + le16(1) + '\0\0\0\x21\xfe\x40abc'))).toBeNull();
    });

    // L-e: a picture over the pixel budget is never built: no element, no href set.
    it('counts a picture against the pixel budget before it builds it (L-e)', () => {
        const big = picture('png', 4096, 4096);
        const d = new BoardDoc();
        d.apply([0, 1, 2, 3].map((i) => ({ op: 'add', id: `p${i}`, name: 'image', attrs: { href: big, width: '10', height: '10' } }) as WhiteboardOp));
        const made = vi.spyOn(document, 'createElementNS');
        const layer = new BoardLayer(document.createElementNS('http://www.w3.org/2000/svg', 'g') as SVGGElement, () => 0);
        made.mockClear();
        layer.sync(d, 100);
        expect(made.mock.calls.filter((c) => c[1] === 'image')).toHaveLength(Math.floor(MAX_DRAWN_PIXELS / (4096 * 4096)));
        expect(layer.truncated).toBe(true);
        made.mockRestore();
    });
});

describe('the third check (WBR3)', () => {
    // H-D: a circle of r=1e9 (or an arc of radius 1e9) takes seconds to paint, every repaint.
    it('takes no number past 1e5 in a length, path data, points or a transform (H-D)', () => {
        const big: Array<[string, string, string]> = [
            ['circle', 'r', '1e9'],
            ['circle', 'r', '100001'],
            ['circle', 'r', '-1e99999'],
            ['ellipse', 'rx', '3e6'],
            ['rect', 'width', '2e9px'],
            ['rect', 'rx', '5e8'],
            ['path', 'stroke-width', '1e6'],
            ['text', 'font-size', '1e6'],
            ['path', 'd', 'M300 -999999700 A1e9 1e9 0 0 1 300 1000000300'],
            ['path', 'd', 'M 0 0 L 100000.5 0'],
            ['polyline', 'points', '0,0 1e6,0'],
            ['g', 'transform', 'translate(1e6 0)'],
            ['g', 'transform', 'matrix(1 0 0 1 200000 0)'],
            ['g', 'transform', 'scale(1e30)'],
            ['g', 'transform', 'scale(1e999)'],
        ];
        for (const [el, a, v] of big) expect(allowedValue(el, a, v), `${el} ${a}=${v}`).toBe(false);
        const fine: Array<[string, string, string]> = [
            ['circle', 'r', '1e5'],
            ['circle', 'r', '-100000'],
            ['rect', 'width', '600'],
            ['path', 'd', 'M 60 340 A 50 50 0 0 1 300 340 Z'],
            ['path', 'd', 'M1e2-1e2L.5.5'],
            ['polyline', 'points', '110,185 200,110 290,185'],
            ['g', 'transform', 'matrix(1 0 0 1 10 20)'],
            ['g', 'transform', 'scale(1e-30)'],
            ['g', 'transform', 'skewX(89.9999)'],
        ];
        for (const [el, a, v] of fine) expect(allowedValue(el, a, v), `${el} ${a}=${v}`).toBe(true);
        expect(MAX_COORD).toBe(1e5);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const d = new BoardDoc();
        d.apply([{ op: 'add', id: 'c', name: 'circle', attrs: { cx: '300', cy: '200', r: '1e9', 'stroke-width': '1e6', stroke: '#000' } }]);
        new BoardLayer(g).sync(d, 10);
        expect(g.children[0]!.hasAttribute('r')).toBe(false);
        expect(g.children[0]!.hasAttribute('stroke-width')).toBe(false);
        expect(g.children[0]!.getAttribute('cx')).toBe('300');
    });

    // M-A (libtacky's; mirrored): a GIF of more than 65536 sub-blocks is refused, as libtacky refuses it.
    it('refuses a GIF of more than MAX_GIF_BLOCKS sub-blocks', () => {
        const le16 = (n: number) => String.fromCharCode(n & 255, (n >> 8) & 255);
        const gif = (blocks: number) =>
            'data:image/gif;base64,' +
            btoa('GIF89a' + le16(10) + le16(10) + '\0\0\0' + '\x2c' + le16(0) + le16(0) + le16(10) + le16(10) + '\0\x02' + '\x01\0'.repeat(blocks) + '\0\x3b');
        expect(MAX_GIF_BLOCKS).toBe(65536);
        expect(pictureSize(gif(1000))).toEqual({ w: 10, h: 10 });
        expect(pictureSize(gif(MAX_GIF_BLOCKS - 2))).toEqual({ w: 10, h: 10 });
        expect(pictureSize(gif(MAX_GIF_BLOCKS + 10))).toBeNull();
        expect(allowedValue('image', 'href', gif(MAX_GIF_BLOCKS + 10))).toBe(false);
    });

    // L-h: a picture left out by the pixel budget is measured once, not on every sync.
    it('measures each picture once while its href stays, drawn or not (L-h)', () => {
        const big = picture('png', 4096, 4096);
        const d = new BoardDoc();
        d.apply([0, 1, 2, 3].map((i) => ({ op: 'add', id: `p${i}`, name: 'image', attrs: { href: big } }) as WhiteboardOp));
        const layer = new BoardLayer(document.createElementNS('http://www.w3.org/2000/svg', 'g') as SVGGElement, () => 0);
        layer.sync(d, 100);
        expect(layer.truncated).toBe(true);
        expect(layer.measures).toBe(4);
        for (let i = 0; i < 5; i++) layer.sync(d, 100);
        expect(layer.measures).toBe(4);
        // A changed href is measured again; a removed element is forgotten.
        d.apply([{ op: 'set', id: 'p3', attrs: { href: picture('png', 10, 10) } }, { op: 'remove', id: 'p2' }, { op: 'remove', id: 'p1' }]);
        layer.sync(d, 100);
        expect(layer.measures).toBe(5);
        expect(layer.truncated).toBe(false);
    });
});

describe('the drawing helpers', () => {
    it('words strokes and shapes as Psi does', () => {
        expect(strokePath([{ x: 1, y: 2 }])).toBe('M 1 2 L 1.1 2');
        expect(strokePath(Array.from({ length: 5000 }, (_, i) => ({ x: i, y: 0 }))).split('L').length).toBeLessThanOrEqual(2001);
        expect(shapeOp('line', { x: 0, y: 0 }, { x: 3, y: 4 }, '#000000', 2)).toMatchObject({ name: 'path', attrs: { d: 'M 0 0 L 3 4' } });
        expect(shapeOp('ellipse', { x: 10, y: 10 }, { x: 0, y: 0 }, '#000000', 2)).toMatchObject({ name: 'ellipse', attrs: { cx: '5', cy: '5', rx: '5', ry: '5' } });
        expect(shapeOp('pen', { x: 0, y: 0 }, { x: 1, y: 1 }, '#000000', 2)).toBeNull();
        expect(paperBox({ viewBox: '0 0 800 600' })).toEqual({ x: 0, y: 0, w: 800, h: 600 });
        expect(paperBox({ viewBox: 'nope' })).toEqual({ x: 0, y: 0, w: 600, h: 400 });
    });
});
