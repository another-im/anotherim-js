// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { groupCalls } from '../src/state/group-calls.js';
import type { ChannelMember } from '../src/state/muc3-channel.js';
import { cappedText, groupCallStatus, type AimGroupCallView } from '../src/views/group-call-view.js';
import type { AimCallHost } from '../src/views/incoming-call.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMuc3Details } from '../src/views/muc3-details.js';
import type { AimVoiceBanner } from '../src/views/voice-banner.js';
import type { AimVoicePanel } from '../src/views/voice-panel.js';
import '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import '../src/views/group-call-view.js';
import '../src/views/incoming-call.js';
import '../src/views/muc3-details.js';
import '../src/views/voice-banner.js';
import '../src/views/voice-panel.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The group-call views under happy-dom, over a store on the fake transport
 * (GROUPCALLS.md §3.1): the header's button and its rule, the banner, the
 * voice panel, the ring, the owner's switch and the row's line. What is
 * asserted is the frames a press sends and what is drawn from the events.
 */

const ACC = 'ann@another.im';
const CHANNEL = 'team@channels.another.im';

const INFO = {
    jid: CHANNEL,
    name: 'Team',
    subject: '',
    members: 3,
    open: 0,
    history: 1,
    anonymity: 'none',
    password_protected: 0,
    lifetime: 'persistent',
    seq: 7,
    my_id: 'p-ann',
    my_nick: 'ann',
    my_affiliation: 'owner',
    my_role: 'moderator',
    encrypted: 1,
    voice: 'text',
    voice_count: 0,
};

function entry(over: Partial<ChatEntry> = {}): ChatEntry {
    return {
        jid: `${CHANNEL}?join`,
        name: 'Team',
        kind: 'muc3',
        groupchat: true,
        autojoin: true,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

/** A store on the fake transport; `open` answers `storage status` so the store opens and its hooks run. */
async function setup(open = false) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    if (open) {
        transport.answer('storage', 'status', 'plaintext');
        await flush();
    }
    transport.sent = [];
    // The controller exists before any event, as it does in the app (the notifier and the views make it).
    groupCalls(store);
    return { transport, store };
}

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

afterEach(() => {
    document.body.replaceChildren();
});

describe('the chat header', () => {
    async function header(chat: ChatEntry) {
        const { transport, store } = await setup();
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = chat;
        await mount(view);
        const root = view.shadowRoot!;
        const redraw = async () => {
            await flush();
            await view.updateComplete;
        };
        return { transport, store, view, root, redraw };
    }

    it('offers the group call for a channel whose addresses are visible, and joins on a press', async () => {
        const { transport, root, redraw } = await header(entry());
        expect(transport.calls('muc3', 'info').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
        // Not until the anonymity is known.
        expect(root.querySelector('.group-call')).toBeNull();
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        await redraw();
        expect(root.querySelector('.group-call')).not.toBeNull();
        // Audio only: the page does not own the media here (`videoCalls` off).
        expect(root.querySelector('.group-video-call')).toBeNull();
        root.querySelector<HTMLButtonElement>('.group-call')!.click();
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
    });

    it('hides it for a semi-anonymous channel, and for a room, whose anonymity this client cannot see', async () => {
        const a = await header(entry());
        a.transport.answer('muc3', 'info', { ...INFO, anonymity: 'semi' } as unknown as JsonValue);
        await a.redraw();
        expect(a.root.querySelector('.group-call')).toBeNull();
        expect(a.root.querySelector('.join-voice')).toBeNull();
        a.view.remove();

        const b = await header(entry({ jid: 'tacky@conference.another.im?join', kind: 'muc', name: 'tacky' }));
        await b.redraw();
        expect(b.root.querySelector('.group-call')).toBeNull();
        // A room is never asked about by the muc3 module.
        expect(b.transport.calls('muc3', 'info')).toEqual([]);
    });

    it('reads Join while someone else is in voice, and opens the view while we are', async () => {
        const { transport, store, root, redraw } = await header(entry());
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 2, by: 'pavel@another.im/desk' });
        await redraw();
        const join = root.querySelector<HTMLButtonElement>('.join-voice')!;
        expect(text(join)).toBe('Join');
        join.click();
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 3, by: ACC });
        await redraw();
        expect(root.querySelector('.join-voice')).toBeNull();
        root.querySelector<HTMLButtonElement>('.icon--voice')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'group-call', props: { acc: ACC, jid: CHANNEL } });
    });

    it('offers video where the page owns the media, as join {video: 1}', async () => {
        const { transport, view, root, redraw } = await header(entry());
        view.videoCalls = true;
        transport.answer('muc3', 'info', INFO as unknown as JsonValue);
        await redraw();
        root.querySelector<HTMLButtonElement>('.group-video-call')!.click();
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, video: 1 });
    });
});

