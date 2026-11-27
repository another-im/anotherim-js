import { ACCOUNT } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Profile styles (libtacky's module `profilestyle`,
 * https://ns.another.im/profile-style/0) as the mock keeps them: an accent
 * and a wallpaper per JID, the wallpaper's bytes by hash, an <Update> on
 * every change of ours and on a mark (`visible`) of a JID that has one.
 * Pavel has a public style from the start (a teal accent over a sea at
 * dusk); everyone else, our own account included, has none.
 */

const TALL = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice">${body}</svg>`;

/** A sea at dusk, tall (Pavel's). */
const SEA = TALL(
    '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d3557"/><stop offset="0.55" stop-color="#457b9d"/><stop offset="1" stop-color="#a8dadc"/></linearGradient></defs>' +
        '<rect width="200" height="300" fill="url(#g)"/><circle cx="140" cy="120" r="22" fill="#f1faee" opacity="0.85"/>' +
        '<path d="M0 200 Q50 185 100 200 T200 200 V300 H0z" fill="#1d3557" opacity="0.6"/>',
);

interface Style {
    accent?: string;
    background?: string;
    access?: string;
    wallpaper?: { hash: string; type: string; data: string; width?: number; height?: number };
}

function held(ctx: MockContext): Map<string, Style> {
    let m = ctx.state.get('profile-styles') as Map<string, Style> | undefined;
    if (!m) {
        m = new Map([['pavel@another.im', { accent: '#80cbc4', wallpaper: { hash: 'beef01sea', type: 'image/svg+xml', data: btoa(SEA), width: 200, height: 300 } }]]);
        ctx.state.set('profile-styles', m);
    }
    return m;
}

const jidOf = (args: Record<string, unknown>, ctx: MockContext) => String(args.jid ?? ctx.jid ?? '').toLowerCase();

function view(st: Style | undefined): Record<string, unknown> {
    if (!st) return {};
    const out: Record<string, unknown> = {};
    if (st.accent) out.accent = st.accent;
    if (st.access) out.access = st.access;
    if (st.background) out.background = st.background;
    if (st.wallpaper) {
        const { data: _data, ...meta } = st.wallpaper;
        out.wallpaper = meta;
    }
    return out;
}

mockHandler('profilestyle.get', (args, ctx) => view(held(ctx).get(jidOf(args, ctx))) as never);

mockHandler('profilestyle.wallpaper', (args, ctx) => {
    for (const st of held(ctx).values()) {
        const w = st.wallpaper;
        if (w && w.hash === args.hash) return w.data;
    }
    return '';
});

mockHandler('profilestyle.visible', (args, ctx) => {
    const jid = jidOf(args, ctx);
    if (held(ctx).has(jid)) ctx.later(() => ctx.emit('profilestyle', 'Update', { acc: ctx.acc, jid }), 30);
});

mockHandler('profilestyle.invisible', () => undefined);

mockHandler('profilestyle.refresh', (args, ctx) => {
    const jid = jidOf(args, ctx);
    ctx.later(() => ctx.emit('profilestyle', 'Update', { acc: ctx.acc, jid }), 10);
    return '';
});

/** As tacky: what is not given stays; a wallpaper over 128 KiB or no image is refused. */
mockHandler('profilestyle.publish', (args, ctx) => {
    const acc = (ctx.acc || ACCOUNT).toLowerCase();
    const m = held(ctx);
    const st: Style = { ...(m.get(acc) ?? {}) };
    if (args.accent !== undefined) {
        const a = String(args.accent);
        if (a && !/^(#[0-9a-f]{3}|#[0-9a-f]{6}|auto)$/i.test(a)) throw new Error(`profilestyle publish: -accent must be a colour, not "${a}"`);
        if (a) st.accent = a.toLowerCase();
        else delete st.accent;
    }
    if (args.access !== undefined) st.access = String(args.access);
    if (args.background !== undefined) {
        const b = String(args.background);
        if (b && !['pattern', 'plain', 'image', 'none'].includes(b)) throw new Error(`profilestyle publish: -background must be pattern, plain, image or none, not "${b}"`);
        if (b) st.background = b;
        else delete st.background;
    }
    if (!st.access) st.access = 'public';
    if (args.wallpaper !== undefined) {
        const data = String(args.wallpaper);
        if (!data) delete st.wallpaper;
        else {
            const type = String(args.type ?? 'image/jpeg');
            if (!type.startsWith('image/')) throw new Error(`profilestyle publish: ${type} is not an image`);
            if (Math.floor((data.length * 3) / 4) > 131_072) throw new Error('The picture is too large to publish');
            st.wallpaper = { hash: `mock-wall-${data.length.toString(16)}-${Date.now().toString(16)}`, type, data, width: Number(args.width ?? 0), height: Number(args.height ?? 0) };
        }
    }
    m.set(acc, st);
    ctx.later(() => ctx.emit('profilestyle', 'Update', { acc: ctx.acc, jid: acc }), 10);
    return '';
});

mockHandler('profilestyle.clear', (_args, ctx) => {
    const acc = (ctx.acc || ACCOUNT).toLowerCase();
    held(ctx).delete(acc);
    ctx.later(() => ctx.emit('profilestyle', 'Update', { acc: ctx.acc, jid: acc }), 10);
    return '';
});

/** As tacky: an empty open style, then both nodes gone; nothing of ours is left. */
mockHandler('profilestyle.withdraw', (_args, ctx) => {
    const acc = (ctx.acc || ACCOUNT).toLowerCase();
    held(ctx).delete(acc);
    ctx.later(() => ctx.emit('profilestyle', 'Update', { acc: ctx.acc, jid: acc }), 10);
    return '';
});
