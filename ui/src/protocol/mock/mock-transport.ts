import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../frames.js';
import type { ChatEntry, DataForm, Message, StorageStatus } from '../model.js';
import type { Transport } from '../transport.js';
import { ACCOUNT, CHATS, HISTORY, ROSTER } from './fixtures.js';

/**
 * A backend that answers in the page, so the UI can be built and tested before
 * Tacky runs under Emscripten (plan stage 5).
 *
 * It is a **stand-in, not a simulator**: it implements the frame protocol
 * faithfully -- every token gets exactly one reply, an unimplemented method
 * gets an `error` frame rather than silence, events are broadcast the way the
 * real backend broadcasts them -- and it implements the *semantics* only far
 * enough to drive the views. Anything it invents is in `fixtures.ts`.
 *
 * Two behaviours are deliberate and worth keeping when this is deleted:
 *
 * - replies are delivered on a later task, never synchronously inside `send`,
 *   so a view that depends on synchronous return breaks here rather than in a
 *   browser against the real worker;
 * - `unknownMethodsError` defaults on, which is the §4.5 rule: a method we do
 *   not implement must still answer its token.
 */
export class MockTransport implements Transport {
    #onFrame: ((frame: InboundFrame) => void) | null = null;
    #chats: ChatEntry[] = structuredClone(CHATS);
    #history: Record<string, Message[]> = structuredClone(HISTORY);
    #timers = new Set<ReturnType<typeof setTimeout>>();
    #enabled = new Set<string>([ACCOUNT]);
    #settings = new Map<string, string>([['theme', 'duck']]);
    #omemo = new Map<string, boolean>();
    #latencyMs: number;
    #autoScript: boolean;
    #storageStatus: StorageStatus;

    constructor(options: { latencyMs?: number; autoScript?: boolean; storageStatus?: StorageStatus } = {}) {
        this.#latencyMs = options.latencyMs ?? 0;
        this.#autoScript = options.autoScript ?? true;
        this.#storageStatus = options.storageStatus ?? 'plaintext';
    }

    /** Move the store's state and tell the UI, as an unlock or a migration would. */
    setStorageStatus(status: StorageStatus): void {
        this.#storageStatus = status;
        this.#emit('storage', 'Status', { status });
    }

