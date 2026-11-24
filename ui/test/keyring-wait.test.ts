// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { DesktopKey, KEYRING_NO_ANSWER, KEYRING_SLOW_MS, KEYRING_WAIT_MS, desktopKey, type DesktopOs } from '../src/state/desktop-key.js';
import { installAutoEncrypt, storageControl } from '../src/state/storage.js';
import '../src/views/storage-gate.js';
import '../src/views/app-shell.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import { WAIT } from './timing.js';

/*
 * A locked Linux keyring (the tester on 0.8.18, 2026-11-24: an endless
 * "Loading…" at the first start, the keyring's unlock window never seen):
 * the Secret Service's unlock prompt has no time limit, so a keyring call
 * the page waits on may never answer. Past KEYRING_SLOW_MS the gate says it
 * waits for the keyring, with Not now (the encryption at start) or Cancel
 * (an unlock); past KEYRING_WAIT_MS the page stops waiting by itself. A
 * call given up on is never acted on when it answers late: no store is
 * encrypted, opened or made without its key.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(ok: () => boolean, what: string, ms = WAIT.timeout) {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`never: ${what}`);
        await wait(5);
    }
}

const K = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

/** A shell call that answers only when told to (`answer`), like a keyring whose prompt nobody sees. */
function pending() {
    let answer: (v: unknown) => void = () => undefined;
    const promise = new Promise<unknown>((r) => (answer = r));
    return { promise, answer: (v: unknown) => answer(v) };
}

type Answer = unknown | Error | ((args: Record<string, unknown> | undefined) => unknown);

function keyShell(answers: Record<string, Answer>) {
    const asked: string[] = [];
    const defaults: Record<string, Answer> = {
        device_key_probe: true,
        device_key_read: null,
        presence_key_probe: { available: false, hardware: false, kind: 'none' },
    };
    const load = async () =>
        (async (cmd: string, args?: Record<string, unknown>) => {
            asked.push(cmd);
            const a = cmd in answers ? answers[cmd] : defaults[cmd];
            if (a instanceof Error) throw a;
            return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : (a ?? null);
        }) as never;
    return { asked, load };
}

let uninstall: () => void;
beforeAll(() => {
    uninstall = installAutoEncrypt();
});
afterAll(() => uninstall());
afterEach(() => document.body.replaceChildren());

async function start(options: ConstructorParameters<typeof MockTransport>[0], load: () => Promise<never>, os: DesktopOs = 'linux') {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    desktopKey(store, load, os);
    const begun = store.begin('');
    const sent: string[] = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'storage') sent.push(method);
        return request(module, method, args as never);
    }) as typeof backend.request;
    return { backend, store, begun, sent };
}

async function gate(store: Store) {
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = store.state.storageStatus;
    store.subscribe(() => (el.status = store.state.storageStatus));
    document.body.replaceChildren(el);
    await el.updateComplete;
    return el;
}

async function stop(backend: Backend) {
    await wait(80);
    await backend.stop();
}

