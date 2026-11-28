// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { FUTURE_CHANNEL, FUTURE_NS, KEYS_CHANNEL, MLS_CHANNEL, OPS_CHANNEL } from '../src/protocol/mock/mls.js';
import { MLS1_NS, featuresOfRefusal, refusalRequires, requiresMls, safetyCode } from '../src/protocol/mls-channel.js';
import { JOIN_RETRIES, joinErrorText, mlsChannels } from '../src/state/mls-channels.js';
import { mux } from '../src/state/mux.js';
import { MucRoom } from '../src/state/muc-room.js';
import { joinFailure } from '../src/state/chat-actions.js';
import '../src/views/features.js';
import { byPerson, filledFromLine, mlsComposerNote, mlsLockButton, mlsNoticeText } from '../src/views/mls-channel.js';
import type { AimMlsChannel } from '../src/views/mls-channel.js';
import type { AimMuxAccess, AimMuxChannelNew, AimMuxRoom } from '../src/views/mux.js';
import type { AimRoomSheet } from '../src/views/room-sheet.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import { serviceText } from '../src/views/rows/service-row.js';
import { composerGate } from '../src/views/composer-gates.js';
import { connLanded, waitUntil } from './timing.js';

/*
 * MLS channels in the app (https://ns.another.im/mls/1, mux-mls-1.md;
 * mls-addendum.md): the adapter's join by external commit with its
 * silent retries, the states the page draws, the composer's gate, the
 * notice rows, the devices sheet with the OMEMO trust, turning MLS on,
 * a new MLS channel, and the legacy refusal -- against the mock (mock/mls.ts).
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

/** Per world, its store and whether the mock's boot `connected`s have landed (timing.ts connLanded). */
const worlds = new WeakMap<Backend, { store: Store; connected: () => boolean }>();

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    const connected = connLanded(backend, ACC, false);
    await backend.start();
    const store = new Store(backend);
    worlds.set(backend, { store, connected });
    await store.begin();
    return { transport, backend, store };
}

async function mount<T extends HTMLElement & { updateComplete: Promise<boolean> }>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T;
    Object.assign(el, props);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function channelRow(store: Store): ChatEntry | undefined {
    return store.state.chats.find((c) => c.jid === MLS_CHANNEL);
}

async function mlsWorld(args: Record<string, unknown> = {}) {
    const w = await world();
    w.backend.notify('mock', 'mls_channel', { state: 'ready', ...args });
    await waitUntil(() => requiresMls(channelRow(w.store)));
    return w;
}

function gateText(store: Store, chat: ChatEntry): string {
    const tpl = composerGate({ store, acc: ACC, chat, messages: [] });
    if (!tpl) return '';
    const host = document.createElement('div');
    render(tpl, host);
    return host.textContent!.replace(/\s+/g, ' ').trim();
}

function noteText(store: Store, chat: ChatEntry): string {
    const host = document.createElement('div');
    render(mlsComposerNote(store, ACC, chat), host);
    return host.textContent!.replace(/\s+/g, ' ').trim();
}

/**
 * A `<ChannelStatus>` as libtacky sends one, the mock's own state left as
 * it was: so only once the boot's `connected`s have landed and the page
 * holds the status it read after them. Sent before, the status read again
 * at a late `connected` (state/mls-channels.ts forgets them all there), or
 * one still on its way, puts the mock's older state back over it -- on a
 * quiet machine a short test is over before the mock's 400 ms, on a loaded
 * one or under V8's coverage it lands in the middle (R1's cov-ui,
 * 2026-11-27: "one spinner per channel" waited 10 s for a ready that had
 * been put back to verifying).
 */
async function status(backend: Backend, jid: string, st: Record<string, unknown>): Promise<void> {
    const w = worlds.get(backend)!;
    await waitUntil(() => w.connected() && mlsChannels(w.store).status(ACC, jid) !== null);
    backend.notify('mock', 'emit', { module: 'mls', name: 'ChannelStatus', args: { acc: ACC, jid, ...st } });
}

type Ask = { type: string; title: string; text?: string; confirm: string; resolve: (ok: boolean) => void } | null;

