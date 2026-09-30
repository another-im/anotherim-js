import { mockHandler } from './handlers.js';

/*
 * tacky's push module, as far as the dev page reaches it: targets are kept
 * and listed, nothing is sent anywhere. The service discovery and the key
 * command it relies on are `search` and `adhoc`, answered where those are.
 */

type Target = { serviceJid: string; node: string; options: unknown };

function targets(state: Map<string, unknown>, acc: string): Target[] {
    const key = `push:${acc}`;
    let t = state.get(key) as Target[] | undefined;
    if (!t) state.set(key, (t = []));
    return t;
}

mockHandler('push.supported', () => 'supported');
mockHandler('push.set_target', (args, ctx) => {
    const list = targets(ctx.state, ctx.acc).filter((t) => !(t.serviceJid === args.serviceJid && t.node === args.node));
    list.push({ serviceJid: String(args.serviceJid), node: String(args.node), options: args.options ?? {} });
    ctx.state.set(`push:${ctx.acc}`, list);
    return '';
});
mockHandler('push.remove_target', (args, ctx) => {
    ctx.state.set(
        `push:${ctx.acc}`,
        targets(ctx.state, ctx.acc).filter((t) => !(t.serviceJid === args.serviceJid && t.node === args.node)),
    );
    return '';
});
mockHandler('push.targets', (_args, ctx) => targets(ctx.state, ctx.acc) as never);