describe('<aim-voice-banner>', () => {
    it('says "Voice · N" with Join once a session is available, and goes when we join or it ends', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-voice-banner') as AimVoiceBanner;
        el.store = store;
        el.acc = ACC;
        el.chat = entry();
        await mount(el);
        expect(el.hasAttribute('live')).toBe(false);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 2, by: '' });
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(true);
        expect(text(el.shadowRoot!.querySelector('.text'))).toBe('Voice · 2');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.join')!.click();
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 3, by: ACC });
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(false);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 2, by: '' });
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(true);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'ended', participants: 0, by: '' });
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(false);
    });

    it('draws nothing in a voice channel, which has the panel, and shows a refusal where it would have offered Join', async () => {
        const { transport, store } = await setup();
        const el = document.createElement('aim-voice-banner') as AimVoiceBanner;
        el.store = store;
        el.acc = ACC;
        el.chat = entry({ voice: 'voice', voice_count: 2 });
        await mount(el);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 2, by: '' });
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(false);

        el.chat = entry();
        await el.updateComplete;
        expect(el.hasAttribute('live')).toBe(true);
        void groupCalls(store).join(ACC, CHANNEL);
        transport.fail('groupcall', 'join', 'full');
        await flush();
        await el.updateComplete;
        expect(text(el.shadowRoot!.querySelector('.text'))).toBe('Voice · 2 · full');
    });
});

