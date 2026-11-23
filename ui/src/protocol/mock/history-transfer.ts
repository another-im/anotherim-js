import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * libtacky's `historytransfer` (1.3.0) as the sheet sees it: one other
 * device of the account online ("Laptop"), which accepts a request and
 * shows the seven emoji; a confirmation runs to Done with a few progress
 * steps. `mock historyRequested` has that device ask this one, for the
 * sender's screens. The code is fixed, both devices "agree".
 */

const SAS = [12, 18, 13, 21, 31, 25, 29];
const EMOJI = ['🐟', '🍄', '🐙', '☁️', '🤖', '🍓', '❤️'];
const NAMES = ['Fish', 'Mushroom', 'Octopus', 'Cloud', 'Robot', 'Strawberry', 'Heart'];

function peer(ctx: MockContext): string {
    return `${ctx.acc}/laptop`;
}

function code(ctx: MockContext, id: string): Record<string, JsonValue> {
    return {
        acc: ctx.acc,
        id,
        jid: peer(ctx),
        device: 4242,
        label: 'Laptop',
        fingerprint: '3f1c'.repeat(16),
        own_fingerprint: 'a07e'.repeat(16),
        verified: false,
        sas: SAS,
        sas_emoji: EMOJI,
        sas_names: NAMES,
    };
}

let serial = 0;

mockHandler('historytransfer.devices', (_args, ctx) => [
    { jid: peer(ctx), resource: 'laptop', name: 'another.im', form: 'pc', device: 4242, label: 'Laptop' },
]);

mockHandler('historytransfer.request', (_args, ctx) => {
    const id = `mock-ht-${++serial}`;
    ctx.later(() => ctx.emit('historytransfer', 'Accepted', code(ctx, id)), 300);
    return id;
});

mockHandler('historytransfer.confirm', (args, ctx) => {
    const id = String(args.id ?? '');
    const role = id.startsWith('mock-ht-asked') ? 'sender' : 'receiver';
    const steps: Array<[string, number, number]> =
        role === 'receiver'
            ? [
                  ['download', 0, 2],
                  ['download', 1, 2],
                  ['import', 120, 240],
              ]
            : [
                  ['export', 240, 240],
                  ['upload', 1, 2],
              ];
    steps.forEach(([phase, done, total], i) =>
        ctx.later(() => ctx.emit('historytransfer', 'Progress', { acc: ctx.acc, id, role, phase, done, total }), 400 + i * 400),
    );
    ctx.later(
        () => ctx.emit('historytransfer', 'Done', { acc: ctx.acc, id, role, count: 240, skipped: 0, chats: role === 'receiver' ? ['pavel@another.im'] : [] }),
        400 + steps.length * 400 + 400,
    );
    return '';
});

mockHandler('historytransfer.cancel', (args, ctx) => {
    const id = String(args.id ?? '');
    ctx.later(() => ctx.emit('historytransfer', 'Failed', { acc: ctx.acc, id, role: id.startsWith('mock-ht-asked') ? 'sender' : 'receiver', reason: 'cancelled' }));
    return '';
});

mockHandler('mock.historyRequested', (_args, ctx) => {
    ctx.emit('historytransfer', 'Requested', code(ctx, `mock-ht-asked-${++serial}`));
    return null;
});

// The history relay's `ask` (libtacky's historyrelay): nothing is missing in the mock's world.
mockHandler('historyrelay.ask', () => 0);