    async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        // The real backend emits for already-known accounts as taco is built,
        // before anyone has asked it anything.
        this.#later(() => {
            this.#emit('account', 'Added', { acc: ACCOUNT });
            this.#emit('account', 'Enabled', { acc: ACCOUNT });
            this.#emit('conn', 'State', { acc: ACCOUNT, state: 'connecting' });
        });
        this.#later(() => this.#emit('conn', 'State', { acc: ACCOUNT, state: 'connected' }), 400);
        if (this.#autoScript) this.#later(() => this.#incoming(), 6000);
    }

    send(frame: OutboundFrame): void {
        const [module, method, args, token] = frame as [string, string, Args, number | undefined];
        this.#later(() => this.#dispatch(module, method, args ?? {}, token));
    }

    async stop(): Promise<void> {
        for (const t of this.#timers) clearTimeout(t);
        this.#timers.clear();
        this.#onFrame = null;
    }

    // -- dispatch ------------------------------------------------------

    #dispatch(module: string, method: string, args: Args, token: number | undefined): void {
        try {
            const result = this.#call(module, method, args);
            if (result === UNIMPLEMENTED) {
                // §4.5: never go quiet. A notify has no token to answer, so
                // the only honest thing left is to say so in the console.
                if (token === undefined) {
                    console.warn(`mock backend: no such notify ${module}.${method}`);
                } else {
                    this.#send(['error', token, `unimplemented method ${module}.${method}`]);
                }
                return;
            }
            if (token !== undefined) this.#send(['result', token, result]);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (token !== undefined) this.#send(['error', token, message]);
            else console.error(`mock backend: ${module}.${method} threw`, err);
        }
    }

    #call(module: string, method: string, args: Args): JsonValue | typeof UNIMPLEMENTED {
        const acc = String(args.acc ?? ACCOUNT);
        // `message.*` keys the conversation as `chat`, everything else as
        // `jid`, and this mock insists on the same one the real backend does.
        // Accepting either would be the friendlier choice and the wrong one:
        // the whole point of a mock the tests run against is that a call which
        // passes here passes there, and `taco`'s message module answers a `jid`
        // with `key "-chat" not known in dictionary` from somewhere deep
        // inside itself, long after the request was accepted.
        const jid = String((module === 'message' ? args.chat : args.jid) ?? '');
        switch (`${module}.${method}`) {
            case 'account.list':
                return [ACCOUNT];
            case 'account.get':
                return { acc, jid: acc, enabled: this.#enabled.has(acc), resource: 'web' };
            case 'account.add':
                this.#enabled.add(acc);
                this.#emit('account', 'Added', { acc });
                return null;
            case 'account.enable':
                this.#enabled.add(acc);
                this.#emit('account', 'Enabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'connecting' });
                this.#later(() => this.#emit('conn', 'State', { acc, state: 'connected' }), 500);
                return null;
            case 'account.disable':
                this.#enabled.delete(acc);
                this.#emit('account', 'Disabled', { acc });
                this.#emit('conn', 'State', { acc, state: 'disconnected' });
                return null;

            case 'storage.status':
                // A bare string, as `storage.tcl` returns it: `plaintext`,
                // `unlocked`, `locked`, `pending-encrypt`, `pending-decrypt`.
                return this.#storageStatus;
            case 'storage.cancelPending':
                return null;
            case 'storage.unlock':
                if (this.#storageStatus !== 'locked') throw new Error('storage is not locked');
                if (String(args.passphrase ?? '') !== 'hunter2') throw new Error('incorrect passphrase');
                this.#storageStatus = 'unlocked';
                this.#emit('storage', 'Unlocked', {});
                return null;

            case 'chatlist.get':
                return this.#sortedChats() as unknown as JsonValue;
            case 'roster.get':
                return ROSTER as unknown as JsonValue;
            case 'roster.request':
                return null;
            case 'bookmarks.get':
                return this.#chats
                    .filter((c) => c.groupchat)
                    .map((c) => ({ jid: c.jid, name: c.name, nick: 'ann', autojoin: c.autojoin })) as JsonValue;
            case 'bookmarks.request':
                return null;

            case 'message.history':
                return (this.#history[jid] ?? []) as unknown as JsonValue;
            case 'message.send':
                this.#outgoing(jid, String(args.body ?? ''));
                return null;
            case 'message.markOwnRead': {
                const chat = this.#chats.find((c) => c.jid === jid);
                if (chat) {
                    chat.unread = 0;
                    chat.unread_mentions = 0;
                    this.#emit('chatlist', 'Item', { acc, item: chat as unknown as JsonValue });
                }
                return null;
            }
            case 'message.react': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                const emoji = String(args.emoji ?? '');
                if (row) {
                    row.reactions = { ...row.reactions, [emoji]: { reactors: [acc], mine: true } };
                    this.#emit('message', 'Reactions', {
                        acc,
                        jid,
                        timestamp: row.timestamp,
                        reactions: row.reactions as unknown as JsonValue,
                    });
                }
                return null;
            }
            case 'message.retract': {
                const row = (this.#history[jid] ?? []).find((m) => m.timestamp === Number(args.timestamp));
                if (row) {
                    row.retracted = true;
                    row.content = undefined; // a tombstone carries no payload
                    this.#emit('message', 'Retracted', { acc, jid, timestamp: row.timestamp });
                }
                return null;
            }

            case 'muc.isJoined':
                return this.#chats.some((c) => c.jid === jid && c.groupchat);
            case 'muc.myNick':
                return 'ann';
            case 'muc.getSubject':
                return 'Tacky in the browser -- stage 5 is the crux';
            case 'muc.occupants':
                return [
                    { nick: 'ann', role: 'participant', affiliation: 'member', caps: caps() },
                    { nick: 'pavel', role: 'moderator', affiliation: 'owner', caps: caps(true) },
                    { nick: 'mira', role: 'participant', affiliation: 'member', caps: caps() },
                    { nick: 'reed', role: 'visitor', affiliation: 'none', caps: caps() },
                ] as unknown as JsonValue;

            case 'nick.get':
                return jid.split('@')[0] ?? jid;
            case 'setting.get':
                return this.#settings.get(String(args.key ?? '')) ?? '';
            case 'setting.set':
                this.#settings.set(String(args.key ?? ''), String(args.value ?? ''));
                this.#emit('setting', 'Changed', { key: String(args.key ?? ''), value: String(args.value ?? '') });
                return null;

            case 'omemo.setEnabled': {
                const on = args.value === true || args.value === '1';
                this.#omemo.set(jid, on);
                this.#emit('omemo', 'Enabled', { acc, jid, value: on });
                return on;
            }
            case 'omemo.isEnabled':
                return this.#omemo.get(jid) ?? false;
            case 'omemo.trustList':
                return [
                    {
                        device: 1837462,
                        active: true,
                        trust: 'trusted',
                        fingerprint: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f',
                    },
                    {
                        device: 993311,
                        active: true,
                        trust: 'undecided',
                        fingerprint: '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211',
                    },
                ] as unknown as JsonValue;
            case 'omemo.prepareChat':
                return null;

            case 'register.form':
                return REGISTER_FORM as unknown as JsonValue;

            case 'conn.pull':
                this.#emit('conn', 'State', {
                    acc,
                    state: this.#enabled.has(acc) ? 'connected' : 'disconnected',
                });
                return null;

            case 'audio.enumerateDevices':
                return {
                    capture: [{ id: 'default', name: 'Default microphone', default: true }],
                    playback: [{ id: 'default', name: 'Default output', default: true }],
                } as unknown as JsonValue;

            default:
                return UNIMPLEMENTED;
        }
    }

    // -- the moving parts ----------------------------------------------

    /** Accept an outgoing message the way the real one does: pending, then confirmed. */
    #outgoing(jid: string, body: string): void {
        const timestamp = Date.now();
        const row: Message = {
            timestamp,
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            server_status: 'pending',
            content: { type: 'text', body },
        };
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, timestamp, 0);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        // The real progression, in the real vocabulary: the server confirming
        // it is a `<Confirmed>` carrying an *empty* `server_status` -- there is
        // no value meaning "sent" -- and what happens after that is the peer's
        // word, on `remote_status`, under `<Status>`.
        this.#later(() => {
            row.server_status = '';
            this.#emit('message', 'Confirmed', {
                acc: ACCOUNT,
                jid,
                timestamp,
                newtimestamp: timestamp,
                server_status: '',
            });
        }, 350);
        this.#later(() => {
            row.remote_status = 'delivered';
            this.#emit('message', 'Status', { acc: ACCOUNT, jid, timestamp, remote_status: 'delivered' });
        }, 1200);
    }

    /** One scripted inbound message, so the unread path is exercised on its own. */
    #incoming(): void {
        const jid = 'pavel@another.im';
        const timestamp = Date.now();
        const row: Message = {
            timestamp,
            is_outgoing: false,
            nick: 'Pavel',
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            encryption: 'omemo',
            content: {
                type: 'text',
                body: 'The storage crate, mostly -- rusqlite is unconditional.',
                caption: '',
                formatting: [],
                matches: [],
                attachments: [],
            },
        };
        (this.#history[jid] ??= []).push(row);
        this.#touch(jid, timestamp, 1);
        this.#emit('message', 'New', { acc: ACCOUNT, jid, message: row as unknown as JsonValue });
        this.#emit('notify', 'Notify', { acc: ACCOUNT, jid, timestamp, nick: 'Pavel', unread: 1, mention: false });
    }

    #touch(jid: string, at: number, unread: number): void {
        let chat = this.#chats.find((c) => c.jid === jid);
        if (!chat) {
            chat = {
                jid,
                name: jid.split('@')[0] ?? jid,
                groupchat: false,
                autojoin: false,
                last_activity: at,
                unread: 0,
                unread_mentions: 0,
                approved: true,
                groups: [],
            };
            this.#chats.push(chat);
        }
        chat.last_activity = at;
        chat.unread += unread;
        this.#emit('chatlist', 'Item', { acc: ACCOUNT, item: chat as unknown as JsonValue });
    }

    #sortedChats(): ChatEntry[] {
        return [...this.#chats].sort((a, b) => b.last_activity - a.last_activity);
    }

    #emit(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#send(['event', module, name, args]);
    }

    #send(frame: InboundFrame): void {
        this.#onFrame?.(frame);
    }

    #later(fn: () => void, extraMs = 0): void {
        const t = setTimeout(() => {
            this.#timers.delete(t);
            fn();
        }, this.#latencyMs + extraMs);
        this.#timers.add(t);
    }
}