describe('<aim-voice-panel>', () => {
    async function panel(chat: ChatEntry) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-voice-panel') as AimVoicePanel;
        el.store = store;
        el.acc = ACC;
        el.chat = chat;
        await mount(el);
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('shows for a voice channel only, with the count and Join; entering does not join', async () => {
        const a = await panel(entry({ voice: 'voice', voice_count: 2 }));
        expect(a.el.getAttribute('voice')).toBe('voice');
        expect(text(a.root.querySelector('.count'))).toBe('2 in voice');
        expect(a.root.querySelector('.join')).not.toBeNull();
        expect(a.root.querySelector('.join-video')).toBeNull();
        expect(a.transport.calls('groupcall', 'join')).toEqual([]);
        a.el.videoCalls = true;
        await a.el.updateComplete;
        a.root.querySelector<HTMLButtonElement>('.join-video')!.click();
        expect(a.transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, video: 1 });
        a.el.remove();

        const b = await panel(entry());
        expect(b.el.getAttribute('voice')).toBe('text');
        expect(b.root.querySelector('.join')).toBeNull();
        b.el.remove();

        const c = await panel(entry({ jid: 'tacky@conference.another.im?join', kind: 'muc', voice: 'voice' }));
        expect(c.el.getAttribute('voice')).toBe('');
    });

    it('follows the channel info when the row has no voice field', async () => {
        const { transport, el } = await panel(entry({ voice: undefined }));
        expect(el.getAttribute('voice')).toBe('text');
        transport.answer('muc3', 'info', { ...INFO, voice: 'voice' } as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        expect(el.getAttribute('voice')).toBe('voice');
    });

    it('once in, lists the participants with their badges and offers mute, camera, Open and Leave', async () => {
        const { transport, store, el, root } = await panel(entry({ voice: 'voice', voice_count: 2 }));
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 3, by: ACC });
        transport.event('groupcall', 'Participants', {
            acc: ACC,
            jid: CHANNEL,
            participants: [
                { jid: 'pavel@another.im/desk', nick: 'pavel', id: 'p1', state: 'active', security: 'omemo', video: 1 },
                { jid: 'mira@example.org/phone', nick: 'mira', id: 'p2', state: 'connecting', security: 'none', video: 0 },
            ],
        });
        await el.updateComplete;
        expect(text(root.querySelector('.count'))).toBe('3 in voice');
        const people = [...root.querySelectorAll('.person')];
        expect(people.map((p) => text(p.querySelector('.nick')))).toEqual(['pavel', 'mira', 'You']);
        expect(people[0]!.querySelector('.badges .omemo')).not.toBeNull();
        expect(people[0]!.querySelector('.badges [title="Sending video"]')).not.toBeNull();
        expect(text(people[1]!.querySelector('.badges'))).toBe('…');
        root.querySelector<HTMLButtonElement>('.mute')!.click();
        root.querySelector<HTMLButtonElement>('.camera')!.click();
        expect(transport.sent.filter((f) => f[0] === 'groupcall').map((f) => [f[1], f[2]])).toEqual([
            ['setMuted', { acc: ACC, jid: CHANNEL, value: 1 }],
            ['setVideo', { acc: ACC, jid: CHANNEL, value: 1 }],
        ]);
        await el.updateComplete;
        expect(text(root.querySelector('.mute'))).toBe('Unmute');
        expect(text(root.querySelector('.person--self .badges'))).toBe('');
        expect(root.querySelector('.person--self [title="Muted"]')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.open')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'group-call', props: { acc: ACC, jid: CHANNEL } });
        root.querySelector<HTMLButtonElement>('.leave')!.click();
        expect(transport.calls('groupcall', 'leave').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });
        await el.updateComplete;
        expect(root.querySelector('.join')).not.toBeNull();
    });
});

