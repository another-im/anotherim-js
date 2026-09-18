import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import type { ChatEntry, ConnState, Message, RosterItem, StorageStatus } from '../protocol/model.js';
import { storageGating } from '../protocol/model.js';
import { TackyApi } from '../protocol/api.js';

/** Everything a view may read. Treated as immutable: replaced, never mutated. */
export interface AppState {
    accounts: string[];
    /** The account whose chats are shown. Empty before the first account arrives. */
    activeAccount: string;
    connState: Record<string, ConnState>;
    /** Last `conn <ConnError>`/`<AuthError>` per account, for the banner. */
    connError: Record<string, string>;
    chats: ChatEntry[];
    roster: RosterItem[];
    /** The open chat's JID, or empty for none. */
    openChat: string;
    /** History of the open chat only; switching chats re-reads it. */
    messages: Message[];
    /**
     * True while the store is not usable -- the web StorageGate. Set from
     * `storage.status`, and cleared only by a state that does not gate.
     */
    storageBlocked: boolean;
    /** The store's own word for why, shown on the gate. Empty before the read. */
    storageStatus: StorageStatus;
    /** A fatal reason the shell shows instead of the app. */
    fatal: string;
}

type Listener = (state: AppState) => void;

/**
 * The single place backend events turn into view state.
 *
 * The rule the Qt client encodes in `BackendBinding.h` applies here too: when
 * an account's session reaches `connected`, everything that was asked before
 * that was answered by a backend with no server behind it, so it is asked
 * again. `#reseed` is that re-read.
 */
export class Store {
    readonly api: TackyApi;