describe('MLS channel states', () => {
    it('is ready with every device vouched: a padlock in the header, nothing in front of the composer', async () => {
        const { store } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(gateText(store, channelRow(store)!)).toBe('');
        const host = document.createElement('div');
        render(mlsLockButton(store, ACC, channelRow(store)!), host);
        const b = host.querySelector<HTMLButtonElement>('button.mls-lock')!;
        expect(b.dataset.mls).toBe('ready');
        expect(b.title).toBe('End-to-end encrypted (MLS)');
        b.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mls-channel', props: { acc: ACC, jid: MLS_CHANNEL } });
    });

    it('stops sending while an unvouched device is in the group, and says so', async () => {
        const { store } = await mlsWorld({ state: 'compromised' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'compromised');
        expect(gateText(store, channelRow(store)!)).toBe('Sending paused: an unverified device is here. Review devices…');
    });

    it('needs an app with MLS in a build without it, and joins nothing', async () => {
        const { store } = await mlsWorld({ state: 'joining', available: false });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'unsupported');
        expect(gateText(store, channelRow(store)!)).toBe('Needs an app with MLS.');
    });

    it('offers Join on a channel not joined (state none), and joins it on open', async () => {
        const { store } = await mlsWorld({ state: 'none' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'none');
        expect(gateText(store, channelRow(store)!)).toBe('Not joined Join');
        expect(m.wantsJoin(ACC, MLS_CHANNEL)).toBe(true);
        await mux(store).openChannel(ACC, MLS_CHANNEL);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
    });

    it('checks the devices as long as it takes: a quiet line over the composer, never an error, ready by itself', async () => {
        const { backend, store, transport } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(noteText(store, channelRow(store)!)).toBe('');
        // A member's key still fetched: unvouched counts it, and that is no compromise.
        await status(backend, MLS_CHANNEL, { state: 'verifying', unvouched: 1 });
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'verifying');
        // The composer stays (what is sent waits in libtacky and goes by itself); one quiet line over it.
        expect(gateText(store, channelRow(store)!)).toBe('');
        expect(noteText(store, channelRow(store)!)).toBe('Checking devices…');
        expect(m.senderTrust(ACC, MLS_CHANNEL, { is_outgoing: true })).toBe('trusted');
        expect(m.wantsJoin(ACC, MLS_CHANNEL)).toBe(false);
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module}.${method}`);
            send(frame);
        };
        // Minutes go by (libtacky tries the fetch again at 30 s, 1, 2, 4 … 10 min): still checking, no error, nothing asked.
        vi.useFakeTimers();
        try {
            vi.advanceTimersByTime(15 * 60_000);
        } finally {
            vi.useRealTimers();
        }
        expect(m.view(ACC, channelRow(store))).toBe('verifying');
        expect(gateText(store, channelRow(store)!)).toBe('');
        expect(noteText(store, channelRow(store)!)).toBe('Checking devices…');
        expect(asked.filter((x) => x.startsWith('mls.channel_join') || x.startsWith('mls.channel_leave'))).toEqual([]);
        // Then ready with no word from the user: the line goes.
        await status(backend, MLS_CHANNEL, { state: 'ready', unvouched: 0 });
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(noteText(store, channelRow(store)!)).toBe('');
    });

    it('takes compromised from the state alone: Review devices while unvouched lingers, ready again when the state says so', async () => {
        const { backend, store } = await mlsWorld({ state: 'compromised' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'compromised');
        expect(m.senderTrust(ACC, MLS_CHANNEL, { is_outgoing: true })).toBe('untrusted');
        // The service's removal is paced: the state moves on before the count does.
        await status(backend, MLS_CHANNEL, { state: 'ready', unvouched: 1 });
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(gateText(store, channelRow(store)!)).toBe('');
        expect(m.senderTrust(ACC, MLS_CHANNEL, { is_outgoing: true })).toBe('trusted');
    });

    it("pauses for a device our own trust declines, with Review and no Remove", async () => {
        const { store } = await mlsWorld({ state: 'untrusted' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'untrusted');
        expect(gateText(store, channelRow(store)!)).toBe("Sending paused: a device you don't trust is here. Review devices…");
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('.person[data-jid="mira@example.org"] .device');
        });
        // The device is vouched: its trust is ours to change, nothing to remove.
        expect(root.querySelector('.remove')).toBeNull();
        expect(root.querySelector('.person[data-jid="mira@example.org"] .device .trust')).not.toBeNull();
    });

    it('locks a channel whose encryption the owner turned off: one question, then without encryption', async () => {
        const { store } = await mlsWorld({ state: 'locked', lock: 'off' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'locked');
        expect(gateText(store, channelRow(store)!)).toBe('The owner turned encryption off. Messages here would no longer be end-to-end encrypted. Use without encryption');
        const host = document.createElement('div');
        render(composerGate({ store, acc: ACC, chat: channelRow(store)!, messages: [] })!, host);
        host.querySelector<HTMLButtonElement>('.unlock')!.click();
        await waitUntil(() => !!store.ui.state.dialog);
        (store.ui.state.dialog as unknown as { resolve: (ok: boolean) => void }).resolve(true);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'off');
    });

    it('locks a channel whose group was replaced: Join the new group, no question', async () => {
        const { store } = await mlsWorld({ state: 'locked', lock: 'regroup' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'locked');
        expect(gateText(store, channelRow(store)!)).toBe("This channel's encryption was reset. Join the new group");
        const host = document.createElement('div');
        render(composerGate({ store, acc: ACC, chat: channelRow(store)!, messages: [] })!, host);
        host.querySelector<HTMLButtonElement>('.unlock')!.click();
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(store.ui.state.dialog).toBeFalsy();
    });

    // interop #57 (12:41): "3 people · 5 devices" 30 s after a member left. The
    // page follows each <ChannelStatus>; libtacky 1.3.0-rc6 said none for a
    // commit that left the channel ready (fixed since, 7ec7f133), and the
    // service commits a leave only on its 30 s commit-needed hint.
    it("follows a member's leave on the Encryption sheet once the status says it, the channel ready throughout", async () => {
        const { backend, store } = await mlsWorld();
        await waitUntil(() => mlsChannels(store).view(ACC, channelRow(store)) === 'ready');
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const counts = () => el.shadowRoot!.querySelector('.counts')?.textContent?.trim();
        await status(backend, MLS_CHANNEL, { state: 'ready', epoch: 9, people: 3, devices: 5 });
        await waitUntil(() => counts() === '3 people · 5 devices');
        await status(backend, MLS_CHANNEL, { state: 'ready', epoch: 10, people: 2, devices: 4 });
        await waitUntil(() => counts() === '2 people · 4 devices');
    });

    it('shows the safety code: the epoch authenticator in four groups, with the epoch', async () => {
        expect(safetyCode('7f3a9c2e41b80d65ee19a4c7302f58bd')).toBe('7f3a 9c2e 41b8 0d65');
        const { store } = await mlsWorld();
        await waitUntil(() => mlsChannels(store).view(ACC, channelRow(store)) === 'ready');
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('.safety .code');
        });
        expect(root.querySelector('.safety .code')!.textContent).toBe('7f3a 9c2e 41b8 0d65');
        expect(root.querySelector('.safety .caption')!.textContent).toBe('Compare with others in the channel. Epoch 18.');
    });

    it('leaves a removed channel removed: opening it joins nothing', async () => {
        const { store } = await mlsWorld({ state: 'removed' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'removed');
        expect(m.wantsJoin(ACC, MLS_CHANNEL)).toBe(false);
    });

    it("offers only Leave and Join again when the service itself is at fault, and removes no device", async () => {
        const { store } = await mlsWorld({ state: 'refused' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'refused');
        expect(gateText(store, channelRow(store)!)).toBe("The channel's server broke the rules. Sending stopped. Leave Join again");
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('.person').length > 0;
        });
        expect(root.querySelector('.remove')).toBeNull();
        expect([...root.querySelectorAll('.actions .btn')].map((b) => b.textContent!.trim())).toEqual(['Leave', 'Join again']);
        root.querySelector<HTMLButtonElement>('.actions .leave')!.click();
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'left');
    });

    it('says a removal and a leave, with Join again after a leave', async () => {
        const removed = await mlsWorld({ state: 'removed' });
        await waitUntil(() => mlsChannels(removed.store).view(ACC, channelRow(removed.store)) === 'removed');
        expect(gateText(removed.store, channelRow(removed.store)!)).toBe('You were removed from this channel.');
        const left = await mlsWorld({ state: 'left' });
        await waitUntil(() => mlsChannels(left.store).view(ACC, channelRow(left.store)) === 'left');
        expect(gateText(left.store, channelRow(left.store)!)).toBe('You left this channel. Join again');
    });
});

describe('joining an MLS channel', () => {
    it('never joins a channel again by itself while its status is not read, nor right after a leave', async () => {
        const { backend, store, transport } = await mlsWorld({ state: 'left' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'left');
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module}.${method}`);
            send(frame);
        };
        const joins = () => asked.filter((x) => x === 'mls.channel_join');
        // A reconnect forgets every status: unknown is no reason to join.
        expect(m.wantsJoin(ACC, MLS_CHANNEL)).toBe(false);
        // Heard after the adapter's own listener, which forgets the statuses.
        let cleared = false;
        const off = backend.on('conn', 'State', () => void (cleared = true));
        backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: ACC, state: 'connected' } });
        await waitUntil(() => cleared);
        off();
        await mux(store).openChannel(ACC, MLS_CHANNEL);
        await waitUntil(() => asked.includes('mls.channel_status'));
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'left');
        expect(joins()).toEqual([]);
        // Join again (the user's), then Leave: left at once, and the next open joins nothing.
        expect(await m.join(ACC, MLS_CHANNEL)).toBe('');
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        expect(await m.leave(ACC, MLS_CHANNEL)).toBe('');
        expect(m.status(ACC, MLS_CHANNEL)?.state).toBe('left');
        await mux(store).openChannel(ACC, MLS_CHANNEL);
        expect(joins()).toEqual(['mls.channel_join']);
    });

    it('tries a join that lost the epoch race again without a word', async () => {
        const { store } = await mlsWorld({ state: 'joining', conflicts: JOIN_RETRIES });
        const m = mlsChannels(store);
        expect(await m.join(ACC, MLS_CHANNEL)).toBe('');
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
    });

    it('says a join that kept losing in a few words', async () => {
        const { store } = await mlsWorld({ state: 'joining', conflicts: JOIN_RETRIES + 1 });
        const m = mlsChannels(store);
        expect(await m.join(ACC, MLS_CHANNEL)).toBe('The channel is busy. Try again.');
        expect(m.view(ACC, channelRow(store))).toBe('failed');
    });

    it('puts the refusals in short words', () => {
        expect(joinErrorText('forbidden: no view')).toBe("You can't see this channel.");
        // The service's rate, refused after libtacky's paced retries (minutes): busy, not broken.
        expect(joinErrorText('resource-constraint')).toBe('The channel is busy. Try again.');
        expect(joinErrorText('The channel did not take the join (resource-constraint)')).toBe('The channel is busy. Try again.');
        expect(joinErrorText('something else entirely, at length')).toBe("Couldn't join the encrypted channel.");
    });

    it('says a failed join from the service\'s rate as busy, with Try again asking channel_join', async () => {
        const { backend, store, transport } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        // Six paced retries later (minutes), libtacky gives up in the service's words.
        await status(backend, MLS_CHANNEL, { state: 'failed', error: 'The channel did not take the join (resource-constraint)' });
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'failed');
        expect(gateText(store, channelRow(store)!)).toBe("Couldn't join the encrypted channel. Try again");
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        expect(root.querySelector('.error')!.textContent).toBe('The channel is busy. Try again.');
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module}.${method}`);
            send(frame);
        };
        const again = root.querySelector<HTMLButtonElement>('.actions .rejoin')!;
        expect(again.textContent!.trim()).toBe('Try again');
        again.click();
        await waitUntil(() => asked.includes('mls.channel_join'));
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
    });

    it('shows each MLS channel of a room on its own way in, not one spinner for the room', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mls_channel', { state: 'ready', paced: true });
        await waitUntil(() => requiresMls(channelRow(store)));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        const li = (jid: string) => root.querySelector<HTMLElement>(`li[data-jid="${jid}"]`);
        const line = (jid: string) => li(jid)?.querySelector('.mls-way')?.textContent ?? '';
        await waitUntil(() => {
            el.requestUpdate();
            return li(OPS_CHANNEL)?.dataset.mls === 'verifying' && li(KEYS_CHANNEL)?.dataset.mls === 'joining' && li(MLS_CHANNEL)?.dataset.mls === 'ready';
        });
        expect(line(OPS_CHANNEL)).toBe('Checking devices…');
        expect(line(KEYS_CHANNEL)).toBe('Joining…');
        expect(line(MLS_CHANNEL)).toBe('');
        expect(li(KEYS_CHANNEL)!.querySelector('.mls-glyph')!.getAttribute('title')).toBe('Joining…');
        expect(li(MLS_CHANNEL)!.querySelector('.mls-glyph')!.getAttribute('title')).toBe('Encrypted channel');
        // Every channel still opens; nothing stands for the whole room.
        expect(root.querySelector('.spinner')).toBeNull();
        expect(li(KEYS_CHANNEL)!.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(false);
        // The first one through: its line goes, the next keeps its own.
        await status(backend, OPS_CHANNEL, { state: 'ready', unvouched: 0 });
        await waitUntil(() => {
            el.requestUpdate();
            return li(OPS_CHANNEL)?.dataset.mls === 'ready';
        });
        expect(line(OPS_CHANNEL)).toBe('');
        expect(line(KEYS_CHANNEL)).toBe('Joining…');
    });

    it('opens an MLS channel by its group, never by a XEP-0045 join', async () => {
        const { store, transport } = await mlsWorld({ state: 'none' });
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module}.${method}`);
            send(frame);
        };
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await mux(store).openChannel(ACC, MLS_CHANNEL);
        await waitUntil(() => asked.includes('mls.channel_join'));
        expect(asked).not.toContain('muc.join');
    });

    it('words the service refusing a join with <requires/>: the feature by name, else a newer app', () => {
        const row = (over: Partial<ChatEntry>) =>
            ({ jid: 'x.y@mux.example', groupchat: true, autojoin: true, last_activity: 0, unread: 0, unread_mentions: 0, approved: true, groups: [], room_state: 'error', room_error: 'not-acceptable', ...over }) as ChatEntry;
        // libtacky's words: missing_features (mux join) and no_muc_face (muc join), a feature var per line after the word.
        expect(featuresOfRefusal(`missing_features\n${MLS1_NS}`)).toEqual([MLS1_NS]);
        expect(featuresOfRefusal(`no_muc_face\n${FUTURE_NS}`)).toEqual([FUTURE_NS]);
        expect(joinFailure(row({ room_reason: `no_muc_face\n${MLS1_NS}` }))).toBe('Needs an app with MLS.');
        expect(joinFailure(row({ room_reason: `missing_features\n${FUTURE_NS}` }))).toBe('Needs a newer app.');
        // A service that says it in words only.
        expect(joinFailure(row({ room_reason: 'needs a client with MLS' }))).toBe('Needs an app with MLS.');
        expect(refusalRequires(row({ room_error: 'forbidden' }))).toBeNull();
    });

    it('dims a channel requiring what this app lacks on the room page, and never opens or joins it', async () => {
        const { backend, store, transport } = await world();
        backend.notify('mock', 'mls_channel', { state: 'joining', available: false, unknown: true });
        await waitUntil(() => requiresMls(channelRow(store)));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        await waitUntil(() => mlsChannels(store).available(ACC) === false);
        const el = await mount<AimMuxRoom>('aim-mux-room', { store, acc: ACC, jid: MUX_ROOM });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector(`li[data-jid="${FUTURE_CHANNEL}"]`);
        });
        const future = root.querySelector(`li[data-jid="${FUTURE_CHANNEL}"]`)!;
        const core = root.querySelector(`li[data-jid="${MLS_CHANNEL}"]`)!;
        expect(future.classList.contains('needs')).toBe(true);
        expect(future.querySelector('.l2')!.textContent).toBe('Needs a newer app.');
        expect(core.querySelector('.l2')!.textContent).toBe('Needs an app with MLS.');
        expect(future.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(true);
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module}.${method}`);
            send(frame);
        };
        await mux(store).openChannel(ACC, FUTURE_CHANNEL);
        await mux(store).openChannel(ACC, MLS_CHANNEL);
        expect(asked.filter((x) => x === 'muc.join' || x === 'mls.channel_join' || x === 'bookmarks.add')).toEqual([]);
        expect(store.state.openChat).not.toBe(FUTURE_CHANNEL);
    });
});

describe('notice rows and filled-in history', () => {
    const notice = (kind: string, extra: Partial<Message['content']> = {}): Message =>
        ({ timestamp: 1, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'mls_channel', kind, ...extra } }) as Message;

    it('says history since we joined, and who turned encryption on', () => {
        expect(serviceText(notice('joined'), '', false)).toBe('History since you joined');
        // libtacky names the holder's device there: a member, by no name.
        expect(filledFromLine(undefined, '1837462')).toBe('Filled in from a member');
        expect(serviceText(notice('enabled', { by: 'pavel@another.im' }), 'Pavel', false)).toBe('Pavel turned on encryption');
        expect(mlsNoticeText(notice('enabled'), '', true)).toBe('You turned on encryption');
        // Interop #57 (run 113654): `by` is an occupant id; the nick libtacky resolved names them, ours reads "You".
        expect(serviceText(notice('enabled', { by: 't-FxzqjBeTRv4IvQydhW_nWC', nick: 'ai3a' }), '', false)).toBe('ai3a turned on encryption');
        expect(serviceText(notice('enabled', { by: 't-FxzqjBeTRv4IvQydhW_nWC', nick: '' }), '', false)).toBe('Encryption turned on');
        expect(serviceText(notice('enabled', { by: 'JXRuPdZYjiRI8tpTGNjldQeu', nick: 'vm-aim', own: true }), '', false)).toBe('You turned on encryption');
        expect(serviceText(notice('disabled', { by: 'JXRuPdZYjiRI8tpTGNjldQeu', own: true }), '', false)).toBe('You turned off encryption');
        expect(serviceText(notice('locked', { reason: 'off' }), '', false)).toBe('The owner turned encryption off');
        expect(serviceText(notice('locked', { reason: 'regroup' }), '', false)).toBe("This channel's encryption was reset");
        expect(serviceText(notice('refused', { reason: 'a commit it should have refused' }), '', false)).toBe('Sending stopped: a commit it should have refused');
    });

    it('marks the rows a member filled in, and judges senders by the group', async () => {
        const { store } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => !!m.members(ACC, MLS_CHANNEL));
        expect(m.senderTrust(ACC, MLS_CHANNEL, { is_outgoing: false, sender_fp: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f' })).toBe('verified');
        expect(m.senderTrust(ACC, MLS_CHANNEL, { is_outgoing: false, sender_fp: '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211' })).toBe('undecided');
    });
});

describe('the channel sheet', () => {
    it("lists every member's devices, ours first, Verify for the ones not verified", () => {
        const out = byPerson(
            [
                { jid: 'zed@x', device: 1, fingerprint: 'a', trust: 'trusted', vouched: true },
                { jid: ACC, device: 2, fingerprint: 'b', trust: 'own', vouched: true },
                { jid: 'bob@x', device: 3, fingerprint: 'c', trust: 'undecided', vouched: true },
            ],
            ACC,
        );
        expect(out.map(([j]) => j)).toEqual([ACC, 'bob@x', 'zed@x']);
    });

    it('shows the state, the history rule and an unvouched device to remove', async () => {
        const { store } = await mlsWorld({ state: 'compromised' });
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'compromised');
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return root.querySelectorAll('.person').length === 4;
        });
        expect(root.querySelector('.state-line')!.textContent).toBe('Unverified device in this channel');
        expect(root.querySelector('.since')!.textContent).toBe('History since you joined');
        expect(root.querySelector('.from-members')!.textContent).toBe('Older messages come from verified members.');
        // Mira's device is undecided: Verify… on her; Pavel's is verified: none.
        expect(root.querySelector('.person[data-jid="mira@example.org"] .verify')).not.toBeNull();
        expect(root.querySelector('.person[data-jid="pavel@another.im"] .verify')).toBeNull();
        const bad = root.querySelector('.person[data-jid="mallory@example.net"] .device--unvouched')!;
        expect(bad.querySelector('.unvouched')!.textContent).toContain('Not vouched');
        bad.querySelector<HTMLButtonElement>('.remove')!.click();
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
    });

    it("lets the owner turn the members' history off", async () => {
        const { store } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => m.status(ACC, MLS_CHANNEL)?.history_from_members === true);
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('input.history-from-members');
        });
        const box = root.querySelector<HTMLInputElement>('input.history-from-members')!;
        box.checked = false;
        box.dispatchEvent(new Event('change'));
        await waitUntil(() => m.status(ACC, MLS_CHANNEL)?.history_from_members === false);
    });
});

describe('inviting into an MLS channel', () => {
    it('invites from the chat (people picker) by a direct invitation alone: no XEP-0045 grant or relayed invite to a MUX channel (lane MJ)', async () => {
        const { store, transport } = await mlsWorld();
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const asked: Array<[string, string, Record<string, unknown>]> = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method, args] = frame as unknown as [string, string, Record<string, unknown>];
            asked.push([module, method, args]);
            send(frame);
        };
        const muc = new MucRoom(store, ACC, MLS_CHANNEL);
        const out = await muc.inviteAll(['vx@rxtx.cx']);
        muc.dispose();
        expect(out.sent).toEqual(['vx@rxtx.cx']);
        await waitUntil(() => asked.some(([mod, meth]) => mod === 'muc' && meth === 'direct_invite'));
        expect(asked.find(([mod, meth]) => mod === 'muc' && meth === 'direct_invite')![2]).toMatchObject({ acc: ACC, jid: MLS_CHANNEL, to: 'vx@rxtx.cx' });
        expect(asked.filter(([mod, meth]) => mod === 'muc' && ['affiliation', 'invite', 'room_info', 'get_list'].includes(meth))).toEqual([]);
    });

    it('brings someone in by an invitation only: Invite… sends mls channel_invite to the address typed', async () => {
        const { store, transport } = await mlsWorld();
        const m = mlsChannels(store);
        await waitUntil(() => m.view(ACC, channelRow(store)) === 'ready');
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const asked: Array<[string, string, Record<string, unknown>]> = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method, args] = frame as unknown as [string, string, Record<string, unknown>];
            asked.push([module, method, args]);
            send(frame);
        };
        const el = await mount<AimMlsChannel>('aim-mls-channel', { store, acc: ACC, jid: MLS_CHANNEL });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('.invite');
        });
        // No way to add a person or a device by their key packages: the invitation is the way in.
        expect(root.querySelector('.add-device, .add-people')).toBeNull();
        root.querySelector<HTMLButtonElement>('.invite')!.click();
        await waitUntil(() => !!store.ui.state.dialog);
        (store.ui.state.dialog as unknown as { resolve: (v: string | null) => void }).resolve('kalev@another.im');
        await waitUntil(() => asked.some(([mod, meth]) => mod === 'mls' && meth === 'channel_invite'));
        expect(asked.find(([mod, meth]) => mod === 'mls' && meth === 'channel_invite')![2]).toMatchObject({ acc: ACC, jid: MLS_CHANNEL, to: 'kalev@another.im' });
    });
});

describe('turning MLS on and a new MLS channel', () => {
    it('asks once, then turns MLS on for a channel', async () => {
        const { backend, store } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const ch = 'another.dev@mux.another.im';
        const m = mlsChannels(store);
        await waitUntil(() => m.available(ACC) === true);
        const el = await mount<AimMuxAccess>('aim-mux-access', { store, acc: ACC, jid: MUX_ROOM, channel: ch, channelName: 'dev' });
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector('.mls-enable'));
        root.querySelector<HTMLButtonElement>('.mls-enable')!.click();
        await waitUntil(() => !!store.ui.state.dialog);
        const ask = store.ui.state.dialog as unknown as Ask;
        expect(ask!.title).toBe('Turn on encryption');
        expect(ask!.text).toBe('Apps without MLS will leave dev and can’t join it again.');
        ask!.resolve(true);
        await waitUntil(() => requiresMls(mux(store).channel(ACC, MUX_ROOM, ch)));
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('.mls-on');
        });
    });

    it("offers MLS for a new room's channels under Advanced on a MUX service, and makes every text channel but the lobby MLS", async () => {
        const { store, transport } = await world();
        const el = await mount<AimRoomSheet>('aim-room-sheet', { store, acc: ACC, mode: 'create' });
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.advanced')!.click();
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('select.template') && mlsChannels(store).available(ACC) === true;
        });
        // The lobby alone (a private group): nothing to encrypt, no tick.
        await el.updateComplete;
        expect(root.querySelector('input.mls')).toBeNull();
        const name = root.querySelector<HTMLInputElement>('#create-room-name')!;
        name.value = 'Key club';
        name.dispatchEvent(new Event('input'));
        const tpl = root.querySelector<HTMLSelectElement>('select.template')!;
        tpl.value = 'community';
        tpl.dispatchEvent(new Event('change'));
        await el.updateComplete;
        const tick = root.querySelector<HTMLInputElement>('input.mls')!;
        expect(tick.closest('label')!.textContent!.trim()).toBe('End-to-end encrypted (MLS)');
        tick.checked = true;
        tick.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(root.querySelector('.mls-hint')!.textContent).toBe('Only apps with MLS can join. History since joining.');
        const asked: Array<Record<string, unknown>> = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method, args] = frame as unknown as [string, string, Record<string, unknown>];
            if (module === 'mls' && method === 'channel_enable') asked.push(args);
            send(frame);
        };
        root.querySelector<HTMLFormElement>('#create-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => store.ui.state.sheets.some((x) => x.kind === 'mux-room'));
        const room = String(store.ui.state.sheets.find((x) => x.kind === 'mux-room')!.props.jid);
        const slug = room.split('@')[0];
        expect(asked.map((a) => a.jid).sort()).toEqual([`${slug}.announcements@mux.another.im`, `${slug}.random@mux.another.im`]);
        expect(asked.every((a) => a.on === 1)).toBe(true);
        await waitUntil(() => (mux(store).channels(ACC, room) ?? []).filter((c) => requiresMls(c)).length === 2);
        expect(requiresMls(mux(store).channel(ACC, room, room))).toBe(false);
        // Each one's group joined by the maker's device at once (lane MC): never left to a room join.
        const m = mlsChannels(store);
        for (const ch of [`${slug}.announcements@mux.another.im`, `${slug}.random@mux.another.im`])
            await waitUntil(() => m.status(ACC, ch)?.state === 'ready');
    });

    it('makes a new channel MLS when ticked, and joins its group', async () => {
        const { backend, store, transport } = await world();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const m = mlsChannels(store);
        await waitUntil(() => m.available(ACC) === true);
        const el = await mount<AimMuxChannelNew>('aim-mux-channel-new', { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        const root = el.shadowRoot!;
        await waitUntil(() => {
            el.requestUpdate();
            return !!root.querySelector('input.mls');
        });
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'vault';
        name.dispatchEvent(new Event('input'));
        const box = root.querySelector<HTMLInputElement>('input.mls')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(root.querySelector('.mls-hint')!.textContent).toBe('Only apps with MLS can join. History since joining.');
        const asked: Array<Record<string, unknown>> = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method, args] = frame as unknown as [string, string, Record<string, unknown>];
            if ((module === 'muc' && method === 'join') || (module === 'bookmarks' && method === 'item')) asked.push(args);
            send(frame);
        };
        root.querySelector<HTMLFormElement>('form')!.requestSubmit();
        await waitUntil(() => requiresMls(mux(store).channel(ACC, MUX_ROOM, 'another.vault@mux.another.im')));
        expect(mux(store).channel(ACC, MUX_ROOM, 'another.vault@mux.another.im')!.requires).toEqual([MLS1_NS]);
        // Its maker joins its group at once, never as a room (lane MC: nobody joined a new MLS
        // channel, so no row showed it, and a room join was refused as if for the nick).
        const ch = 'another.vault@mux.another.im';
        await waitUntil(() => m.status(ACC, ch)?.state === 'ready');
        await waitUntil(() => store.state.chats.some((c) => c.jid === ch));
        expect(asked.filter((a) => String(a.jid ?? '').startsWith(ch))).toEqual([]);
    });

    it('an MLS channel whose bookmark holds an old refusal shows its own gate, never the nick one', async () => {
        const { store } = await mlsWorld();
        await waitUntil(() => store.state.connState[ACC] === 'connected');
        const row = channelRow(store)!;
        const stale = { ...row, room_state: 'error', room_error: 'not-acceptable', autojoin: true } as ChatEntry;
        expect(mlsChannels(store).isMls(ACC, stale)).toBe(true);
        // In its group: no MLS gate stands in for the composer.
        await waitUntil(() => mlsChannels(store).view(ACC, stale) === 'ready');
        const el = document.createElement('aim-chat-view') as AimChatView;
        Object.assign(el, { store, acc: ACC, chat: stale, messages: [] });
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-room-gate')).toBeNull();
        // A plain room with the same state still has it.
        el.chat = { ...stale, jid: 'plain@conference.another.im', mux_room: undefined, mux_mls: undefined, requires: undefined } as unknown as ChatEntry;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-room-gate')).not.toBeNull();
    });
});
