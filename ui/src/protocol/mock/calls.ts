import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { ACCOUNT, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { mockGatewaySecurity, mockSecurity } from './call-security.js';
import { mockFrames } from './video-frames.js';
import { useFrameSource } from '../video-frames.js';

/*
 * The rest of `audio.tcl` and `video.tcl` for the dev server: the prefs are
 * kept under tacky's own `setting` keys, and every write is echoed as the
 * event the real module emits, so a second picker (or a test) hears it.
 * `audio.enumerate_devices` and `audio.engine` are in the mock's own switch.
 */

const DEVICE_KEY = { capture: 'audio_input_device', playback: 'audio_output_device' } as const;
const VOLUME_KEY = { capture: 'audio_input_volume', playback: 'audio_output_volume' } as const;

function kind(args: Args): 'capture' | 'playback' {
    if (args.kind !== 'capture' && args.kind !== 'playback') throw new Error(`bad kind "${String(args.kind)}"`);
    return args.kind;
}

mockHandler('audio.get_preferred_device', (args, ctx) => ctx.settings.get(DEVICE_KEY[kind(args)]) ?? '');

mockHandler('audio.set_preferred_device', (args, ctx) => {
    const k = kind(args);
    const id = String(args.id ?? '');
    ctx.settings.set(DEVICE_KEY[k], id);
    ctx.emit('audio', 'PreferredDevice', { kind: k, id });
});

// "1.0" when unset, and text otherwise: the setting table stores strings.
mockHandler('audio.get_volume', (args, ctx) => ctx.settings.get(VOLUME_KEY[kind(args)]) || 1.0);

mockHandler('audio.set_volume', (args, ctx) => {
    const k = kind(args);
    const volume = Number(args.volume ?? 1);
    ctx.settings.set(VOLUME_KEY[k], String(volume));
    ctx.emit('audio', 'Volume', { kind: k, volume });
});

mockHandler('video.enumerate_cameras', () => [
    { id: '/dev/video0', name: 'Integrated Camera', facing: 0 },
    { id: 'test', name: 'Test pattern', facing: 0 },
]);

mockHandler('video.get_preferred_camera', (_args, ctx) => ctx.settings.get('video_camera') ?? '');

mockHandler('video.set_preferred_camera', (args, ctx) => {
    const id = String(args.id ?? '');
    ctx.settings.set('video_camera', id);
    // Bracketed, as `CameraDevices.cpp` compares it.
    ctx.emit('video', '<PreferredCamera>', { id });
});

/*
 * Not a backend method: a way to be rung on demand, from the console or the
 * WebKit smoke test, where the scripted call twenty seconds in is too late.
 *
 *     anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 1 })
 *
 * The mock's own call table never hears of this sid, so the call can be
 * declined (the card ends itself, as `CallsModel::reject` does) but an
 * answer goes nowhere. The scripted one is the call to answer.
 */
mockHandler('mock.incomingCall', (args: Args, ctx: MockContext) => {
    const seq = ((ctx.state.get('calls.rung') as number | undefined) ?? 0) + 1;
    ctx.state.set('calls.rung', seq);
    const sid = `tk-mock-rung-${seq}`;
    const video = args.video === 1 || args.video === '1' || args.video === true;
    const from = String(args.from ?? 'pavel@another.im');
    ctx.emit('calls', 'Incoming', { acc: String(args.acc ?? ACCOUNT), sid, from, video } as Record<string, JsonValue>);
    return sid;
});

/*
 * Nor this one: the call named is put through to `active`, as the far side
 * answering would, with the verdict a real backend gives -- for a screen
 * that wants a connected call (the strip's running clock) in a runtime with
 * no microphone to connect one with.
 *
 *     anotherim.backend.notify('mock', 'callActive', { sid })
 *
 * With `gateway: 1`, a call to a gateway's user: no OMEMO verdict, and the
 * gateway's SAS (Telegram's four emoji) in place of our seven.
 */
mockHandler('mock.callActive', (args: Args, ctx: MockContext) => {
    const sid = String(args.sid ?? '');
    const acc = String(args.acc ?? ACCOUNT);
    if (!sid) throw new Error('mock.callActive: sid missing');
    if (args.gateway) {
        ctx.emit('calls', 'Security', mockGatewaySecurity(acc, sid));
        ctx.emit('calls', 'Active', { acc, sid, since: nowUs() });
        return sid;
    }
    ctx.emit('calls', 'Encryption', {
        acc,
        sid,
        encryption: 'omemo',
        device: 4242,
        fingerprint: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0',
        trust: 'undecided',
    });
    ctx.emit('calls', 'Security', mockSecurity(acc, sid));
    ctx.emit('calls', 'Active', { acc, sid, since: nowUs() });
    return sid;
});

/*
 * `calls set_mute`: accepted and forgotten; the mock has no peer to tell.
 */
mockHandler('calls.set_mute', () => '');

/*
 * Not a backend method either: any `calls <Name>` for a call, as the
 * backend would emit it -- the far side's own hold and mute (`PeerState`),
 * the path dropping (`Warning` "media path interrupted"), an end or a
 * failure -- for the screen's badge, veils and last words.
 *
 *     anotherim.backend.notify('mock', 'callEvent', { name: 'PeerState', sid, audio_muted: 1, video_muted: 0, held: 0 })
 */
mockHandler('mock.callEvent', (args: Args, ctx: MockContext) => {
    const { name, ...rest } = args;
    const sid = String(rest.sid ?? '');
    if (!sid || !name) throw new Error('mock.callEvent: name and sid wanted');
    const on = (v: unknown) => v === 1 || v === '1' || v === true;
    const fields: Record<string, JsonValue> = { acc: String(rest.acc ?? ACCOUNT), sid };
    for (const [k, v] of Object.entries(rest)) {
        if (k === 'acc' || k === 'sid' || v === undefined) continue;
        fields[k] = ['audio_muted', 'video_muted', 'held'].includes(k) ? on(v) : (v as JsonValue);
    }
    ctx.emit('calls', String(name), fields);
    return sid;
});

/*
 * Nor this one: the native engine's video for a connected call, as the
 * desktop and Android apps get it -- `<VideoTrack>` and `<VideoPreview>`
 * naming frame streams, whose frames come from the mock's own source
 * below instead of the shell (protocol/video-frames.ts).
 *
 *     anotherim.backend.notify('mock', 'nativeVideo', { sid })
 */
mockHandler('mock.nativeVideo', (args: Args, ctx: MockContext) => {
    const sid = String(args.sid ?? '');
    const acc = String(args.acc ?? ACCOUNT);
    if (!sid) throw new Error('mock.nativeVideo: sid missing');
    ctx.emit('calls', 'VideoPreview', { acc, sid, direction: 'preview', name: `mock-self-${sid}` });
    ctx.emit('calls', 'VideoTrack', { acc, sid, mid: 'video', direction: 'incoming', name: `mock-remote-${sid}` });
    return sid;
});

/*
 * Nor this one: a call that takes camera and screen together (libtacky
 * 1.5.0, `<ScreenWithCamera>`), and with `screen` the peer's screen beside
 * its camera, shared or stopped. Ours is then `calls set_screen_share`.
 *
 *     anotherim.backend.notify('mock', 'twoVideos', { sid, screen: 1 })
 */
mockHandler('mock.twoVideos', (args: Args, ctx: MockContext) => {
    const sid = String(args.sid ?? '');
    const acc = String(args.acc ?? ACCOUNT);
    if (!sid) throw new Error('mock.twoVideos: sid missing');
    if (!ctx.state.has(`calls.both:${sid}`)) {
        ctx.state.set(`calls.both:${sid}`, false);
        ctx.emit('calls', 'ScreenWithCamera', { acc, sid, enabled: true });
    }
    if (args.screen === undefined) return sid;
    const on = args.screen === 1 || args.screen === '1' || args.screen === true;
    const jid = String(args.jid ?? 'pavel@another.im');
    ctx.emit('calls', 'ScreenShare', { acc, sid, jid, enabled: on, mid: 'screen-1', ...(on ? { name: `mock-remote-screen-${sid}` } : {}) });
    return sid;
});

useFrameSource(mockFrames);

/*
 * `calls history`: the account's logged calls, newest first, as the message
 * rows that log them, each with the chat it sits in (`chat_jid`), `before`
 * paging back from a stamp and `limit` rows at a time -- the store's
 * `callRows` over the mock's history. Nothing is hidden here (`calls hide`).
 */
mockHandler('calls.history', (args: Args, ctx: MockContext) => {
    const limit = Number(args.limit ?? 50) || 50;
    const before = Number(args.before ?? 0);
    const rows: Array<Message & { chat_jid: string }> = [];
    for (const [jid, list] of Object.entries(ctx.history)) {
        for (const m of list) if (m.content?.type === 'call' && !m.retracted) rows.push({ ...m, chat_jid: jid });
    }
    return rows
        .filter((m) => !before || m.timestamp < before)
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, limit) as unknown as JsonValue;
});
