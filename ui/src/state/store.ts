import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import type {
    ChatEntry,
    ConnState,
    MediaEngine,
    Message,
    RosterItem,
    StorageStatus,
    Transfer,
} from '../protocol/model.js';
import { messageAttachments, storageGating } from '../protocol/model.js';
import { TackyApi } from '../protocol/api.js';
import { Attachments } from './attachments.js';
import { Avatars } from './avatars.js';
import { Settings } from './settings.js';
import { Ui } from './ui.js';
import { Calls, type Call } from './calls.js';
import { callDevices } from './call-devices.js';
import { uploadAndSend, type PendingUpload } from './uploads.js';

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
     * What has happened to each attachment, keyed by the url the message
     * quotes -- the `aesgcm://` one for an encrypted share, since that is what
     * the row carries and what identifies it.
     */
    transfers: Record<string, Transfer>;
    /**
     * Files going up right now, which have no message row yet: the page does
     * the upload, so there is nothing for the backend to have told us about
     * until it finishes. Drawn under the history, in the open chat only.
     */
    uploads: PendingUpload[];
    /** Every call the backend has told us about, keyed by sid, across accounts. */
    calls: Record<string, Call>;
    /**
     * A call that never got a sid says why in its chat for a few seconds
     * (`ChatPage.qml`'s `callNotice`). Keyed by `noticeKey(acc, jid)`; read
     * with `noticeFor`.
     */
    callNotices: Record<string, string>;
    /**
     * Where a call's media happens. `remote` means this page holds the peer
     * connection and may offer video; `native` means the backend does, audio
     * only. Empty until asked.
     */
    mediaEngine: MediaEngine | '';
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
    /** Pictures by (account, JID); see `avatars.ts`. */
    readonly avatars: Avatars;
    /** tacky's `setting` table, cached; see `settings.ts`. */
    readonly settings: Settings;
    /** Sheets, menus, dialogs and toasts; see `ui.ts`. */
    readonly ui = new Ui();
    /** The backend, for feature controllers that subscribe to their own module. */
    readonly backend: Backend;

    #backend: Backend;
    #attachments: Attachments;
    #calls: Calls;
    #listeners = new Set<Listener>();
    #connected = new Set<(acc: string) => void>();
    #features = new Map<string, unknown>();
    #uploadAborts = new Map<string, AbortController>();
    #uploadSeq = 0;
    #state: AppState = {
        accounts: [],
        activeAccount: '',
        connState: {},
        connError: {},
        chats: [],
        roster: [],
        openChat: '',
        messages: [],
        transfers: {},
        uploads: [],
        calls: {},
        callNotices: {},
        mediaEngine: '',
        storageBlocked: true,
        storageStatus: '',
        fatal: '',
    };

    constructor(backend: Backend) {
        this.#backend = backend;
        this.api = new TackyApi(backend);
        this.avatars = new Avatars(backend, this.api);
        this.settings = new Settings(backend, this.api);
        this.backend = backend;
        this.#attachments = new Attachments(this.api, (url, t) =>
            this.#patch({ transfers: { ...this.#state.transfers, [url]: t } }),
        );
        this.#attachments.useContactTest((jid) =>
            this.#state.roster.some(
                (r) => r.jid === jid && (r.subscription === 'to' || r.subscription === 'from' || r.subscription === 'both'),
            ),
        );
        this.#calls = new Calls(this.api, (calls) => this.#patch({ calls }));
        this.#calls.onNotices((callNotices) => this.#patch({ callNotices }));
    }

    /** The call engine, for the call features that act on it directly (devices). */
    get callEngine(): Calls {
        return this.#calls;
    }

    get state(): AppState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * A feature's controller, made on first use and kept for the page's life.
     * How a feature holds state of its own (a room's occupants, the trust
     * list) without this class having to know it exists.
     */
    feature<T>(key: string, make: (store: Store) => T): T {
        let f = this.#features.get(key) as T | undefined;
        if (f === undefined) {
            f = make(this);
            this.#features.set(key, f);
        }
        return f;
    }

    /**
     * Run `fn` whenever an account's session reaches `connected` -- the Qt
     * client's re-read rule (`BackendBinding.h`): whatever was asked before
     * that was answered by a backend with no server behind it, so a feature
     * that holds backend state asks again here.
     */
    onConnected(fn: (acc: string) => void): () => void {
        this.#connected.add(fn);
        return () => this.#connected.delete(fn);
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
        if (jid !== this.#state.openChat) {
            // The pictures of the chat being left go; the bytes behind them
            // stay in the browser's cache, so coming back costs no request.
            this.#attachments.release();
            this.#patch({ transfers: {} });
        }
        this.#patch({ openChat: jid, messages: [] });
        if (!acc || !jid) return;
        const messages = await this.api.messageHistory(acc, jid, { limit: 100 });
        // A second click while the first read was in flight wins.
        if (this.#state.openChat !== jid) return;
        this.#patch({ messages });
        for (const m of messages) this.#fetchInline(m);
        const chat = this.#state.chats.find((c) => c.jid === jid);
        const last = messages.at(-1);
        if (chat && chat.unread > 0 && last) this.api.messageMarkOwnRead(acc, jid, last.timestamp);
    }

    send(body: string): void {
        const { activeAccount, openChat } = this.#state;
        if (!activeAccount || !openChat || !body.trim()) return;
        this.api.messageSend(activeAccount, openChat, body);
    }

    /**
     * Add an account and sign it in: `account.add` then `account.enable`,
     * both notifies, exactly as `AccountsModel::add` does it. The outcome is
     * a `conn <State>` or `conn <AuthError>` on the rail, not a reply here.
     *
     * `websocketUrl`, when given, is stored as the account's `websocket_url`:
     * the RFC 7395 endpoint the backend dials instead of the domain's TCP
     * port. In a browser it is the only way to connect at all, so the sign-in
     * sheet asks for it. Empty is left out rather than sent, so re-adding an
     * account keeps the URL it already has.
     */
    signIn(acc: string, password: string, websocketUrl = ''): void {
        const url = websocketUrl.trim();
        this.api.accountAdd(url ? { acc, password, websocket_url: url } : { acc, password });
        this.api.accountEnable(acc);
    }

    /**
     * Send files, which in a browser means uploading them ourselves.
     *
     * Each gets a row of its own straight away (`uploads`), because the
     * backend has nothing to tell us about it until the bytes are up: that is
     * the cost of the page owning the HTTP, and drawing our own row is the
     * whole of paying it. The row disappears as the real message arrives.
     */
    sendFile(files: Iterable<File>): void {
        const { activeAccount, openChat } = this.#state;
        if (!activeAccount || !openChat) return;
        for (const file of files) this.#startUpload(activeAccount, openChat, file);
    }

    /** Give up on one that is still going up, or clear one that failed. */
    cancelUpload(id: string): void {
        this.#uploadAborts.get(id)?.abort();
        this.#uploadAborts.delete(id);
        this.#dropUpload(id);
    }

    /**
     * Fetch an attachment the reader asked for. Never gated: the policy and
     * the size cap exist for the ones we decided to fetch on their behalf.
     */
    loadAttachment(url: string, mime = ''): void {
        this.#attachments.want(url, { mime });
    }

    /** The full-size image behind an attachment, for opening or saving. */
    openAttachment(url: string, mime = ''): Promise<string> {
        return this.#attachments.full(url, mime);
    }

    /** Ask for the active account's whole chat list again (`ChatListModel::refresh`). */
    async refreshChats(): Promise<void> {
        const acc = this.#state.activeAccount;
        if (!acc) return;
        const chats = await this.api.chatList(acc);
        if (acc !== this.#state.activeAccount) return;
        this.#patch({ chats: [...chats].sort((a, b) => b.last_activity - a.last_activity) });
    }

    // -- calls ---------------------------------------------------------

    /** Ring the open chat's contact. Video only where the page owns the media. */
    startCall(jid: string, video = false): void {
        const acc = this.#state.activeAccount;
        if (!acc || !jid) return;
        const remote = this.#state.mediaEngine === 'remote';
        detach(this.#calls.place(acc, jid, video && remote, remote), 'calls.start');
    }

    /** Take a chat's call notice down (tapped, as `ChatPage.qml`'s TapHandler). */
    dismissCallNotice(acc: string, jid: string): void {
        this.#calls.dismissNotice(acc, jid);
    }

    /**
     * One of the card's buttons: accept, reject, hangup, mute, camera,
     * dismiss, again ("Call again" on a card that is over), expand (the call
     * view, `CallWindow.qml`).
     */
    callAction(sid: string, action: string): void {
        const call = this.#state.calls[sid];
        if (!call) return;
        const remote = this.#state.mediaEngine === 'remote';
        switch (action) {
            case 'again':
                detach(this.#calls.again(sid, remote, remote), 'calls.start');
                return;
            case 'expand':
                this.ui.open('call', { sid });
                return;
            case 'accept':
                this.#calls.accept(sid);
                return;
            case 'reject':
                this.#calls.reject(sid);
                return;
            case 'hangup':
                this.#calls.hangup(sid);
                return;
            case 'mute':
                // Where the backend holds the microphone there is no track to
                // disable: mute is its gain at 0, for every call at once.
                if (this.#state.mediaEngine === 'native') callDevices(this).setMuted('capture', !call.muted);
                else this.#calls.setMuted(sid, !call.muted);
                return;
            case 'camera':
                this.#calls.setCameraOff(sid, !call.cameraOff);
                return;
            case 'dismiss':
                this.#calls.dismiss(sid);
                return;
            default:
                return;
        }
    }

    #startUpload(acc: string, chat: string, file: File): void {
        const id = `up-${++this.#uploadSeq}`;
        const abort = new AbortController();
        this.#uploadAborts.set(id, abort);
        const pending: PendingUpload = {
            id,
            chat,
            name: file.name,
            size: file.size,
            mime: file.type,
            // An image shows itself while it uploads; the object URL is the
            // page's own copy and costs no request.
            preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : '',
            url: '',
            loaded: 0,
            total: file.size,
            error: '',
        };
        this.#patch({ uploads: [...this.#state.uploads, pending] });

        uploadAndSend(this.api, acc, chat, file, {
            signal: abort.signal,
            onProgress: ({ loaded, total }) =>
                this.#patchUpload(id, (u) => ({ ...u, loaded, total: total || u.size })),
        })
            .then((url) => {
                /*
                 * Held, not dropped. `sendFile` is a notify, so the real row
                 * comes back a round trip later; dropping here leaves a gap
                 * with nothing in the chat where the file was. The `<New>`
                 * quoting this url is what ends it, and the timer is only
                 * there so a lost event cannot strand the row for ever.
                 */
                this.#patchUpload(id, (u) => ({ ...u, url, loaded: u.total }));
                setTimeout(() => this.#dropUpload(id), 10_000);
            })
            .catch((err: unknown) => {
                if (err instanceof Error && err.name === 'AbortError') {
                    this.#dropUpload(id);
                    return;
                }
                // Kept on screen rather than dropped: the file is still in the
                // page and the reader is the only one who can decide to retry
                // it, so the row stays until they dismiss it.
                this.#patchUpload(id, (u) => ({ ...u, error: message(err) }));
            })
            .finally(() => this.#uploadAborts.delete(id));
    }

    /** Retire the page's own row for a file, now that the real one is here. */
    #uploadLanded(m: Message): void {
        const urls = new Set(messageAttachments(m).map((a) => a.url));
        for (const u of this.#state.uploads) {
            if (u.url && urls.has(u.url)) this.#dropUpload(u.id);
        }
    }

    #patchUpload(id: string, fn: (u: PendingUpload) => PendingUpload): void {
        const uploads = this.#state.uploads.map((u) => (u.id === id ? fn(u) : u));
        this.#patch({ uploads });
    }

    #dropUpload(id: string): void {
        const going = this.#state.uploads.find((u) => u.id === id);
        if (!going) return;
        if (going.preview) URL.revokeObjectURL(going.preview);
        this.#patch({ uploads: this.#state.uploads.filter((u) => u.id !== id) });
    }

    /**
     * Start the downloads a rendered message implies.
     *
     * Images only, and `auto` for anything not our own: our own sends quote a
     * public URL we just put there, so there is nothing to be careful about.
     * `ChatModel::fetchThumbs` draws the same line. Asked for unconditionally,
     * because `Attachments` joins a fetch in flight and answers a finished one
     * from memory -- a second record of what we have already asked for would
     * only be a staler copy of that one.
     */
    #fetchInline(m: Message): void {
        for (const a of messageAttachments(m)) {
            if (a.type !== 'image' || !a.url) continue;
            this.#attachments.want(a.url, { auto: !m.is_outgoing, from: m.jid ?? '', mime: a.mime });
        }
    }

    selectAccount(acc: string): void {
        if (acc === this.#state.activeAccount) return;
        this.#attachments.release();
        this.#patch({
            activeAccount: acc,
            chats: [],
            roster: [],
            openChat: '',
            messages: [],
            transfers: {},
        });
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
                for (const fn of [...this.#connected]) {
                    try {
                        fn(acc);
                    } catch (err) {
                        console.error('anotherim: a connected hook threw', err);
                    }
                }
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

        // Every `calls <...>`: the state ones and, with a remote engine, the
        // four media ones. One handler, because the engine is one thing.
        this.#backend.on('calls', null, (args, _module, name) => this.#calls.handle(name, args));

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

        // The other two of `chatlist`'s three events (`ChatListModel::handleEvent`):
        // a row gone -- a contact removed, a bookmark dropped -- and "start
        // over", which is answered by asking for the whole list again.
        this.#backend.on('chatlist', 'Remove', (args) => {
            if (str(args.acc) !== this.#state.activeAccount) return;
            const jid = str(args.jid);
            if (this.#state.chats.some((c) => c.jid === jid)) {
                this.#patch({ chats: this.#state.chats.filter((c) => c.jid !== jid) });
            }
        });
        this.#backend.on('chatlist', 'Changed', (args) => {
            if (str(args.acc) === this.#state.activeAccount) detach(this.refreshChats(), 'chatlist.get');
        });

        this.#backend.on('message', 'New', (args) => {
            if (str(args.jid) !== this.#state.openChat) return;
            const m = args.message as unknown as Message | undefined;
            if (!m) return;
            this.#patch({ messages: insert(this.#state.messages, m) });
            this.#fetchInline(m);
            this.#uploadLanded(m);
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
        // Before anything is drawn, so no image is fetched under a policy
        // looser than the one the reader chose.
        await this.#attachments.loadPolicy();
        if (!this.#state.mediaEngine) {
            // A backend without the method is an old one, which is native.
            const mediaEngine = await this.api.audioEngine().catch(() => 'native' as const);
            this.#patch({ mediaEngine });
        }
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
        // Calls that outlived a reload of the page, as `CallsModel` re-seeds.
        this.#calls.seed(acc, await this.api.callsList(acc).catch(() => []));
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
