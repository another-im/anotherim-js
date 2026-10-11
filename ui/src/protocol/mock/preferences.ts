import { mockHandler, type MockContext } from './handlers.js';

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

/*
 * The auto-download hosts (`autofetch`): the installation's one list, kept
 * as the real module keeps it -- lowercase, in the order added, the whole
 * list in every answer and in `<Changed>` when it changed.
 */
function hosts(ctx: MockContext): string[] {
    return (ctx.state.get('autofetch-hosts') as string[] | undefined) ?? [];
}

function setHosts(ctx: MockContext, next: string[]): string[] {
    if (next.join(' ') !== hosts(ctx).join(' ')) {
        ctx.state.set('autofetch-hosts', next);
        ctx.emit('autofetch', 'Changed', { hosts: next });
    }
    return next;
}

mockHandler('autofetch.hosts', (_args, ctx) => hosts(ctx));

mockHandler('autofetch.add', (args, ctx) => {
    const host = String(args.host ?? '').toLowerCase().replace(/\.$/, '');
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) throw new Error(`not a host name: ${host}`);
    return setHosts(ctx, hosts(ctx).includes(host) ? hosts(ctx) : [...hosts(ctx), host]);
});

mockHandler('autofetch.remove', (args, ctx) => {
    const host = String(args.host ?? '').toLowerCase();
    return setHosts(ctx, hosts(ctx).filter((h) => h !== host));
});
