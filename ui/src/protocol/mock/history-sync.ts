import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * libtacky's `history` (1.3.0) as the account page and the question see
 * it: one other device of the account, "Laptop", verified and online, whose
 * history was pulled already, so the page says "Up to date". `history pull`
 * walks three chats (<Progress>, then <Pulled>); `mock historyAsked` has
 * that device ask this one, for the question's screens.
 */

const LAPTOP = 4242;
const FP = '3f1c9a07'.repeat(8);

interface World {
    allowed: string;
    asked: boolean;
    pulling: boolean;
}

function world(ctx: MockContext): World {
    let w = ctx.state.get('history-sync') as World | undefined;
    if (!w) ctx.state.set('history-sync', (w = { allowed: 'ask', asked: false, pulling: false }));
    return w;
}

function mode(ctx: MockContext): string {
    const v = ctx.settings.get(`${ctx.acc}\u001fhistory_sync`) ?? ctx.settings.get('history_sync') ?? '';
    return v === '0' ? 'off' : v === 'auto' ? 'auto' : 'ask';
}

mockHandler('history.status', (_args, ctx) => ({
    mode: mode(ctx),
    unreadable: 0,
    verified: 1,
    online: 1,
    pulling: world(ctx).pulling,
    waiting: [],
}));

mockHandler('history.devices', (_args, ctx): JsonValue => {
    const w = world(ctx);
    return [
        {
            device: LAPTOP,
            label: 'Laptop',
            fingerprint: FP,
            allowed: w.allowed,
            asked: w.asked,
            jid: `${ctx.acc}/laptop`,
            waiting: false,
            pull: w.pulling ? 'chats' : 'done',
            kept: 240,
        },
    ];
});

mockHandler('history.allow', (_args, ctx) => {
    Object.assign(world(ctx), { allowed: 'yes', asked: false });
    return '';
});

mockHandler('history.deny', (_args, ctx) => {
    Object.assign(world(ctx), { allowed: 'no', asked: false });
    return '';
});

// Nothing is missing in the mock's world.
mockHandler('history.ask', () => 0);

mockHandler('history.pull', (_args, ctx) => {
    const w = world(ctx);
    w.pulling = true;
    const total = 3;
    for (let done = 0; done <= total; done++) {
        ctx.later(() => ctx.emit('history', 'Progress', { acc: ctx.acc, device: LAPTOP, done, total, kept: done * 80 }), 300 + done * 400);
    }
    ctx.later(() => {
        w.pulling = false;
        ctx.emit('history', 'Pulled', { acc: ctx.acc, device: LAPTOP, kept: 240 });
    }, 300 + (total + 1) * 400);
    return '';
});

mockHandler('mock.historyAsked', (_args, ctx) => {
    world(ctx).asked = true;
    ctx.emit('history', 'Asked', { acc: ctx.acc, device: LAPTOP, label: 'Laptop', fingerprint: FP });
    return null;
});
