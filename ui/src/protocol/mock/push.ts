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

/**
 * XEP-0357 §5 puts a node on every enable, so tacky's push refuses one
 * without: `push enable` needs `node` since 1.0.0-beta2, and `set_target`
 * refuses an empty one. The page registers through `set_target` with the
 * node it encoded (state/push.ts, `encodeNode`); `enable` is here only so a
 * caller that sends one meets the same refusal.
 */
function needNode(method: string, args: { node?: unknown }): string {
    const node = typeof args.node === 'string' ? args.node : '';
    if (!node) throw new Error(`push ${method}: -node is required`);
    return node;
}

mockHandler('push.supported', () => 'supported');
mockHandler('push.enable', (args) => {
    needNode('enable', args);
    return '';
});
mockHandler('push.set_target', (args, ctx) => {
    needNode('set_target', args);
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
