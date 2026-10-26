import { vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TackyApi } from '../src/protocol/api.js';

/** One event the mock broadcast, as a subscriber sees it. */
export interface SeenEvent {
    module: string;
    name: string;
    args: Record<string, JsonValue>;
}

/**
 * The mock backend as the app has it -- a `Backend` over a `MockTransport`,
 * with every broadcast recorded -- on fake timers, so the mock's `later`
 * steps run when a test moves the clock rather than after real sleeps.
 */
export interface MockRig {
    mock: MockTransport;
    backend: Backend;
    api: TackyApi;
    events: SeenEvent[];
    /** A request, its reply taken once the mock's next task ran. */
    call<T = JsonValue>(module: string, method: string, args?: Args): Promise<T>;
    /** A request the mock refuses: its error's words. */
    refused(module: string, method: string, args?: Args): Promise<string>;
    /** A notify, and the mock's task for it run. */
    tell(module: string, method: string, args?: Args): Promise<void>;
    /** Move the clock: the mock's later steps due by then run. */
    after(ms: number): Promise<void>;
    /** The events of one kind seen so far. */
    seen(module: string, name: string): Array<Record<string, JsonValue>>;
    stop(): Promise<void>;
}

/**
 * `fresh`: the classes from a module graph a test imported anew (after
 * `vi.resetModules()`), for a mock module whose module-level state the test
 * wants unspent.
 */
export async function mockRig(
    options: ConstructorParameters<typeof MockTransport>[0] = {},
    fresh?: { MockTransport: typeof MockTransport; Backend: typeof Backend; TackyApi: typeof TackyApi },
): Promise<MockRig> {
    vi.useFakeTimers();
    const mock = new (fresh?.MockTransport ?? MockTransport)({ autoScript: false, ...options });
    const backend = new (fresh?.Backend ?? Backend)(mock, { timeoutMs: 0 });
    const events: SeenEvent[] = [];
    backend.on(null, null, (args, module, name) => events.push({ module, name, args }));
    await backend.start();
    const after = (ms: number) => vi.advanceTimersByTimeAsync(ms).then(() => undefined);
    const call = async <T = JsonValue>(module: string, method: string, args: Args = {}): Promise<T> => {
        const p = backend.request<T>(module, method, args);
        p.catch(() => undefined);
        await after(0);
        return p;
    };
    return {
        mock,
        backend,
        api: new (fresh?.TackyApi ?? TackyApi)(backend),
        events,
        call,
        async refused(module, method, args = {}) {
            try {
                await call(module, method, args);
            } catch (err) {
                return String((err as Error).message).replace(/^.*?: /, '');
            }
            throw new Error(`${module}.${method} was answered`);
        },
        async tell(module, method, args = {}) {
            backend.notify(module, method, args);
            await after(0);
        },
        after,
        seen: (module, name) => events.filter((e) => e.module === module && e.name === name).map((e) => e.args),
        async stop() {
            await backend.stop();
            vi.useRealTimers();
        },
    };
}

/** The mock's classes from a module graph imported anew: its module-level state unspent. */
export async function freshMock(): Promise<{ MockTransport: typeof MockTransport; Backend: typeof Backend; TackyApi: typeof TackyApi }> {
    vi.resetModules();
    const [m, b, a] = await Promise.all([
        import('../src/protocol/mock/mock-transport.js'),
        import('../src/protocol/backend.js'),
        import('../src/protocol/api.js'),
    ]);
    return { MockTransport: m.MockTransport, Backend: b.Backend, TackyApi: a.TackyApi };
}