describe('a keyring call that does not answer', () => {
    it('is said after a moment, and Stop waiting rejects it as not answered; the late answer goes nowhere', async () => {
        const call = pending();
        const { backend, store, begun, sent } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, keyShell({ device_key_read: () => call.promise }).load);
        await begun;
        const dk = desktopKey(store);
        const read = dk.unlockOnce();
        expect(dk.waitingKeyring).toBe(false);
        await until(() => dk.waitingKeyring, 'the wait said', KEYRING_SLOW_MS + WAIT.timeout);
        dk.stopWaiting();
        expect(await read).toBe(false);
        expect(dk.waitingKeyring).toBe(false);
        expect(dk.error).toBe('The system keyring did not answer.');
        call.answer(K);
        await wait(20);
        expect(sent).not.toContain('unlock');
        expect(store.state.storageStatus).toBe('locked');
        await stop(backend);
    });

    it('gives up by itself after KEYRING_WAIT_MS; not answered is not missing', async () => {
        vi.useFakeTimers();
        try {
            const dk = new DesktopKey({} as never, keyShell({ device_key_probe: () => new Promise(() => undefined) }).load, 'linux');
            const probe = dk.probe(true);
            await vi.advanceTimersByTimeAsync(KEYRING_SLOW_MS);
            expect(dk.waitingKeyring).toBe(true);
            await vi.advanceTimersByTimeAsync(KEYRING_WAIT_MS);
            expect(await probe).toBe(false);
            expect(dk.waitingKeyring).toBe(false);
            // No "no keyring" warning for a keyring that is only locked.
            expect(dk.missing).toBe(false);
            expect(dk.available).toBe(null);
        } finally {
            vi.useRealTimers();
        }
    });

    it('is not cut on a Mac or Windows, where the platform’s own dialog is in front', async () => {
        const call = pending();
        const { backend, store, begun } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, keyShell({ device_key_read: () => call.promise }).load, 'macos');
        await begun;
        const dk = desktopKey(store);
        const read = dk.unlockOnce();
        await wait(KEYRING_SLOW_MS + 200);
        expect(dk.waitingKeyring).toBe(false);
        dk.stopWaiting();
        call.answer(null);
        expect(await read).toBe(false);
        expect(dk.error).toBe('');
        await stop(backend);
    });

    it('at the first start: the gate says it waits, Not now opens the plaintext store as it was, and a late key encrypts nothing', async () => {
        const create = pending();
        const shell = keyShell({ device_key_create: () => create.promise });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load);
        await begun;
        expect(storageControl(store).tierStep).toBe('encrypt');
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('.keyring-skip'), 'the keyring wait', KEYRING_SLOW_MS + WAIT.timeout);
        const root = g.shadowRoot!;
        expect(root.querySelector('.loading p')!.textContent).toBe('Waiting for the system keyring…');
        expect(root.querySelector('.keyring-wait')!.textContent).toBe('Its unlock window may be behind this one.');
        expect(root.querySelector('.keyring-skip')!.textContent!.trim()).toBe('Not now');
        root.querySelector<HTMLButtonElement>('.keyring-skip')!.click();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(store.state.storageStatus).toBe('plaintext');
        const c = storageControl(store);
        expect(c.error).toBe('');
        // The person unlocks the keyring later: the key comes, nothing is done with it.
        create.answer(K);
        await wait(50);
        expect(sent).not.toContain('encrypt');
        expect(store.state.storageStatus).toBe('plaintext');
        await stop(backend);
    });

    it('a cancelled unlock leaves the fresh store plaintext and never encrypts it without a key', async () => {
        const shell = keyShell({ device_key_create: new Error('Couldn’t access platform secure storage: prompt dismissed') });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent).not.toContain('encrypt');
        expect(store.state.storageStatus).toBe('plaintext');
        await stop(backend);
    });

    it('unlocking a locked store: Cancel goes to the lost card with Try again, nothing opened or destroyed', async () => {
        const call = pending();
        let calls = 0;
        const shell = keyShell({ device_key_read: () => (++calls === 1 ? call.promise : K) });
        const { backend, store, begun, sent } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, shell.load);
        await begun;
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('.keyring-skip'), 'the keyring wait', KEYRING_SLOW_MS + WAIT.timeout);
        const root = g.shadowRoot!;
        expect(root.querySelector('.keyring-skip')!.textContent!.trim()).toBe('Cancel');
        root.querySelector<HTMLButtonElement>('.keyring-skip')!.click();
        await until(() => !!root.querySelector('.lost'), 'the lost card');
        expect(root.querySelector('.lost .detail')!.textContent).toBe('The system keyring did not answer.');
        call.answer(K);
        await wait(20);
        expect(sent).not.toContain('unlock');
        expect(sent).not.toContain('destroy');
        // Try again: the keyring answers now.
        root.querySelector<HTMLButtonElement>('.retry')!.click();
        await until(() => store.state.storageStatus === 'unlocked', 'unlocked after Try again');
        expect(sent).not.toContain('destroy');
        await stop(backend);
    });

    it('rejects with the one word callers know', () => {
        expect(KEYRING_NO_ANSWER).toBe('keyring-no-answer');
    });
});
