import type { JsonValue } from '../frames.js';
import { findMockHandler, mockHandler, mockStartup, type MockContext } from './handlers.js';
import { addMockService } from './people.js';

/*
 * libtacky 1.3's `chatmail` and `ox` modules (docs/protocol/mail-0.md), as
 * the mock's server would have them with a Delta Chat gateway at
 * delta.another.im: the gateway listed among the services once the world is
 * added (`mock.deltachat`, and by itself under the timed script, so `make
 * dev` shows it), leaving the fixture's services and menus alone for the
 * tests that count them. No key at first; Make key makes one. A join
 * verifies Bob of example.org a second later, step by step.
 *
 *     anotherim.backend.notify('mock', 'deltachat', {})
 */

export const DELTA_GATEWAY = 'delta.another.im';
export const DELTA_BOB = `bob\\40example.org@${DELTA_GATEWAY}`;
const FPR = 'D3A8C2F1B07E6E44A1F0C9B2E5D7A3C1F8E2B4D6';

interface DeltaWorld {
    on: boolean;
    fpr: string;
    prefs: { classic: string; strangers: boolean; mdn: boolean };
    verified: Set<string>;
}

function world(ctx: MockContext): DeltaWorld {
    let w = ctx.state.get('deltachat') as DeltaWorld | undefined;
    if (!w) {
        w = { on: false, fpr: '', prefs: { classic: 'contacts', strangers: true, mdn: true }, verified: new Set() };
        ctx.state.set('deltachat', w);
    }
    return w;
}

function addWorld(ctx: MockContext): void {
    world(ctx).on = true;
    const services = addMockService({
        jid: DELTA_GATEWAY,
        name: 'Delta Chat',
        category: 'gateway',
        type: 'smtp',
        features: ['jabber:iq:gateway', 'https://ns.another.im/mail/0', 'http://jabber.org/protocol/disco#info'],
        identities: [{ category: 'gateway', type: 'smtp', name: 'Delta Chat' }],
    });
    // As tacky tells the domain's services once discovered (search <Services>): a
    // world added after sign-in is known to every view, not only to one that asks.
    if (ctx.acc) ctx.emit('search', 'Services', { acc: ctx.acc, services: services as unknown as JsonValue });
}

mockStartup((ctx) => {
    if (ctx.scripted) addWorld(ctx);
});

mockHandler('mock.deltachat', (_args, ctx) => {
    addWorld(ctx);
});

function needGateway(ctx: MockContext): DeltaWorld {
    const w = world(ctx);
    if (!w.on) throw new Error('no Delta Chat gateway on this server');
    return w;
}

function needKey(ctx: MockContext): DeltaWorld {
    const w = needGateway(ctx);
    if (!w.fpr) throw new Error('no OpenPGP key yet: ox ensure first');
    return w;
}

mockHandler('chatmail.status', (_args, ctx) => {
    const w = world(ctx);
    return { built: true, enabled: true, gateway: w.on ? DELTA_GATEWAY : '', fpr: w.fpr, key_state: w.fpr ? 'ready' : 'none' };
});

mockHandler('chatmail.prefs', (args, ctx) => {
    const w = needGateway(ctx);
    if (typeof args.classic === 'string') w.prefs.classic = args.classic;
    if (typeof args.strangers === 'boolean') w.prefs.strangers = args.strangers;
    if (typeof args.mdn === 'boolean') w.prefs.mdn = args.mdn;
    return { ...w.prefs };
});

mockHandler('chatmail.invite', (args, ctx) => {
    const w = needKey(ctx);
    const group = args.room ? `&g=Group&x=${String(args.room).split('@')[0]}` : '';
    const tail = `a=${encodeURIComponent(ctx.acc)}&n=Ann&i=Inv0mock0number&s=Auth0mock0secret${group}`;
    return {
        code: `OPENPGP4FPR:${w.fpr}#${tail}`,
        link: `https://i.delta.chat/#${w.fpr}&${tail}`,
        fpr: w.fpr,
        expires: Math.floor(Date.now() / 1000) + 7 * 86400,
    };
});

mockHandler('chatmail.join', (args, ctx) => {
    const w = needKey(ctx);
    const code = String(args.code ?? '');
    if (!/^(openpgp4fpr:|https:\/\/i\.delta\.chat\/#)/i.test(code)) throw new Error('not a Delta Chat invite: no OPENPGP4FPR');
    const acc = ctx.acc;
    const step = (s: string) => ctx.emit('chatmail', 'SecureJoin', { acc, jid: DELTA_BOB, group: '', role: 'joiner', step: s });
    ctx.later(() => step('auth-required'), 300);
    ctx.later(() => {
        w.verified.add(DELTA_BOB);
        step('done');
        ctx.emit('chatmail', 'Verified', { acc, jid: DELTA_BOB, fpr: FPR.split('').reverse().join('') });
    }, 900);
    return DELTA_BOB;
});

mockHandler('chatmail.contact', (args, ctx) => {
    const jid = String(args.jid ?? '').toLowerCase();
    const verified = world(ctx).verified.has(jid);
    return { addr: 'bob@example.org', fpr: verified ? FPR : '', prefer: 'mutual', recommendation: verified ? 'encrypt' : 'available', source: verified ? 'verified' : '', verified };
});

mockHandler('chatmail.create_group', (_args, ctx) => {
    needKey(ctx);
    return `mockGroup${Math.random().toString(36).slice(2, 10)}@${DELTA_GATEWAY}`;
});

for (const m of ['rename_group', 'set_group_avatar', 'add_member', 'remove_member']) {
    mockHandler(`chatmail.${m}`, (_args, ctx) => {
        needKey(ctx);
        return '';
    });
}

mockHandler('ox.status', (_args, ctx) => {
    const w = world(ctx);
    return { built: true, fpr: w.fpr, state: w.fpr ? 'ready' : 'none', backup: false };
});

mockHandler('ox.ensure', (_args, ctx) => {
    const w = world(ctx);
    if (!w.fpr) {
        w.fpr = FPR;
        ctx.emit('ox', 'State', { acc: ctx.acc, fpr: w.fpr, state: 'ready' });
    }
    return w.fpr;
});

mockHandler('ox.backup', (_args, ctx) => {
    const w = world(ctx);
    if (!w.fpr) throw new Error('no key on this device');
    return { code: 'MOCK-BACK-UPCO-DE12-3456-7890', fpr: w.fpr };
});

mockHandler('ox.restore', (args, ctx) => {
    const w = world(ctx);
    if (String(args.code ?? '').replace(/[\s-]/g, '').length !== 24) throw new Error('the code does not open the backup');
    w.fpr = FPR;
    ctx.emit('ox', 'State', { acc: ctx.acc, fpr: w.fpr, state: 'ready' });
    return w.fpr;
});

// The gateway translates a mail address into its contact (jabber:iq:gateway); the others as before.
const translate = findMockHandler('gateway.translate');
mockHandler('gateway.translate', (args, ctx): JsonValue | void => {
    if (String(args.jid ?? '').toLowerCase() === DELTA_GATEWAY) {
        const address = String(args.address ?? '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new Error('Not a mail address (bad-request)');
        return `${address.replace('@', '\\40')}@${DELTA_GATEWAY}`;
    }
    if (!translate) throw new Error('The gateway does not translate addresses');
    return translate(args, ctx);
});