describe('<aim-group-call-view>', () => {
    it('lays the tiles out by count, badges security and video, and its buttons are the module’s verbs', async () => {
        const { transport, store } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 2, by: ACC });
        transport.event('groupcall', 'Participants', {
            acc: ACC,
            jid: CHANNEL,
            participants: [{ jid: 'pavel@another.im/desk', nick: 'pavel', id: 'p1', state: 'active', security: 'omemo', video: 1 }],
        });
        const el = document.createElement('aim-group-call-view') as AimGroupCallView;
        el.store = store;
        el.acc = ACC;
        el.jid = CHANNEL;
        await mount(el);
        const root = el.shadowRoot!;
        expect(root.querySelector('.tiles')!.getAttribute('data-layout')).toBe('large');
        const tiles = () => [...root.querySelectorAll('.tile')];
        expect(tiles().map((t) => t.getAttribute('data-participant'))).toEqual(['pavel@another.im/desk', 'self']);
        expect(tiles()[0]!.querySelector('.lock--omemo')).not.toBeNull();
        // Video without a stream is a badge, not a <video>: no media pipe carries a peer's stream yet.
        expect(tiles()[0]!.querySelector('.chip--video')).not.toBeNull();
        expect(tiles()[0]!.querySelector('video')).toBeNull();
        expect(text(root.querySelector('.status'))).toMatch(/^Connected/);
        const more = (n: number) =>
            Array.from({ length: n }, (_, i) => ({ jid: `p${i}@x/r`, nick: `p${i}`, id: `i${i}`, state: 'connecting', security: 'dtls', video: 0 }));
        transport.event('groupcall', 'Participants', { acc: ACC, jid: CHANNEL, participants: more(3) });
        await el.updateComplete;
        expect(root.querySelector('.tiles')!.getAttribute('data-layout')).toBe('grid');
        expect(tiles()[0]!.querySelector('.lock--dtls')).not.toBeNull();
        expect(text(tiles()[0]!.querySelector('.chip--connecting'))).toBe('Connecting…');
        transport.event('groupcall', 'Participants', { acc: ACC, jid: CHANNEL, participants: more(4) });
        await el.updateComplete;
        expect(root.querySelector('.tiles')!.getAttribute('data-layout')).toBe('list');
        expect(root.querySelector<HTMLButtonElement>('[data-action=camera]')!.disabled).toBe(true);
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: CHANNEL, reason: 'participants' });
        await el.updateComplete;
        expect(text(root.querySelector('.note'))).toContain('Video is off');
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: CHANNEL, reason: 'backend' });
        await el.updateComplete;
        expect(root.querySelector('.note')!.getAttribute('data-capped')).toBe('backend');
        expect(text(root.querySelector('.note'))).toContain('Camera unavailable in group calls');
        expect(cappedText('participants')).not.toBe(cappedText('backend'));
        transport.event('groupcall', 'Warning', { acc: ACC, jid: CHANNEL, participant: 'p0@x/r', reason: 'candidate rejected' });
        await el.updateComplete;
        expect(text(root.querySelector('.tile .chip--warning'))).toBe('candidate rejected');

        transport.sent = [];
        root.querySelector<HTMLButtonElement>('[data-action=mute]')!.click();
        root.querySelector<HTMLButtonElement>('[data-action=leave]')!.click();
        expect(transport.sent.filter((f) => f[0] === 'groupcall').map((f) => [f[1], f[2]])).toEqual([
            ['setMuted', { acc: ACC, jid: CHANNEL, value: 1 }],
            ['leave', { acc: ACC, jid: CHANNEL }],
        ]);
        // The session went with the leave, and the view asks to close.
        let closed = false;
        el.addEventListener('close', () => (closed = true));
        await el.updateComplete;
        expect(closed).toBe(true);
    });

    it('draws our camera as a mirrored self-view once <VideoPreview> and the engine’s stream are both there', async () => {
        const { transport, store } = await setup();
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 2, by: ACC });
        const el = document.createElement('aim-group-call-view') as AimGroupCallView;
        el.store = store;
        el.acc = ACC;
        el.jid = CHANNEL;
        await mount(el);
        const root = el.shadowRoot!;
        const self = () => root.querySelector('.tile--self');
        expect(self()!.querySelector('video')).toBeNull();
        transport.event('groupcall', 'VideoPreview', { acc: ACC, jid: CHANNEL, direction: 'preview', name: '/frames/self.sock', id: 'self' });
        await el.updateComplete;
        // The module says the camera is on; without the browser's stream the tile keeps the avatar and says so.
        expect(self()!.querySelector('video')).toBeNull();
        expect(text(self())).toContain('camera on');
        // happy-dom's <video> takes only its own MediaStream; one with a video track claimed on it.
        const stream = new MediaStream();
        Object.defineProperty(stream, 'getVideoTracks', { value: () => [{ kind: 'video' }] });
        groupCalls(store).media({ acc: ACC, room: CHANNEL, participant: '', kind: 'local', stream });
        await el.updateComplete;
        const video = self()!.querySelector<HTMLVideoElement>('video.self')!;
        expect(video).not.toBeNull();
        expect(video.muted).toBe(true);
        const styles = [(el.constructor as typeof AimGroupCallView).styles].flat(3) as Array<{ cssText: string }>;
        expect(styles.map((s) => s.cssText).join('')).toMatch(/video\.self \{[\s\S]*?transform: scaleX\(-1\);/);
        // Their stream from the engine draws in their tile.
        transport.event('groupcall', 'Participants', {
            acc: ACC,
            jid: CHANNEL,
            participants: [{ jid: 'pavel@another.im/desk', nick: 'pavel', id: 'p1', state: 'active', security: 'dtls', video: 0 }],
        });
        groupCalls(store).media({ acc: ACC, room: CHANNEL, participant: 'pavel@another.im/desk', kind: 'remote', stream });
        await el.updateComplete;
        expect(root.querySelector('[data-participant="pavel@another.im/desk"] video')).not.toBeNull();
        transport.event('groupcall', 'VideoCapped', { acc: ACC, jid: CHANNEL, reason: 'participants' });
        await el.updateComplete;
        expect(self()!.querySelector('video')).toBeNull();
    });

    it('opens itself as a sheet when a session becomes ours, once, and words the status', async () => {
        const { transport, store } = await setup(true);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'joining', participants: 1, by: ACC });
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['group-call', { acc: ACC, jid: CHANNEL }]]);
        store.ui.close();
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'active', participants: 2, by: ACC });
        expect(store.ui.state.sheets).toEqual([]);
        expect(groupCallStatus({ state: 'joining', startedAt: 0, participants: 1 })).toBe('Joining…');
        expect(groupCallStatus({ state: 'active', startedAt: 1000, participants: 3 }, 66_000)).toBe('Connected · 1:05 · 3 in voice');
        expect(groupCallStatus({ state: 'active', startedAt: 0, participants: 1 })).toBe('Connected');
        expect(groupCallStatus({ state: 'available', startedAt: 0, participants: 2 })).toBe('2 in voice');
        expect(groupCallStatus({ state: 'none', startedAt: 0, participants: 0 })).toBe('Voice ended');
    });
});

