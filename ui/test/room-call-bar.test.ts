// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { clearMatrixChat, joinRoomCall, ROOM_WAIT, roomCalls } from '../src/state/group-calls.js';
import { matrixChats } from '../src/state/matrix.js';
import { groupCallGrid, gridKey } from '../src/state/group-call-grid.js';
import type { AimRoomCallBar } from '../src/views/room-call-bar.js';
import '../src/views/room-call-bar.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { calls, rig, until, type Rig } from './views2-cov-helpers.js';

/*
 * A Muji call held in a group chat with no invite (XEP-0272 §3; Monocles'
 * "Group call", Movim): libtacky tells the room's call by `groupcall
 * <Changed>` and `groupcall status`, and the room's bar offers to join it
 * by the room's JID (interop#88 bug 12: before, only an XEP-0482 invite
 * row could join a call, and Monocles sends none).
 */

const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

async function bar(r: Rig, jid = `${ROOM}?join`): Promise<AimRoomCallBar> {
    const el = document.createElement('aim-room-call-bar') as AimRoomCallBar;
    el.store = r.store;
    el.acc = r.acc;
    el.jid = jid;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const shown = (el: AimRoomCallBar) => el.shadowRoot!.querySelector('.room-call');

describe("a room's call announced by presence alone", () => {
    it('shows a bar with Join; Join is groupcall join on the room; once in, the bar goes', async () => {
        const r = await rig();
        const el = await bar(r);
        expect(shown(el)).toBeNull();
        // Monocles starts "Group call": its <muji> presence, preparing then content.
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 1 });
        await until(() => roomCalls(r.store).joinable(r.acc, ROOM));
        await el.updateComplete;
        const line = shown(el)!;
        expect(line).not.toBeNull();
        expect(line.textContent).toContain('Group call in progress');
        expect(line.textContent).toContain('1 person');
        line.querySelector<HTMLButtonElement>('.join')!.click();
        await until(() => calls(r, 'groupcall', 'join').length > 0);
        expect(calls(r, 'groupcall', 'join').map((c) => c.a)).toEqual([{ acc: r.acc, jid: ROOM, video: false }]);
        await until(() => !roomCalls(r.store).joinable(r.acc, ROOM));
        await until(() => !!groupCallGrid(r.store).call(gridKey(r.acc, ROOM)));
        await el.updateComplete;
        expect(shown(el)).toBeNull();
        expect(roomCalls(r.store).call(r.acc, ROOM)).toEqual({ active: true, count: 2, joined: true });
        await r.stop();
    });

    it('reads a call announced before the room was looked at (groupcall status)', async () => {
        const r = await rig();
        // Told before anyone listened for this room, then forgotten as a page reload would.
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 2 });
        const fresh = new (roomCalls(r.store).constructor as new (s: typeof r.store) => ReturnType<typeof roomCalls>)(r.store);
        expect(fresh.call(r.acc, `${ROOM}?join`)).toBeNull();
        await until(() => fresh.joinable(r.acc, ROOM));
        expect(calls(r, 'groupcall', 'status').map((c) => c.a)).toEqual([{ acc: r.acc, jid: ROOM }]);
        expect(fresh.call(r.acc, ROOM)).toEqual({ active: true, count: 2, joined: false });
        await r.stop();
    });

    it("goes when the call ends, and leaves a MUX voice channel's to its own screens", async () => {
        const r = await rig();
        const el = await bar(r);
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 1 });
        await until(() => roomCalls(r.store).joinable(r.acc, ROOM));
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 0 });
        await until(() => !roomCalls(r.store).joinable(r.acc, ROOM));
        await el.updateComplete;
        expect(shown(el)).toBeNull();
        expect(roomCalls(r.store).call(r.acc, ROOM)).toBeNull();
        await r.backend.request('mock', 'emit', {
            module: 'groupcall',
            name: 'Changed',
            args: { acc: r.acc, jid: 'voice@mux.another.im', active: true, count: 3, joined: false, kind: 'muxvoice' },
        });
        await new Promise((res) => setTimeout(res, 20));
        expect(roomCalls(r.store).joinable(r.acc, 'voice@mux.another.im')).toBe(false);
        await r.stop();
    });

    describe("a Matrix room's call (MatrixRTC)", () => {
        const MX = '!726f6f6d%%mx.example@matrix.another.im';
        const started = (r: Rig, count = 1) =>
            r.backend.request('mock', 'emit', { module: 'groupcall', name: 'Changed', args: { acc: r.acc, jid: MX, active: count > 0, count, joined: false, kind: 'matrixrtc' } });
        const state = (r: Rig, encrypted: number) => r.answer('matrix', 'state', () => ({ encrypted, gateway: 1, members: [], own_device: '', room_id: '!room:mx.example' }));

        it('has the bar and Join as well: Element rings nobody in a room', async () => {
            const r = await rig();
            state(r, 1);
            const el = await bar(r, `${MX}?join`);
            await started(r);
            await until(() => !!shown(el));
            shown(el)!.querySelector<HTMLButtonElement>('.join')!.click();
            await until(() => calls(r, 'groupcall', 'join').length > 0);
            expect(calls(r, 'groupcall', 'join').map((c) => c.a)).toEqual([{ acc: r.acc, jid: MX, video: false }]);
            await started(r, 0);
            await until(() => !shown(el));
            await r.stop();
        });

        it('says so in place of Join where the room is not encrypted, and joins nothing', async () => {
            const r = await rig();
            state(r, 0);
            const toasts: string[] = [];
            r.store.ui.toast = ((text: string) => void toasts.push(text)) as typeof r.store.ui.toast;
            matrixChats(r.store).refresh(r.acc, MX);
            await until(() => clearMatrixChat(r.store, r.acc, MX));
            const el = await bar(r, `${MX}?join`);
            await started(r);
            await until(() => !!shown(el));
            expect(shown(el)!.textContent).toContain("Can't join: this chat is not encrypted");
            expect(shown(el)!.querySelector('.join')).toBeNull();
            await joinRoomCall(r.store, r.acc, MX);
            expect(toasts).toEqual(["Can't join: this chat is not encrypted"]);
            expect(calls(r, 'groupcall', 'join')).toEqual([]);
            await r.stop();
        });
    });

    describe('the room first, then its call', () => {
        const wait = { ...ROOM_WAIT };
        afterEach(() => void Object.assign(ROOM_WAIT, wait));

        it('waits for a room still on its way in, and asks for the call only then', async () => {
            const r = await rig();
            ROOM_WAIT.every = 5;
            let looks = 0;
            r.answer('muc', 'is_joined', () => ++looks > 3);
            await joinRoomCall(r.store, r.acc, `${ROOM}?join`);
            expect(looks).toBe(4);
            expect(calls(r, 'groupcall', 'join').map((c) => c.a)).toEqual([{ acc: r.acc, jid: ROOM, video: false }]);
            await r.stop();
        });

        it('joins no call of a room that never lets us in, and says so', async () => {
            const r = await rig();
            Object.assign(ROOM_WAIT, { ms: 30, every: 5 });
            r.answer('muc', 'is_joined', () => false);
            const toasts: string[] = [];
            r.store.ui.toast = ((text: string) => void toasts.push(text)) as typeof r.store.ui.toast;
            await joinRoomCall(r.store, r.acc, ROOM);
            expect(calls(r, 'groupcall', 'join')).toEqual([]);
            expect(toasts).toEqual(['Could not join the call: The room did not answer.']);
            await r.stop();
        });
    });

    it('is forgotten when the account goes offline', async () => {
        const r = await rig();
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 1 });
        await until(() => roomCalls(r.store).joinable(r.acc, ROOM));
        // Offline, libtacky has no word on it: the next look reads nothing back.
        r.answer('groupcall', 'status', () => {
            throw new Error('not connected');
        });
        await r.backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r.acc, state: 'disconnected' } });
        await until(() => !roomCalls(r.store).joinable(r.acc, ROOM));
        expect(roomCalls(r.store).call(r.acc, ROOM)).toBeNull();
        await r.stop();
    });

    it("stands under the room's header in its chat view", async () => {
        const r = await rig();
        await r.store.openChat(ROOM);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = r.store;
        view.acc = r.acc;
        view.chat = r.store.state.chats.find((c) => c.jid === r.store.state.openChat) ?? null;
        expect(view.chat?.groupchat).toBeTruthy();
        view.messages = r.store.state.messages;
        document.body.appendChild(view);
        await view.updateComplete;
        const el = view.shadowRoot!.querySelector('aim-room-call-bar') as AimRoomCallBar;
        expect(el).not.toBeNull();
        await r.backend.request('mock', 'roomCall', { jid: ROOM, n: 1 });
        await until(() => roomCalls(r.store).joinable(r.acc, ROOM));
        await el.updateComplete;
        expect(shown(el)?.textContent).toContain('Group call in progress');
        await r.stop();
    });
});
