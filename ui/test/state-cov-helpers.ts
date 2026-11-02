import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Helpers of the state coverage tests (test/*-cov.test.ts of src/state):
 * a fake desktop shell answering its commands by name, a wait for the
 * page's promises, and a store begun locked or plaintext over the fake
 * transport.
 */

export type ShellAnswer = unknown | Error | ((args: Record<string, unknown> | undefined) => unknown);

/** The desktop shell's `invoke` as a fake: each command answered by name, an Error thrown; what was asked is kept. */
export function fakeShell(answers: Record<string, ShellAnswer>) {
    const asked: Array<[string, Record<string, unknown> | undefined]> = [];
    const invoke = async (cmd: string, args?: Record<string, unknown>) => {
        asked.push([cmd, args]);
        const a = answers[cmd];
        if (a instanceof Error) throw a;
        return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : (a ?? null);
    };
    const load = async () => invoke as never;
    return { asked, load, invoke };
}

/** Let the page's promises run until `ok` (at least `rounds` turns, at most two seconds), or fail saying what was waited for. */
export async function until(ok: () => boolean, what: string, rounds = 60) {
    const end = Date.now() + 2000;
    for (let i = 0; i < rounds || Date.now() < end; i++) {
        if (ok()) return;
        await flush();
    }
    throw new Error(`never: ${what}`);
}

/** Wait for a request for `module.method` beyond the `seen` already there, then answer it. */
export async function answerNext(transport: FakeTransport, module: string, method: string, value: never | unknown, seen = 0) {
    await until(() => transport.calls(module, method).length > seen, `${module}.${method} asked`);
    transport.answer(module, method, value as never);
    await flush();
}

/** A store begun over the fake transport, its first `storage status` answered `status`. */
export async function begunStore(status: string) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', status);
    await flush();
    return { transport, backend, store, begun };
}

/**
 * Answer the load an opened store does with no account: its settings, the
 * audio engine, an empty account list and the calls.
 */
export async function answerEmptyLoad(transport: FakeTransport) {
    await until(() => transport.calls('setting', 'get').length > 0 || transport.calls('setting', 'get_many').length > 0 || transport.calls('audio', 'engine').length > 0 || transport.calls('account', 'list').length > 0, 'the load');
    transport.answerSettings();
    await flush();
    if (transport.calls('audio', 'engine').length) transport.answer('audio', 'engine', 'native');
    await flush();
    await until(() => transport.calls('account', 'list').length > 0, 'account list');
    transport.answer('account', 'list', []);
    await flush();
    if (transport.calls('calls', 'list').length) transport.answer('calls', 'list', []);
    await flush();
}

export type WireAnswer = unknown | Error | ((args: Record<string, unknown>) => unknown);

/**
 * Answer requests as they are sent, by `module.method` (a value, an Error
 * failing it, or a function of the args answering either); a request with
 * no entry stays unanswered, for the test to answer. Returns the undo.
 */
export function autoAnswer(transport: FakeTransport, answers: Record<string, WireAnswer>): () => void {
    const send = transport.send.bind(transport);
    transport.send = (frame) => {
        send(frame);
        const [module, method, args, token] = frame as unknown as [string, string, Record<string, unknown>, number | undefined];
        const key = `${module}.${method}`;
        // A batched read (`setting get_many`) answers each key as `setting get` would.
        const one = answers['setting.get'];
        const many = (x: Record<string, unknown>) =>
            Object.fromEntries(((x.keys as string[] | undefined) ?? []).map((k) => [k, typeof one === 'function' ? (one as (y: Record<string, unknown>) => unknown)({ ...x, key: k }) : one]));
        if (token === undefined || !(key in answers || (key === 'setting.get_many' && 'setting.get' in answers))) return;
        const a = key in answers ? answers[key] : many;
        queueMicrotask(() => {
            let v: unknown;
            try {
                v = typeof a === 'function' ? (a as (x: Record<string, unknown>) => unknown)(args) : a;
            } catch (err) {
                v = err;
            }
            if (v instanceof Error) transport.deliver(['error', token, v.message]);
            else transport.deliver(['result', token, (v ?? null) as never]);
        });
    };
    return () => {
        transport.send = send;
    };
}
