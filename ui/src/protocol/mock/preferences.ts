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

mockHandler('log.set_enabled', () => undefined);

mockHandler('log.get_file', () => '');

mockHandler('log.read', () => ({ text: '', truncated: false, path: '' }));

mockHandler('log.set_native_level', () => undefined);

mockHandler('log.get_native_level', () => {
    throw new Error('no native loggers in this build');
});

mockHandler('media.backend', () => 'rtc');


/**
 * `library version`, for the settings' version foot: the protocols of a
 * default build (libtacky's protocols.mk).
 */
export const MOCK_PROTOCOLS = ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc'];

mockHandler('library.version', () => ({
    version: '1.3.0-rc1',
    known: MOCK_PROTOCOLS,
    protocols: MOCK_PROTOCOLS,
    // The optional APIs (libtacky 1.4.0's `features`): the mock has the Conversations import.
    features: ['conversations_backup'],
}));
