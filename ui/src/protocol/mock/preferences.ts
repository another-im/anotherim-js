import { mockHandler } from './handlers.js';

/*
 * What Preferences asks that is not a setting: the log switches and the media
 * backend. Answered the way the worker build would -- a browser has no log
 * file to write and no native WebRTC loggers, so those answer "" and an
 * error, which is what the page hides them on.
 */

mockHandler('log.set_level', (args, ctx) => {
    ctx.state.set('log-level', String(args.level ?? 'warning'));
});

mockHandler('log.get_level', (_args, ctx) => (ctx.state.get('log-level') as string | undefined) ?? 'warning');

mockHandler('log.write', () => undefined);

// A log file as libtacky keeps one: set_enabled names its own in the cache
// directory, set_file another (a day's, state/log-days.ts), get_file says which.
mockHandler('log.set_enabled', (args, ctx) => {
    ctx.state.set('log-file', args.enabled === true || args.enabled === '1' || args.enabled === 1 ? '/mock/cache/libtacky/tacky.log' : '');
});

mockHandler('log.set_file', (args, ctx) => {
    ctx.state.set('log-file', String(args.path ?? ''));
});

mockHandler('log.get_file', (_args, ctx) => (ctx.state.get('log-file') as string | undefined) ?? '');

mockHandler('log.read', (_args, ctx) => {
    const path = (ctx.state.get('log-file') as string | undefined) ?? '';
    return { text: path ? '12:00:00 info mock: a line of the log' : '', truncated: false, path };
});

mockHandler('log.set_native_level', () => undefined);

mockHandler('log.get_native_level', () => {
    throw new Error('no native loggers in this build');
});

mockHandler('media.backend', () => 'rtc');


/**
 * `library version`, for the settings' version foot: the protocols of a
 * default build (libtacky's protocols.mk).
 */
export const MOCK_PROTOCOLS = ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc', 'openpgp', 'chatmail'];

mockHandler('library.version', () => ({
    version: '1.3.0-rc1',
    known: MOCK_PROTOCOLS,
    protocols: MOCK_PROTOCOLS,
    // The optional APIs (libtacky 1.4.0's `features`): the mock has the Conversations import,
    // and a channel's own posts trusted (mock/trusted-senders.ts).
    features: ['conversations_backup', 'trust_room_voice'],
}));
