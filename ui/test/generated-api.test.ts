import { describe, expect, it } from 'vitest';
import { METHOD_KINDS, TackyWire } from '../src/protocol/generated/api.js';
import { TackyApi } from '../src/protocol/api.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The generated wire (schema/tacky.schema.json -> tools/api/gen_ts.py): what it
 * sends is the frame the schema names, with the kind the schema gives it.
 * check-api keeps the file in step with the schema; this keeps the file's
 * shape honest.
 */
describe('generated wire', () => {
    it('sends a notify as a three-element frame and a request with a token', async () => {
        const { transport, backend } = await fakeBackend();
        const wire = new TackyWire(backend);
        wire.conn.set_online({ online: 0 });
        const reply = wire.account.list<string[]>({ enabled: 1 });
        expect(transport.calls('conn', 'set_online')).toEqual([[{ online: 0 }, undefined]]);
        const [[args, token]] = transport.calls('account', 'list');
        expect(args).toEqual({ enabled: 1 });
        expect(typeof token).toBe('number');
        transport.answer('account', 'list', ['a@example.org']);
        await expect(reply).resolves.toEqual(['a@example.org']);
    });

    it('lists every method it carries with the kind the class sends', async () => {
        const { transport, backend } = await fakeBackend();
        const wire = new TackyWire(backend) as unknown as Record<string, Record<string, (a: object) => unknown>>;
        for (const [name, kind] of Object.entries(METHOD_KINDS)) {
            const [mod, meth] = name.split('.') as [string, string];
            const out = wire[mod]![meth]!.call(wire[mod], {});
            const frame = transport.sent.at(-1)!;
            expect([frame[0], frame[1]]).toEqual([mod, meth]);
            expect(frame.length).toBe(kind === 'request' ? 4 : 3);
            expect(out instanceof Promise).toBe(kind === 'request');
            if (out instanceof Promise) out.catch(() => undefined);
        }
    });

    it('is what TackyApi sends through', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        api.accountEnable('a@example.org');
        void api.storageStatus();
        expect(transport.calls('account', 'enable')).toEqual([[{ acc: 'a@example.org' }, undefined]]);
        expect(transport.calls('storage', 'status')[0]![1]).toBeTypeOf('number');
        expect(api.wire).toBeInstanceOf(TackyWire);
    });
});
