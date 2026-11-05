// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { DRAFT_SYNC_MS } from '../src/state/draft-sync.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import { AimChatList } from '../src/views/chat-list.js';
import { AimChatView } from '../src/views/chat-view.js';
import { AimComposer } from '../src/views/composer.js';
import '../src/views/features.js';
import { WAIT } from './timing.js';

/*
 * The page's budget for one keystroke in the message field, the one that
 * tools/perf/bench-typing-webkit.py measured in WebKitGTK: one Lit update of
 * the composer per key and none of the panes around it (the chat view, the
 * chat list, the shell), no backend request at all, the chat state's
 * `composing` once on the first key, and the draft published only after it
 * has rested DRAFT_SYNC_MS. A key that costs more on the page is a
 * regression, whatever the engine then paints.
 */

const PAVEL = 'pavel@another.im';
const TEXT = 'twenty keys typed in';

const realSetTimeout = globalThis.setTimeout;
const wait = (ms: number) => new Promise((r) => realSetTimeout(r, ms));

const view = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimChatView>('aim-chat-view')!;
const field = (shell: AimAppShell) =>
    view(shell).shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!;

async function settle(shell: AimAppShell) {
    for (let i = 0; i < 5; i++) {
        await wait(0);
        await shell.updateComplete;
        const v = view(shell);
        if (v) await v.updateComplete;
    }
}

/** A shell on the mock with PAVEL's chat open, every frame the page sends from then on kept. */
async function boot() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    // Booted is every `conn <State>` of the account landed: the mock's own
    // `connecting` and, 400 ms on, `connected`, and the echo of each
    // `conn pull State` a chat opened sends (history.ts), `connected` again.
    // One landing while the keys are counted redraws the shell, though no
    // key caused it.
    let pulls = 0;
    let states = 0;
    const tell = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        if (m === 'conn' && n === 'pull' && a?.acc === ACCOUNT && a?.event === 'State') pulls++;
        tell(m, n, a);
    };
    backend.on('conn', 'State', (args) => {
        if (args.acc === ACCOUNT) states++;
    });
    await backend.start();
    await store.begin();
    await store.openChat(PAVEL);
    await vi.waitFor(() => {
        expect(store.state.connState[ACCOUNT]).toBe('connected');
        expect(store.history.state.messages.length).toBeGreaterThan(0);
        expect(pulls).toBeGreaterThan(0);
        expect(states).toBe(pulls + 2);
    }, WAIT);
    await settle(shell);
    const requests: Array<[string, string, Args | undefined]> = [];
    const notes: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        requests.push([m, n, a]);
        return request(m, n, a);
    }) as typeof backend.request);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        notes.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    return { backend, store, shell, requests, notes };
}

/** Counts each Lit update of instances of `cls` (its own `update`, wrapped). */
const updates = (cls: { prototype: object }) =>
    vi.spyOn(cls.prototype as { update: (...a: unknown[]) => void }, 'update');

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('the keystroke budget', () => {
    it('is one composer update per key, no pane redrawn, no request, composing once, the draft after its rest', async () => {
        const { backend, store, shell, requests, notes } = await boot();
        expect(TEXT.length).toBe(20);
        const composer = updates(AimComposer);
        const panes = { 'aim-chat-view': updates(AimChatView), 'aim-chat-list': updates(AimChatList), 'aim-app-shell': updates(AimAppShell) };
        // The app's clock held still, so a slow machine cannot let the draft's rest or the chat state's pause pass between two keys.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const perKey: number[] = [];
        let states: string[] = [];
        for (const ch of TEXT) {
            const before = composer.mock.calls.length;
            const el = field(shell);
            el.value += ch;
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            await settle(shell);
            perKey.push(composer.mock.calls.length - before);
            if (perKey.length === 1) states = notes.filter((f) => f[0] === 'message' && f[1] === 'chat_state').map((f) => String(f[2].state));
        }
        expect(field(shell).value).toBe(TEXT);
        expect(perKey).toEqual(Array(TEXT.length).fill(1));
        expect(Object.fromEntries(Object.entries(panes).map(([k, s]) => [k, s.mock.calls.length]))).toEqual({
            'aim-chat-view': 0,
            'aim-chat-list': 0,
            'aim-app-shell': 0,
        });
        expect(requests).toEqual([]);
        // Composing went out on the first key, and nothing else went out over the twenty.
        expect(states).toEqual(['composing']);
        expect(notes.map((f) => `${f[0]}.${f[1]}`)).toEqual(['message.chat_state']);
        // The draft rests DRAFT_SYNC_MS after the last key before it is published, once.
        const drafts = () => notes.filter((f) => f[0] === 'chats' && f[1] === 'draft');
        vi.advanceTimersByTime(DRAFT_SYNC_MS - 1);
        await settle(shell);
        expect(drafts()).toEqual([]);
        vi.advanceTimersByTime(1);
        await settle(shell);
        expect(drafts().map((f) => f[2].text)).toEqual([TEXT]);
        vi.useRealTimers();
        expect(requests).toEqual([]);
        // The counters do see the panes: another chat opened redraws the chat view.
        await store.openChat('mira@example.org');
        await settle(shell);
        expect(panes['aim-chat-view'].mock.calls.length).toBeGreaterThan(0);
        await backend.stop();
    }, 30_000);
});
