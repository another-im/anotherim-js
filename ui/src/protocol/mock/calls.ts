import type { Args, JsonValue } from '../frames.js';
import { ACCOUNT } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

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
