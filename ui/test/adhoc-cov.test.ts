import { describe, expect, it } from 'vitest';
import { AdhocCommand } from '../src/state/adhoc.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * XEP-0050 commands at their edges: Cancel with nothing running goes back
 * to the list, a command with no account says not connected, a stage with
 * no notes shows none, and an error answering a sheet already gone is
 * dropped.
 */

const ACC = 'ann@another.im';
const SVC = 'another.im';

describe('an ad-hoc command, the edges', () => {
    it('goes back to the list on Cancel when nothing is executing', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, SVC);
        cmd.start('ping');
        transport.answer('adhoc', 'execute', { status: 'completed', node: 'ping' });
        await flush();
        expect(cmd.state.status).toBe('completed');
        expect(cmd.state.notes).toEqual([]);
        cmd.cancel();
        expect(cmd.state).toMatchObject({ node: '', status: 'idle' });
        // Nothing was sent for it.
        expect(transport.calls('adhoc', 'execute')).toHaveLength(1);
    });

    it('says not connected for a command with no account, and sends nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, '', SVC);
        cmd.start('ping');
        expect(cmd.state.error).toBe('Not connected.');
        expect(transport.calls('adhoc', 'execute')).toEqual([]);
    });

    it('drops an error that answers a sheet already closed', async () => {
        const { transport, backend } = await fakeBackend();
        const cmd = new AdhocCommand(backend, ACC, SVC);
        const seen: string[] = [];
        cmd.subscribe((s) => seen.push(s.status));
        cmd.start('ping');
        cmd.dispose();
        transport.fail('adhoc', 'execute', 'item-not-found');
        await flush();
        expect(cmd.state.status).not.toBe('failed');
        expect(cmd.state.error).toBe('');
        expect(seen).not.toContain('failed');
        // No session was open: no cancel goes out.
        expect(transport.sent.filter((f) => f[0] === 'adhoc')).toHaveLength(1);
        // A reset while the request was out drops its error the same way.
        const again = new AdhocCommand(backend, ACC, SVC);
        again.start('ping');
        again.reset();
        transport.fail('adhoc', 'execute', 'bad-request');
        await flush();
        expect(again.state.error).toBe('');
    });
});