    #backend: Backend;
    #listeners = new Set<Listener>();
    #state: AppState = {
        accounts: [],
        activeAccount: '',
        connState: {},
        connError: {},
        chats: [],
        roster: [],
        openChat: '',
        messages: [],
        storageBlocked: true,
        storageStatus: '',
        fatal: '',
    };

    constructor(backend: Backend) {
        this.#backend = backend;
        this.api = new TackyApi(backend);
    }

    get state(): AppState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Wire the event handlers, clear the storage gate, then load. */
    async begin(): Promise<void> {
        this.#wire();
        try {
            // A bare string, not an object -- `storage.tcl`'s `status` returns
            // the state directly and the schema table gives it no shape.
            const status = await this.api.storageStatus();
            this.#patch({ storageStatus: status, storageBlocked: storageGating(status) });
            if (storageGating(status)) {
                // `storage` is the only module installed while the gate is up,
                // so there is nothing else worth asking for yet. The unlock or
                // the migration will send us through `storage <Unlocked>`.
                return;
            }
        } catch (err) {
            this.#patch({ fatal: `storage.status did not answer: ${message(err)}` });
            return;
        }
        await this.#loadAccounts();
    }

    // -- commands the views call ---------------------------------------

    async openChat(jid: string): Promise<void> {
        const acc = this.#state.activeAccount;
        this.#patch({ openChat: jid, messages: [] });
        if (!acc || !jid) return;
        const messages = await this.api.messageHistory(acc, jid, { limit: 100 });
        // A second click while the first read was in flight wins.
        if (this.#state.openChat !== jid) return;
        this.#patch({ messages });
        const chat = this.#state.chats.find((c) => c.jid === jid);
        const last = messages.at(-1);
        if (chat && chat.unread > 0 && last) this.api.messageMarkOwnRead(acc, jid, last.timestamp);
    }

    send(body: string): void {
        const { activeAccount, openChat } = this.#state;
        if (!activeAccount || !openChat || !body.trim()) return;
        this.api.messageSend(activeAccount, openChat, body);
    }

    selectAccount(acc: string): void {
        if (acc === this.#state.activeAccount) return;
        this.#patch({ activeAccount: acc, chats: [], roster: [], openChat: '', messages: [] });
        detach(this.#reseed(acc), 'reseed');
    }

    // -- event wiring --------------------------------------------------

    #wire(): void {
        this.#backend.on('conn', 'State', (args) => {
            const acc = str(args.acc);
            const state = str(args.state) as ConnState;
            this.#patch({ connState: { ...this.#state.connState, [acc]: state } });
            if (state === 'connected') {
                const { [acc]: _gone, ...rest } = this.#state.connError;
                this.#patch({ connError: rest });
                detach(this.#reseed(acc), 'reseed');
            }
        });

        for (const name of ['ConnError', 'AuthError'] as const) {
            this.#backend.on('conn', name, (args) => {
                const acc = str(args.acc);
                const why = str(args.message) || str(args.condition) || str(args.reason) || name;
                this.#patch({ connError: { ...this.#state.connError, [acc]: why } });
            });
        }

        // The gate comes down on the backend's own say-so: `storage` is the one
        // module installed while it is up, so nothing else could tell us.
        for (const name of ['Unlocked', 'Status', 'Encrypted', 'Decrypted'] as const) {
            this.#backend.on('storage', name, () => detach(this.#recheckStorage(), 'storage.status'));
        }

        this.#backend.on('account', 'Added', () => detach(this.#loadAccounts(), 'account.list'));
        this.#backend.on('account', 'Removed', () => detach(this.#loadAccounts(), 'account.list'));

        this.#backend.on('chatlist', 'Item', (args) => {
            if (str(args.acc) !== this.#state.activeAccount) return;
            const item = args.item as unknown as ChatEntry | undefined;
            if (!item) return;
            const chats = this.#state.chats.filter((c) => c.jid !== item.jid);
            chats.push(item);
            chats.sort((a, b) => b.last_activity - a.last_activity);
            this.#patch({ chats });
        });

        this.#backend.on('message', 'New', (args) => {
            if (str(args.jid) !== this.#state.openChat) return;
            const m = args.message as unknown as Message | undefined;
            if (!m) return;
            this.#patch({ messages: insert(this.#state.messages, m) });
        });

        /*
         * A field the event carries wins, **including when it is empty**.
         *
         * `server_status: ""` is not "no news": it is the whole of the good
         * news, the server confirming it has the message, and `fail_reason: ""`
         * is a failure being taken back. A `|| previous` fallback treats both
         * as absent and keeps the old value, which left every message the
         * backend had confirmed sitting on `pending` for ever.
         */
        const merge = (m: Message, args: Record<string, JsonValue | undefined>): Message => ({
            ...m,
            server_status: 'server_status' in args ? str(args.server_status) : m.server_status,
            remote_status: 'remote_status' in args ? str(args.remote_status) : m.remote_status,
            fail_reason: 'fail_reason' in args ? str(args.fail_reason) : m.fail_reason,
        });

        this.#backend.on('message', 'Status', (args) => {
            this.#patchMessage(num(args.timestamp), (m) => merge(m, args));
        });

        /*
         * The server acknowledged a pending send.
         *
         * A separate event from `<Status>` because it can do something no other
         * one does: when the server stored the message under a different
         * stamp, `newtimestamp` is that stamp and the row has to be rekeyed to
         * it -- the key is the timestamp, so anything later about this message
         * arrives under the new one and would miss a row still filed under the
         * old. `ChatModel::applyConfirmed` is the same handler on the Qt side.
         *
         * Not handling it at all was why an outgoing message never stopped
         * saying "Sending": this is the only event that ends that state.
         */
        this.#backend.on('message', 'Confirmed', (args) => {
            const ts = num(args.timestamp);
            const moved = num(args.newtimestamp);
            this.#patchMessage(ts, (m) => ({
                ...merge(m, args),
                timestamp: moved && moved !== ts ? moved : m.timestamp,
            }));
        });

        this.#backend.on('message', 'Reactions', (args) => {
            const reactions = args.reactions as unknown as Message['reactions'];
            this.#patchMessage(num(args.timestamp), (m) => ({ ...m, reactions }));
        });

        this.#backend.on('message', 'Retracted', (args) => {
            // A retracted row is a tombstone: the backend drops its `content`
            // rather than blanking the body, so this does too.
            this.#patchMessage(num(args.timestamp), (m) => ({
                ...m,
                retracted: true,
                content: undefined,
            }));
        });

        this.#backend.on('message', 'Edited', (args) => {
            const edited = args.message as unknown as Message | undefined;
            if (edited) this.#patchMessage(edited.timestamp, () => edited);
        });

        // A backend error with no token behind it is the only way a module
        // reports a failure it was not asked about; surface it rather than
        // letting it vanish into the console.
        this.#backend.on('error', 'MethodError', (args) => {
            console.error('anotherim: backend method error', args);
        });
    }

    /** Re-read the gate, and load once it is open. */
    async #recheckStorage(): Promise<void> {
        const status = await this.api.storageStatus();
        const gating = storageGating(status);
        const opening = this.#state.storageBlocked && !gating;
        this.#patch({ storageStatus: status, storageBlocked: gating });
        if (opening) await this.#loadAccounts();
    }

    async #loadAccounts(): Promise<void> {
        const accounts = await this.api.accountList();
        const activeAccount = this.#state.activeAccount || accounts[0] || '';
        this.#patch({ accounts, activeAccount });
        if (activeAccount) await this.#reseed(activeAccount);
    }

    /** Re-read everything that depends on a live session. */
    async #reseed(acc: string): Promise<void> {
        if (acc !== this.#state.activeAccount) return;
        const [chats, roster] = await Promise.all([
            this.api.chatList(acc).catch(() => [] as ChatEntry[]),
            this.api.rosterGet(acc).catch(() => [] as RosterItem[]),
        ]);
        if (acc !== this.#state.activeAccount) return;
        this.#patch({ chats: [...chats].sort((a, b) => b.last_activity - a.last_activity), roster });
        if (this.#state.openChat) await this.openChat(this.#state.openChat);
    }

    #patchMessage(timestamp: number, fn: (m: Message) => Message): void {
        let hit = false;
        const messages = this.#state.messages.map((m) => {
            if (m.timestamp !== timestamp) return m;
            hit = true;
            return fn(m);
        });
        if (hit) this.#patch({ messages });
    }

    #patch(part: Partial<AppState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * Put a message into the list by timestamp, replacing a row already there.
 *
 * The replacement is the point. A `message <New>` frame and a re-read of the
 * history are two reports of the same row, and they race: `#reseed` runs on
 * every `conn <State> connected`, so a message sent moments earlier arrives
 * once in the read and once in the event. Appending blindly showed it twice.
 */
function insert(messages: Message[], m: Message): Message[] {
    const at = messages.findIndex((x) => x.timestamp === m.timestamp);
    if (at >= 0) return messages.with(at, m);
    // Nearly always the newest, so scan from the end.
    let i = messages.length;
    while (i > 0 && (messages[i - 1] as Message).timestamp > m.timestamp) i--;
    return [...messages.slice(0, i), m, ...messages.slice(i)];
}

/**
 * Run a promise nobody awaits and report what it does.
 *
 * Every one of these starts in an event handler, where there is no caller to
 * take a rejection -- and the commonest rejection is the honest one, a read
 * still in flight when the backend stops. Dropping it with `void` leaves an
 * unhandled rejection in the console (and a failed test run); swallowing it
 * silently would hide a real backend error. So it is logged, once, by name.
 */
function detach(work: Promise<unknown>, what: string): void {
    work.catch((err: unknown) => console.warn(`anotherim: ${what} did not finish:`, message(err)));
}

function str(v: JsonValue | undefined): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function num(v: JsonValue | undefined): number {
    return typeof v === 'number' ? v : Number(v ?? 0);
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
