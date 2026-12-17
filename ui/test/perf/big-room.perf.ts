// @vitest-environment happy-dom
import { Session } from 'node:inspector/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';

/*
 * Where a big public room's JavaScript goes, opened and then joined (the
 * owner's ru@chat.404.city, 2026-12-17: 0.10.0's page froze on Android):
 * mock/big-room.ts's room of 500 occupants (PERF_OCC) and 1000 lines, the
 * shell mounted in happy-dom, V8's profiler over each step, as
 * lists.perf.ts does. `make perf-lists-profile` runs it with the rest;
 * profiles in build/perf/bigroom-*.cpuprofile.
 */

const OUT = process.env.PERF_OUT || '../build/perf';

interface Node {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    hitCount: number;
    children?: number[];
}

function top(profile: { nodes: Node[]; samples: number[]; timeDeltas: number[] }, n = 25): string {
    const self = new Map<string, number>();
    const byId = new Map(profile.nodes.map((x) => [x.id, x]));
    profile.samples.forEach((id, i) => {
        const node = byId.get(id)!;
        const f = node.callFrame;
        const key = `${f.functionName || '(anon)'} ${f.url.replace(/^.*\/ui\//, '').replace(/^.*node_modules\//, 'nm/')}:${f.lineNumber + 1}`;
        self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    const total = [...self.values()].reduce((a, b) => a + b, 0);
    return (
        `  total ${total.toFixed(0)} ms\n` +
        [...self.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, n)
            .map(([k, ms]) => `  ${ms.toFixed(1).padStart(8)} ms  ${k}`)
            .join('\n')
    );
}

it('profiles a big public room opened and joined', { timeout: 600_000 }, async () => {
    const { Backend } = await import('../../src/protocol/backend.js');
    const { MockTransport } = await import('../../src/protocol/mock/mock-transport.js');
    const { MOCK_BIG_ROOM } = await import('../../src/protocol/mock/big-room.js');
    const { Store } = await import('../../src/state/store.js');
    await import('../../src/views/features.js');
    const { AimAppShell } = await import('../../src/views/app-shell.js');
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 20000 });
    await backend.start();
    const store = new Store(backend);
    const shell = new AimAppShell();
    const settle = async () => {
        for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
        await shell.updateComplete;
    };
    const session = new Session();
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 500 });
    mkdirSync(OUT, { recursive: true });
    const step = async (name: string, fn: () => Promise<void> | void) => {
        await session.post('Profiler.start');
        const t0 = performance.now();
        await fn();
        await settle();
        const ms = performance.now() - t0;
        const { profile } = (await session.post('Profiler.stop')) as unknown as { profile: { nodes: Node[]; samples: number[]; timeDeltas: number[] } };
        writeFileSync(`${OUT}/bigroom-${name}.cpuprofile`, JSON.stringify(profile));
        console.log(`perf bigroom ${name}: ${ms.toFixed(0)} ms wall\n${top(profile)}`);
    };
    await store.begin();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await settle();
    await backend.request('mock', 'bigRoom', { occupants: Number(process.env.PERF_OCC || 500), messages: 1000, unread: 300 });
    await settle();
    await step('open', async () => {
        await store.openChat(MOCK_BIG_ROOM);
    });
    await step('join', async () => {
        await backend.request('mock', 'bigRoomJoin', {});
        for (let i = 0; i < 10; i++) await settle();
    });
    await backend.stop();
});
