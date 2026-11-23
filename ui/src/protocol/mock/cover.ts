import { ACCOUNT } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Profile covers (libtacky's module `cover`, round-notes/b7/COVER-API.md),
 * as the mock keeps them: one image per JID by its hash, an <Update> for
 * every mark (`visible`) of a JID that has one, from the cache, as tacky
 * re-emits; `publish` and `disable` change our own and say so. Ann (our
 * account) and Pavel have one from the start, drawn here as wide flat SVG
 * landscapes; everyone else has none, and the views draw their colour.
 */

const WIDE = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100" preserveAspectRatio="xMidYMid slice">${body}</svg>`;

/** Hills under a dusk sky (Ann's). */
const DUSK = WIDE(
    '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b3a67"/><stop offset="0.6" stop-color="#e46d6d"/><stop offset="1" stop-color="#f5b971"/></linearGradient></defs>' +
        '<rect width="300" height="100" fill="url(#s)"/><circle cx="220" cy="62" r="14" fill="#ffe2a8"/>' +
        '<path d="M0 78 Q60 52 120 72 T240 66 T300 70 V100 H0z" fill="#4a3557"/>' +
        '<path d="M0 88 Q80 70 160 86 T300 82 V100 H0z" fill="#2d2240"/>',
);

/** A lake with pines (Pavel's). */
const LAKE = WIDE(
    '<defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd3e6"/><stop offset="1" stop-color="#e9f4f2"/></linearGradient></defs>' +
        '<rect width="300" height="100" fill="url(#w)"/><rect y="62" width="300" height="38" fill="#4f8fa8"/>' +
        '<path d="M0 62 L30 30 L60 62 L80 38 L110 62 L140 26 L175 62 L200 40 L230 62 L260 32 L300 62z" fill="#2f5d50"/>',
);

const b64 = (svg: string) => btoa(svg);

interface Cover {
    hash: string;
    data: string;
}

/** The covers by bare JID; ours changes with `publish` and `disable`. */
function held(ctx: MockContext): Map<string, Cover> {
    let m = ctx.state.get('covers') as Map<string, Cover> | undefined;
    if (!m) {
        m = new Map([
            [ACCOUNT, { hash: 'c0ffee01dusk', data: b64(DUSK) }],
            ['pavel@another.im', { hash: 'c0ffee02lake', data: b64(LAKE) }],
        ]);
        ctx.state.set('covers', m);
    }
    return m;
}

/** The mock's own covers' bytes, for a test or a shot to compare against. */
export const MOCK_COVERS = { [ACCOUNT]: b64(DUSK), 'pavel@another.im': b64(LAKE) };

const jidOf = (args: Record<string, unknown>, ctx: MockContext) => String(args.jid ?? ctx.jid ?? '').toLowerCase();

mockHandler('cover.visible', (args, ctx) => {
    const jid = jidOf(args, ctx);
    const c = held(ctx).get(jid);
    if (c) ctx.later(() => ctx.emit('cover', 'Update', { acc: ctx.acc, jid, hash: c.hash }), 30);
});

mockHandler('cover.invisible', () => undefined);

mockHandler('cover.refresh', (args, ctx) => {
    const jid = jidOf(args, ctx);
    const c = held(ctx).get(jid);
    ctx.later(() => ctx.emit('cover', 'Update', { acc: ctx.acc, jid, hash: c?.hash ?? '' }), 10);
    return '';
});

mockHandler('cover.metadata', (args, ctx) => {
    const c = held(ctx).get(jidOf(args, ctx));
    const none: Record<string, string> = {};
    return c ? { hash: c.hash, type: 'image/svg+xml' } : none;
});

mockHandler('cover.data', (args, ctx) => {
    for (const c of held(ctx).values()) if (c.hash === args.hash) return c.data;
    return '';
});

/** As tacky: refused before the wire past 72 KiB or when not an image. */
mockHandler('cover.publish', (args, ctx) => {
    const data = String(args.data ?? '');
    const type = String(args.type ?? 'image/jpeg');
    if (!data) throw new Error('cover publish needs -data');
    if (!type.startsWith('image/')) throw new Error(`cover publish: ${type} is not an image`);
    if (Math.floor((data.length * 3) / 4) > 73_728) throw new Error('The picture is too large to publish');
    const acc = ctx.acc.toLowerCase();
    const hash = `mock-cover-${data.length.toString(16)}-${Date.now().toString(16)}`;
    held(ctx).set(acc, { hash, data });
    ctx.later(() => ctx.emit('cover', 'Update', { acc: ctx.acc, jid: acc, hash }), 10);
    return '';
});

mockHandler('cover.disable', (_args, ctx) => {
    const acc = ctx.acc.toLowerCase();
    held(ctx).delete(acc);
    ctx.later(() => ctx.emit('cover', 'Update', { acc: ctx.acc, jid: acc, hash: '' }), 10);
    return '';
});
