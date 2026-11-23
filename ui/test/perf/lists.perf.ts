// @vitest-environment happy-dom
import { Session } from 'node:inspector/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';

/*
 * Where the big lists' JavaScript goes (tools/perf/bench-lists-webkit.py
 * times them in WebKitGTK; this says which functions the time is in): the
 * mock under the bench's `?big` world, the whole shell mounted in happy-dom,
 * and V8's CPU profiler over each step. Not a test the gate runs (the name
 * is *.perf.ts): `make perf-lists-profile` (ui/test/perf/vitest.config.ts).
 * Each step's profile goes to build/perf/<step>.cpuprofile, and the top
 * functions by self time are printed.
 */

const OUT = process.env.PERF_OUT || '../build/perf';
const BIG = process.env.PERF_BIG || '2000,5000,20000';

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

it('profiles the big lists', { timeout: 600_000 }, async () => {
    const { useBigWorld, LONG } = await import('../../src/protocol/mock/big-world.js');
    useBigWorld(BIG);
    const { Backend } = await import('../../src/protocol/backend.js');
    const { MockTransport } = await import('../../src/protocol/mock/mock-transport.js');
    const { Store } = await import('../../src/state/store.js');
    await import('../../src/views/features.js');
    const { AimAppShell } = await import('../../src/views/app-shell.js');
    const { workspaces } = await import('../../src/state/workspaces.js');
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 20000 });
    await backend.start();
    const store = new Store(backend);
    const settle = async () => {
        for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
        await shell.updateComplete;
    };
    const session = new Session();
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.setSamplingInterval', { interval: 1000 });
    mkdirSync(OUT, { recursive: true });
    const step = async (name: string, fn: () => Promise<void> | void) => {
        await session.post('Profiler.start');
        const t0 = performance.now();
        await fn();
        await settle();
        const ms = performance.now() - t0;
        const { profile } = (await session.post('Profiler.stop')) as unknown as { profile: { nodes: Node[]; samples: number[]; timeDeltas: number[] } };
        writeFileSync(`${OUT}/${name}.cpuprofile`, JSON.stringify(profile));
        console.log(`perf ${name}: ${ms.toFixed(0)} ms wall\n${top(profile)}`);
    };

    const shell = new AimAppShell();
    await step('boot', async () => {
        await store.begin();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        for (let i = 0; i < 50 && store.state.chats.length < 1000; i++) await settle();
    });
    await step('open', async () => {
        await store.openChat(LONG);
    });
    await step('update', async () => {
        const c = store.state.chats[300]!;
        for (let i = 0; i < 5; i++) {
            const m = { ...c.last_message!, timestamp: Date.now() * 1000 + i, content: { type: 'text' as const, body: `fresh ${i}` } };
            backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: store.state.activeAccount, jid: c.jid, item: { ...c, last_message: m, last_activity: m.timestamp } as never } });
            await settle();
        }
    });
    await step('workspaces', async () => {
        await backend.request('mock', 'workspaces', { names: ['Unread', 'Work'] });
        await settle();
        const ws = workspaces(store);
        for (const n of [1, 0, 2, 0]) {
            const w = ws.list[n];
            if (w) ws.select(w.id);
            await settle();
        }
    });
    await step('search', async () => {
        const list = shell.shadowRoot!.querySelector('aim-chat-list')!;
        const input = list.shadowRoot!.querySelector<HTMLInputElement>('#chat-filter')!;
        let v = '';
        for (const ch of 'person 12') {
            v += ch;
            input.value = v;
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            await settle();
        }
    });
    await step('older', async () => {
        const H = store.history;
        for (let i = 0; i < 20; i++) {
            const n = H.state.messages.length;
            H.loadOlder();
            for (let k = 0; k < 100 && H.state.messages.length === n; k++) await new Promise((r) => setTimeout(r, 5));
            await settle();
        }
    });
    await backend.stop();
});