const UNIMPLEMENTED = Symbol('unimplemented');

function caps(all = false) {
    return {
        kick: all,
        ban: all,
        make_moderator: all,
        grant_voice: all,
        revoke_voice: all,
        grant_membership: all,
        revoke_membership: all,
    };
}

/** A registration form with one field of every type the renderer handles. */
const REGISTER_FORM: DataForm = {
    title: 'Register an account',
    instructions: 'Choose a name and a password. The pond is small; be kind.',
    fields: [
        { type: 'fixed', label: '', required: false, value: ['This server is run by volunteers.'], options: [] },
        { name: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
        { name: 'password', type: 'text-private', label: 'Password', required: true, value: [], options: [] },
        { name: 'email', type: 'text-single', label: 'Email', desc: 'Only for password resets.', required: false, value: [], options: [] },
        {
            name: 'locale',
            type: 'list-single',
            label: 'Language',
            required: false,
            value: ['en'],
            options: [
                { label: 'English', value: 'en' },
                { label: 'Eesti', value: 'et' },
                { label: 'Русский', value: 'ru' },
            ],
        },
        {
            name: 'interests',
            type: 'list-multi',
            label: 'Interests',
            required: false,
            value: ['ducks'],
            options: [
                { label: 'Ducks', value: 'ducks' },
                { label: 'Tcl', value: 'tcl' },
                { label: 'Rust', value: 'rust' },
            ],
        },
        { name: 'bio', type: 'text-multi', label: 'About you', required: false, value: [], options: [] },
        { name: 'tos', type: 'boolean', label: 'I accept the terms', required: true, value: ['0'], options: [] },
    ],
};
