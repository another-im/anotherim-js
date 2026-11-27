import { ACCOUNT } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Profile styles (libtacky's module `profilestyle`,
 * https://ns.another.im/profile-style/0) as the mock keeps them: an accent
 * and a wallpaper per JID, the wallpaper's bytes by hash, an <Update> on
 * every change of ours and on a mark (`visible`) of a JID that has one.
 * Nadia has a public style from the start (a pink accent over a garden at
 * sunset, `background` image); everyone else, our own account included,
 * has none -- so Pavel's chat draws the viewer's Default, Nadia's hers
 * (state/chat-style.ts "theirs").
 */

/** A garden at sunset, tall and colourful (Nadia's): a 100x150 PNG, since someone else's picture is drawn only as a still PNG, JPEG, WebP or GIF. */
const GARDEN_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAGQAAACWCAIAAACn2roRAAADwElEQVR42u3a2XITRxjF8fNueY28ATY2BmyMVwyYxYABg9n3fd8SyL6S/T6vkDxA7k86JaqCC9s66unRNyOfqt+Nb+Zr/6dHaqkEzr4yETj70kTg3AsTgfPPTQTue2aiFOupicCFJyYC9z82EXjgkYnAgw9NlGI9MBG4eN9E4KF7JgIP3zVRinXHROCR2yYCj94yEbh000TgsRsmSrGumwg8fs1E4ImrJgKXr5goxbpsIvDkJROBpy6aCDx9wUTgynkTpVjnTASeWTUReHbVRODqWROlWGfq8s+fNV48AnhupZhUZ3MFZ0UAz58uo2upjlLjIoAXTlUlZnpf9aERwIsnK8ko1VFxboQUazlfdql3vZbbBbx0Il/FWFVGRwAvH89UsVRH9vQI4JVjOYqU6shbQIQUaylHyVhLbQFePZqjYKy8BUQArx3JUTBW3gIigNcP5ygYK28BEcAbh3pWsFRHxhoipFiLOUqWWmwL8ObBHAVj5S0gAnjrQI6CsfIWEAG8vT9HwVh5C4iQYi3kKBlroS3AO/syFSmVPT0CeHc+X8VSVUZHAO/N5asYq8roCOD92UqyS1WcGyHFmqkqp9RMG4EPpssQM5UaFwF8OFVM11IFZ0UAH+2tS6pT38UjpFiTJgIfT5oIfLLHRODTCROBz8ZNlGLtNhH4fJeJwBc7TQS+HDNRirXDROCrUROBn4yYCPx0u4nA18MmSrGGTAS+2WYi8LNtJnKsnmJ9PmSiFGvYROAXwyYCv9xuohRrxETgVyMmSrFGTQR+PWqiFGuHicBvxkwEfjtmohRrp4nA73aZyLF6ivX9bhOlWOMmAn8YN1GKNWEi8McJE4Fv95goxZo0EfjTpIlSrL0mAn+eGmxTb+dKXQqDkaOKXmL9Mt1GFQNtGG7ToeCv021RU6ANw32wgBRrpuH63Gi9au9Wgv/++G22acIDrQtrErqRHuv/ar/3VcMbdYm1Ntx8HdoSqLdYa8L9MV9FGwPlx9riBj/W3x+tOFb3Rh/qa6yCd6n/par3QtRdGsxYNQ12rKaXqrhs76xyseq7S34MG3EaGthY9d2DmHNWfbFat2fDzlltfDUMO8EPfqxWnIYGLVbXUs3s5Z3lWLmGPv7LsaRM72vcl3+NLbVRLzTwQ1zI0xcca/Pnvznfwa5bat1eiHr+GyVsZ4mD+7Znt2isWm9DwLuh/vw358qR56ya/p/+xOr3Cd6xgt8NNynVz15NOWdt3Z0Ve3R0LMdq3nF3AH9yFPURyr/8cyzHcizHciz7F1nt/CA0o1c7AAAAAElFTkSuQmCC';

interface Style {
    accent?: string;
    background?: string;
    access?: string;
    wallpaper?: { hash: string; type: string; data: string; width?: number; height?: number };
}

function held(ctx: MockContext): Map<string, Style> {
    let m = ctx.state.get('profile-styles') as Map<string, Style> | undefined;
    if (!m) {
        m = new Map([
            ['nadia@example.org', { accent: '#f5a9d0', background: 'image', wallpaper: { hash: 'beef02garden', type: 'image/png', data: GARDEN_PNG, width: 100, height: 150 } }],
        ]);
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
