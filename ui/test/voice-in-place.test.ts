// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM, MUX_VOICE } from '../src/protocol/mock/mux.js';
import { Store } from '../src/state/store.js';
import { gridKey, groupCallGrid } from '../src/state/group-call-grid.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { mux } from '../src/state/mux.js';
import { minimizedGridCalls } from '../src/state/ongoing-calls.js';
import { placeOf, voicePlace } from '../src/state/voice-place.js';
import { selfName } from '../src/state/self-chat.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { waitUntil } from './timing.js';

/*
 * A MUX voice channel's call in place of the chat (state/voice-place.ts,
 * views/voice-place.ts): joined, its grid takes the chat's place in the
 * main pane and no sheet opens; Chat puts the channel's timeline under a
 * strip of the call and back; another chat opened, the dock's bar keeps the
 * call and brings it back; Leave leaves the chat as it was. A Muji call
 * keeps its sheet.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const STAGE = 'another.stage@mux.another.im';
const KEY = gridKey(ACC, MUX_VOICE);

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_room', { voice_chat: true });
    await waitUntil(() => store.state.chats.filter((c) => c.mux_room).length === 4);
    await mux(store).refreshChannels(ACC, MUX_ROOM);
    await muxVoice(store).resolve(ACC, MUX_VOICE);
    await muxVoice(store).resolve(ACC, STAGE);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    const root = shell.shadowRoot!;
    const chatView = () => root.querySelector('aim-chat-view')!;
    const place = () => chatView().querySelector('aim-voice-place');
    const grid = () => place()?.shadowRoot?.querySelector('aim-group-call-view') ?? null;
    const strip = () => place()?.shadowRoot?.querySelector('.strip') ?? null;
    const dockBar = () => root.querySelector('aim-call-dock')?.shadowRoot?.querySelector('aim-group-call-bar') ?? null;
    const sheets = () => store.ui.state.sheets.filter((s) => s.kind === 'groupcall');
    const redraw = async () => {
        shell.requestUpdate();
        await shell.updateComplete;
        const p = place();
        if (p) await p.updateComplete;
        const d = root.querySelector('aim-call-dock');
        if (d) {
            d.requestUpdate();
            await d.updateComplete;
        }
    };
    const until = (done: () => boolean) =>
        waitUntil(() => {
            void redraw();
            return done();
        });
    const open = (jid: string) => store.state.openChat.toLowerCase().replace('?join', '') === jid;
    return { store, shell, chatView, place, grid, strip, dockBar, sheets, until, open };
}

describe("a voice channel's call in place of the chat", () => {
    it('joins into the main pane: the grid where the timeline was, the channel chat open, no sheet', async () => {
        const w = await world();
        expect(placeOf(w.store)).not.toBeNull();
        await muxVoice(w.store).join(ACC, MUX_VOICE, MUX_ROOM);
        await w.until(() => groupCallGrid(w.store).call(KEY)?.phase === 'live' && w.open(MUX_VOICE) && !!w.grid());
        expect(w.sheets()).toEqual([]);
        expect(voicePlace(w.store).view).toBe('call');
        expect(w.chatView().hasAttribute('in-call')).toBe(true);
        expect(w.place()!.getAttribute('slot')).toBe('top');
        expect(w.place()!.getAttribute('view')).toBe('call');
        // On screen: no bar for it in the dock.
        expect(minimizedGridCalls(w.store)).toEqual([]);
        expect(w.dockBar()).toBeNull();
    });

    it("Chat: the strip over the channel's timeline, faces, Mute, Deafen, Leave; expand brings the grid back", async () => {
        const w = await world();
        await muxVoice(w.store).join(ACC, MUX_VOICE, MUX_ROOM);
        await w.until(() => !!w.grid()?.shadowRoot?.querySelector('.controls [data-action="chat"]'));
        // Our own tile says "You", its picture's initial is from our name, not a "Y" (issue #250 K139).
        const own = w.grid()!.shadowRoot!.querySelector('aim-call-tile[data-tile="self"]') as HTMLElement & { updateComplete: Promise<unknown> };
        await own.updateComplete;
        expect(own.shadowRoot!.querySelector('.name .text')!.textContent).toBe('You');
        expect((own.shadowRoot!.querySelector('aim-avatar') as unknown as { name: string }).name).toBe(selfName(w.store, ACC));
        w.grid()!.shadowRoot!.querySelector<HTMLButtonElement>('.controls [data-action="chat"]')!.click();
        await w.until(() => !!w.strip());
        expect(voicePlace(w.store).view).toBe('chat');
        expect(w.chatView().hasAttribute('in-call')).toBe(false);
        expect(w.grid()).toBeNull();
        expect(w.sheets()).toEqual([]);
        expect(w.open(MUX_VOICE)).toBe(true);
        const s = w.strip()!;
        expect([...s.querySelectorAll('.quick button')].map((b) => (b as HTMLElement).dataset.action)).toEqual(['mute', 'deafen', 'leave', 'expand']);
        // Us and the three in the channel.
        await w.until(() => (w.strip()?.querySelectorAll('.face').length ?? 0) === 4);
        const me = w.strip()!.querySelector('.face[data-face="self"]')!;
        expect(me.getAttribute('title')).toBe('You');
        expect((me.querySelector('aim-avatar') as unknown as { name: string }).name).toBe(selfName(w.store, ACC));
        expect(w.strip()!.querySelector('.name')!.textContent).toBe('Voice');
        w.strip()!.querySelector<HTMLButtonElement>('[data-action="mute"]')!.click();
        await w.until(() => groupCallGrid(w.store).call(KEY)?.muted === true);
        w.strip()!.querySelector<HTMLButtonElement>('[data-action="expand"]')!.click();
        await w.until(() => !!w.grid() && !w.strip());
        expect(voicePlace(w.store).view).toBe('call');
        expect(w.chatView().hasAttribute('in-call')).toBe(true);
    });

    it('another chat opened: that chat as ever, the call in the bar; a tap on the bar brings it back in place', async () => {
        const w = await world();
        await muxVoice(w.store).join(ACC, MUX_VOICE, MUX_ROOM);
        await w.until(() => !!w.grid() && groupCallGrid(w.store).call(KEY)?.phase === 'live');
        await w.store.openChat(PAVEL);
        await w.until(() => !w.place() && !!w.dockBar());
        expect(voicePlace(w.store).view).toBe('away');
        expect(w.chatView().hasAttribute('in-call')).toBe(false);
        expect(w.sheets()).toEqual([]);
        expect(groupCallGrid(w.store).call(KEY)?.phase).toBe('live');
        await w.until(() => !!w.dockBar()?.shadowRoot?.querySelector('.restore'));
        w.dockBar()!.shadowRoot!.querySelector<HTMLButtonElement>('.restore')!.click();
        await w.until(() => w.open(MUX_VOICE) && !!w.grid() && !w.dockBar());
        expect(voicePlace(w.store).view).toBe('call');
        expect(w.sheets()).toEqual([]);
    });

    it("Leave: out of the call, the channel's chat as it was", async () => {
        const w = await world();
        await muxVoice(w.store).join(ACC, MUX_VOICE, MUX_ROOM);
        await w.until(() => !!w.grid()?.shadowRoot?.querySelector('.controls [data-action="chat"]'));
        w.grid()!.shadowRoot!.querySelector<HTMLButtonElement>('.controls [data-action="chat"]')!.click();
        await w.until(() => !!w.strip()?.querySelector('[data-action="leave"]'));
        w.strip()!.querySelector<HTMLButtonElement>('[data-action="leave"]')!.click();
        await w.until(() => !groupCallGrid(w.store).keys().length && !w.place());
        expect(voicePlace(w.store).key).toBe('');
        expect(w.chatView().hasAttribute('in-call')).toBe(false);
        expect(w.open(MUX_VOICE)).toBe(true);
        expect(w.dockBar()).toBeNull();
    });

    it("a channel without a chat is drawn in its room's chat, Chat toggling to the room's timeline", async () => {
        const w = await world();
        await muxVoice(w.store).join(ACC, STAGE, MUX_ROOM);
        await w.until(() => w.open(MUX_ROOM) && !!w.grid());
        expect(w.sheets()).toEqual([]);
        await w.until(() => !!w.grid()?.shadowRoot?.querySelector('.controls [data-action="chat"]'));
        w.grid()!.shadowRoot!.querySelector<HTMLButtonElement>('.controls [data-action="chat"]')!.click();
        await w.until(() => !!w.strip());
        expect(w.open(MUX_ROOM)).toBe(true);
    });

    it('leaves a Muji call its sheet', async () => {
        const w = await world();
        w.store.backend.notify('mock', 'groupCall', { chat: 'tacky@conference.another.im', n: 3 });
        await w.until(() => w.sheets().length === 1);
        expect(w.place()).toBeNull();
        expect(voicePlace(w.store).key).toBe('');
    });
});
