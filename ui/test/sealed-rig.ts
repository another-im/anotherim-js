import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * The mock with what goes over the wire kept, for OpenPGP's and Delta Chat's
 * tests (openpgp.test.ts, chatmail.test.ts): the account's switches, a chat
 * view on a chat, and a wait.
 */

export const ANN = 'ann@another.im';

export const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

export async function until(ok: () => unknown, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${ok}`);
        await settle();
    }
}

/** The modules a build option carries (libtacky client.tcl PROTOCOL_MODULES). */
const MODULES: Record<string, string> = { omemo: 'omemo', otr: 'otr', mtproto: 'mtproto', matrix: 'olm', ox: 'openpgp', chatmail: 'chatmail' };

export class Tapped implements Transport {
    #inner = new MockTransport({ autoScript: false });
    #onFrame: ((f: InboundFrame) => void) | null = null;
    sent: OutboundFrame[] = [];
    /** The transfer folder a browser's worker has. */
    readonly files = this.#inner.files;
    /** `library version` without these, as a build without them answers, and their modules' methods refused as it refuses them. */
    constructor(readonly without: readonly string[] = []) {}
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = (f) => {
            if (f[0] === 'result' && this.without.length && f[2] && typeof f[2] === 'object' && 'protocols' in (f[2] as object)) {
                const v = f[2] as Record<string, JsonValue>;
                onFrame(['result', f[1], { ...v, protocols: (v.protocols as string[]).filter((p) => !this.without.includes(p)) }]);
            } else onFrame(f);
        };
        return this.#inner.start(this.#onFrame);
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const gone = MODULES[frame[0]];
        if (gone && this.without.includes(gone) && !frame[1].startsWith('webapp_') && !(gone === 'olm' && frame[1] === 'state')) {
            const said = `${frame[0]} ${frame[1]}: this build has no ${gone} (libtacky built with WITH_${gone.toUpperCase()}=0)`;
            if (frame[3] !== undefined) queueMicrotask(() => this.#onFrame?.(['error', frame[3]!, said, { code: `TACKY NOT_BUILT ${gone}` }]));
            return;
        }
        this.#inner.send(frame);
    }
    stop() {
        this.#onFrame = null;
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
    calls(module: string, method: string): Record<string, JsonValue>[] {
        return this.sent.filter((f) => f[0] === module && f[1] === method).map((f) => (f[2] ?? {}) as Record<string, JsonValue>);
    }
}

export async function world(on: { openpgp?: boolean; chatmail?: boolean; without?: string[] } = {}) {
    const transport = new Tapped(on.without);
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await until(() => store.state.connState[ANN] === 'connected');
    const turn = (key: string, value: boolean) => backend.notify('setting', 'set', { acc: ANN, key, value: value ? '1' : '0' });
    if (on.openpgp) turn('openpgp_enabled', true);
    if (on.chatmail) turn('chatmail_enabled', true);
    if (on.openpgp || on.chatmail) await store.api.wire.ox.ensure({ acc: ANN });
    return { transport, backend, store, turn };
}

export async function page(store: Store, jid: string) {
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(view);
    await view.updateComplete;
    await settle();
    const root = view.shadowRoot!;
    const lock = () => root.querySelector<HTMLButtonElement>('header .tool.lock');
    const hold = () => lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    return { view, root, lock, hold };
}

/** An element of `tag` with these properties, in the page and drawn. */
export async function mount<T extends HTMLElement>(tag: string, props: Record<string, unknown>): Promise<T> {
    const el = document.createElement(tag) as T & { updateComplete: Promise<unknown> };
    Object.assign(el, props);
    document.body.append(el);
    await el.updateComplete;
    return el;
}