describe('the ring', () => {
    async function host() {
        const { transport, store } = await setup();
        const el = document.createElement('aim-call-host') as AimCallHost;
        el.store = store;
        await mount(el);
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('rings for voice in a small text channel with Join and Ignore, and not for a large one', async () => {
        const { transport, el, root } = await host();
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 1, by: 'pavel@another.im/desk' });
        await el.updateComplete;
        // The size is asked of the channel; nothing rings until it is known.
        expect(root.querySelector('.dialog--voice')).toBeNull();
        transport.answer('muc3', 'info', { ...INFO, members: 4 } as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        const dialog = root.querySelector('.dialog--voice')!;
        expect(text(dialog)).toContain('pavel started voice in');
        expect(text(dialog)).toContain('1 in voice');
        dialog.querySelector<HTMLButtonElement>('.decline')!.click();
        await el.updateComplete;
        expect(root.querySelector('.dialog--voice')).toBeNull();
        // Ignore sends nothing; the session stands.
        expect(transport.calls('groupcall', 'leave')).toEqual([]);
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'ended', participants: 0, by: '' });
        transport.event('groupcall', 'Session', { acc: ACC, jid: CHANNEL, state: 'available', participants: 2, by: '' });
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.dialog--voice .answer')!.click();
        expect(transport.calls('groupcall', 'join').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL });

        const big = 'all@channels.another.im';
        transport.event('groupcall', 'Session', { acc: ACC, jid: big, state: 'available', participants: 2, by: '' });
        // The host asks about the room as it draws; answer that request, not the last one.
        await el.updateComplete;
        expect(transport.calls('muc3', 'info').at(-1)![0]).toEqual({ acc: ACC, jid: big });
        transport.answer('muc3', 'info', { ...INFO, jid: big, members: 6 } as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        expect([...root.querySelectorAll('.dialog--voice')].map((d) => d.getAttribute('data-room'))).toEqual([CHANNEL]);
    });

    it('does not ring for a voice channel', async () => {
        const { transport, el, root } = await host();
        const lounge = 'lounge@channels.another.im';
        transport.event('groupcall', 'Session', { acc: ACC, jid: lounge, state: 'available', participants: 2, by: '' });
        await el.updateComplete;
        transport.answer('muc3', 'info', { ...INFO, jid: lounge, members: 3, voice: 'voice' } as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.dialog--voice')).toBeNull();
    });
});

