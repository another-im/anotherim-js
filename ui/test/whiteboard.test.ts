// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { SAMPLE } from '../src/protocol/mock/whiteboard.js';
import { WHITEBOARD_ENABLED } from '../src/state/preferences.js';
import { whiteboards } from '../src/state/whiteboard.js';
import { menuItems } from '../src/views/menus.js';
import { boardChat, type AimWhiteboardBar } from '../src/views/whiteboard-bar.js';
import { paperBox, shapeOp, strokePath, type AimWhiteboardView } from '../src/views/whiteboard-view.js';
import { allowedValue, BoardLayer } from '../src/views/whiteboard-svg.js';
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
        expect(root.querySelector('.status')).toBeNull();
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
        await r.stop();
    });
});

describe('drawing only the board', () => {
    it('drops elements, attributes and values that reach outside the board', () => {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const layer = new BoardLayer(g);
        const d = new BoardDoc();
        d.apply([
            { op: 'add', id: 'ok', name: 'rect', attrs: { x: '1', fill: 'url(#grad)', onclick: 'alert(1)', style: 'x' } },
            { op: 'add', id: 'bad', name: 'script', text: 'alert(1)' },
            { op: 'add', id: 'fo', name: 'foreignObject' },
            { op: 'add', id: 'in', name: 'circle', parent: 'fo' },
            { op: 'add', id: 'img', name: 'image', attrs: { 'xlink:href': 'https://evil.example/x.png', width: '9' } },
            { op: 'add', id: 'img2', name: 'image', attrs: { href: 'data:image/png;base64,iVBORw0KGgo=' } },
            { op: 'add', id: 'u', name: 'use', attrs: { href: '#ok', fill: 'url(https://evil.example/f)' } },
        ]);
        layer.sync(d, 100);
        expect([...g.children].map((c) => c.localName)).toEqual(['rect', 'image', 'image', 'use']);
        const rect = g.children[0]!;
        expect(rect.getAttribute('fill')).toBe('url(#grad)');
        expect(rect.hasAttribute('onclick')).toBe(false);
        expect(rect.hasAttribute('style')).toBe(false);
        expect(g.children[1]!.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBeNull();
        expect(g.children[1]!.getAttribute('width')).toBe('9');
        expect(g.children[2]!.getAttribute('href')).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(g.children[3]!.getAttribute('href')).toBe('#ok');
        expect(g.children[3]!.hasAttribute('fill')).toBe(false);
        expect(layer.topId(rect)).toBe('ok');
        // A change redraws in place; a removal takes the node away.
        d.apply([{ op: 'set', id: 'ok', attrs: { x: '5' } }, { op: 'remove', id: 'img' }, { op: 'move', id: 'u', before: 'ok' }]);
        layer.sync(d, 100);
        expect(g.children[1]).toBe(rect);
        expect(rect.getAttribute('x')).toBe('5');
        expect([...g.children].map((c) => c.localName)).toEqual(['use', 'rect', 'image']);
        // At most `limit` elements are drawn.
        layer.sync(d, 1);
        expect(g.children).toHaveLength(1);
    });

    it('allows only data: pictures and in-board references', () => {
        expect(allowedValue('image', 'xlink:href', 'data:image/jpeg;base64,AAAA')).toBe(true);
        expect(allowedValue('image', 'xlink:href', 'data:image/svg+xml;base64,AAAA')).toBe(false);
        expect(allowedValue('use', 'href', '#a')).toBe(true);
        expect(allowedValue('use', 'href', 'other.svg#a')).toBe(false);
        expect(allowedValue('rect', 'fill', 'javascript:x')).toBe(false);
        expect(allowedValue('rect', 'fill', "url('#a')")).toBe(true);
        expect(allowedValue('path', 'd', 'M'.repeat(300 * 1024))).toBe(false);
        expect(allowedValue('rect', 'id', 'a b')).toBe(false);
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
