import { mockHandler } from './handlers.js';

/*
 * What Preferences asks that is not a setting: the log switches and the media
 * backend. Answered the way the worker build would -- a browser has no log
 * file to write and no native WebRTC loggers, so those answer "" and an
 * error, which is what the page hides them on.
 */

mockHandler('log.setlevel', (args, ctx) => {
    ctx.state.set('log-level', String(args.level ?? 'warning'));
});

mockHandler('log.getlevel', (_args, ctx) => (ctx.state.get('log-level') as string | undefined) ?? 'warning');

mockHandler('log.write', () => undefined);

mockHandler('log.setenabled', () => undefined);

mockHandler('log.getfile', () => '');

mockHandler('log.read', () => ({ text: '', truncated: false, path: '' }));

mockHandler('log.setnativelevel', () => undefined);

mockHandler('log.getnativelevel', () => {
    throw new Error('no native loggers in this build');
});

mockHandler('media.backend', () => 'rtc');