describe('the owner’s switch on the channel details', () => {
    function member(nick: string, over: Partial<ChannelMember> = {}): ChannelMember {
        return { id: `p-${nick}`, jid: '', nick, affiliation: 'member', role: 'participant', role_expires: '', affiliation_expires: '', ...over };
    }

    async function details(info: Record<string, unknown>) {
        const { transport, store } = await setup();
        const el = document.createElement('aim-muc3-details') as AimMuc3Details;
        el.store = store;
        el.acc = ACC;
        el.jid = `${CHANNEL}?join`;
        await mount(el);
        transport.answer('muc3', 'info', info as unknown as JsonValue);
        transport.answer('muc3', 'members', [member('ann', { jid: ACC, affiliation: 'owner', role: 'moderator' }), member('mira')] as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        const row = el.shadowRoot!.querySelector('aim-voice-channel-row')!;
        await (row as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
        return { transport, store, el, row: row.shadowRoot! };
    }

    it('sends muc3 configSet {voice} for an owner, and is not drawn for a member', async () => {
        const a = await details(INFO);
        const sw = a.row.querySelector<HTMLInputElement>('.voice-switch')!;
        expect(sw.checked).toBe(false);
        expect(text(a.row.querySelector('label.check'))).toBe('Text chat');
        sw.checked = true;
        sw.dispatchEvent(new Event('change'));
        expect(a.transport.calls('muc3', 'configSet').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, voice: 'voice' });
        a.transport.event('muc3', 'Info', { acc: ACC, ...INFO, voice: 'voice' });
        await a.el.updateComplete;
        await (a.el.shadowRoot!.querySelector('aim-voice-channel-row') as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
        expect(a.row.querySelector<HTMLInputElement>('.voice-switch')!.checked).toBe(true);
        expect(text(a.row.querySelector('label.check'))).toBe('Voice channel');
        a.row.querySelector<HTMLInputElement>('.voice-switch')!.checked = false;
        a.row.querySelector<HTMLInputElement>('.voice-switch')!.dispatchEvent(new Event('change'));
        expect(a.transport.calls('muc3', 'configSet').at(-1)![0]).toEqual({ acc: ACC, jid: CHANNEL, voice: 'text' });
        // A refusal is the sheet's error line, as every other verb's.
        a.transport.fail('muc3', 'configSet', 'forbidden');
        await flush();
        await a.el.updateComplete;
        expect(a.el.shadowRoot!.querySelector('.error')!.textContent).toBe('forbidden');
        a.el.remove();

        const b = await details({ ...INFO, my_id: 'p-mira', my_nick: 'mira', my_affiliation: 'member', my_role: 'participant' });
        expect(b.row.querySelector('.voice-switch')).toBeNull();
    });
});

describe('the chat-list row', () => {
    it('says "N in voice" with the speaker, "Voice channel" for a quiet one, nothing for a quiet text channel', async () => {
        const el = document.createElement('aim-chat-list');
        el.chats = [
            entry({ voice: 'text', voice_count: 2 }),
            entry({ jid: 'lounge@channels.another.im', name: 'Lounge', voice: 'voice', voice_count: 0, last_activity: 0 }),
            entry({ jid: 'quiet@channels.another.im', name: 'Quiet', voice: 'text', voice_count: 0, last_activity: -1 }),
            // A 1:1 row needs a message to be listed at all (CHATLIST.md §2); the order here is insertion order.
            entry({ jid: 'pavel@another.im', name: 'Pavel', kind: 'chat', groupchat: false, voice: 'voice', voice_count: 3, last_activity: 1 }),
        ];
        await mount(el);
        const rows = [...el.shadowRoot!.querySelectorAll('li')];
        expect(rows.map((r) => text(r.querySelector('.voice')))).toEqual(['2 in voice', 'Voice channel', '', '']);
        expect(rows[0]!.querySelector('.voice svg')?.getAttribute('data-icon')).toBe('volumeUp');
        // The JID still stands in for a missing preview where the line is otherwise empty.
        expect(text(rows[2]!.querySelector('.preview'))).toBe('quiet@channels.another.im');
        expect(text(rows[0]!.querySelector('.preview'))).toBe('2 in voice');
    });
});
