import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';

/**
 * A transport under the test's control: nothing is answered unless the test
 * says so, and everything sent is kept to be asserted on. Shared by the
 * state tests; `backend.test.ts` keeps its own, older copy.
 */
/** The privacy choices' unset meanings (sync-0.md §7.6; state/privacy-choices.ts PRIVACY_DEFAULTS). */
const PRIVACY_UNSET = {
    messages_from_strangers: false,
    calls_from_strangers: false,
    contacts_first: false,
    send_chat_markers: true,
    room_markers_public: false,
    send_chat_states: true,
    send_idle: true,
};

const PROTOCOLS = ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc', 'openpgp', 'chatmail'];

export class FakeTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;

    /**
     * Requests answered without the test, by `module.method`: `roster
     * identify` (state/identify.ts asks it before every contact is added),
     * which answers the address as a person's on a server that answers,
     * and `sync status`, libtacky's move into the store done (state/sync.ts
     * writes no moved key before), and `setting privacy_status`, every
     * privacy choice at its unset meaning (state/privacy-choices.ts), and
     * `library version`. A test that wants another answer
     * replaces it, or deletes it to answer by hand.
     */
    auto = new Map<string, (args: Args) => JsonValue>([
        ['sync.status', () => ({ state: 'ready', entries: 0, bytes: 0 })],
        // An account's privacy choices with nothing chosen anywhere (libtacky issue #88): its keys' unset meanings.
        // Spelled out, not imported: this file is imported by vi.mock factories, before the app's modules.
        ['setting.privacy_status', () => ({ joined: false, local: false, devices: [], values: { ...PRIVACY_UNSET }, sources: Object.fromEntries(Object.keys(PRIVACY_UNSET).map((k) => [k, 'default'])) })],
        // Every optional protocol, as the app's own build has them (state/build-protocols.ts).
        ['library.version', () => ({ version: '1.5.0', known: [...PROTOCOLS], protocols: [...PROTOCOLS], features: [] })],
        ['roster.identify', (a) => ({ kind: 'user', jid: String(a.address ?? '').trim().toLowerCase(), protocol: '', category: '', type: '', name: '', gateway: '', exists: false, mux_room: '', reason: '', text: '' })],
    ]);

    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }

    send(frame: OutboundFrame) {
        // Which accounts wait for a route (state/route-hold.ts): none, answered without the test. A test of it uses the mock.
        if (frame[0] === 'setting' && frame[1] === 'get' && (frame[2] as Args)?.key === 'route_hold') {
            const token = frame[3];
            if (token !== undefined) queueMicrotask(() => this.deliver(['result', token, '']));
            return;
        }
        this.sent.push(frame);
        const auto = this.auto.get(`${frame[0]}.${frame[1]}`);
        const token = frame[3];
        if (auto && token !== undefined) {
            // Answered from what holds when the answer goes, as a backend's would.
            queueMicrotask(() => this.deliver(['result', token, auto((frame[2] ?? {}) as Args)]));
        }
    }

    async stop() {
        this.#onFrame = null;
    }

    deliver(frame: InboundFrame) {
        this.#onFrame?.(frame);
    }

    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.deliver(['event', module, name, args]);
    }

    /** Frames sent for `module.method`, as [args, token]. */
    calls(module: string, method: string): Array<[Args, number | undefined]> {
        return this.sent
            .filter((f) => f[0] === module && f[1] === method)
            .map((f) => [f[2] as Args, f[3] as number | undefined]);
    }

    /** Answer the newest request for `module.method`. */
    answer(module: string, method: string, value: JsonValue) {
        const c = this.calls(module, method).at(-1);
        if (!c || c[1] === undefined) throw new Error(`no ${module}.${method} request to answer`);
        this.deliver(['result', c[1], value]);
    }

    /**
     * Answer every settings read sent so far, `setting get` and the batched
     * `setting get_many` alike (Settings sends a turn's reads as one), each
     * key with `value(key)`, "" unless said.
     */
    answerSettings(value: (key: string) => string = () => '') {
        for (const [args, token] of this.calls('setting', 'get')) {
            if (token !== undefined) this.deliver(['result', token, value(String(args.key ?? ''))]);
        }
        for (const [args, token] of this.calls('setting', 'get_many')) {
            const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
            if (token !== undefined) this.deliver(['result', token, Object.fromEntries(keys.map((k) => [k, value(k)]))]);
        }
    }

    /**
     * Answer every sync store read (`sync list`) sent so far, each account's
     * `shared` entries as `entries(acc)` gives them (key -> value), none
     * unless said.
     */
    answerSync(entries: (acc: string) => Record<string, string> = () => ({})) {
        for (const [args, token] of this.calls('sync', 'list')) {
            if (token === undefined) continue;
            const rows = Object.entries(entries(String(args.acc ?? ''))).map(([key, value]) => ({ ns: 'shared', key, exists: true, value, ts: 1, dev: 1, deleted: false }));
            this.deliver(['result', token, { entries: rows, more: false, last: rows.at(-1)?.key ?? '' }]);
        }
    }

    /** Refuse the newest request for `module.method`; `detail` is libtacky 1.5.0's fourth element (ErrorDetail). */
    fail(module: string, method: string, why: string, detail?: Record<string, JsonValue>) {
        const c = this.calls(module, method).at(-1);
        if (!c || c[1] === undefined) throw new Error(`no ${module}.${method} request to fail`);
        this.deliver(detail ? ['error', c[1], why, detail] : ['error', c[1], why]);
    }
}

export async function fakeBackend() {
    const transport = new FakeTransport();
    const backend = new Backend(transport, { timeoutMs: 0 });
    await backend.start();
    return { transport, backend };
}

/** Let queued promise callbacks run. */
export const flush = () => new Promise((r) => setTimeout(r, 0));
