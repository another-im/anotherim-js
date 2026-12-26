// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { buildConfig } from '../src/build-config.js';
import { PENDING_KEY, redirectHost, ssoLogin } from '../src/state/sso.js';
import { Store } from '../src/state/store.js';
import '../src/views/sso-signin.js';
import '../src/views/welcome.js';
import type { AimWelcome } from '../src/views/welcome.js';

/*
 * A browser tab back from the organisation's broker with a refusal says it
 * without a press (issue #310): on the welcome in the organisation's card,
 * beside accounts already here in a notice.
 */

const BROKER = 'https://sso.example.ee';
const saved = { ...buildConfig };
const WORDS = 'The sign-in service answered without an account.';

beforeEach(() => {
    Object.assign(buildConfig, { brokerUrl: BROKER, brokerNamed: true, clientId: 'x', auth: { ...buildConfig.auth, sso: true } });
});

afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
});

/** The page back from the broker, whose answer names no account. */
function cameBack() {
    const redirectUri = 'https://chat.example.ee/?sso=callback';
    let href = `${redirectUri}&code=c0de&state=kept`;
    const items = new Map([[PENDING_KEY, JSON.stringify({ state: 'kept', verifier: 'v', redirectUri, broker: BROKER, clientId: 'x' })]]);
    const win = {
        location: {
            get href() {
                return href;
            },
        },
        sessionStorage: { getItem: (k: string) => items.get(k) ?? null, removeItem: (k: string) => void items.delete(k) },
        history: { replaceState: (_d: unknown, _t: string, url: string) => (href = new URL(url, href).href) },
    } as unknown as Window;
    const host = redirectHost(win);
    host.post = async () => ({ status: 200, text: JSON.stringify({ jid: 'chat.example', credential: { type: 'password', secret: 's' } }) });
    return { win, host };
}

async function opened(accounts?: []) {
    const backend = new Backend(new MockTransport({ autoScript: false, ...(accounts ? { accounts } : {}) }), { timeoutMs: 2000 });
    const store = new Store(backend);
    const toast = vi.spyOn(store.ui, 'toast');
    const back = cameBack();
    const sso = ssoLogin(store, back.host);
    await backend.start();
    await store.begin();
    return { backend, store, toast, sso, win: back.win };
}

async function welcome(store: Store): Promise<AimWelcome> {
    const el = document.createElement('aim-welcome') as AimWelcome;
    el.store = store;
    el.phase = 'signin';
    document.body.append(el);
    await el.updateComplete;
    return el;
}

const card = (el: AimWelcome) => el.shadowRoot!.querySelector('aim-signin-card');

describe('back from the broker with a refusal', () => {
    it("opens the organisation's card on the welcome, once, with the refusal's words", async () => {
        const { backend, store, toast, sso, win } = await opened([]);
        const el = await welcome(store);
        expect(card(el)).toBeNull();
        await sso.resume(win);
        await el.updateComplete;
        await card(el)!.updateComplete;
        expect(card(el)!.stage).toBe('sso');
        expect(card(el)!.shadowRoot!.querySelector('.banner')?.textContent).toBe(WORDS);
        expect(toast).not.toHaveBeenCalled();
        // Back to the welcome, and it stays there.
        el.back();
        await el.updateComplete;
        expect(card(el)).toBeNull();
        await backend.stop();
    });

    it('is a notice beside the accounts already here', async () => {
        const { backend, sso, toast, win } = await opened();
        await sso.resume(win);
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith(WORDS, 8000));
        expect(toast).toHaveBeenCalledTimes(1);
        await backend.stop();
    });

    it('leaves the welcome alone on an ordinary load', async () => {
        const { backend, store, sso } = await opened([]);
        const el = await welcome(store);
        sso.refuse('something else');
        await el.updateComplete;
        expect(card(el)).toBeNull();
        await backend.stop();
    });
});
