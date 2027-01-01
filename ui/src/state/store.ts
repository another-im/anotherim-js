import { metered } from './metered.js';
import { heldBack, withheld, withheldText } from './mux-rights.js';
import type { Mux } from './mux.js';
import type { Drafts } from './drafts.js';
import { errorCode, detailed, errorCondition, matrixOff, notHere, offToDownload, rawReason, reason, reasonWords, saidLine } from './reason.js';
import type { BuildProtocols } from './build-protocols.js';
import { withKind } from './secret-chat.js';
import { accChatKey } from './per-account.js';
import { awaitRoomWord, RoomUnknown, roomWord } from './room-word.js';
import { afterPaint } from './after-paint.js';
import { mediaTimings, type MediaTiming } from './media-timing.js';
import { mediaOnScreen, onMediaInView } from './media-in-view.js';
import { keyOf, eventKey, type MsgKey } from '../protocol/message-key.js';
import type { Backend } from '../protocol/backend.js';
import { FRONT_KEY } from './local-keys.js';
import { knownSpelling, normJid, sameJid } from '../protocol/jid.js';
import { shortJid, shortSize } from '../views/format.js';
import type {
    Attachment,
    ChatEntry,
    ConnState,
    MediaEngine,
    Message,
    RosterItem,
    StorageStatus,
    Transfer,
} from '../protocol/model.js';
import { isAnimation, isAudio, isVideo, listsRoom, messageAttachments, roomOf, sameChat, storageGating, unlistedSender, withoutRoomShadows } from '../protocol/model.js';
import { TackyApi, threadArgs, type AlbumShare, type SendOptions, type ThreadSend } from '../protocol/api.js';
import { isWebxdc } from '../protocol/webxdc.js';
import type { Mention } from '../protocol/generated/api.js';
import { fitMentions } from './mentions.js';
import { site } from './site.js';
import { language, t } from '../i18n/index.js';
import { Attachments, isMatrixUrl, localUrl, tickSchedule } from './attachments.js';
import { routeFields, routeKind, routeOf, routesByBrowser, sameRoute, type Route } from './route.js';
import { deviceLoginFromUri } from '../protocol/xmpp-uri.js';
import { askRoutes, routeHold } from './route-hold.js';
import { saveToDevice } from './backup.js';
import { androidFiles, byPath, openBytes, saveToDownloads, shareBytes } from './android-files.js';
import { shellStatus } from './android-shell.js';
import { Avatars, takeKeptAvatars, type KeptAvatars } from './avatars.js';
import { Colors } from './colors.js';
import { Settings } from './settings.js';
import { cleansPhotos, directFallback, FILE_DIRECT_FALLBACK, FILE_TRANSFER_P2P, PROFILE_STYLES, preservesHistory, USE_THREADS } from './preferences.js';
import { modules } from '../build-config.js';
import { Ui } from './ui.js';
import { copyImage } from './clipboard.js';
import { Calls, callOver, type Call } from './calls.js';
import { callDevices } from './call-devices.js';
import { ChatHistory, type HistoryHooks } from './history.js';
import { onUploadStatus } from './upload-fallback.js';
import { heldJpeg, jpegOf, photoOut, pickedOf, toClean } from './photo-out.js';
import { NotEncrypted, shareExtras, uploadAndSend, uploadForRow, uploadOnly, type LocalShot, type NoteMark, type PendingUpload } from './uploads.js';
import type { MailChats } from './chatmail.js';
import type { GatewayChats } from './gateway-chat.js';
import type { OmemoChats } from './omemo-chat.js';
import type { OpenPgp } from './openpgp.js';
import { handOver, linkGoes } from './link-guard.js';
import { PlainForwardRefused, RowUploads, type Answer, type RowUpload } from './row-uploads.js';
import { HttpError } from '../protocol/http.js';
import { uploadDeletes } from './upload-delete.js';
import { isAesgcmUrl } from '../protocol/media.js';
import { thumbnail, type WireThumb } from '../protocol/thumbs.js';
import { writeFile, type SaveOptions, type TransportFiles } from '../protocol/transport.js';
import { noteExtension } from './voice-recorder.js';
import { DirectTransfers, type DirectTransfer } from './direct-transfers.js';
import { Batcher, steadySchedule } from './batch.js';
import { LastPresence, takeLastPresence, tracks } from './last-presence.js';
import { callReach, offlineCallQuestion, type CallReach } from './call-reach.js';
import { blocking } from './blocking.js';
import { outbox } from './outbox.js';
import { heldOf, type HeldFile } from './held-file.js';
import { Staging, type Staged, type StageView } from './staging.js';
import { UploadLimits } from './upload-limit.js';
import { anyOtherCall, oneCallAtATime } from './one-call.js';
import { wireBool, wireStr } from '../protocol/coerce.js';
import { localGet, localSet } from './local.js';
import { refusalOf } from './own-changes.js';
import { rowAtGateway, rowIsMegolm } from '../protocol/megolm.js';
import { signInProtocolError } from './sign-in-protocol.js';
import { notePhase } from '../long-tasks.js';

/** Everything a view may read. Treated as immutable: replaced, never mutated. */
export interface AppState {
    accounts: string[];
    /**
     * Whether `accounts` is the backend's answer rather than the initial
     * empty list. The welcome screen is for an install with no account, and
     * it must not flash on every start in the moment before the list lands.
     */
    accountsKnown: boolean;
    /**
     * The account in front: the open chat's, else the one picked in the
     * header's account menu (`selectAccount`) -- what New chat, the
     * presence, the roster and the open chat's every action go by. Empty
     * before the first account arrives.
     */
    activeAccount: string;
    connState: Record<string, ConnState>;
    /** Last `conn <ConnError>`/`<AuthError>` per account, for the banner. */
    connError: Record<string, string>;
    /**
     * Every account's chats in one list, newest first, each row stamped
     * with its account (`ChatEntry.acc`): a chat is (account, JID), and
     * two accounts may both have one with the same JID.
     */
    chats: ChatEntry[];
    /**
     * The accounts whose chat list (`chatlist get`) has been answered since
     * the page began: whoever has to place a chat on the list -- a notice
     * tapped before the page was up (`state/notifications.ts`) -- waits for
     * the account's name here rather than finding the list still empty.
     */
    chatsListed: string[];
    /** The accounts whose chat list could not be read with the store open; each is read again until it answers (`#rereadChats`). */
    chatsFailed: string[];
    /** The account in front's roster. */
    roster: RosterItem[];
    /** The open chat's JID, or empty for none. Always a chat of `activeAccount`. */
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
    /**
     * The composer trays' files going up ahead of Send (state/staging.ts),
     * by the tile's id (`QueuedFile.id`): each tile's progress, or why it
     * failed. A tile with none waits for Send, as before.
     */
    staged: Record<string, StageView>;
    /**
     * Files going straight to or from a contact's device (JINGLE-FT.md),
     * keyed by the message row's key (`transferOf`): the backend carries these and
     * reports each step as `file <Update>`; a row draws its own by its key.
     */
    direct: Record<string, DirectTransfer>;
    /**
     * The paths of files sent from here that are no longer where the backend
     * was handed them (`file describe` found nothing): a failed upload of
     * one cannot be retried, and its row says so instead of offering to.
     */
    goneFiles: Record<string, true>;
    /**
     * Our own pictures sent by path (`Transport.hostUploads`), as the page
     * drew them while they went up, by that path: the backend's row draws
     * this until its url lands, and then the attachment takes it over
     * (`Attachments.settle`), so the picture is never fetched or re-read.
     */
    localShots: Record<string, LocalShot>;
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
    /**
     * An account's store is doing its one-time work at the first open after
     * an update (libtacky's index builds, `storage <Upgrading>`
     * until the last `<Upgraded>`): the gate's wait says "Updating your
     * messages…" meanwhile, since the account answers nothing until then.
     */
    storageUpgrading: boolean;
    /** A fatal reason the shell shows instead of the app. */
    fatal: string;
}

type Listener = (state: AppState) => void;

/** The installation setting libtacky takes the stream's xml:lang from (`#tellLanguage`). */
export const STREAM_LANGUAGE = 'language';

const openHooks = new Set<(store: Store) => void>();

/**
 * Run `fn` each time a store opens for business -- the storage gate has
 * cleared, so every module is installed and `setting` answers. The Qt
 * client's `AppController::applyStoredPreferences`: screenshot protection, the log
 * switches and the preferences are stored rather than announced, so whoever
 * holds them asks here. Registered at import time by a feature module, which
 * has no store yet; a store already open runs it at once.
 */
export function onStoreOpen(fn: (store: Store) => void): () => void {
    openHooks.add(fn);
    for (const store of openStores) runOpenHook(fn, store);
    return () => openHooks.delete(fn);
}

const openStores = new Set<Store>();

const plaintextStartHooks = new Set<(store: Store) => void>();

/**
 * Run `fn` when the main window's store answers `plaintext` at start, before
 * anything opens: a hook that takes `holdStorageGate()` there keeps the
 * storage gate up over the plaintext store until it lets go. What
 * state/storage.ts does to encrypt a plaintext store with this device's
 * key (encryption is on by default wherever a platform key store exists).
 */
export function onPlaintextStart(fn: (store: Store) => void): () => void {
    plaintextStartHooks.add(fn);
    return () => plaintextStartHooks.delete(fn);
}

const beforeOpenHooks = new Set<(store: Store) => void>();

/**
 * Run `fn` when the main window's encrypted store answers `unlocked` and the
 * gate is about to clear: a hook that takes `holdStorageGate()` there keeps
 * the gate up until it lets go. What state/storage.ts does on Android while
 * the install has no PIN yet. It may run more than once for one open.
 */
export function onBeforeOpen(fn: (store: Store) => void): () => void {
    beforeOpenHooks.add(fn);
    return () => beforeOpenHooks.delete(fn);
}

function runOpenHook(fn: (store: Store) => void, store: Store): void {
    try {
        fn(store);
    } catch (err) {
        console.error('anotherim: a store-open hook threw', err);
    }
}

/**
 * The single place backend events turn into view state.
 *
 * The rule the Qt client encodes in `BackendBinding.h` applies here too: when
 * an account's session reaches `connected`, everything that was asked before
 * that was answered by a backend with no server behind it, so it is asked
 * again. `#reseed` is that re-read.
 */
/**
 * Said in the chat when a call is asked of a peer whose entry is not
 * `callable` (`CallsModel::startFailed`'s slot, drawn as the call notice).
 */
export const CANNOT_CALL = t('This contact cannot take a call right now.');

/** How often, and how many times, the store's status is read again while the main tier is on its way under the open chats (`Store.checkMainTier`). */
export const TIER_POLL_MS = 1_000;
export const TIER_POLLS = 30;
/** How long the roster in front stays quiet before it is read again after a change (`Store#rosterMoved`). */
export const ROSTER_SETTLE_MS = 250;
/** The longest a read of the roster waits while changes keep coming. */
export const ROSTER_MAX_WAIT_MS = 3_000;
/** How long after a failed chat list re-read it is made again, the wait doubled at each failure up to RESEED_RETRY_MAX_MS. */
export const RESEED_RETRY_MS = 2_000;
export const RESEED_RETRY_MAX_MS = 60_000;

/** The TCP endpoint and the route the sign-in sheet may name beside the JID (see `Store.signIn`). */
/** A file's send options: a message's, and whether it is a GIF (`send_file -animation`). */
type FileSendOptions = SendOptions & { animation?: boolean };

export interface SignInServer {
    host?: string;
    /** 0 or absent: the default (5222, or 5223 under direct TLS). */
    port?: number;
    directTls?: boolean;
    /** The route (state/route.ts): a SOCKS5 URL, or where Tor or I2P listens; "" or absent for none or the default. */
    proxy?: string;
    tor?: boolean;
    i2p?: boolean;
    /** The sign-in protocol (state/sign-in-protocol.ts): false signs in over RFC 6120 SASL; absent keeps the account's. */
    sasl2?: boolean;
}

/** One chat of one account. */
export interface ChatRef {
    acc: string;
    jid: string;
}

/** How long `afterOpen` waits for a chat's first page. */
const OPEN_WAIT_MS = 400;

/** Nobody's file. */
const NO_FILE = new File([], '');

export class Store {
    readonly api: TackyApi;
    /** Pictures by (account, JID); see `avatars.ts`. */
    readonly avatars: Avatars;
    /** XEP-0392 colours by JID and by nick; see `colors.ts`. */
    readonly colors: Colors;
    /** tacky's `setting` table, cached; see `settings.ts`. */
    readonly settings: Settings;
    /** Sheets, menus, dialogs and toasts; see `ui.ts`. */
    readonly ui = new Ui();
    /** The backend, for feature controllers that subscribe to their own module. */
    readonly backend: Backend;
    /**
     * The open chat's window of history: paging, the tail, catch-up, jumps
     * and the read point (`history.ts`). `state.messages` mirrors its rows.
     */
    readonly history: ChatHistory;

    #backend: Backend;
    /** The files the person asked for, until each has ended. */
    #filesAsked = new Set<string>();
    #attachments: Attachments;
    #calls: Calls;
    #direct: DirectTransfers;
    #listeners = new Set<Listener>();
    /**
     * `chatlist` rows arrived and not yet in `state.chats`, by account and
     * JID (`#takeRows`): taken once per burst, and a steady stream's (a
     * catch-up) at most every `STEADY_MS` (state/batch.ts).
     */
    #rowsIn = new Batcher<string, IncomingRow>((batch) => this.#takeRows(batch), steadySchedule());
    /**
     * Each contact's last known presence, held on their row while the
     * account's session is not sure of it yet (state/last-presence.ts): what
     * the page kept before a lock's reload, then what the rows said.
     */
    #presence = new LastPresence((acc) => this.#presenceSettled(acc), takeLastPresence());
    /**
     * The pictures the page drew before a lock's reload (state/avatars.ts
     * `keepAvatars`), handed to `avatars` once the messages are open
     * (`#opened`), not while the gate is up over the call tier.
     */
    #keptAvatars: KeptAvatars | null = takeKeptAvatars();
    /**
     * The rooms each account follows by MUC/Sub, by lower-case bare JID
     * (state/room-follow.ts `setFollowed`): stamped on their rows as
     * `followed` as the rows land, so the list keeps a followed room it
     * would not keep for a room we are out of.
     */
    #followed = new Map<string, ReadonlySet<string>>();
    #connected = new Set<(acc: string) => void>();
    /** Ears for a message sent from this device (`onSent`). */
    #sent = new Set<(acc: string, jid: string) => void>();
    /** Ears for the open chat opened again (`onReopened`). */
    #reopened = new Set<(acc: string, jid: string) => void>();
    /** The chat whose opening page is out, and the promise its `openChat` gave (`openChat`). */
    #opening: { acc: string; jid: string; done: Promise<void> } | null = null;
    #features = new Map<string, unknown>();
    #uploadAborts = new Map<string, AbortController>();
    /**
     * An upload's newest progress, told at most every 100 ms (`tickSchedule`):
     * XHR reports every 50 ms, and each one told redrew the chat. The end
     * of the upload takes its entry out first.
     */
    #uploadTicks = new Batcher<string, { loaded: number; total: number }>((batch) => {
        for (const [id, p] of batch) this.#patchUpload(id, (u) => ({ ...u, loaded: p.loaded, total: p.total || u.size }));
    }, tickSchedule());
    /** The file behind each upload row, so a failed one can go again. */
    #uploadFiles = new Map<string, File>();
    /** The composer trays' early uploads (state/staging.ts). */
    #staging: Staging;
    /** The upload services' advertised limits, for a file refused before it moves (`#overLimit`). */
    #limits: UploadLimits;
    /** A pending row's file that went up from the tray, by the row's id, while it is still going: its cross stops it. */
    #stagedRows = new Map<string, Staged>();
    #uploadSeq = 0;
    /** Each pending picture's scaled copy, by its row's id, as it is made. */
    #previews = new Map<string, Promise<LocalShot | null>>();
    /** A pending row whose preview went on to the backend's row: not revoked when it goes. */
    #lent = new Set<string>();
    /** The file behind each picture sent by path, until its url lands and the attachment holds it. */
    #pathFiles = new Map<string, File>();
    #state: AppState = {
        accounts: [],
        accountsKnown: false,
        activeAccount: '',
        connState: {},
        connError: {},
        chats: [],
        chatsListed: [],
        chatsFailed: [],
        roster: [],
        openChat: '',
        messages: [],
        transfers: {},
        uploads: [],
        staged: {},
        direct: {},
        goneFiles: {},
        localShots: {},
        calls: {},
        callNotices: {},
        mediaEngine: '',
        storageBlocked: true,
        storageStatus: '',
        storageUpgrading: false,
        fatal: '',
    };

    constructor(backend: Backend) {
        this.#backend = backend;
        // The one-time store work at the first open after an update, per
        // account: on from the first <Upgrading>, off after the last
        // <Upgraded>. Listened for here, not in #wire(): libtacky emits it
        // while taco builds the account's client, inside tacky_create, and
        // the shell (tacky_ready) and the worker hand those frames over at
        // `backend.start()`, before `begin()` -- missed, the line would never
        // show and the wait would look like the hang it is meant to explain.
        const upgrading = new Set<string>();
        backend.on('storage', 'Upgrading', (args) => {
            upgrading.add(wireStr(args.acc));
            if (!this.#state.storageUpgrading) this.#patch({ storageUpgrading: true });
        });
        backend.on('storage', 'Upgraded', (args) => {
            upgrading.delete(wireStr(args.acc));
            if (upgrading.size === 0 && this.#state.storageUpgrading) this.#patch({ storageUpgrading: false });
        });
        this.api = new TackyApi(backend);
        this.avatars = new Avatars(backend, this.api);
        this.colors = new Colors(this.api);
        this.settings = new Settings(backend, this.api);
        // "Show profile styles" off: others' pictures are not asked for, initials instead (Avatars.setDecor).
        this.settings.subscribe((k, v) => {
            if (k === PROFILE_STYLES) this.avatars.setDecor(v !== '0');
        });
        this.backend = backend;
        this.#attachments = new Attachments(this.api, (url, t) => {
            this.#patch({ transfers: { ...this.#state.transfers, [url]: t } });
            // Asked for by the person while the account is off: said, the row's own word for it is a tooltip.
            if (t.state !== 'active' && this.#filesAsked.delete(url) && t.error === offToDownload()) this.ui.toast(t.error);
            // The page's row for an upload whose message has landed goes once
            // that message can draw the picture itself.
            if (t.state !== 'active') {
                for (const u of this.#state.uploads) if (u.landed && u.url === url) this.#dropUpload(u.id);
            }
        });
        this.#attachments.useOwnDomain(() => this.#state.activeAccount.split('@')[1] ?? '');
        this.#attachments.useContactTest((from, occupantId) => this.#isSubscribed(from, occupantId));
        this.#attachments.useAccount(() => this.#state.activeAccount);
        this.#attachments.useMetered(metered);
        // The shells keep a card's file on the backend's disk and hand it
        // out by path; a browser's page holds its files itself.
        this.#attachments.useBackendFiles(backend.hostUploads && backend.files ? backend.files : null);
        // A picture on screen is fetched before the rest of the page.
        onMediaInView(
            (url) => this.#attachments.inView(url),
            () => this.#attachments.rowDrawn(),
        );
        this.#attachments.useOnScreen(mediaOnScreen);
        this.#direct = new DirectTransfers(this.api, (direct) => this.#patch({ direct }));
        this.#limits = new UploadLimits((acc) => this.api.accountServerInfo(acc));
        this.#staging = new Staging({
            refusal: (acc, chat, file) => this.#overLimit(acc, chat, file),
            api: this.api,
            files: () => (this.backend.hostUploads && this.backend.files ? this.backend.files : null),
            keeping: (path) => outbox(this).keeping(path),
            release: (path) => this.#releaseKept(path),
            adopt: (h, name, clean) => this.#adopt(h, name, clean),
            clean: (file) => this.#clean(file),
            extras: (file) => shareExtras(file),
            gateway: (acc, chat) => this.#behindGateway(acc, chat),
            saved: (acc, chat) => this.#selfChat(acc, chat),
            offline: (acc) => this.#offline(acc),
            allowed: (acc, chat) => !this.#secretChat(acc, chat),
            onChange: (staged) => this.#patch({ staged }),
            remove: (acc, url) => detach(uploadDeletes(this).ask(acc, url), 'file.delete_upload'),
            wait: () => this.backend.stageWaitMs,
            schedule: tickSchedule(),
        });
        // A call window's page (state/call-window.ts) shows the calls its
        // owner tells it, never its own engine's.
        this.#calls = new Calls(this.api, (calls) => {
            if (!this.#mirror) this.#patch({ calls });
        });
        this.#calls.useEngine(() => this.#state.mediaEngine);
        // The autofetch policy follows Preferences as it is changed.
        this.settings.subscribe((key, value) => {
            this.#attachments.applySetting(key, value);
            if (key === USE_THREADS) this.#rescope();
        });
        this.#calls.onNotices((callNotices) => this.#patch({ callNotices }));
        // Our video refused mid-call (a peer that bridges sound only): said in passing, the call goes on.
        // A call in a window of its own says it there: a toast here
        // would be under that window.
        this.#calls.onVideoRefused((c) => {
            const name = this.#state.chats.find((x) => sameChat(x, c.acc, c.peer))?.name || c.peer;
            const text = t('{name} cannot receive video', { name });
            if (this.peekFeature<{ covers(key: string): boolean }>('call-windows')?.covers(c.key)) this.#calls.warn(c.key, text);
            else this.ui.toast(text, 5000);
        });
        this.history = new ChatHistory(backend, this.api, {
            readPoint: true,
            onNotSaved: (text) => this.ui.toast(text, 5000),
            onMessages: (messages) => {
                this.#patch({ messages });
                this.#checkLocalFiles(messages);
                this.#fetchOwnLanded(messages);
            },
            onInserted: (rows) => {
                // Their rows are drawn next: the first fetches wait to see which are on screen.
                if (rows.some((m) => messageAttachments(m).length)) this.#attachments.expectRows();
                for (const m of rows) this.#fetchInline(m);
            },
            // The window bounded (history `trim`): the dropped rows' files go
            // with them, unless a row still shown names the same one.
            onDropped: (rows) => {
                const still = [...this.history.state.messages, ...[...this.#sideRows].flatMap((rows) => rows())];
                const shown = new Set(still.flatMap((m) => messageAttachments(m).map((a) => a.url)));
                const urls = rows.flatMap((m) => messageAttachments(m).map((a) => a.url)).filter((u) => u && !shown.has(u));
                const gone = this.#attachments.letGo(urls);
                if (!gone.length) return;
                const transfers = { ...this.#state.transfers };
                for (const u of gone) delete transfers[u];
                this.#patch({ transfers });
            },
            preserving: () => preservesHistory(this.settings),
            offRecord: (acc, jid) => this.#state.chats.some((c) => c.kind === 'secret' && sameChat(c, acc, jid)),
        });
    }

    /** What the chat's other windows (the thread pane's history) show: the timeline's trim keeps their files. */
    #sideRows = new Set<() => Message[]>();

    /**
     * The hooks another window on the open chat (the thread pane's
     * `ChatHistory`) is made with, so its rows' pictures are fetched as the
     * timeline's are: someone else's under the policy, our own always --
     * read from the path they were sent from, or drawn from the picture
     * the page held while they went up (`#fetchInline`, `#fetchOwnLanded`).
     * `rows` is what that window shows, whose files the timeline's trim
     * leaves alone.
     */
    sideHistoryHooks(rows: () => Message[]): HistoryHooks {
        this.#sideRows.add(rows);
        return {
            onNotSaved: (text) => this.ui.toast(text, 5000),
            onMessages: (messages) => {
                this.#checkLocalFiles(messages);
                this.#fetchOwnLanded(messages);
            },
            onInserted: (inserted) => {
                if (inserted.some((m) => messageAttachments(m).length)) this.#attachments.expectRows();
                for (const m of inserted) this.#fetchInline(m);
            },
        };
    }

    /**
     * The call window's page (state/call-window.ts): its calls are the main
     * window's, told to it, and its call buttons act there. Set once, before
     * `begin`; null in every other page.
     */
    #mirror: { act: (key: string, action: string) => void } | null = null;

    /**
     * Make this page a call window's: the backend's `calls` events go
     * unheard and nothing is seeded (the main window's `Calls` has the
     * calls, and its own would start nothing anyway, but only one may hold
     * them), `setMirroredCalls` puts the calls in, and `callAction` sends
     * every button to `relay`.
     */
    mirrorCalls(relay: { act: (key: string, action: string) => void }): void {
        this.#mirror = relay;
    }

    /** Whether this page shows another window's calls (`mirrorCalls`). */
    get callsMirrored(): boolean {
        return this.#mirror !== null;
    }

    /** The calls as the owning window has them, and its engine. */
    setMirroredCalls(calls: Record<string, Call>, engine: MediaEngine | ''): void {
        if (!this.#mirror) return;
        this.#patch(engine && engine !== this.#state.mediaEngine ? { calls, mediaEngine: engine } : { calls });
    }

    /**
     * "Show the call" where the call is drawn in a window of its own
     * (state/call-window.ts): brings it up and answers true; null, or false
     * for a call it does not draw, and the sheet opens as before.
     */
    expandCall: ((key: string) => boolean) | null = null;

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
     * Hear of every message this device sends to a chat -- words, files, a
     * voice note, a forward -- the moment it goes, before the row is back.
     * The chat view takes its feed to the bottom on it: a message of ours
     * arriving from another device is a `<New>` like anyone's and is not
     * reported here.
     */
    onSent(fn: (acc: string, jid: string) => void): () => void {
        this.#sent.add(fn);
        return () => this.#sent.delete(fn);
    }

    #sentHere(acc: string, jid: string): void {
        for (const fn of [...this.#sent]) fn(acc, jid);
    }

    /**
     * Hear of the chat already open being opened again -- its own row in the
     * list, a notification for it, a link to it. Nothing is read again for
     * it (`openChat`); the chat view takes its feed to the newest row, as
     * its arrow does.
     */
    onReopened(fn: (acc: string, jid: string) => void): () => void {
        this.#reopened.add(fn);
        return () => this.#reopened.delete(fn);
    }

    /**
     * A feature's controller, made on first use and kept for the page's life.
     * How a feature holds state of its own (a room's occupants, the trust
     * list) without this class having to know it exists.
     */
    /** Whether `feature(key, …)` has made its feature already. */
    hasFeature(key: string): boolean {
        return this.#features.has(key);
    }

    feature<T>(key: string, make: (store: Store) => T): T {
        let f = this.#features.get(key) as T | undefined;
        if (f === undefined) {
            f = make(this);
            this.#features.set(key, f);
        }
        return f;
    }

    /** A feature's controller if something made it already; never makes one. */
    peekFeature<T>(key: string): T | undefined {
        return this.#features.get(key) as T | undefined;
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

    /**
     * Wire the event handlers, clear the storage gate, then load. `front`:
     * the account to put in front once the accounts are read, when it is one
     * of them (a desktop window opened on it, state/windows.ts); else the
     * one in front when the app last ran (`anotherim.front`), else the first.
     * Only the main window -- the one begun with no `front` -- remembers its
     * account in front, so a window opened beside it on another account
     * does not change where the next start opens.
     */
    async begin(front = ''): Promise<void> {
        if (front) this.#patch({ activeAccount: front });
        else this.#remembersFront = true;
        this.#wire();
        try {
            // A bare string, not an object -- `storage.tcl`'s `status` returns
            // the state directly and the schema table gives it no shape. A
            // close the Android shell asked for and libtacky holds back for a
            // call gates as `call` does (`shellStatus`).
            const status = this.#gateStatus(this.#tierOf(await this.api.storageStatus(true)));
            // A window beside the main one finds the store as the main one
            // left it; only the main window's start encrypts it.
            if (status === 'plaintext' && !front) for (const fn of [...plaintextStartHooks]) runOpenHook(fn, this);
            if (status === 'unlocked' && !front) this.#beforeOpen();
            const gating = storageGating(status) || this.#gateHolds > 0;
            this.#patch({ storageStatus: status, storageBlocked: gating });
            if (gating) {
                // `storage` is the only module installed while the gate is up,
                // so there is nothing else worth asking for yet. The unlock or
                // the migration will send us through `storage <Unlocked>`.
                return;
            }
        } catch (err) {
            // An error reply, the backend gone, or no answer in Backend.OPEN_TIMEOUT_MS.
            this.#patch({ fatal: `storage.status did not answer: ${message(err)}` });
            return;
        }
        this.#opened();
        await this.#loadAccounts();
    }

    /**
     * Ask `storage status` again: after an unlock, a migration, or a request
     * for one from Preferences (`StorageController::refresh`). Opens the app
     * when the answer stops gating.
     */
    recheckStorage(): Promise<void> {
        return this.#recheckStorage();
    }

    /**
     * A close of the messages' tier was asked ("Lock now") and libtacky
     * holds it back for a call or a transfer under way (`close_main`
     * answered `closed 0`): the
     * chats go behind the gate at once, as if the tier were closed, while
     * the call goes on over it. Not a reload: the call's media lives in
     * this page. The gate's unlock calls the held close off
     * (`openHeld`); the close carried out once the call ends reloads the
     * page as any close does (`storage <Locked> -reason main`).
     */
    holdClose(): void {
        this.#closeHeld = true;
        if (this.#state.storageBlocked) return;
        this.#hidOpen = true;
        this.#patch({ storageStatus: 'call', storageBlocked: true });
    }

    /** Whether a close this page asked for is held back ([holdClose]): the store is `unlocked`, the page shows it closed. */
    get closeHeld(): boolean {
        return this.#closeHeld;
    }

    /**
     * The person proved themselves at the gate (the presence key in hand)
     * over a held close ([holdClose]): the close is called off, and where
     * libtacky carried it out meanwhile, [unlock] opens the tier again. The
     * gate goes with the status read after.
     */
    async openHeld(unlock: () => Promise<unknown>): Promise<void> {
        const reply = (await this.api.storageCloseMainCancel()) as { closed?: unknown } | null;
        if (wireBool(reply?.closed)) await unlock();
        this.#closeHeld = false;
    }

    /** The shell called the held close off itself (Android's `open-main` through the fingerprint). */
    releaseClose(): void {
        this.#closeHeld = false;
    }

    /** `storage status` as the page takes it: the Android shell's held close ([shellStatus]) and this page's own ([holdClose]) read as `call`. */
    #gateStatus<S extends string>(raw: S): S | 'call' {
        const status = shellStatus(raw);
        if (raw !== 'unlocked') {
            this.#closeHeld = false;
            return status;
        }
        return this.#closeHeld ? 'call' : status;
    }

    /**
     * Keep the storage gate up even once the status stops gating, until the
     * returned release is called (the split vault): an
     * unsplit encrypted store opened by this device's key at start is
     * `unlocked` at once, but the gate has to split it with the presence key
     * -- the person's Touch ID, Windows Hello or screen lock -- before any
     * chat is drawn; likewise a plaintext store being encrypted with this
     * device's key at start (`onPlaintextStart`). Taken before the unlock is
     * sent, so the `<Unlocked>` it brings cannot open the app first.
     * Releasing re-reads the status, which opens the app.
     */
    holdStorageGate(): () => void {
        this.#gateHolds++;
        let held = true;
        return () => {
            if (!held) return;
            held = false;
            this.#gateHolds--;
            detach(this.#recheckStorage(), 'storage.status');
        };
    }

    // -- commands the views call ---------------------------------------

    /**
     * Open a chat (or none, for `""`): its newest page, as `ChatModel`
     * does on a switch. Resolves when that page has landed.
     *
     * `acc` is the account of the row being opened. Left out, it is the
     * account in front when that has a chat with this JID, else the first
     * account that has, else the account in front -- so a caller that only
     * knows a JID (a deep link, a contact) stays where the reader is. A
     * chat of another account brings that account to the front first
     * (`#toFront`), so everything the open chat does goes by its account.
     *
     * Opening the chat already open, its window shown or on its way, reads
     * nothing again and changes no state, so nothing is redrawn: the
     * `onReopened` ears hear of it, and the chat
     * view goes to the newest row -- off the tail, by the newest page, as its
     * arrow does. A window whose opening page failed, or in another thread
     * scope, is read again. A chat the user closed (`chatlist close`) is
     * reopened: back in the list.
     */
    async openChat(jid: string, acc?: string): Promise<void> {
        // Rows still gathering (a catch-up's land every STEADY_MS) go in
        // first: the chat is opened on the list as it now is.
        this.#rowsIn.flush();
        notePhase('open chat');
        jid = this.#chatSpelling(jid, acc);
        const on = acc || this.#accountOf(jid);
        const was = this.#state.activeAccount;
        if (on && on !== was) this.#toFront(on);
        if (jid !== this.#state.openChat || on !== was) {
            // The pictures of the chat being left are let go: the media
            // cache keeps them in memory (its quota bounds it), so coming
            // back draws them at once, and the bytes stay on disk.
            this.#attachments.release();
            this.#patch({ transfers: failedOnly(this.#state.transfers) });
        }
        acc = this.#state.activeAccount;
        // The upload service's limit, for a file chosen here (`#overLimit`).
        if (acc) this.#limits.warm(acc);
        const entry = this.#state.chats.find((c) => sameChat(c, acc, jid));
        // Opened again -- from the contacts, the picker, a search hit or a
        // link -- a closed chat is a conversation again.
        if (acc && entry?.closed) this.#backend.notify('chatlist', 'reopen', { acc, jid });
        const scope = this.timelineScope(acc, jid);
        if (this.#holds(acc, jid, scope)) {
            const opening = this.#opening;
            for (const fn of [...this.#reopened]) fn(acc, jid);
            if (opening && opening.acc === acc && opening.jid === jid) await opening.done;
            return;
        }
        this.#patch({ openChat: jid });
        // A room's own chat (room?join) not listed yet is a room's all the same.
        const groupchat = entry?.groupchat ?? /\?join$/.test(jid);
        const done = this.history.open(acc, jid, groupchat, this.#state.connState[acc] === 'connected', scope);
        const opening = (this.#opening = { acc, jid, done });
        try {
            await done;
        } finally {
            if (this.#opening === opening) this.#opening = null;
        }
    }

    /**
     * Resolves once a chat just opened is on screen, for what may wait for
     * it; at once for a chat open already. libtacky answers one request at a
     * time, so what is asked before the chat's page holds the page back. A
     * page that does not come at once is being fetched from the archive,
     * which keeps the backend free: it is not waited for.
     */
    async afterOpen(acc: string, jid: string): Promise<void> {
        // Asked from the `openChat` patch itself, `#opening` is set right after it.
        await Promise.resolve();
        const o = this.#opening;
        if (!o || o.acc !== acc || o.jid !== jid) return;
        const cap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
        await Promise.race([o.done.catch(() => undefined), cap(OPEN_WAIT_MS)]);
        // A hidden page has no frames.
        await Promise.race([afterPaint(), cap(200)]);
    }

    /**
     * Whether the chat open is `jid` on `acc` and its window already holds
     * it in `scope`: its opening page in, or on its way from the `openChat`
     * that asked for it (a double click), and not failed.
     */
    #holds(acc: string, jid: string, scope: string | null): boolean {
        if (!acc || !jid || jid !== this.#state.openChat) return false;
        const h = this.history.state;
        if (h.acc !== acc || h.chat !== jid || h.thread !== scope || h.loadError || h.offlineWait) return false;
        if (!this.history.inflight('init')) return true;
        const o = this.#opening;
        return !!o && o.acc === acc && o.jid === jid;
    }

    /**
     * The XEP-0201 scope the chat's timeline pages: with "Threads" on,
     * the timeline without its threads' rows (`""`), those having a pane of
     * their own (`state/threads.ts`); off -- the default, and always in an
     * build without the threads module -- every row (null), a reply made in
     * a thread among the rest in time order. A room read as its threads
     * (state/room-threads.ts) pages the thread open there, or its General
     * (history.ts `GENERAL_SCOPE`).
     */
    timelineScope(acc = this.#state.activeAccount, jid = this.#state.openChat): string | null {
        const room = this.#roomThreads()?.scope(acc, jid);
        if (room !== undefined) return room;
        return modules.threads && this.settings.get(USE_THREADS, '0') === '1' ? '' : null;
    }

    /** The threads view's controller, when something made it (state/room-threads.ts). */
    #roomThreads(): RoomThreadsHook | undefined {
        return this.peekFeature<RoomThreadsHook>('room-threads');
    }

    /** What a send into `chat` carries by itself: the thread open in a room read as threads. */
    #roomThread(acc: string, chat: string): ThreadSend {
        return this.#roomThreads()?.sendThread(acc, chat) ?? {};
    }

    /** The open chat's scope changed (a room's threads view, the thread open there): its timeline again, in that scope. */
    rescope(): void {
        this.#rescope();
    }

    /** "Threads" turned (here, or read in late): the open chat's timeline again, in the scope it now has. */
    #rescope(): void {
        const { activeAccount: acc, openChat: jid } = this.#state;
        const h = this.history.state;
        if (!acc || !jid || h.chat !== jid || h.acc !== acc) return;
        const scope = this.timelineScope(acc, jid);
        if (h.thread === scope) return;
        void this.history.open(acc, jid, h.groupchat, this.#state.connState[acc] === 'connected', scope);
    }

    /**
     * The spelling `openChat` opens `jid` in: a list row's for the same
     * address in another case (on `acc` when given), else `jid` normalised,
     * a resource kept -- so a link or a typed address with capitals opens
     * the chat already there rather than a second, empty one beside it.
     */
    #chatSpelling(jid: string, acc?: string): string {
        if (!jid) return jid;
        const mine = (c: ChatEntry) => !acc || !c.acc || c.acc === acc;
        // A room's bare JID (a notice that named it, a link without ?join)
        // is the room's chat, never a person's: the room as listed, also
        // over a 1:1 row with the room's address an older build left.
        if (!/[/?]/.test(jid)) {
            const room = this.#state.chats.find((c) => c.groupchat && !c.pm && /\?join$/.test(c.jid) && sameJid(roomOf(c.jid), jid) && mine(c));
            if (room) return room.jid;
        }
        const row = this.#state.chats.find((c) => c.jid === jid && mine(c));
        if (row) return jid;
        const other = this.#state.chats.find((c) => sameJid(c.jid, jid) && mine(c));
        if (other) return other.jid;
        return normJid(jid);
    }

    /** The account `openChat` opens `jid` on when not told: see there. */
    #accountOf(jid: string): string {
        const { chats, activeAccount } = this.#state;
        if (!jid || chats.some((c) => sameChat(c, activeAccount, jid))) return activeAccount;
        return chats.find((c) => c.jid === jid)?.acc || activeAccount;
    }

    /**
     * Back to the list with no chat open: the phone-width pane switch
     * (`app-shell.ts`, `data-pane`), Android's back gesture (`state/shell.ts`)
     * and, at any width, Esc with nothing over the chat (`chat-actions.ts`),
     * which leaves the start screen's empty pane beside the list.
     */
    closeChat(): void {
        if (!this.#state.openChat) return;
        this.#attachments.release();
        this.#patch({ openChat: '', transfers: failedOnly(this.#state.transfers) });
    }

    /**
     * Send a line of text to the open chat; `replyTo` makes it a XEP-0461
     * reply to that row. The composer sends through its draft (`drafts.ts`),
     * which calls this.
     */
    send(body: string, replyTo: MsgKey = '', mentions: Mention[] = [], options: SendOptions & ThreadSend = {}): void {
        this.#sendText(this.#state.activeAccount, this.#state.openChat, body, replyTo, mentions, options);
    }

    #sendText(acc: string, chat: string, body: string, replyTo: MsgKey, mentions: Mention[], options: SendOptions & ThreadSend): void {
        const { thread, threadParent, ...opts } = options.thread ? options : { ...options, ...this.#roomThread(acc, chat) };
        if (!acc || !chat || !body.trim() || this.refuseGone(acc, chat)) return;
        // The row arrives as `message <New>` before the reply; a refusal is
        // only logged, as a `<MethodError>` was while this was a notify.
        // Mentions (state/mentions.ts) count code points into `body`.
        const fit = fitMentions(body, mentions);
        const sent = () =>
            this.api.messageSend(acc, chat, body, {
                ...(replyTo ? { replyTo } : {}),
                ...(fit.length ? { mentions: fit } : {}),
                ...opts,
                ...threadArgs({ thread, threadParent }),
            });
        // Sealed with Megolm, which is off: no row was written, so it is said, and the words go back into the field.
        const send = () =>
            sent().catch((err: unknown) => {
                if (!matrixOff(err)) throw err;
                this.peekFeature<Drafts>('drafts')?.restore({ acc, chat, body, replyTo, files: [] });
                this.ui.toast(reason(err), 5000);
            });
        const mail = this.#mailChat(acc, chat) || this.#mayBeMail(acc, chat) ? this.peekFeature<MailChats>('chatmail') : undefined;
        // Delta Chat refuses before a row is written: tried again, or said with the words put back.
        const go = () => detach(mail ? mail.send(acc, chat, body, send, replyTo ? this.#state.messages.find((m) => keyOf(m) === replyTo) : undefined) : send(), 'message.send');
        // A contact written to for the first time, whose chat is not known for what it is yet: in a moment (state/omemo-chat.ts).
        const first = !mail && !this.#isRoom(acc, chat) && !this.#wroteTo(acc, chat);
        if (!first || !this.peekFeature<OmemoChats>('omemo-chat')?.holdFirst(acc, chat, go)) go();
        this.#sentHere(acc, chat);
    }

    /** Whether a message of ours is in the chat, as far as the page holds it. */
    #wroteTo(acc: string, chat: string): boolean {
        const { activeAccount, openChat, messages, chats } = this.#state;
        if (acc === activeAccount && chat === openChat && messages.some((m) => m.is_outgoing)) return true;
        return chats.find((c) => sameChat(c, acc, chat))?.last_message?.is_outgoing === true;
    }

    /**
     * Forward a row to another chat: a notify, and the copy arrives there as
     * a `<New>`. Reported as a send from here into `to`, so a chat forwarded
     * into while it is open follows its own message.
     */
    forward(acc: string, jid: string, key: MsgKey, to: string, files?: readonly number[]): void {
        if (this.refuseGone(acc, to)) return;
        if (files) this.api.messageForward(acc, jid, key, to, files);
        else this.api.messageForward(acc, jid, key, to);
        this.#sentHere(acc, to);
    }

    /**
     * Add an account and sign it in: `account.add` then `account.enable`,
     * both notifies, exactly as `AccountsModel::add` does it. The outcome is
     * a `conn <State>` or `conn <AuthError>` on the rail, not a reply here.
     *
     * `websocketUrl`, when given, is stored as the account's `websocket_url`:
     * the RFC 7395 endpoint the backend dials instead of the domain's TCP
     * port. In a browser it is the only way to connect at all, so the sign-in
     * sheet asks for it, and one left empty is the deployment's own for
     * that domain (`state/site.ts`). `server` names a TCP endpoint by hand -- a host in
     * place of the domain, its port, direct TLS instead of STARTTLS -- for
     * the desktop shell, where the backend can dial one. Each is left out
     * rather than sent when empty or default, so re-adding an account keeps
     * the settings it already has.
     */
    signIn(acc: string, password: string, websocketUrl = '', server: SignInServer = {}): void {
        // An address typed with capitals is the account already listed in
        // another case, else the normalised one the server will bind.
        acc = knownSpelling(this.#state.accounts, acc.trim());
        const fields: Parameters<TackyApi['accountAdd']>[0] = { acc, password };
        // A new account of a domain the deployment lists (state/site.ts) gets its address there; one already here keeps what it has.
        const url = websocketUrl.trim() || (this.#state.accounts.includes(acc) ? '' : site.websocketFor(acc));
        if (url) fields.websocket_url = url;
        const host = server.host?.trim() ?? '';
        if (host) fields.host = host;
        // The backend refuses a port outside 1..65535; 0 is the sheet's "not given".
        if (server.port && server.port >= 1 && server.port <= 65535) fields.port = server.port;
        // An unset column already means STARTTLS, so only direct TLS is a setting.
        if (server.directTls) fields.tls = 'direct';
        // The route only when there is one, and in the add, before the
        // enable: the first connection already goes that way.
        Object.assign(fields, routeFields(routeOf(server)));
        // Only the older protocol is a choice to send; on is the default.
        if (server.sasl2 === false) fields.sasl2 = false;
        this.api.accountAdd(fields);
        const hold = routeHold(this);
        // A route given with the password is the person's answer. One that waits is asked about.
        if (routeKind(routeOf(server)) !== 'direct') hold.answered(acc);
        else void hold.enable(acc);
    }

    /**
     * Sign in with a device-link code (`xmpp:…?login;token=…`), the URI a
     * signed-in device showed as a QR code: the account is added with the
     * FAST token in place of a password and enabled, and its JID answered.
     * Rejects with the backend's words when the text is not such a link, so
     * the caller can say so; the account itself arrives as `account <Added>`.
     *
     * `route` is one chosen here beforehand. Without it, a link whose device
     * does not connect directly (`way`) is asked about first, unless the
     * account has a route here already: nothing is added and nothing connects
     * before the answer, and '' is answered for a no. A new account is made
     * disabled and gets its route before the enable; an account that is here
     * may be enabled, and gets it before the link does.
     */
    async signInFromUri(uri: string, route?: Route): Promise<string> {
        const login = deviceLoginFromUri(uri);
        const jid = (login?.jid ?? '').split('/')[0]!;
        const here = this.#state.accounts.find((a) => a.toLowerCase() === jid.toLowerCase());
        const chosen = route && routeKind(route) !== 'direct';
        const hold = routeHold(this);
        // One that waits here is asked about whatever the link says, and nothing said counts as waiting.
        const held = here ? await hold.waits(here) : hold.held(jid);
        const was = routeOf(here && (login?.way || chosen || held) ? await this.api.accountGet(here) : null);
        let to = chosen ? route : was;
        if ((login?.way || held) && (held ? !chosen : routeKind(to) === 'direct' || routesByBrowser())) {
            const ask = login?.way ? { why: 'link' as const, way: login.way } : hold.asks(here ?? jid);
            const answer = await askRoutes(this, ask.why, [{ acc: jid, way: ask.way, route: was }]);
            if (!answer || answer === 'later') return '';
            to = answer.get(jid) ?? to;
        }
        const set = !routesByBrowser() && !sameRoute(to, was);
        if (here && set) await this.api.accountSetRoute(here, to);
        // Cut off before its route is set, it waits for one.
        if (!here && set) await hold.hold(jid, 'link', routeKind(to));
        const acc = await this.api.accountAddFromUri(uri).catch((err: unknown) => {
            if (!here) hold.release(jid);
            throw err;
        });
        if (!here && set) {
            try {
                await this.api.accountSetRoute(acc, to);
            } catch (err) {
                // Never left behind on the direct way.
                this.api.accountRemove(acc);
                throw err;
            }
        }
        hold.answered(acc);
        return acc;
    }

    /**
     * Send files, which in a browser means uploading them ourselves.
     *
     * Each gets a row of its own straight away (`uploads`), because the
     * backend has nothing to tell us about it until the bytes are up: that is
     * the cost of the page owning the HTTP, and drawing our own row is the
     * whole of paying it. The row disappears as the real message arrives.
     */
    sendFile(files: Iterable<File>, extra: { caption?: string; replyTo?: MsgKey; mentions?: Mention[]; animation?: boolean; notes?: ReadonlyArray<NoteMark | undefined>; ended?: (file: File, sent: boolean) => void } & SendOptions & ThreadSend = {}): void {
        const opts: FileSendOptions = {
            ...(extra.silent ? { silent: true } : {}),
            // A GIF (state/gifs.ts): `send_file -animation 1`, played muted and looping.
            ...(extra.animation ? { animation: true } : {}),
            // A spoiler (XEP-0382): each file veiled, its hint with it.
            ...(extra.spoiler ? { spoiler: true, ...(extra.spoilerHint ? { spoilerHint: extra.spoilerHint } : {}) } : {}),
        };
        const { activeAccount, openChat } = this.#state;
        if (!activeAccount || !openChat || this.#refuseFiles(activeAccount, openChat)) return;
        // Into the thread a room's threads view has open, unless the send names its own.
        if (!extra.thread) extra = { ...extra, ...this.#roomThread(activeAccount, openChat) };
        // Into a thread (a thread pane's send): every file, each send of it.
        const thread: ThreadSend = extra.thread ? { thread: extra.thread, ...(extra.threadParent ? { threadParent: extra.threadParent } : {}) } : {};
        let any = false;
        files = [...files];
        this.#takeOwed(activeAccount, openChat, files);
        // Recorded notes sent once before (clear-files.ts): notes again.
        [...files].forEach((file, i) => extra.notes?.[i] && this.#notes.set(file, extra.notes[i]));
        for (const file of files) {
            if (extra.ended) this.#ended.set(file, extra.ended);
            if (opts.silent || opts.animation || opts.spoiler) this.#sendOpts.set(file, opts);
            // The words go under the one file as its caption
            // (`send_file -caption`), a reply with them.
            if (!any && (extra.caption?.trim() || extra.replyTo)) {
                const caption = extra.caption?.trim() || undefined;
                const mentions = caption ? fitMentions(caption, extra.mentions) : [];
                this.#sends.set(file, { caption, replyTo: extra.replyTo || undefined, ...(mentions.length ? { mentions } : {}), ...thread });
            } else if (thread.thread) {
                this.#sends.set(file, thread);
            } else {
                // Not this file's words: a file object sent before must
                // not take its old caption out again.
                this.#sends.delete(file);
            }
            this.#send(activeAccount, openChat, file);
            any = true;
        }
        // Our own file goes out: the feed follows it down (chat-view's rule 3).
        if (any) this.#sentHere(activeAccount, openChat);
    }

    /**
     * A secret chat, OTR's or Telegram's, carries text only: its files are
     * refused here, before the page asks for an upload slot, since libtacky
     * refuses one only at `send_file`, after the bytes would have gone up in
     * clear to the user's server.
     */
    #refuseFiles(acc: string, chat: string): boolean {
        if (this.refuseGone(acc, chat) || heldBack(this, acc, chat, 'attach')) return true;
        if (!this.#secretChat(acc, chat)) return false;
        this.ui.toast(t('A secret chat carries text only.'), 5000);
        return true;
    }

    /** Whether what seals the chat is not in this build (state/build-protocols.ts `gone`), said in a line: nothing goes into it, whichever way it is sent. */
    refuseGone(acc: string, chat: string): boolean {
        if (!this.peekFeature<BuildProtocols>('build-protocols')?.gone(acc, chat)) return false;
        this.ui.toast(notHere(), 5000);
        return true;
    }

    /** Whether the chat is a secret one, OTR's or Telegram's: text only. */
    #secretChat(acc: string, chat: string): boolean {
        const row = this.#state.chats.find((c) => sameChat(c, acc, chat));
        return row?.kind === 'secret' || row?.kind === 'mtproto';
    }

    /**
     * A file just queued over a chat's composer goes up now (state/staging.ts,
     * as anotherim-swift does): `id` is its tile's (`QueuedFile.id`), whose
     * progress is `staged[id]`. Send takes it over (`sendFile`, `sendAlbum`).
     */
    stageFile(acc: string, chat: string, id: string, file: File): void {
        this.#limits.warm(acc);
        this.#sentClean.delete(file);
        // Read at once: what is said of it is said before Send.
        void this.#outgoing(file, true);
        const held = heldOf(file);
        if (held) this.#heldTiles.set(id, held);
        if (held && this.#clean(file)) {
            const asked = heldJpeg(file, this.backend.files);
            this.#jpegAsked.set(held, asked);
            void asked.then((is) => is && this.#tellUnread(file.name, held, true));
        }
        this.#staging.stage(acc, chat, id, file);
    }

    /**
     * A share the shell holds, put up sealed for its chat's draft
     * (state/draft-files.ts) from where the shell moves it for Send: the page
     * has none of its bytes, so libtacky reads and hashes it, `upload_file`
     * held to encrypted. In a chat in the clear it is refused.
     */
    async putUpHeld(acc: string, chat: string, file: File, id: number): Promise<{ url: string; hash: string; size: number }> {
        const held = heldOf(file)!;
        // Asked before the file is moved for nothing.
        if (!wireBool(await this.api.messageUploadEncrypt(acc, chat))) throw new NotEncrypted();
        const path = await outbox(this).keeping(this.#adopt(held, file.name || 'file', this.#clean(file)));
        try {
            const up = await this.api.messageUploadFile(acc, chat, path, file.name, id, true);
            if (!isAesgcmUrl(up.url) || !up.hash) throw new NotEncrypted();
            return { url: up.url, hash: up.hash, size: held.size };
        } finally {
            this.#releaseKept(path);
        }
    }

    /** The tile's cross: the early upload stopped and taken off the server, its url never sent. */
    unstageFile(id: string): void {
        this.#staging.unstage(id);
        const held = this.#heldTiles.get(id);
        if (this.#heldTiles.delete(id)) this.#letGo(held!);
    }

    /** The shares the shell holds that lie in a tray, by their tile; and where the shell moved each (`#adopt`), held from the outbox's trim. */
    #heldTiles = new Map<string, HeldFile>();
    #movedTo = new Map<HeldFile, string>();

    /** Its hold goes once no tray and no row of the page has the share: from then on libtacky's row names the path. */
    #letGo(held: HeldFile): void {
        const path = this.#movedTo.get(held);
        if (!path || [...this.#heldTiles.values()].includes(held)) return;
        for (const u of this.#state.uploads) if (heldOf(this.#uploadFiles.get(u.id) ?? NO_FILE) === held) return;
        this.#movedTo.delete(held);
        this.#releaseKept(path);
    }

    /** Whether a share the shell moved for Send is no longer there. */
    async heldGone(acc: string, file: File): Promise<boolean> {
        const path = heldOf(file)?.adopted;
        return !!path && !(await this.api.fileOnDisk(acc, path).catch(() => true));
    }

    /** A failed tile's retry. */
    restageFile(id: string): void {
        this.#staging.retry(id);
    }

    /**
     * A file of the tray sent while, or after, it went up: the page's row
     * follows the upload, and once it is up the file goes by its url
     * (`send_file -url`, with the path the backend read it from where it
     * uploaded, so the row draws our own copy as a path send's does). One
     * that failed, was refused, or no longer fits the chat's encryption
     * goes the way a file not staged goes (`#route` again).
     */
    #sendStaged(id: string, acc: string, chat: string, file: File, st: Staged): void {
        this.#stagedRows.set(id, st);
        st.follow((loaded, total) => this.#uploadTicks.add(id, { loaded, total }));
        detach(
            (async () => {
                const share = (await this.#contactFirst(id, acc, chat, file)) ? await st.ready() : null;
                this.#stagedRows.delete(id);
                this.#uploadTicks.delete(id);
                if (!this.#state.uploads.some((u) => u.id === id)) {
                    st.drop();
                    return;
                }
                if (!share) {
                    st.drop();
                    if (this.#state.uploads.find((u) => u.id === id)?.error) return;
                    // Put up for Saved messages at Send (`#sendByPath`) and failed: the
                    // page's row says why, its Retry puts it up again.
                    const why = this.#selfStaged.has(file) ? st.error() : '';
                    if (why) {
                        this.#selfStaged.delete(file);
                        this.#patchUpload(id, (u) => ({ ...u, loaded: 0, error: why }));
                        return;
                    }
                    this.#patchUpload(id, (u) => ({ ...u, loaded: 0 }));
                    this.#askAnew(file);
                    this.#route(id, acc, chat, file);
                    return;
                }
                this.#selfStaged.delete(file);
                this.#patchUpload(id, (u) => ({ ...u, url: share.url, loaded: u.total, ...(share.path ? { path: share.path } : {}) }));
                if (share.path) {
                    const shot = (await this.#previews.get(id)) ?? null;
                    if (shot) this.#lendPreview(id, share.path, shot, share.file ?? file);
                } else if (share.sent) {
                    detach(this.#attachments.adopt(acc, share.url, share.file ?? file, share.sent), 'attachment.adopt');
                }
                const note = this.#notes.get(file);
                const send = () => {
                    const answer = this.api.messageSendFile(acc, chat, {
                        url: share.url,
                        ...(share.path ? { path: share.path } : {}),
                        hash: share.hash || undefined,
                        name: file.name,
                        size: share.size ?? file.size,
                        mime: share.mime,
                        thumb: share.thumb?.dataUrl,
                        thumbWidth: share.thumb?.width,
                        thumbHeight: share.thumb?.height,
                        thumbPng: share.thumb?.png || undefined,
                        kind: note?.kind,
                        duration: note?.duration || share.durationMs || undefined,
                        width: note?.width,
                        height: note?.height,
                        ...this.#sends.get(file),
                        ...this.#sendOpts.get(file),
                    }, true);
                    this.#keepRefused(id, file, answer);
                };
                if (!share.encrypt) send();
                else if (!(await handOver(this, acc, chat, send, () => this.#state.uploads.some((u) => u.id === id)))) {
                    st.drop();
                    this.#notHanded(id, file);
                    return;
                }
                st.sent();
                if (share.path && share.kept) this.#releaseKept(share.path);
                // Held until the backend's row, which quotes this url (and
                // path), arrives; the timer only guards against a lost event.
                this.#dropLater(id);
            })(),
            'message.send_file',
        );
    }

    /** A file that was to go sealed goes anew: the chat may be in the clear by now, and then the person is asked, unless they said yes to that already. */
    #askAnew(file: File): void {
        if (!this.#asked.has(file)) this.#asksOwed.add(file);
    }

    /** A sealed file whose link was not handed over (state/link-guard.ts): its row says so, and its Retry puts it up anew, asked about first where the chat is in the clear by now. */
    #notHanded(id: string, file: File): void {
        this.#asksOwed.add(file);
        this.#patchUpload(id, (u) => ({ ...u, url: '', path: '', loaded: 0, error: new NotEncrypted().message }));
    }

    /**
     * A file's `silent` (`SendOptions`), by the file object as
     * `#notes` keeps a recorded note's marking, so whichever way its bytes
     * go -- and a retry of its upload -- it is sent so.
     */
    #sendOpts = new WeakMap<File, FileSendOptions>();

    /**
     * A file's send refused by the backend before it made a row (an empty
     * file, issue #193): the page's row stays, with the reason, its caption
     * and its Retry, instead of going with the timer and leaving nothing.
     */
    #keepRefused(id: string, file: File, answer: Promise<unknown> | undefined, path = '', refused?: () => void): void {
        if (!answer) return;
        const done = answer.then(
            () => {
                this.#handed.delete(id);
                this.#ended.get(file)?.(file, true, path);
            },
            (err: unknown) => {
                this.#handed.delete(id);
                const here = this.#state.uploads.some((u) => u.id === id);
                // The chat stopped being encrypted in the instant after it was asked about.
                if (here && errorCode(err) === 'TACKY_MESSAGE SEND NOT_ENCRYPTED') {
                    this.#notHanded(id, file);
                    refused?.();
                }
                else if (here) this.#patchUpload(id, (u) => ({ ...u, error: uploadError(err, file) }));
                // Its row was taken away meanwhile.
                else this.#ended.get(file)?.(file, false);
            },
        );
        this.#handed.set(id, done);
    }

    /**
     * Who waits for what becomes of a file sent (`sendFile`'s `ended`): told
     * `true` once the backend has a row for it, `false` when the person takes
     * the page's row away first. Neither for one that failed: its row, and
     * its Retry, are still there.
     */
    #ended = new WeakMap<File, (file: File, sent: boolean, path?: string) => void>();

    /**
     * `#ended` once, for a file sent already (state/file-words.ts); `path`
     * is where the backend uploads it from, '' for one that is up.
     */
    whenFileEnds(file: File, fn: (sent: boolean, path: string) => void): void {
        this.#ended.set(file, (_, sent, path = '') => {
            this.#ended.delete(file);
            fn(sent, path);
        });
    }

    /** The rows whose file is with the backend, its answer not here yet. */
    #handed = new Map<string, Promise<void>>();

    /** The page's row handed to the backend goes once the timer runs out, unless it failed meanwhile. */
    #dropLater(id: string): void {
        const drop = () => {
            if (!this.#state.uploads.find((u) => u.id === id)?.error) this.#dropUpload(id);
        };
        // Not before the answer: a refusal is said on the row.
        setTimeout(() => {
            const handed = this.#handed.get(id);
            if (handed) void handed.then(drop);
            else drop();
        }, 10_000);
    }

    /**
     * Several files as one message, an album (anotherim-desktop's), with the
     * caption under them. Each file gets the page's row at once, as
     * `sendFile` gives it, and goes up -- by the backend from a path where
     * it uploads (`hostUploads`), else by the page -- and once all are up
     * the backend is handed them together (`message send_album`). A file
     * that could not go up keeps its row with the error and its Retry, and
     * the others go without it: as an album while two are left, else as a
     * file of its own.
     */
    sendAlbum(files: readonly File[], caption = '', replyTo: MsgKey = '', mentions: Mention[] = [], opts: SendOptions & ThreadSend = {}): void {
        const { activeAccount: acc, openChat: chat } = this.#state;
        if (!acc || !chat || !files.length || this.#refuseFiles(acc, chat)) return;
        if (!opts.thread) opts = { ...opts, ...this.#roomThread(acc, chat) };
        // The caption under the album, shown under the page's last row while
        // the files go up; none of a file's earlier send (`#pendingRow` reads `#sends`).
        for (const f of files) {
            this.#sends.delete(f);
            this.#refused.delete(f);
        }
        this.#takeOwed(acc, chat, files);
        const ids = files.map((f, i) => this.#pendingRow(acc, chat, f, i === files.length - 1 ? caption.trim() : '', opts.thread ?? ''));
        const fit = fitMentions(caption, mentions);
        detach(
            (async () => {
                // A row cancelled after its own file was ready, the others still going up: nothing of it is sent.
                const got = (await Promise.all(files.map((f, i) => this.#albumShare(ids[i]!, acc, chat, f)))).map((share, i) => {
                    if (!share || this.#state.uploads.some((u) => u.id === ids[i])) return share;
                    if (share.path) {
                        if (this.backend.files?.keep) this.#releaseKept(share.path);
                        void this.backend.files?.drop?.(share.path)?.catch(() => undefined);
                    }
                    return null;
                });
                let shares = got.filter((s): s is AlbumShare => !!s);
                // Refused in the clear: nor do the words go. They wait on the last row left, for its Retry.
                const wordsWait = () => {
                    const left = files.filter((_, i) => this.#state.uploads.some((u) => u.id === ids[i]));
                    const thread: ThreadSend = opts.thread ? { thread: opts.thread, ...(opts.threadParent ? { threadParent: opts.threadParent } : {}) } : {};
                    for (const f of left) {
                        this.#sends.set(f, f === left.at(-1) ? { caption: caption.trim() || undefined, replyTo: replyTo || undefined, ...(fit.length ? { mentions: fit } : {}), ...thread } : thread);
                        if (opts.silent) this.#sendOpts.set(f, { silent: true });
                    }
                };
                const send = () => {
                    // A row taken away while the chat was asked about.
                    shares = got.filter((s, i): s is AlbumShare => !!s && this.#state.uploads.some((u) => u.id === ids[i]));
                    if (!shares.length) return;
                    // Asked, not told, where somebody waits for what becomes of a file of it (`whenFileEnds`),
                    // and where it may be refused for its links.
                    const ask = files.some((f, i) => got[i] && this.#ended.has(f)) || shares.some((s) => isAesgcmUrl(s.url ?? ''));
                    const answer =
                        shares.length >= 2
                            ? this.api.messageSendAlbum(acc, chat, shares, caption, replyTo, fit, opts, ask)
                            : this.api.messageSendFile(acc, chat, { url: '', ...shares[0]!, caption, replyTo, mentions: fit, ...opts }, ask);
                    got.forEach((s, i) => s && this.#keepRefused(ids[i]!, files[i]!, answer, s.url ? '' : s.path, wordsWait));
                };
                const linked = shares.some((s) => isAesgcmUrl(s.url ?? ''));
                if (shares.length && !linked) send();
                // One link that may not go, and nothing of the album does, its words neither.
                if (linked && !(await handOver(this, acc, chat, send))) {
                    got.forEach((s, i) => {
                        if (!s) return;
                        if (s.path && this.backend.files?.keep) this.#releaseKept(s.path);
                        if (s.path) void this.backend.files?.drop?.(s.path)?.catch(() => undefined);
                        got[i] = null;
                        this.#refused.add(files[i]!);
                        this.#notHanded(ids[i]!, files[i]!);
                    });
                    shares = [];
                }
                if (!shares.length && files.some((f) => this.#refused.has(f))) wordsWait();
                // None went up: the words alone, unless every row was cancelled.
                else if (!shares.length && caption && ids.some((id) => this.#state.uploads.some((u) => u.id === id))) this.#sendText(acc, chat, caption, replyTo, fit, opts);
                for (const s of shares) if (s.path && this.backend.files?.keep) this.#releaseKept(s.path);
                // Held until the backend's rows quote these paths or urls;
                // the timer only guards against a lost event.
                got.forEach((s, i) => s && this.#dropLater(ids[i]!));
            })(),
            'message.send_album',
        );
        this.#sentHere(acc, chat);
    }

    /**
     * One file of an album made ready: kept where the backend uploads it
     * from, or uploaded by the page. Null when it could not be, the error
     * on its row.
     */
    async #albumShare(id: string, acc: string, chat: string, file: File): Promise<AlbumShare | null> {
        const still = () => this.#state.uploads.some((u) => u.id === id);
        if (this.#refuseOverLimit(id, acc, chat, file)) {
            this.#staging.take(file)?.drop();
            return null;
        }
        // Put up from the tray already, or going up now (state/staging.ts).
        // In Saved messages, where the backend uploads, a file not put up
        // yet goes up now, to the upload service: by its path libtacky
        // would make it a personal upload (#192).
        const self = this.#selfChat(acc, chat);
        // Taken in Send's own turn: what the tray still has after it is dropped.
        let staged = this.#staging.take(file);
        if (!(await this.#contactFirst(id, acc, chat, file))) {
            staged?.drop();
            return null;
        }
        const now = !staged && self && this.backend.hostUploads ? this.#staging.now(acc, chat, file) : null;
        staged ??= now;
        if (staged) {
            const share = await this.#stagedAlbumShare(id, acc, file, staged);
            if (share || !still()) return share;
            this.#askAnew(file);
            const why = now?.error();
            if (why) {
                this.#patchUpload(id, (u) => ({ ...u, error: why }));
                return null;
            }
        }
        let held = '';
        const shell = heldOf(file);
        try {
            if (!this.backend.hostUploads || this.#state.connState[acc] === 'connected' || this.#refused.has(file)) await this.#roomFirst(id, acc, chat, file);
            if (!still()) return null;
            file = await this.#outgoing(file);
            // A Megolm chat's files go by path in a browser too (see #route).
            if (this.backend.files && (this.backend.hostUploads || (!shell && (this.#megolmChat(acc, chat) || this.#mailChat(acc, chat))))) {
                const files = this.backend.files;
                const name = file.name || 'file';
                let path: string;
                if (shell) {
                    path = held = await outbox(this).keeping(this.#adopt(shell, name, this.#clean(file)));
                } else {
                    if (!still()) return null;
                    // A file of no bytes would have the backend refuse the
                    // whole album (issue #193): its row keeps it, the others go.
                    if (!file.size) throw new DOMException(file.name, 'NotReadableError');
                    // On no backend list until send_album writes its row: held
                    // from every trim till then.
                    // Written a slice at a time, never read whole.
                    path = files.keep
                        ? (held = await outbox(this).keeping(writeFile(files, 'outbox', name, file)))
                        : await writeFile(files, 'xfer', name, file);
                }
                const { thumb, durationMs } = shell ? heldExtras(shell) : await shareExtras(file).catch(() => ({ thumb: null, durationMs: 0 }));
                const shot = (await this.#previews.get(id)) ?? null;
                if (!still()) {
                    if (held) this.#releaseKept(held);
                    await files.drop?.(path).catch(() => undefined);
                    return null;
                }
                this.#patchUpload(id, (u) => ({ ...u, path }));
                if (shot) this.#lendPreview(id, path, shot, file);
                return {
                    path,
                    name: file.name,
                    size: shell?.size ?? file.size,
                    mime: file.type || 'application/octet-stream',
                    thumb: thumb?.dataUrl,
                    thumbWidth: thumb?.width,
                    thumbHeight: thumb?.height,
                    thumbPng: thumb?.png || undefined,
                    duration: durationMs || undefined,
                };
            }
            const abort = new AbortController();
            this.#uploadAborts.set(id, abort);
            try {
                const up = await uploadOnly(this.api, acc, chat, file, {
                    saved: self,
                    noClear: this.#noClear(acc, chat),
                    mayClear: this.#mayClear(acc, chat),
                    gateway: this.#behindGateway(acc, chat),
                    signal: abort.signal,
                    onSlot: () => this.#patchUpload(id, (u) => ({ ...u, waiting: false })),
                    onProgress: ({ loaded, total }) => this.#uploadTicks.add(id, { loaded, total }),
                });
                this.#uploadTicks.delete(id);
                this.#patchUpload(id, (u) => ({ ...u, url: up.url, loaded: u.total }));
                detach(this.#attachments.adopt(acc, up.url, file, up.sent), 'attachment.adopt');
                return {
                    url: up.url,
                    hash: up.hash || undefined,
                    name: file.name,
                    size: file.size,
                    mime: up.mime,
                    thumb: up.thumb?.dataUrl,
                    thumbWidth: up.thumb?.width,
                    thumbHeight: up.thumb?.height,
                    thumbPng: up.thumb?.png || undefined,
                    duration: up.durationMs || undefined,
                };
            } finally {
                this.#uploadAborts.delete(id);
                this.#uploadTicks.delete(id);
            }
        } catch (err) {
            if (held) this.#releaseKept(held);
            if (err instanceof Error && err.name === 'AbortError') this.#dropUpload(id);
            else this.#patchUpload(id, (u) => ({ ...u, error: this.#uploadWhy(acc, err, file) }));
            return null;
        }
    }

    /**
     * One file of an album that went up from the tray: its row follows the
     * upload, and once it is up the share is its url. Null when it failed,
     * was refused or no longer fits the chat's encryption: the album's own
     * way up then (`#albumShare`), unless its row was cancelled meanwhile.
     */
    async #stagedAlbumShare(id: string, acc: string, file: File, st: Staged): Promise<AlbumShare | null> {
        this.#stagedRows.set(id, st);
        st.follow((loaded, total) => this.#uploadTicks.add(id, { loaded, total }));
        const share = await st.ready();
        this.#stagedRows.delete(id);
        this.#uploadTicks.delete(id);
        if (!share || !this.#state.uploads.some((u) => u.id === id)) {
            st.drop();
            if (this.#state.uploads.some((u) => u.id === id)) this.#patchUpload(id, (u) => ({ ...u, loaded: 0 }));
            return null;
        }
        this.#patchUpload(id, (u) => ({ ...u, url: share.url, loaded: u.total, ...(share.path ? { path: share.path } : {}) }));
        if (share.path) {
            const shot = (await this.#previews.get(id)) ?? null;
            if (shot) this.#lendPreview(id, share.path, shot, share.file ?? file);
        } else if (share.sent) {
            detach(this.#attachments.adopt(acc, share.url, share.file ?? file, share.sent), 'attachment.adopt');
        }
        // Its copy is the album row's from here; the outbox's hold goes once send_album names it.
        st.sent();
        return {
            url: share.url,
            ...(share.path ? { path: share.path } : {}),
            hash: share.hash || undefined,
            name: file.name,
            size: share.size ?? file.size,
            mime: share.mime,
            thumb: share.thumb?.dataUrl,
            thumbWidth: share.thumb?.width,
            thumbHeight: share.thumb?.height,
            thumbPng: share.thumb?.png || undefined,
            duration: share.durationMs || undefined,
        };
    }

    /**
     * A file the shell holds for the page (a share, `held-file.ts`) moved
     * where the backend sends it from (`files.adopt`); the path. Moved
     * once: a second send of it goes from where the first put it.
     */
    async #adopt(h: HeldFile, name: string, clean: boolean): Promise<string> {
        // Two at once (the tray's upload and the draft's): one move, and the second finds it done.
        const before = this.#adopting.get(h);
        const now = (async () => {
            await before?.catch(() => '');
            return this.#adoptNow(h, name, clean);
        })();
        this.#adopting.set(h, now);
        return now;
    }

    #adopting = new WeakMap<HeldFile, Promise<string>>();

    async #adoptNow(h: HeldFile, name: string, clean: boolean): Promise<string> {
        // Of a picture a copy went, the way it was to go then.
        if (h.adopted && (!h.left || h.clean === clean)) return h.adopted;
        const { adopt, adoptPhoto } = this.backend.files ?? {};
        if ((h.picture || h.unsure) && adoptPhoto) {
            const got = await adoptPhoto(h.path, name, clean, !h.picture);
            Object.assign(h, { size: got.size, left: !got.moved, clean, picture: !got.moved, unsure: false });
            // With its JPEG, where the shell is looking for one.
            if (got.unread) void (this.#jpegAsked.get(h) ?? Promise.resolve(false)).then((is) => this.#tellUnread(name, h, is));
            return (h.adopted = this.#moved(h, got.path));
        }
        if (!adopt) throw new Error('this file cannot be sent from here');
        return (h.adopted = this.#moved(h, await adopt(h.path, name)));
    }

    /** There is no other copy of it: held for as long as a tray or a row of the page has it. */
    #moved(h: HeldFile, path: string): string {
        const before = this.#movedTo.get(h);
        this.#movedTo.set(h, path);
        outbox(this).hold(path);
        if (before) this.#releaseKept(before);
        this.#letGo(h);
        return path;
    }

    /**
     * What goes out for a file: a photo without the place, time and camera
     * written in it (state/photo-out.ts), anything else as it is. Said where
     * a picture may hold such data and it could not be taken out.
     */
    async #outgoing(file: File, inTray = false): Promise<File> {
        const out = await photoOut(file, this.#clean(file));
        if (out.unread) this.#tellUnread(file.name, file, inTray && !!jpegOf(file));
        return out.file;
    }

    #toldUnread = new WeakSet<File | HeldFile>();
    #jpegAsked = new WeakMap<HeldFile, Promise<boolean>>();

    /** Whether a file goes cleaned: by the setting as it stood at its Send, once it was sent. */
    #clean(file: File): boolean {
        return this.#sentClean.get(file) ?? toClean(file, cleansPhotos(this.settings));
    }

    #sentClean = new WeakMap<File, boolean>();

    /** Once a file. `jpeg`: the Send menu has a clean one to send in its place. */
    #tellUnread(name: string, of: File | HeldFile, jpeg = false): void {
        if (this.#toldUnread.has(of)) return;
        this.#toldUnread.add(of);
        if (jpeg) this.ui.toast(t('{name} may still hold its location and camera data. The Send menu has a clean JPEG.', { name }), 7000);
        else this.ui.toast(t('{name} may still hold its location and camera data.', { name }), 5000);
    }

    /**
     * The `contacts` autofetch policy's test: a mutual contact or
     * ourselves. In a room the sender is
     * `room/nick`, never a roster item: the backend says who the occupant
     * is (`file sender_admitted`: the real JID the
     * room shows, by the message's occupant id or the occupant now under
     * the nick), never the nick. A room's private message comes
     * from the same `room/nick`. The "Always download from" list is its
     * own test (`#isTrusted`).
     */
    #isSubscribed(from: string, occupantId = ''): boolean | Promise<boolean> {
        // Ourselves too (another device of ours, a carbon; ourselves in a
        // room), as libtacky's SenderIsContact has it; a contact at
        // subscription both (mutual contacts only).
        const self = this.#state.activeAccount.toLowerCase();
        const subscribed = (jid: string) =>
            (self !== '' && jid.toLowerCase() === self) ||
            this.#state.roster.some((r) => r.jid === jid && r.subscription === 'both');
        const slash = from.indexOf('/');
        const bareJid = slash < 0 ? from : from.slice(0, slash);
        const nick = slash < 0 ? '' : from.slice(slash + 1);
        const acc = this.#state.activeAccount;
        const room = acc !== '' && listsRoom(this.#state.chats, acc, bareJid);
        if (!room) return subscribed(bareJid);
        if (!nick) return false;
        return this.api.fileSenderAdmitted(acc, from, occupantId).catch(() =>
            // A backend without `file sender_admitted`: ourselves alone, by the real JID it holds.
            this.api.mucOccupants(acc, bareJid).then((occupants) => {
                const real = occupants.find((o) => o.nick === nick)?.jid ?? '';
                return self !== '' && real.split('/')[0]!.toLowerCase() === self;
            }),
        );
    }

    /**
     * How the "Always download from" list judges a sender
     * (`trusted-senders.ts`, which hands it in when the store opens).
     */
    useTrustTest(fn: (from: string, occupantId: string) => boolean | Promise<boolean>): void {
        this.#attachments.useTrustTest(fn);
    }

    /** Whether attachments are kept for `acc` in the page's caches: not once it was logged out (account-files.ts). */
    keepFilesOf(acc: string, on: boolean): void {
        this.#attachments.forgetAccount(acc, on);
    }

    /**
     * The open chat's pictures that waited for a tap, judged again: someone
     * just went on the "Always download from" list (`trusted-senders.ts`).
     * What is here or on its way already is left as it is (`want`). `own`:
     * our own too, which wait only while the account is off.
     */
    rejudgeAttachments(own = false): void {
        const rows = [...this.history.state.messages, ...[...this.#sideRows].flatMap((r) => r())];
        for (const m of rows) if (own || !m.is_outgoing) this.#fetchInline(m);
    }

    /**
     * Whether a file for this chat may go straight to the contact's device
     * (JINGLE-FT.md §0.1): a private chat, not a room and not one's own,
     * on a backend whose transport can carry a file across (the page has
     * no path to give a backend that keeps no filesystem for it).
     */
    /**
     * Whether a file goes to libtacky by its path, to be put up there: where
     * the backend uploads, and in a browser a Megolm chat's (`send_file
     * -path`: encrypted for Megolm, a megolm+https url); a page upload would
     * be OMEMO's aesgcm, which such a chat does not send, or in the clear.
     */
    #byPath(acc: string, chat: string, file: File): boolean {
        return !!this.backend.files && (this.backend.hostUploads || (!heldOf(file) && (this.#megolmChat(acc, chat) || this.#mailChat(acc, chat))));
    }

    /** Whether the page may put nothing up in the clear for the chat (`UploadHooks.noClear`): Megolm's and a secret one. OMEMO's slot says so itself. */
    #noClear(acc: string, chat: string): boolean {
        const row = this.#state.chats.find((c) => sameChat(c, acc, chat));
        return row?.matrix?.encrypted === true || this.#secretChat(acc, chat) || this.#mailChat(acc, chat) || !!this.peekFeature<OpenPgp>('openpgp')?.chat(acc, chat).enabled;
    }

    /** A Delta Chat chat (state/chatmail.ts): its file is a part of its mail, which libtacky makes and encrypts; the page puts none up. */
    #mailChat(acc: string, chat: string): boolean {
        return !!this.peekFeature<MailChats>('chatmail')?.carries(acc, chat);
    }

    /** A chat that may be Delta Chat's, which nothing has said yet: no file of it goes up before that is known. */
    #mayBeMail(acc: string, chat: string): boolean {
        return !!this.peekFeature<MailChats>('chatmail')?.undecided(acc, chat);
    }

    /** Row `id` waits until its chat is known for Delta Chat's or not, then `go`; false when there is nothing to wait for. */
    #mailFirst(id: string, acc: string, chat: string, go: () => void): boolean {
        if (this.backend.hostUploads || !this.#mayBeMail(acc, chat)) return false;
        this.#patchUpload(id, (u) => ({ ...u, waiting: true }));
        void (async () => {
            try {
                // Off the network nobody can say it: the file waits for the connection, as any other does.
                await this.#online(id, acc);
            } catch {
                return this.#dropUpload(id); // cancelled meanwhile
            }
            const what = await this.peekFeature<MailChats>('chatmail')!.decided(acc, chat);
            if (!this.#state.uploads.some((u) => u.id === id)) return;
            // Nobody said what the chat is: the file fails on its row, to be sent again, rather than go in the clear.
            this.#patchUpload(id, (u) => ({ ...u, waiting: false, ...(what === 'unknown' ? { error: new NotEncrypted().message } : {}) }));
            if (what !== 'unknown') go();
        })();
        return true;
    }

    #isRoom(acc: string, chat: string): boolean {
        return !!this.#state.chats.find((c) => sameChat(c, acc, chat))?.groupchat || /\?join$/.test(chat);
    }

    /** `UploadHooks.mayClear`: a room's word, or that a contact is not Delta Chat's, asked right before a PUT in the clear. */
    #mayClear(acc: string, chat: string): (() => Promise<boolean>) | undefined {
        if (!this.#isRoom(acc, chat)) return this.#mayBeMail(acc, chat) ? async () => (await this.peekFeature<MailChats>('chatmail')!.decided(acc, chat)) === 'none' : undefined;
        return async () => (await roomWord(this.api, acc, chat).catch(() => 'unknown')) === 'clear';
    }

    /** The question of a room heard late and found in the clear, one for the files waiting together. */
    #lateAsks = new Map<string, Promise<boolean | 'unknown'>>();

    /**
     * Files whose question ("Send unencrypted?") was passed over because their
     * room had not said yet what it is: owed until a yes, over a Retry or a
     * Restart too, which send the same file.
     */
    #asksOwed = new WeakSet<File>();
    /** Chats whose next send owes it: the gate over the composer let it through unasked (`oweAsk`). */
    #asksDue = new Set<string>();
    /** Chats whose next send was asked about and may go, though libtacky does not know yet how; and the files of such a send. */
    #asksDone = new Set<string>();
    #asked = new WeakSet<File>();
    /** Files the person did not let go in the clear when asked at their rows: the words of their album do not either. */
    #refused = new WeakSet<File>();

    /** The gate's word for the send that follows (state/plain-room-files.ts): whether its question is still owed, or was `answered` before its chat was known. */
    oweAsk(acc: string, chat: string, owed: boolean, answered = false): void {
        const k = accChatKey(acc, chat);
        for (const [set, on] of [[this.#asksDue, owed], [this.#asksDone, answered]] as const) {
            if (on) set.add(k);
            else set.delete(k);
        }
    }

    /** The files of a send take over what its gate left owed. */
    #takeOwed(acc: string, chat: string, files: Iterable<File>): void {
        const k = accChatKey(acc, chat);
        if (this.#asksDue.delete(k)) for (const f of files) this.#asksOwed.add(f);
        if (this.#asksDone.delete(k)) for (const f of files) this.#asked.add(f);
    }

    /**
     * What every file waits for before it goes, whichever way: that the room
     * has said what it is, or the contact's devices are known (room-word.ts).
     * Known already, and nothing
     * changes. Where the chat turns out to be in the clear, a file whose
     * question is owed is asked about now, as it would have been at Send
     * (state/plain-room-files.ts); a no leaves it on its row, "Not sent". With the account offline a file going by its path is
     * libtacky's to keep, and to hold until the room has answered. One the
     * person refused is asked about offline too.
     */
    async #roomFirst(id: string, acc: string, chat: string, file: File): Promise<void> {
        await this.#online(id, acc);
        const room = this.#isRoom(acc, chat);
        // An album's picture: by path or up from here, once the contact is known for Delta Chat's or not.
        if (!room && !this.backend.hostUploads && this.#mayBeMail(acc, chat)) await this.peekFeature<MailChats>('chatmail')!.decided(acc, chat);
        // Not what another encryption seals; nor, with no question owed, a private message (never encrypted), Saved messages, a chat known already.
        if (!room && this.#noClear(acc, chat)) return;
        if (!room && !this.#asksOwed.has(file) && (chat.includes('/') || this.#selfChat(acc, chat) || this.peekFeature<OmemoChats>('omemo-chat')?.settled(acc, chat))) return;
        const abort = this.#uploadAborts.get(id) ?? new AbortController();
        this.#uploadAborts.set(id, abort);
        this.#patchUpload(id, (u) => ({ ...u, waiting: true }));
        const word = await awaitRoomWord(this.backend, this.api, acc, chat, abort.signal, () => this.#asked.has(file) || this.#asksOwed.add(file), room);
        if (word === 'sealed' || !this.#asksOwed.has(file)) return;
        const key = accChatKey(acc, chat);
        let ask = this.#lateAsks.get(key);
        if (!ask) {
            const n = this.#state.uploads.filter((u) => u.chat === chat && u.waiting && !u.error).length || 1;
            // Imported here: its modules import this one.
            // Passed over once more, the word gone for the moment: still owed.
            let still = false;
            ask = import('./plain-room-files.js')
                .then((m) => m.askPlainRoomFiles(this, acc, chat, n, () => (still = true)))
                .then((ok) => (still ? ('unknown' as const) : ok))
                .finally(() => this.#lateAsks.delete(key));
            this.#lateAsks.set(key, ask);
        }
        const ok = await ask;
        if (!ok) {
            this.#refused.add(file);
            throw new Error(t('Not sent'));
        }
        if (ok === 'unknown') return this.#roomFirst(id, acc, chat, file);
        this.#asksOwed.delete(file);
        this.#refused.delete(file);
        if (abort.signal.aborted) throw new DOMException('cancelled', 'AbortError');
    }

    /**
     * Where the page puts the file up itself, its account's connection is
     * waited for: asked offline, libtacky knows of no upload service and says
     * the server has none. A backend that uploads by itself keeps the file.
     */
    async #online(id: string, acc: string): Promise<void> {
        if (this.backend.hostUploads || !this.#offline(acc)) return;
        const abort = this.#uploadAborts.get(id) ?? new AbortController();
        this.#uploadAborts.set(id, abort);
        this.#patchUpload(id, (u) => ({ ...u, waiting: true, offline: true }));
        await new Promise<void>((done) => {
            const off = this.onConnected((a) => a === acc && end());
            const end = () => {
                off();
                abort.signal.removeEventListener('abort', end);
                done();
            };
            abort.signal.addEventListener('abort', end);
        });
        if (abort.signal.aborted) throw new DOMException('cancelled', 'AbortError');
        this.#patchUpload(id, (u) => ({ ...u, offline: false }));
        // The chat may have been switched meanwhile: in the clear by now, the file is asked about, unless it was.
        const file = this.#uploadFiles.get(id);
        if (file && !this.#asked.has(file)) this.#asksOwed.add(file);
    }

    /** Known not to be connected, not merely unread yet. */
    #offline(acc: string): boolean {
        return (this.#state.connState[acc] ?? 'connected') !== 'connected';
    }

    /** Why a file did not go up: that the server takes none, or did not answer, is said of a connected one alone. */
    #uploadWhy(acc: string, err: unknown, file: File): string {
        const why = uploadError(err, file);
        return this.#offline(acc) && (err instanceof RoomUnknown || why === 'no upload service advertised by server') ? t('Not connected.') : why;
    }

    /** `#roomFirst` for a file put up from the tray, into a one-to-one chat (a room's waits in libtacky): false when it is not to go, its row saying why. */
    async #contactFirst(id: string, acc: string, chat: string, file: File): Promise<boolean> {
        if (this.#isRoom(acc, chat) || (this.backend.hostUploads && this.#state.connState[acc] !== 'connected' && !this.#refused.has(file))) return true;
        try {
            await this.#roomFirst(id, acc, chat, file);
            if (this.#state.uploads.some((u) => u.id === id && u.waiting)) this.#patchUpload(id, (u) => ({ ...u, waiting: false }));
            return true;
        } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') this.#dropUpload(id);
            else this.#patchUpload(id, (u) => ({ ...u, error: this.#uploadWhy(acc, err, file) }));
            return false;
        } finally {
            this.#uploadAborts.delete(id);
        }
    }

    /** Whether the chat's row says Megolm (encrypted with it, or a Matrix chat at a gateway). */
    #megolmChat(acc: string, chat: string): boolean {
        const entry = this.#state.chats.find((c) => sameChat(c, acc, chat));
        return !!entry && rowIsMegolm(entry);
    }

    /** The chat with oneself, Saved messages: its row says so, or its JID is the account's. */
    #selfChat(acc: string, chat: string): boolean {
        const row = this.#state.chats.find((c) => sameChat(c, acc, chat));
        if (row && (row.self === true || row.self === 1)) return true;
        return !!acc && !row?.groupchat && sameJid(chat, acc);
    }

    /** Files `#sendByPath` put up for Saved messages before their send (#192), until it went. */
    #selfStaged = new WeakSet<File>();

    #mayGoDirect(chat: string): boolean {
        if (!this.backend.files) return false;
        const entry = this.#state.chats.find((c) => sameChat(c, this.#state.activeAccount, chat));
        if (!entry || entry.groupchat) return false;
        if (entry.self === true || entry.self === 1) return false;
        return true;
    }

    /**
     * One file out. The backend decides how it travels (JINGLE-FT.md §3.2):
     * asked first whether a direct transfer is on for this chat, and if so
     * handed the bytes as a path in its own filesystem, after which the
     * row is its and every step comes back as `file <Update>`. Otherwise --
     * a room, a contact with no capable device online, the setting off, or
     * a backend from before any of this -- the page uploads as it always
     * has. A direct transfer that fails before the last byte comes back as
     * `message <UploadNeeded>`, and the page uploads for that row.
     */
    #send(acc: string, chat: string, file: File): void {
        // The page's row exists from the moment the file is chosen, whichever
        // way the bytes end up going.
        const id = this.#pendingRow(acc, chat, file);
        this.#route(id, acc, chat, file);
    }

    /** How the file behind a page row travels: see `#send`. */
    #route(id: string, acc: string, chat: string, file: File, waited = false): void {
        if (!waited && this.#mailFirst(id, acc, chat, () => this.#route(id, acc, chat, file, true))) return;
        // Put up from the tray already, or going up now (state/staging.ts).
        const staged = this.#staging.take(file);
        // Over the server's advertised limit: direct, asked, or said on the
        // row at once (`#overLimitWay`), nothing copied and no slot asked.
        if (this.#overLimitWay(id, acc, chat, file)) {
            staged?.drop();
            return;
        }
        if (staged) {
            this.#sendStaged(id, acc, chat, file, staged);
            return;
        }
        if (this.#byPath(acc, chat, file)) {
            this.#sendByPath(id, acc, chat, file);
            return;
        }
        // The shell holds its bytes, and only a shell's backend can take them.
        if (heldOf(file)) {
            this.#patchUpload(id, (u) => ({ ...u, error: 'this file cannot be sent from here' }));
            return;
        }
        if (!this.#mayGoDirect(chat)) {
            this.#upload(id, acc, chat, file);
            return;
        }
        detach(
            (async () => {
                const target = await this.api.messageP2pTarget(acc, chat, file.size).catch(() => '');
                if (!this.#state.uploads.some((u) => u.id === id)) return; // cancelled meanwhile
                if (!target || !this.backend.files) {
                    this.#upload(id, acc, chat, file);
                    return;
                }
                if (await this.#contactFirst(id, acc, chat, file)) await this.#sendToDevice(id, acc, chat, file);
            })(),
            'message.send_file',
        );
    }

    /**
     * The file behind page row `id` handed to a backend that keeps no files
     * of its own, by a path in the transport's, for libtacky to send
     * straight to the contact's device (`message p2p_target` named one).
     */
    async #sendToDevice(id: string, acc: string, chat: string, file: File): Promise<void> {
        const files = this.backend.files;
        if (!files) return;
        const out = await this.#outgoing(file);
        const path = await writeFile(files, 'xfer', file.name || 'file', out);
        // The thumbnail goes with the offer as #sendByPath's does, so
        // the contact's row has a picture before the bytes are in.
        const { thumb, durationMs } = await shareExtras(out).catch(() => ({ thumb: null, durationMs: 0 }));
        const shot = (await this.#previews.get(id)) ?? null;
        if (!this.#state.uploads.some((u) => u.id === id)) return;
        const note = this.#notes.get(file);
        this.#uploadFiles.set(path, file);
        if (shot) this.#lendPreview(id, path, shot, out);
        const answer = this.api.messageSendFile(acc, chat, {
            url: '',
            path,
            name: file.name,
            size: out.size,
            mime: file.type || 'application/octet-stream',
            thumb: thumb?.dataUrl,
            thumbWidth: thumb?.width,
            thumbHeight: thumb?.height,
            thumbPng: thumb?.png || undefined,
            ...this.#sends.get(file),
            ...(note ?? {}),
            duration: note?.duration || durationMs || undefined,
            ...this.#sendOpts.get(file),
        }, true);
        this.#keepRefused(id, file, answer, path);
        // Held until the backend's row, which quotes this path,
        // arrives as `message <New>`; the timer only guards against a
        // lost event.
        this.#patchUpload(id, (u) => ({ ...u, path }));
        this.#dropLater(id);
    }

    /**
     * A file the backend uploads itself (`Transport.hostUploads`, the Tauri
     * shells), the way the Qt client sends one: kept where the backend can
     * open it for as long as the row names it, then `send_file -path`. The
     * backend writes the row at once, `uploading`, and keeps it: a failed
     * upload stays in the history as a failed message whose Retry is
     * `message retry_upload` from that path -- after a chat switch, a reload
     * or a restart (which fails an upload left `uploading`) alike. The
     * page's own row only bridges the moment until the backend's arrives.
     */
    #sendByPath(id: string, acc: string, chat: string, file: File): void {
        // Saved messages (issue #192): libtacky puts the chat with oneself's
        // files on the personal storage, and since 1.3.0-rc8 refuses a
        // `send_file -path` there when the server has none, failing the row.
        // So the file goes up first, to the upload service (state/staging.ts,
        // `savedUpload`), and then by its url, as a file from the tray does.
        // Once: a file that could not go so (a backend without
        // `upload_encrypt`) comes back here and goes by its path.
        if (this.#selfChat(acc, chat) && !this.#selfStaged.delete(file)) {
            const st = this.#staging.now(acc, chat, file);
            if (st) {
                this.#selfStaged.add(file);
                this.#sendStaged(id, acc, chat, file, st);
                return;
            }
        }
        const files = this.backend.files!;
        const still = () => this.#state.uploads.some((u) => u.id === id);
        let held = '';
        // A share the shell holds (held-file.ts): moved, never read here.
        const shell = heldOf(file);
        detach(
            (async () => {
                try {
                    if (!this.backend.hostUploads || this.#state.connState[acc] === 'connected' || this.#refused.has(file)) await this.#roomFirst(id, acc, chat, file);
                    this.#uploadAborts.delete(id);
                    const name = file.name || 'file';
                    const out = await this.#outgoing(file);
                    let path: string;
                    if (shell) {
                        path = held = await outbox(this).keeping(this.#adopt(shell, name, this.#clean(file)));
                    } else {
                        if (!still()) return;
                        // A file of no bytes is refused by the backend before
                        // any row (issue #193): the page's row says so and stays.
                        if (!file.size) throw new DOMException(file.name, 'NotReadableError');
                        // On no backend list until send_file writes its row: held
                        // from every trim till then.
                        // Written a slice at a time, never read whole.
                        path = files.keep
                            ? (held = await outbox(this).keeping(writeFile(files, 'outbox', name, out)))
                            : await writeFile(files, 'xfer', name, out);
                    }
                    const { thumb, durationMs } = shell ? heldExtras(shell) : await shareExtras(out).catch(() => ({ thumb: null, durationMs: 0 }));
                    // Made by now: it was started with the row.
                    const shot = (await this.#previews.get(id)) ?? null;
                    if (!still()) {
                        await files.drop?.(path).catch(() => undefined);
                        return;
                    }
                    const note = this.#notes.get(file);
                    this.#patchUpload(id, (u) => ({ ...u, path }));
                    // The picture the page's row shows goes on to the
                    // backend's, which names this path, and from there to
                    // the attachment once the url lands (`#fetchOwnLanded`).
                    if (shot) this.#lendPreview(id, path, shot, out);
                    const answer = this.api.messageSendFile(acc, chat, {
                        url: '',
                        path,
                        name: file.name,
                        size: shell?.size ?? out.size,
                        mime: file.type || 'application/octet-stream',
                        thumb: thumb?.dataUrl,
                        thumbWidth: thumb?.width,
                        thumbHeight: thumb?.height,
                        thumbPng: thumb?.png || undefined,
                        kind: note?.kind,
                        duration: note?.duration || durationMs || undefined,
                        width: note?.width,
                        height: note?.height,
                        ...this.#sends.get(file),
                        ...this.#sendOpts.get(file),
                    }, true);
                    this.#keepRefused(id, file, answer, path);
                    // Held until the backend's row, which names this path,
                    // arrives as `message <New>`; the timer only guards
                    // against a lost event.
                    this.#dropLater(id);
                } catch (err) {
                    this.#uploadAborts.delete(id);
                    if (err instanceof Error && err.name === 'AbortError') {
                        this.#dropUpload(id);
                        return;
                    }
                    // Nothing reached the backend: the page's row says so,
                    // and its Retry hands the file over again.
                    this.#patchUpload(id, (u) => ({ ...u, error: this.#uploadWhy(acc, err, file) }));
                } finally {
                    if (held) this.#releaseKept(held);
                }
            })(),
            'message.send_file',
        );
    }

    /**
     * Its send is with the backend (or it was dropped). The backend writes
     * the row as it takes `send_file`/`send_album`, and takes what the page
     * sends in order, so a `message pending_uploads` asked after this names
     * the path while it is not up.
     */
    #releaseKept(path: string): void {
        outbox(this).release(path);
    }

    /**
     * Whether each failed upload in the window can still be retried: its
     * file must be where the backend was handed it. Asked once a path
     * (`file describe`); a path found gone is kept in `goneFiles`.
     */
    #checkLocalFiles(messages: Message[]): void {
        const acc = this.#state.activeAccount;
        if (!acc || !this.backend.hostUploads) return;
        for (const m of messages) {
            if (!m.is_outgoing || m.server_status !== 'failed') continue;
            const a = messageAttachments(m)[0];
            if (!a?.path || a.url || this.#checkedPaths.has(a.path)) continue;
            const path = a.path;
            this.#checkedPaths.add(path);
            this.api.fileOnDisk(acc, path).then(
                (there) => {
                    if (!there) this.#fileGone(path);
                },
                () => this.#checkedPaths.delete(path),
            );
        }
    }

    #checkedPaths = new Set<string>();

    #fileGone(path: string): void {
        if (this.#state.goneFiles[path]) return;
        this.#patch({ goneFiles: { ...this.#state.goneFiles, [path]: true } });
    }

    /**
     * `message <UploadNeeded>`: libtacky has a row whose file only the page
     * can put up, in a browser. Two kinds. A direct transfer it gave up on:
     * the page still holds the file, by its `path`. And (libtacky 1.5.0) a
     * forward of an encrypted file into a chat that is not encrypted: the
     * file is had from `source`, the original's link, which holds its key and
     * so goes nowhere from here: into no log, state or error's words.
     *
     * The same slot, encryption and PUT as a fresh send's, but the row exists
     * and keeps its key: the url goes back as `message uploaded`, an empty
     * one for a failure, always (state/row-uploads.ts).
     */
    #uploadNeeded(row: RowUpload, path: string, source: string): void {
        const { acc, chat, key } = row;
        const held = path ? this.#uploadFiles.get(path) : undefined;
        const tell: Answer = (url, as) => this.api.messageUploaded(acc, chat, key, url, as);
        if (!held && !source) {
            // Reloaded since: the bytes are gone from the page. The row fails;
            // its Retry asks again.
            console.warn('anotherim: upload needed for a file this page no longer holds');
            tell('');
            return;
        }
        const since = performance.now();
        detach(
            this.#rowUploads
                .run(row, tell, async (signal, answer) => {
                    if (held) {
                        await this.#uploadForRow(row, held, signal, answer);
                        this.#uploadFiles.delete(path);
                        return;
                    }
                    const done = await this.#rowUploads.turn(signal);
                    try {
                        await this.#forwardAnew(row, source, since, signal, answer);
                    } finally {
                        done();
                    }
                })
                .catch((err: unknown) => {
                    // Not the network's doing.
                    if (err instanceof NotEncrypted) this.ui.toast(err.message, 5000);
                    throw err;
                }),
            'message.uploaded',
        );
    }

    #rowUploads = new RowUploads();

    /** A row's file up, and its url to `answer`. */
    async #uploadForRow(row: RowUpload, file: File, signal: AbortSignal, answer: Answer, forward?: { since: number; onProgress: (p: { loaded: number }) => void }): Promise<void> {
        const { acc, chat, key } = row;
        const out = await this.#outgoing(file);
        const mayClear = this.#mayClear(acc, chat);
        const { url, as } = await uploadForRow(this.api, acc, chat, out, {
            ...this.#notes.get(file),
            noClear: this.#noClear(acc, chat),
            mayClear: forward ? async () => (!mayClear || (await mayClear())) && (await (await import('./forward.js')).plainForwardGoes(this, acc, chat, signal, forward.since)) : mayClear,
            gateway: this.#behindGateway(acc, chat),
            saved: this.#selfChat(acc, chat),
            signal,
            onProgress: forward?.onProgress,
            onUploaded: (up, sent) => detach(this.#attachments.adopt(acc, up, out, sent), 'attachment.adopt'),
        });
        if (!isAesgcmUrl(url)) return answer(url, as);
        // The row goes as it was written, whatever the chat is now: a sealed file's link only into a sealed one.
        // A forward's was written in the clear, and libtacky seals it where the chat is encrypted by now.
        const goes = async () => (await this.#rowSealed(acc, chat, key)) || (!!forward && (await linkGoes(this, acc, chat)));
        if (!(await handOver(this, acc, chat, () => answer(url, as), () => !signal.aborted, goes))) throw new NotEncrypted();
    }

    /** The file of a forward fetched and opened from `source`, and put up as its chat goes. Its row's ring: the first half the way here, the second the way up. */
    async #forwardAnew(row: RowUpload, source: string, since: number, signal: AbortSignal, answer: Answer): Promise<void> {
        const { acc, chat, key, ts } = row;
        const m = await this.#rowOf(acc, chat, key);
        const a = m ? messageAttachments(m)[0] : undefined;
        const name = a?.name?.split(/[\\/]/).pop() || 'file';
        const size = Number(a?.size) || 0;
        let shown = -1;
        let here = false;
        const ring = (state: string, loaded: number, total: number) => {
            const at = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;
            // Not once it was stopped or its row is gone, and nothing of an account that is not in front.
            if (!ts || acc !== this.#state.activeAccount || (state === 'active' && (signal.aborted || at === shown))) return;
            shown = at;
            this.#direct.handle({ acc, id: ts, message: ts, ...(key.startsWith('@') ? {} : { message_id: key }), direction: 'upload', transport: 'http', state, loaded, total });
        };
        try {
            // Known before a byte moves; what came is asked about again, its size being the sender's word.
            const over = this.#overLimit(acc, chat, { size });
            if (over) throw new Error(over);
            ring('active', 0, size);
            // Only the file is held from here, not the bytes it was made of.
            const file = await this.#attachments
                .bytes(source, { acc, signal, onProgress: (p) => ring('active', Math.min(p.loaded, p.total || size) / 2, p.total || size) })
                .then((plain) => new File([plain as BlobPart], name, { type: a?.mime ?? '' }));
            here = true;
            if (signal.aborted) return;
            const why = this.#overLimit(acc, chat, file);
            if (why) throw new Error(why);
            await this.#uploadForRow(row, file, signal, answer, { since, onProgress: (p) => ring('active', (file.size + Math.min(p.loaded, file.size)) / 2, file.size) });
            ring('done', file.size, file.size);
        } catch (err) {
            ring('failed', 0, size);
            // Stopped, or the question answered with a no: nothing to tell.
            if (signal.aborted || err instanceof PlainForwardRefused) return;
            if (err instanceof NotEncrypted) throw err;
            // `source` has the file's key: words that name a link are not repeated.
            const gone = !here && err instanceof HttpError && (err.status === 404 || err.status === 410);
            const raw = uploadError(err, NO_FILE);
            const over = /\bfile exceeds server limit \((\d+) > (\d+)\)/.exec(raw);
            const reason = over ? t('Too large: {size}, the server allows {max}', { size: shortSize(Number(over[1])), max: shortSize(Number(over[2])) }) : raw.replace(/\.$/, '');
            const said = gone ? t('{name} is no longer on the server.', { name }) : t('Upload failed: {reason}.', { reason });
            const words = /[a-z+]:\/\/|#[0-9a-f]{32}/i.test(said) ? t('Upload failed') : said;
            this.ui.toast(words, 5000);
            throw new Error(words);
        }
    }

    /** A row by its key: on screen, or among its chat's newest. */
    async #rowOf(acc: string, chat: string, key: MsgKey): Promise<Message | undefined> {
        const is = (m: Message) => keyOf(m) === key;
        return this.#state.messages.find(is) ?? (await this.api.messageHistory(acc, chat, { limit: 100 }).catch(() => [])).find(is);
    }

    /** Whether libtacky wrote the row to go encrypted; one that cannot be read is not. */
    async #rowSealed(acc: string, chat: string, key: MsgKey): Promise<boolean> {
        const m = await this.#rowOf(acc, chat, key);
        return m?.encryption === 'omemo' || m?.encryption === 'openpgp';
    }

    // -- direct transfers (JINGLE-FT.md) ----------------------------------

    /** Take a file a contact offered; the row shows the transfer from here. */
    acceptTransfer(key: MsgKey): void {
        this.#direct.accept(key);
    }

    /** Refuse an offered file. */
    declineTransfer(key: MsgKey): void {
        this.#direct.decline(key);
    }

    /** Stop a direct transfer in flight, either way. */
    cancelTransfer(key: MsgKey, ts = 0): void {
        // One the page makes itself for the row (`#uploadNeeded`) is the page's to stop.
        if (this.#rowUploads.cancel(this.#state.activeAccount, key, ts)) return;
        this.#direct.cancel(key, ts);
    }

    /** The account's upload service's advertised limit as learned (bytes; 0 for none said or not yet). */
    uploadMax(acc: string): number {
        return this.#limits.max(acc);
    }

    /**
     * Why `file` cannot go up for the chat, known before anything moves:
     * over the account's upload service's advertised limit
     * (`UploadLimits`), unless the chat is behind a gateway, whose own
     * service has its own limit (libtacky checks that one). '' when it can.
     */
    #overLimit(acc: string, chat: string, file: Pick<File, 'size'>): string {
        if (!acc || !chat || this.#behindGateway(acc, chat)) return '';
        this.#limits.warm(acc);
        return this.#limits.refusal(acc, file.size);
    }

    /** The page's row `id` failed at once with `#overLimit`'s words; true when it did. */
    #refuseOverLimit(id: string, acc: string, chat: string, file: File): boolean {
        const why = this.#overLimit(acc, chat, file);
        if (!why) return false;
        this.#patchUpload(id, (u) => ({ ...u, loaded: 0, error: why }));
        return true;
    }

    /**
     * A file over the server's advertised limit (`#overLimit`, issue #223):
     * no upload takes it, but the contact's device may. With "Send files
     * directly" on it goes to libtacky as any file does, which sends it
     * straight to a device of the contact's; with only "If the upload
     * fails, send directly" on the page asks first, as for an upload that
     * failed (state/upload-fallback.ts). Either way only in a private chat
     * with a contact whose device takes it (`message p2p_target`). With
     * neither setting, no such device or the answer no, the row fails at
     * once with the limit's words, its Remove and Retry beside it, and the
     * Retry judges the same way again. A browser's page sends no file this
     * size directly (libtacky's in-band transfer there carries 1 MB) and
     * says so. True when the file was dealt with here; false when it is
     * within the limit.
     */
    #overLimitWay(id: string, acc: string, chat: string, file: File): boolean {
        const why = this.#overLimit(acc, chat, file);
        if (!why) return false;
        // The two settings as libtacky has them: read once where no view has yet.
        const keys = [FILE_TRANSFER_P2P, FILE_DIRECT_FALLBACK];
        if (keys.every((k) => this.settings.has(k))) {
            this.#overLimitDecide(id, acc, chat, file, why);
        } else {
            detach(
                Promise.all(keys.map((k) => this.settings.read(k).catch(() => ''))).then(() => {
                    if (this.#state.uploads.some((u) => u.id === id)) this.#overLimitDecide(id, acc, chat, file, why);
                }),
                'setting.get',
            );
        }
        return true;
    }

    /** `#overLimitWay` with the settings known: refused, asked about or handed on direct. */
    #overLimitDecide(id: string, acc: string, chat: string, file: File, why: string): void {
        const refuse = () => this.#patchUpload(id, (u) => ({ ...u, loaded: 0, error: why }));
        const first = this.settings.get(FILE_TRANSFER_P2P, '0') === '1';
        const ask = !first && directFallback(this.settings);
        if (!first && !ask) {
            refuse();
            return;
        }
        const reason = t('Too large: {size}, the server allows {max}', { size: shortSize(file.size), max: shortSize(this.#limits.max(acc)) });
        const shell = this.backend.hostUploads;
        if (this.backend.browser || !this.backend.files || (!shell && heldOf(file)) || !this.#mayGoDirect(chat)) {
            refuse();
            if (this.backend.browser) this.ui.toast(t('{reason}. Sending directly needs the desktop or mobile app.', { reason }), 6000);
            return;
        }
        const still = () => this.#state.uploads.some((u) => u.id === id);
        detach(
            (async () => {
                const target = await this.api.messageP2pTarget(acc, chat, file.size).catch(() => '');
                if (!still()) return;
                const name = this.#state.chats.find((c) => sameChat(c, acc, chat))?.name || chat;
                if (!target) {
                    refuse();
                    this.ui.toast(t('{reason}. {name} has no device online to send it to directly.', { reason, name }), 6000);
                    return;
                }
                if (ask) {
                    const ok = await this.ui.confirm({
                        title: t('Send directly?'),
                        text: t("{reason}. Send it directly to {name}'s device?", { reason, name }),
                        confirm: t('Send directly'),
                    });
                    if (!still()) return;
                    if (!ok) {
                        refuse();
                        return;
                    }
                }
                // libtacky sends it direct: "Send files directly", or "If the
                // upload fails" with an upload it knows cannot go (DirectTarget).
                if (shell) this.#sendByPath(id, acc, chat, file);
                else await this.#sendToDevice(id, acc, chat, file);
            })(),
            'message.p2p_target',
        );
    }

    /**
     * A page's upload that stalled (no byte for a while, the ring's
     * Retry): stopped and started over from the file it still holds, on a
     * row of its own.
     */
    restartUpload(id: string): void {
        const u = this.#state.uploads.find((x) => x.id === id);
        const file = this.#uploadFiles.get(id);
        if (!u || !file || heldBack(this, u.acc ?? this.#state.activeAccount, u.chat, 'attach')) return;
        if (u.error) {
            this.retryUpload(id);
            return;
        }
        const acc = u.acc ?? this.#state.activeAccount;
        this.#stagedRows.get(id)?.cancel();
        this.#stagedRows.delete(id);
        const abort = this.#uploadAborts.get(id);
        this.#uploadAborts.delete(id);
        this.#dropUpload(id);
        abort?.abort();
        this.#startUpload(acc, u.chat, file);
    }

    /**
     * A file the backend is putting up that stalled (the ring's Retry on
     * its row): its transfer cancelled -- the row fails, `cancelled` -- and
     * `message retry_upload` sends it again from its path. Both go in this
     * order, and libtacky ends the cancelled one before it reads the next.
     */
    restartTransfer(acc: string, chat: string, key: MsgKey, ts = 0): void {
        if (heldBack(this, acc, chat, 'attach')) return;
        if (!this.#rowUploads.cancel(acc, key, ts)) this.#direct.cancel(key, ts);
        this.api.messageRetryUpload(acc, chat, key);
    }

    /** Give up on one that is still going up, or clear one that failed. */
    cancelUpload(id: string): void {
        this.#stagedRows.get(id)?.cancel();
        this.#stagedRows.delete(id);
        this.#uploadAborts.get(id)?.abort();
        this.#uploadAborts.delete(id);
        const file = this.#uploadFiles.get(id);
        this.#dropUpload(id);
        // With the backend already, its answer says whether it went.
        if (file && !this.#handed.has(id)) this.#ended.get(file)?.(file, false);
    }

    /** An account going, logged out here or removed anywhere: none of its files may go later, into a new login of it. */
    dropUploadsOf(acc: string): void {
        this.#rowUploads.drop(acc);
        for (const u of this.#state.uploads) {
            if (u.acc !== acc) continue;
            // Nobody to give them back to.
            const file = this.#uploadFiles.get(u.id);
            if (file) this.#ended.delete(file);
            this.cancelUpload(u.id);
        }
    }

    /**
     * Whether a row of the page's still holds `file`: on its way, or failed
     * and waiting for its Retry. A share's file the shell holds is kept till
     * then (share-in.ts).
     */
    holdsUpload(file: File): boolean {
        for (const f of this.#uploadFiles.values()) if (f === file || pickedOf(f) === file) return true;
        return false;
    }

    /**
     * Send a failed upload again, from the file the page still holds. The
     * browser's half of `message retry_upload`: here the upload never became a
     * row the backend could retry, so the page starts it over itself.
     */
    retryUpload(id: string): void {
        const u = this.#state.uploads.find((x) => x.id === id);
        const file = this.#uploadFiles.get(id);
        if (!u || !u.error || !file) return;
        const acc = u.acc ?? this.#state.activeAccount;
        // A file whose bytes are gone (a pasted picture Android's clipboard
        // took back, a picked file removed since) would only fail the same
        // way again, the row going and coming back with the same words, and
        // the Retry seemed to do nothing (r14). The row stays and says it.
        void readable(file).then((ok) => {
            if (!this.#state.uploads.some((x) => x.id === id && x.error)) return;
            if (!ok) {
                const gone = t('{name} can no longer be read. Attach it again.', { name: file.name || 'file' });
                this.#patchUpload(id, (x) => ({ ...x, error: gone }));
                this.ui.toast(gone, 5000);
                return;
            }
            this.#dropUpload(id);
            this.#startUpload(acc, u.chat, file);
        });
    }

    /** Stop fetching an attachment; it goes back to "Tap to load". */
    cancelDownload(url: string): void {
        this.#attachments.cancel(url);
    }

    /**
     * "Delete from cache": the page's copy of an attachment goes -- the
     * bytes from the browser's cache and the picture from the row -- which is
     * `file uncache` where the page, not the backend, keeps the files.
     */
    async uncacheAttachment(url: string): Promise<void> {
        await this.#attachments.forget(url);
        const { [url]: _gone, ...transfers } = this.#state.transfers;
        this.#patch({ transfers });
    }

    /**
     * Fetch an attachment the reader asked for. Never gated: the policy and
     * the size cap exist for the ones we decided to fetch on their behalf.
     */
    loadAttachment(url: string, mime = '', size?: number): void {
        this.#filesAsked.add(url);
        this.#attachments.want(url, { mime, size });
    }

    /**
     * Fetch a sticker's picture the client decided to show by itself, from
     * `from`'s files (a sticker pack's previews, the catalogue's): under
     * stickers' own auto-download choice, https only, 512 KiB at most, an
     * image, and the hash its pack names: nothing of a stranger's pack is
     * fetched unpoliced. One
     * the policy declines stays `idle`, for a tap (`loadAttachment`).
     */
    autoloadSticker(url: string, from: string, mime = '', size?: number, hash = ''): void {
        this.#attachments.want(url, { auto: true, draw: true, from, mime, size, sticker: true, hash });
    }

    /**
     * Fetch a preview the way a bubble does (`#fetchInline`): under the
     * autofetch policy for anything not our own. The media browser's grid
     * asks this for each image cell it draws, so a picture it shows is one
     * the chat would have shown too, and a cell the policy declines waits for
     * a tap (`loadAttachment`).
     */
    fetchPreview(m: Message, a: Attachment): void {
        if (!a.url) return;
        this.#attachments.want(a.url, {
            auto: !m.is_outgoing || unlistedSender(m),
            held: unlistedSender(m),
            draw: true,
            from: m.from_jid || m.jid || '',
            ...(m.occupant_id ? { occupantId: m.occupant_id } : {}),
            mime: a.mime,
            size: a.size,
        });
    }

    /**
     * A file of ours with no url, lent at `local` (`localUrl`): a tray
     * tile's, for the viewer, Open and Save… to read as any attachment.
     */
    lendFile(local: string, plain: Blob, card = false): void {
        this.#attachments.lend(local, { plain }, card);
    }

    /** A lent file given back (`lendFile`): sent, or taken out of its tray. */
    unlendFile(local: string): void {
        this.#attachments.unlend(local);
    }

    /** The full-size image behind an attachment, for opening or saving. */
    openAttachment(url: string, mime = ''): Promise<string> {
        return this.#attachments.full(url, mime);
    }

    /** Let go of a url `openAttachment` gave, once nothing shows it. */
    closeAttachment(src: string): void {
        this.#attachments.revoke(src);
    }

    /**
     * "Save…": the plain bytes of an attachment, put where the host puts
     * files -- the desktop shell's `file_save`, which asks where with the
     * platform's save dialog, since that webview handles no download link
     * of its own (`quiet`: straight into the downloads folder, for "Open")
     * -- or offered as the page's own download. Never capped: the reader
     * asked. In the Android app the shell puts it in the public Downloads
     * folder (state/android-files.ts), never capped by more than its
     * bridge's bound (FileTooLarge). Resolves to the path the desktop shell
     * put it at, the name the Android app gave it in Downloads, or '' when
     * a browser took it; rejects with
     * `SAVE_CANCELLED` when the reader closed the dialog.
     */
    /** The plain bytes behind an attachment, fetched (and decrypted) when not here: "Save GIF" (state/gifs.ts). */
    attachmentBytes(url: string): Promise<Uint8Array> {
        return this.#attachments.bytes(url);
    }

    /** The bytes of an unencrypted file of ours the page still has, never fetched (state/clear-files.ts). */
    heldAttachment(acc: string, url: string): Promise<BlobPart | null> {
        return this.#attachments.onHand(acc, url);
    }

    async saveAttachment(url: string, name: string, mime = '', options?: SaveOptions): Promise<string> {
        // By path where the host takes one: the file never comes into the
        // page, whatever its size.
        const out = this.#handOutByPath();
        if (out) {
            const path = await this.#attachments.toFile(url, name);
            if (path !== null) {
                if (out.android) return out.android.save(path, name, mime, t('Saved to Downloads'));
                return out.files.saveFrom!(path, name, options);
            }
        }
        return this.saveBytes(name, await this.#attachments.bytes(url), mime, options);
    }

    /**
     * How a file the backend holds is handed out by its path, never its
     * bytes: the Android shell's `fileAdopt` hand-outs, or the desktop
     * shell's `saveFrom`; null where neither is (a browser, an older
     * Android shell), and the bytes go as before.
     */
    #handOutByPath(): { files: TransportFiles; android: ReturnType<typeof byPath> } | null {
        const files = this.backend.files;
        if (!files || !this.backend.hostUploads) return null;
        const android = androidFiles();
        if (android) {
            const paths = byPath(android, this.#state.activeAccount);
            return paths ? { files, android: paths } : null;
        }
        return files.saveFrom ? { files, android: null } : null;
    }

    /** Bytes the page made (the XML console's log), saved the way an attachment is. */
    saveBytes(name: string, bytes: Uint8Array, mime = '', options?: SaveOptions): Promise<string> {
        const android = androidFiles();
        if (android) return saveToDownloads(android, name, mime, bytes, t('Saved to Downloads'));
        const files = this.backend.files;
        return files?.save ? files.save(name, bytes, options) : Promise.resolve(saveToDevice(name, bytes));
    }

    /** Whether the host can hand a file to another app (Share): the Android app. */
    get canShareFiles(): boolean {
        return androidFiles() !== null;
    }

    /** Share: an attachment's plain bytes through the Android share sheet. */
    async shareAttachment(url: string, name: string, mime = ''): Promise<void> {
        const android = androidFiles();
        if (!android) throw new Error('no share sheet here');
        const acc = this.#state.activeAccount;
        const out = this.#handOutByPath()?.android;
        const path = out ? await this.#attachments.toFile(url, name) : null;
        if (out && path !== null) return out.share(path, name, mime, t('Share'));
        await shareBytes(android, name, mime, await this.#attachments.bytes(url), t('Share'), acc);
    }

    /**
     * Open in the Android app: an attachment's plain bytes to whatever views
     * its type, the share sheet where nothing does. The desktop opens a
     * saved copy (`files.open`), a browser a tab (views/chat-actions.ts).
     */
    async openAttachmentOnDevice(url: string, name: string, mime = ''): Promise<void> {
        const android = androidFiles();
        if (!android) throw new Error('no viewer here');
        const acc = this.#state.activeAccount;
        const out = this.#handOutByPath()?.android;
        const path = out ? await this.#attachments.toFile(url, name) : null;
        if (out && path !== null) return out.open(path, name, mime, t('Open with'));
        await openBytes(android, name, mime, await this.#attachments.bytes(url), t('Open with'), acc);
    }

    /**
     * How the composer reads the host's clipboard for a picture the webview
     * did not hand over on a paste, or null where the host has no such door
     * (a browser): the desktop shell's `clipboard_image`.
     */
    clipboardImage(): (() => Promise<Uint8Array | null>) | null {
        const files = this.backend.files;
        return files?.clipboardImage ? () => files.clipboardImage!() : null;
    }

    /** The picture at `src` (an attachment's object URL, of type `mime`) to the clipboard, and say so: the media viewer's Copy. */
    async copyImage(src: string, mime = ''): Promise<void> {
        const files = this.backend.files;
        const host = files?.putClipboardImage ? (bytes: Uint8Array, type: string) => files.putClipboardImage!(bytes, type) : undefined;
        this.ui.toast((await copyImage(src, mime, host)) ? t('Copied') : t('Could not copy'));
    }

    /**
     * Ask for one account's whole chat list again (`ChatListModel::refresh`),
     * the account in front unless told: its rows are replaced, every other
     * account's stay.
     */
    async refreshChats(acc = this.#state.activeAccount): Promise<void> {
        if (!acc) return;
        await this.#backend.taken(this.api.chatList(acc), (rows) => this.#takeAnswer(acc, rows));
    }

    /**
     * `acc`'s rows, as `chatlist get` answered them, in place of the ones
     * it had: stamped with the account and merged into the one list, newest
     * first. An answer for an account removed meanwhile is dropped.
     */
    #takeChats(acc: string, rows: readonly ChatEntry[]): void {
        const { accounts, accountsKnown } = this.#state;
        if (accountsKnown && !accounts.includes(acc)) return;
        // Rows still gathering for this account came before this answer,
        // which the backend made after them: it has them already.
        this.#rowsIn.deleteWhere((_k, r) => r.acc === acc);
        const others = this.#state.chats.filter((c) => c.acc !== acc);
        const listed = this.#state.chatsListed;
        const mine = rows.map((r) => this.#stampFollowed(this.#presence.take(acc, withKind({ ...r, acc }))));
        // The same rows as held, read again (the session up, a reload's
        // reads): nothing to draw again. Every listener of the store went
        // round for it, the list redrawn whole for a list that had not
        // changed (the owner's calm reopen, 2026-12-17).
        if (listed.includes(acc) && sameRows(this.#state.chats.filter((c) => c.acc === acc), mine)) return;
        this.#patch({
            chats: byActivity([...others, ...mine]),
            chatsListed: listed.includes(acc) ? listed : [...listed, acc],
        });
    }

    // -- calls ---------------------------------------------------------

    /**
     * Whether the peer can take a call right now, as the account's row in
     * the chat list has it: the entry's `callable`, which the header's
     * buttons and the row menu already follow. Anything the list cannot
     * vouch for -- no entry, an entry from a backend from before the flag
     * -- reads as false, as it does there, so no path offers a call the
     * buttons would not.
     */
    peerCallable(acc: string, jid: string): boolean {
        if (!acc) return false;
        return this.#state.chats.find((c) => sameChat(c, acc, jid))?.callable === true;
    }

    /**
     * How sure the list is that the peer can be rung (state/call-reach.ts):
     * `yes` where it is `callable`, `offline` for a contact of ours with
     * nothing online we can see (rung after a confirm: the propose goes to
     * the bare JID and the server's push rings their phone), `no` for
     * everything else -- and for every peer while our own account is not
     * connected, since nothing could be placed then.
     */
    peerReach(acc: string, jid: string): CallReach {
        if (!acc) return 'no';
        return this.reachOf(this.#state.chats.find((c) => sameChat(c, acc, jid)), acc);
    }

    /** `peerReach` for a row in hand (a menu's, which may be a copy of the list's). */
    reachOf(chat: ChatEntry | null | undefined, acc: string): CallReach {
        // A Delta Chat contact is rung only where libtacky says calls go there: no "appears offline" to call anyway.
        const reach = chat && chat.callable !== true && this.#mailChat(acc, chat.jid) ? 'no' : callReach(chat, acc);
        // A Matrix chat's calls are MatrixRTC's: none in a build without it.
        if (chat && rowAtGateway(chat) && this.peekFeature<BuildProtocols>('build-protocols')?.lacks('matrixrtc')) return 'no';
        // Someone blocked is not rung (issue #261).
        if (chat && reach !== 'no' && blocking(this).isBlocked(acc, chat.jid)) return 'no';
        return reach === 'offline' && this.#state.connState[acc] !== 'connected' ? 'no' : reach;
    }

    /**
     * Ring the open chat's contact. Video only where the page owns the media.
     * A peer the list says cannot take a call is not rung: the chat is told
     * instead of ringing out for a minute to no answer. A contact who only
     * appears offline is rung once the user says so; every button that
     * leads here, voice and video, goes
     * through this one gate.
     */
    startCall(jid: string, video = false, account?: string): void {
        // The account the asking row is under (a chat row's menu), else the active one (RV18 L4).
        const acc = account || this.#state.activeAccount;
        if (!acc || !jid) return;
        // One call at a time (issue #255): a start already on its way is the
        // call, and a call with this peer that is not over is shown, not placed again.
        if (this.#calls.starting) return;
        const same = Object.values(this.#state.calls).find((c) => !callOver(c) && c.acc === acc && sameJid(c.peer, jid));
        if (same) {
            this.callAction(same.key, 'expand');
            return;
        }
        const reach = this.peerReach(acc, jid);
        if (reach === 'no') {
            this.#calls.notice(acc, jid, CANNOT_CALL);
            return;
        }
        const placeNow = () => {
            // Pressed twice while the question was open: the first goes.
            if (this.#calls.starting) return;
            const remote = this.#state.mediaEngine === 'remote';
            detach(this.#calls.place(acc, jid, video && this.videoCalls, remote), 'calls.start');
        };
        // One call at a time: any other call we are in -- one-to-one, group or voice -- is ended first, once the user agrees.
        const place = () => {
            if (!anyOtherCall(this)) placeNow();
            else void oneCallAtATime(this).then((ok) => ok && placeNow());
        };
        if (reach === 'yes') {
            place();
            return;
        }
        void this.#confirmOfflineCall(acc, jid).then((ok) => ok && place());
    }

    /** "<name> appears to be offline. Call anyway?" -- Call / Cancel. */
    #confirmOfflineCall(acc: string, jid: string): Promise<boolean> {
        const chat = this.#state.chats.find((c) => sameChat(c, acc, jid));
        const name = chat?.name || shortJid(jid);
        return this.ui.confirm(offlineCallQuestion(name));
    }

    /**
     * Whether a call may be placed with video: where the page holds the
     * media (the browser's WebRTC), and where the backend's libwebrtc does
     * (the desktop and Android apps, whose camera it opens itself and whose
     * frames the shell serves the page, protocol/video-frames.ts).
     */
    get videoCalls(): boolean {
        return this.#state.mediaEngine === 'remote' || this.#state.mediaEngine === 'native';
    }

    /**
     * Whether a call here can share the screen: where the page holds the
     * media and the webview can capture one (`getDisplayMedia`; not on
     * phones), or where the native engine's backend captures one (`calls
     * status` screen: desktop Linux). Each card carries it (Call.canScreen).
     */
    get screenShare(): boolean {
        return this.#calls.canShareScreen;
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
        if (this.#mirror) {
            this.#mirror.act(sid, action);
            return;
        }
        const remote = this.#state.mediaEngine === 'remote';
        switch (action) {
            case 'again':
                // The same gate as `startCall`: the peer may have gone since
                // the call that is over, and that is often why it is over.
                {
                    const redial = () => {
                        const reach = this.peerReach(call.acc, call.peer);
                        if (reach === 'no') {
                            this.#calls.notice(call.acc, call.peer, CANNOT_CALL);
                            return;
                        }
                        const again = () => detach(this.#calls.again(sid, remote, this.videoCalls), 'calls.start');
                        if (reach === 'yes') again();
                        else void this.#confirmOfflineCall(call.acc, call.peer).then((ok) => ok && again());
                    };
                    // One call at a time, as a new call: any other call we are in is ended first, once the user agrees.
                    if (!anyOtherCall(this, { key: sid })) redial();
                    else void oneCallAtATime(this, { key: sid }).then((ok) => ok && redial());
                }
                return;
            case 'expand':
                if (this.expandCall?.(sid)) return;
                this.ui.open('call', { sid });
                return;
            case 'accept':
                // One call at a time: any other call we are in, or one we are placing, is ended first, once the user agrees.
                if (!anyOtherCall(this, { key: sid })) this.#calls.accept(sid);
                // The caller may hang up while the question is open: then nothing is left and nothing accepted.
                else void oneCallAtATime(this, { key: sid, still: () => this.#state.calls[sid]?.state === 'ringing' }).then((ok) => (ok ? this.#calls.accept(sid) : undefined));
                return;
            case 'reject':
                this.#calls.reject(sid);
                return;
            case 'hangup':
                this.#calls.hangup(sid);
                return;
            case 'mute':
                // Where the backend holds the microphone there is no track to
                // disable: mute is its gain at 0, for every call at once, each
                // call's own mute with it (`markMuted`).
                if (this.#state.mediaEngine === 'native') {
                    callDevices(this).setMuted('capture', !call.muted);
                    return;
                }
                this.#calls.setMuted(sid, !call.muted);
                // And the peer is told, for its screen's mic-off badge.
                this.#calls.tellMuted(sid, 'audio', !call.muted);
                return;
            case 'camera':
                // The page's own track, or where the backend holds the camera
                // `calls set_video`; on a call without a camera yet the camera
                // added (state/call-video.ts). The peer is told either way.
                this.#calls.toggleCamera(sid);
                return;
            case 'screen':
                // getDisplayMedia's screen, or the backend's (the portal's).
                this.#calls.shareScreen(sid, !call.screen);
                return;
            case 'dismiss':
                this.#calls.dismiss(sid);
                return;
            default:
                return;
        }
    }

    /**
     * Send a recorded voice note: an upload like any file's, marked `voice`
     * with its length so the other side draws a player (`message send_file`
     * `-kind voice -duration`, as `ChatModel::sendVoice` sends it). To the
     * chat it was begun in (`to`), whichever is open by now, answering
     * `replyTo`, and into the thread open there, as a file is.
     */
    sendVoice(blob: Blob, durationMs: number, to?: ChatRef, replyTo: MsgKey = ''): void {
        this.#sendNote(blob, { kind: 'voice', duration: durationMs }, to, replyTo);
    }

    /**
     * Send a recorded video note, a circle: the same, marked `video_note`
     * with its length and its square size (XEP-0446 <width/>, <height/>).
     * On the wire it is an inline XEP-0447 share of an ordinary video file
     * (libtacky's `SfsNode`), so a client that knows no circles plays a
     * short square clip.
     */
    sendVideoNote(blob: Blob, durationMs: number, side = 0, to?: ChatRef, replyTo: MsgKey = ''): void {
        this.#sendNote(blob, { kind: 'video_note', duration: durationMs, ...(side > 0 ? { width: side, height: side } : {}) }, to, replyTo);
    }

    #sendNote(blob: Blob, note: NoteMark, to: ChatRef = { acc: this.#state.activeAccount, jid: this.#state.openChat }, replyTo: MsgKey = ''): void {
        const { acc, jid } = to;
        if (!acc || !jid || !blob.size) return;
        const video = note.kind === 'video_note';
        const stem = video ? 'video-message' : 'voice-message';
        const file = new File([blob], `${stem}-${new Date().toISOString().replace(/[:.]/g, '-')}.${noteExtension(blob.type || (video ? 'video/webm' : 'audio/webm'))}`, {
            type: blob.type || (video ? 'video/webm' : 'audio/webm'),
        });
        this.#notes.set(file, note);
        this.#sends.set(file, { ...(replyTo ? { replyTo } : {}), ...this.#roomThread(acc, jid) });
        this.#takeOwed(acc, jid, [file]);
        this.#startUpload(acc, jid, file);
        this.#sentHere(acc, jid);
    }

    /** A recorded note's marking, by the file object, so a retry sends it the same way. */
    #notes = new WeakMap<File, NoteMark>();

    /** A file's caption and the message it answers, by the file object, so a retry sends them too. */
    #sends = new WeakMap<File, { caption?: string; replyTo?: MsgKey; mentions?: Mention[] } & ThreadSend>();

    #startUpload(acc: string, chat: string, file: File): void {
        const id = this.#pendingRow(acc, chat, file);
        // A note, or a file tried again: kept on its row, nothing put up.
        if (this.#secretChat(acc, chat)) {
            this.#patchUpload(id, (u) => ({ ...u, error: t('A secret chat carries text only.') }));
            return;
        }
        if (withheld(this, acc, chat, 'attach')) {
            this.#patchUpload(id, (u) => ({ ...u, error: withheldText('attach') }));
            return;
        }
        if (this.peekFeature<BuildProtocols>('build-protocols')?.gone(acc, chat)) {
            this.#patchUpload(id, (u) => ({ ...u, error: notHere() }));
            return;
        }
        if (this.#overLimitWay(id, acc, chat, file)) return;
        const go = () => (this.#byPath(acc, chat, file) ? this.#sendByPath(id, acc, chat, file) : this.#upload(id, acc, chat, file));
        if (!this.#mailFirst(id, acc, chat, go)) go();
    }

    /** The page's own row for a file just chosen, before the backend has one. */
    #pendingRow(acc: string, chat: string, file: File, caption = '', thread = this.#sends.get(file)?.thread ?? ''): string {
        const id = `up-${++this.#uploadSeq}`;
        this.#uploadFiles.set(id, file);
        this.#sentClean.set(file, toClean(file, cleansPhotos(this.settings)));
        // Tapped while it goes up, it opens as it will once sent (`localUrl`).
        if (!heldOf(file)) this.#attachments.lend(localUrl('up', id), { plain: file }, !/^(image|audio|video)\//i.test(file.type));
        const pending: PendingUpload = {
            id,
            acc,
            chat,
            name: file.name,
            size: file.size,
            mime: file.type,
            // An image shows itself while it uploads (`#preview`).
            preview: '',
            url: '',
            path: '',
            loaded: 0,
            total: file.size,
            error: '',
            ...(caption || this.#sends.get(file)?.caption ? { caption: caption || this.#sends.get(file)!.caption } : {}),
            // Drawn in its thread's pane, not on the timeline.
            ...(thread ? { thread } : {}),
        };
        this.#patch({ uploads: [...this.#state.uploads, pending] });
        if (file.type.startsWith('image/')) this.#preview(id, file);
        return id;
    }

    /**
     * The picture a pending row draws: the page's own copy, so it costs no
     * request, and scaled exactly as the sent row's will be (`thumbnail`,
     * which `Attachments` makes of the same bytes), so the bubble is the
     * size of the picture and keeps that size when the message takes over.
     * The file as it is where it cannot be scaled.
     */
    #preview(id: string, file: File): void {
        // A share the shell holds brings the picture it made (held-file.ts).
        const shell = heldOf(file);
        if (shell) {
            const p = shell.preview;
            const shot: LocalShot | null = p ? { src: p.dataUrl, width: p.width, height: p.height } : null;
            this.#previews.set(id, Promise.resolve(shot));
            if (shot) this.#patchUpload(id, (u) => ({ ...u, preview: shot.src, width: shot.width, height: shot.height }));
            return;
        }
        const made = thumbnail(file)
            .catch(() => null)
            .then((th): LocalShot => (th ? { src: th.src, width: th.width, height: th.height } : { src: URL.createObjectURL(file), width: 0, height: 0 }));
        this.#previews.set(id, made);
        void made.then((shot) => {
            if (!this.#state.uploads.some((u) => u.id === id)) {
                if (!this.#lent.has(id)) URL.revokeObjectURL(shot.src);
                return;
            }
            this.#patchUpload(id, (u) => ({ ...u, preview: shot.src, width: shot.width, height: shot.height }));
        });
    }

    /**
     * The pending row's picture, handed on to the backend's row for the
     * file sent from `path` (`localShots`), with the file itself for when
     * the url lands. The pending row no longer owns it.
     */
    #lendPreview(id: string, path: string, shot: LocalShot, file: File): void {
        this.#lent.add(id);
        // A stand-in has no bytes to show full size: the backend's path does.
        if (!heldOf(file)) this.#pathFiles.set(path, file);
        this.#patch({ localShots: { ...this.#state.localShots, [path]: shot } });
    }

    /** A picture sent by path whose url has landed: the attachment takes it over. */
    #settleOwn(url: string, path: string): boolean {
        const shot = this.#state.localShots[path];
        if (!shot) return false;
        const plain = this.#pathFiles.get(path);
        const { [path]: _gone, ...localShots } = this.#state.localShots;
        this.#pathFiles.delete(path);
        this.#patch({ localShots });
        if (this.#attachments.settle(url, shot, { plain, path })) return true;
        URL.revokeObjectURL(shot.src);
        return false;
    }

    /**
     * Whether the chat goes through a gateway, for an upload's second try in
     * the account's own service (`UploadHooks.gateway`). Read off the
     * gateway-chat feature the chat's header made (never imported here: its
     * modules import this one), so a chat nothing has judged yet is a plain one.
     */
    #behindGateway(acc: string, chat: string): boolean {
        return !!this.peekFeature<GatewayChats>('gateway-chat')?.gatewayFor(acc, chat);
    }

    /** The upload itself, onto a pending row of `#pendingRow`. */
    #upload(id: string, acc: string, chat: string, file: File): void {
        const abort = new AbortController();
        this.#uploadAborts.set(id, abort);
        this.#patchUpload(id, (u) => ({ ...u, waiting: true }));

        this.#roomFirst(id, acc, chat, file).then(() => this.#outgoing(file)).then((out) => uploadAndSend(this.api, acc, chat, out, {
            ...this.#notes.get(file),
            ...this.#sends.get(file),
            ...this.#sendOpts.get(file),
            // A PUT into a gateway's slot that failed goes once more to the account's own service.
            gateway: this.#behindGateway(acc, chat),
            // Saved messages': the upload service (#192).
            saved: this.#selfChat(acc, chat),
            noClear: this.#noClear(acc, chat),
            mayClear: this.#mayClear(acc, chat),
            handOver: (call) => handOver(this, acc, chat, call, () => !abort.signal.aborted),
            onSent: (answer) => this.#keepRefused(id, file, answer),
            signal: abort.signal,
            onSlot: () => this.#patchUpload(id, (u) => ({ ...u, waiting: false })),
            // Our own row is drawn from the file we already hold. The url
            // goes on the page's row before `send_file` is called, so the
            // backend's answer is recognised however soon it comes.
            onUploaded: (url, sent) => {
                this.#uploadTicks.delete(id);
                this.#patchUpload(id, (u) => ({ ...u, url, loaded: u.total }));
                detach(this.#attachments.adopt(acc, url, out, sent), 'attachment.adopt');
            },
            onProgress: ({ loaded, total }) => this.#uploadTicks.add(id, { loaded, total }),
        }))
            .then((url) => {
                /*
                 * Held, not dropped. `send_file` is a notify, so the real row
                 * comes back a round trip later; dropping here leaves a gap
                 * with nothing in the chat where the file was. The row that
                 * quotes this url is what ends it (`#uploadLanded`), and the
                 * timer is only there so a lost event cannot strand the row
                 * for ever.
                 */
                this.#patchUpload(id, (u) => ({ ...u, url, loaded: u.total }));
                this.#dropLater(id);
            })
            .catch((err: unknown) => {
                if (err instanceof Error && err.name === 'AbortError') {
                    this.#dropUpload(id);
                    return;
                }
                // In the clear by now: asked about before it goes again.
                if (err instanceof NotEncrypted) this.#asksOwed.add(file);
                // Kept on screen rather than dropped: the file is still in the
                // page and the reader is the only one who can decide to retry
                // it, so the row stays until they dismiss it.
                this.#patchUpload(id, (u) => ({ ...u, error: this.#uploadWhy(acc, err, file) }));
            })
            .finally(() => {
                this.#uploadAborts.delete(id);
                this.#uploadTicks.delete(id);
            });
    }

    /**
     * Retire the page's own row for a file, now that the real one is here.
     *
     * A file handed to the backend as a path (JINGLE-FT.md §3.2) comes back
     * as a `<New>` whose attachment names that path, and the backend's row
     * draws the same picture (`localShots`), so the page's row goes at once.
     *
     * A file the page uploaded itself comes back in two steps, as libtacky
     * stores every share: `<New>` with the row `uploading` and its url still
     * empty, then at once `<Edited>` with the url on its attachment (taco's
     * `OnUploaded`). Matching the url on `<New>` alone, as this once did,
     * never matched, and the page's row stayed "Uploading 100%" beside the
     * sent message until its timer ran out. The `<Edited>` quoting the url
     * lands it; it goes once the attachment can draw the picture (adopted,
     * not `active`), and the chat view hides the backend's twin until then.
     */
    #uploadLanded(m: Message): void {
        if (!m.is_outgoing) return;
        const atts = messageAttachments(m);
        const urls = new Set(atts.map((a) => a.url).filter(Boolean));
        const paths = new Set(atts.map((a) => a.path).filter(Boolean));
        for (const u of this.#state.uploads) {
            const byPath = !!u.path && paths.has(u.path);
            if (!byPath && !(u.url && urls.has(u.url))) continue;
            // libtacky has its row, whatever becomes of the answer.
            const file = this.#uploadFiles.get(u.id);
            if (file) {
                this.#ended.get(file)?.(file, true, byPath ? u.path : '');
                this.#ended.delete(file);
            }
            if (byPath) {
                this.#dropUpload(u.id);
            } else {
                if (this.#attachments.get(u.url)?.state === 'active') this.#patchUpload(u.id, (x) => ({ ...x, landed: true }));
                else this.#dropUpload(u.id);
            }
        }
    }

    /** Told the url or the path a file of the page goes to libtacky by, before it does (state/file-words.ts). */
    onPlaced: ((file: File, at: string) => void) | null = null;

    #patchUpload(id: string, fn: (u: PendingUpload) => PendingUpload): void {
        let at = '';
        const uploads = this.#state.uploads.map((u) => {
            if (u.id !== id) return u;
            const now = fn(u);
            if (now.url !== u.url || now.path !== u.path) at = now.url || now.path || '';
            return now;
        });
        this.#patch({ uploads });
        const file = at && this.#uploadFiles.get(id);
        if (file) this.onPlaced?.(file, at);
    }

    #dropUpload(id: string): void {
        const going = this.#state.uploads.find((u) => u.id === id);
        if (!going) return;
        const held = heldOf(this.#uploadFiles.get(id) ?? NO_FILE);
        this.#uploadFiles.delete(id);
        this.#attachments.unlend(localUrl('up', id));
        this.#previews.delete(id);
        if (going.preview && !this.#lent.has(id)) URL.revokeObjectURL(going.preview);
        this.#lent.delete(id);
        this.#patch({ uploads: this.#state.uploads.filter((u) => u.id !== id) });
        if (held) this.#letGo(held);
    }

    /**
     * Start the downloads a rendered message implies.
     *
     * Images, video notes and GIFs, and `auto` for anything not our own: our own
     * sends quote a public URL we just put there, so there is nothing to be
     * careful about. `ChatModel::fetchThumbs` draws the same line for
     * pictures; a video note joins them because it plays in place, muted, as
     * it scrolls into view (`<aim-video-note>`), as Telegram's circles do --
     * under the same policy and size cap; a GIF (`isAnimation`) too, since it
     * plays by itself, looping. Asked for unconditionally,
     * because `Attachments` joins a fetch in flight and answers a finished one
     * from memory -- a second record of what we have already asked for would
     * only be a staler copy of that one.
     */
    #fetchInline(m: Message): void {
        for (const a of messageAttachments(m)) {
            // Our own file sent by path, before its url lands: lent under
            // its path's address, so a tap reads it there as it will once sent.
            if (!a.url && m.is_outgoing && a.path && !(a.p2p === true || a.p2p === 1)) {
                this.#attachments.lend(localUrl('path', a.path), { path: a.path }, drawnAsCard(a, m));
                continue;
            }
            // Pictures and video notes, under the policy.
            if (!a.url) continue;
            // Our own file sent by path, whatever it is: the viewer, Open
            // and "Save…" read it there, a direct one's `p2p:` url too.
            if (m.is_outgoing && a.path) this.#attachments.notePath(a.url, a.path);
            // A file drawn as a card: shown as here when a Download in an
            // earlier visit or run left its bytes in the cache.
            if (drawnAsCard(a, m)) {
                // Ours by its path is here: Open or Save… reads it there.
                if (m.is_outgoing && a.path) this.#attachments.here(a.url, a.size, a.path);
                else this.#attachments.held(a.url, a.size);
                continue;
            }
            if (a.type !== 'image' && a.kind !== 'video_note' && !isAnimation(a)) continue;
            // One file offered twice under different media types (a picture
            // and a WebXDC app, XEP-0447): fetched on a tap only, never by
            // itself, so an app never lands on disk unasked.
            if (sharedTwice(m, a)) continue;
            this.#attachments.want(a.url, {
                auto: !m.is_outgoing || unlistedSender(m),
                // From a device its sender's list does not name, ours or theirs: on a tap alone.
                held: unlistedSender(m),
                // A sticker's picture under stickers' own choice (Settings,
                // Chats, "Auto-download stickers from contacts").
                sticker: m.sticker === true && a.type === 'image',
                // Our own picture too is drawn from its kept thumbnail, not
                // read and decoded again on every open (`want`'s `draw`).
                draw: true,
                from: m.from_jid || m.jid || '',
                // A room's occupant, known by it after they left or changed nick.
                ...(m.occupant_id ? { occupantId: m.occupant_id } : {}),
                mime: a.mime,
                size: a.size,
                // Our own file sent by path is read there, not downloaded.
                path: m.is_outgoing ? a.path || undefined : undefined,
            });
        }
    }

    /**
     * Our own pictures and video notes whose url arrived after their row
     * did: a file sent by path (`Transport.hostUploads`) is a row from the
     * start, `uploading` with no url, and the url lands in place later --
     * which `#fetchInline`, run for new rows only, never sees. Read from the
     * path it was sent from, so the bubble holds the picture (or the circle)
     * and the first tap opens it.
     * Asked once: anything the attachments already know of is left alone.
     */
    #fetchOwnLanded(messages: Message[]): void {
        for (const m of messages) {
            if (!m.is_outgoing) continue;
            for (const a of messageAttachments(m)) {
                if (!a.url) continue;
                // One with no path (forwarded into an encrypted Matrix chat, 1.5): shown by its url, as on our other devices.
                if (!a.path) {
                    if (isMatrixUrl(a.url) && !drawnAsCard(a, m) && a.type === 'image' && !this.#attachments.get(a.url)) this.#attachments.want(a.url, { draw: true, mime: a.mime, size: a.size });
                    continue;
                }
                // Every file of ours, not only what is drawn in place: a
                // video or a file opens from its path as well.
                this.#attachments.notePath(a.url, a.path);
                if ((a.type !== 'image' && a.kind !== 'video_note' && !isAnimation(a)) || this.#attachments.get(a.url)) continue;
                // The picture the page drew while it went up, when it did;
                // else read from the path.
                if (this.#settleOwn(a.url, a.path)) continue;
                this.#attachments.want(a.url, { draw: true, mime: a.mime, path: a.path });
            }
        }
    }

    /**
     * Pick the account in front from the header's account menu: the one
     * New chat, the presence and the roster go by. The list keeps every
     * account's chats. The open chat is always one of the account in front
     * (`openChat` brings its account forward), so picking another closes
     * it: the reader asked for that account, not for a chat of this one.
     */
    /** When each stage of each picture's load happened (`media-timing.ts`): for the rig's timing script. */
    mediaTimings(): MediaTiming[] {
        return mediaTimings();
    }

    selectAccount(acc: string): void {
        if (acc === this.#state.activeAccount) return;
        this.#toFront(acc);
        this.#closeOpen();
    }

    #closeOpen(): void {
        this.#patch({ openChat: '' });
        this.history.close();
    }

    /**
     * Bring `acc` to the front: what the page holds for the open chat's
     * account -- its pictures, its direct transfers, its roster -- goes,
     * and the roster and the calls are read for the new one (unless `read`
     * is false: a caller about to re-read every account). The open chat is
     * the caller's to settle.
     */
    #toFront(acc: string, read = true): void {
        this.#attachments.release();
        this.#direct.clear();
        for (const shot of Object.values(this.#state.localShots)) URL.revokeObjectURL(shot.src);
        this.#pathFiles.clear();
        this.#patch({
            localShots: {},
            activeAccount: acc,
            roster: [],
            transfers: {},
        });
        if (acc && read) detach(this.#reseedFront(acc), 'reseed');
        this.#keepFront();
    }

    /** The accounts whose session has been up since the page began (`conn <State>`). */
    #wasUp = new Set<string>();
    /** The main window keeps its account in front for the next start (`begin`). */
    #remembersFront = false;
    /** The storage gate's holds (`holdStorageGate`) still out. */
    #gateHolds = 0;
    /** A close this page asked for is held back by libtacky (`holdClose`). */
    #closeHeld = false;
    /** The gate went up over a loaded store for a held close (`holdClose`): its open loads nothing again. */
    #hidOpen = false;

    #keepFront(): void {
        if (this.#remembersFront && this.#state.activeAccount) localSet(FRONT_KEY, this.#state.activeAccount);
    }

    // -- event wiring --------------------------------------------------

    #wire(): void {
        this.#backend.on('conn', 'State', (args) => {
            const acc = wireStr(args.acc);
            const state = wireStr(args.state) as ConnState;
            const was = this.#state.connState[acc];
            // The account's first session since the page began: the list the
            // start read stands for it.
            const first = state === 'connected' && !this.#wasUp.has(acc);
            if (state === 'connected') this.#wasUp.add(acc);
            this.#presence.conn(acc, state);
            this.#patch({ connState: { ...this.#state.connState, [acc]: state } });
            // Only a session that came up is re-read. `conn pull State`
            // (every chat opened, `history.ts`) fires `connected` again for
            // a session that never went down; re-reading on each raced the
            // chat being read (a room's 60 unread back from the stale list).
            if (state === 'connected' && was !== 'connected') {
                const { [acc]: _gone, ...rest } = this.#state.connError;
                this.#patch({ connError: rest });
                // An account whose list the page has read, as its session
                // comes up for the first time (the start's read, a reload's
                // with the session already up), is not read again: one read
                // is every chat's tail and tally on libtacky's one thread,
                // the rows are as fresh, and `<Item>` and `<Remove>` keep
                // them so. A session that comes back up is read again, which
                // is what settles the presence held over the gap; so is one
                // whose list is still to be read.
                const listed = first && this.#state.chatsListed.includes(acc) && !this.#staleLists.has(acc);
                detach(this.#reseed(acc, !listed), 'reseed');
                for (const fn of [...this.#connected]) {
                    try {
                        fn(acc);
                    } catch (err) {
                        console.error('anotherim: a connected hook threw', err);
                    }
                }
            }
        });

        // The banner is for a refused sign-in only. A transport failure is
        // the session's to retry and the corner bubble's to word (its
        // tooltip carries the reason); across the top in red it read as
        // the app's fault when the phone was merely offline (LIVENESS.md §9).
        // Presence still coming in: a fresh session's flood is not over
        // (state/last-presence.ts), whichever JID it is for.
        //
        // And the person's row follows it, whatever `chatlist <Item>` says
        // or leaves unsaid: the dot on a row, in the Contacts window and in
        // the pickers is read from the row, while Contact info and the
        // chat header read `presence resources` and this event. Left to
        // the rows alone the two drift apart: a backend may say no <Item>
        // for a change it built into a row read meanwhile, for the tray or
        // the unread count.
        this.#backend.on('presence', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            if (wireStr(args.action) === 'clear') return;
            const jid = wireStr(args.jid).toLowerCase();
            // libtacky's <Changed> always says the show; one without says nothing of it.
            if (!acc || !jid || args.show === undefined) {
                this.#presence.heard(acc);
                return;
            }
            const show = wireStr(args.show);
            const presence = show === 'available' || show === 'chat' || show === 'away' || show === 'xa' || show === 'dnd' ? show : '';
            this.#presenceIn(acc, jid, presence, presence ? Number(args.idle_since ?? 0) || 0 : 0);
        });

        this.#backend.on('conn', 'AuthError', (args) => {
            const acc = wireStr(args.acc);
            // The sign-in protocol's refusal (state/sign-in-protocol.ts) says where its switch is.
            const why = signInProtocolError(args) || wireStr(args.message) || wireStr(args.condition) || wireStr(args.reason) || 'AuthError';
            this.#patch({ connError: { ...this.#state.connError, [acc]: why } });
        });

        // The gate comes down on the backend's own say-so: `storage` is the one
        // module installed while it is up, so nothing else could tell us. The
        // two events `StorageController` re-asks on; a decrypt emits neither,
        // which is why an action's reply is followed by a re-read too.
        for (const name of ['Unlocked', 'MigrationComplete'] as const) {
            this.#backend.on('storage', name, () => detach(this.#recheckStorage(), 'storage.status'));
        }

        // Every `calls <...>`: the state ones and, with a remote engine, the
        // four media ones. One handler, because the engine is one thing.
        this.#backend.on('calls', null, (args, _module, name) => {
            if (!this.#mirror) this.#calls.handle(name, args);
        });

        // An account the list holds already, said again as the backend
        // builds its client (a start, the unlock after the lock's reload):
        // the list is the same, and its chats are read again as its session
        // comes up (`connected`). Read the whole list for it, every
        // account's chats, roster and calls were asked again for each.
        this.#backend.on('account', 'Added', (args) => {
            const acc = wireStr(args.acc);
            const { accounts, accountsKnown } = this.#state;
            if (acc && accountsKnown && accounts.includes(acc)) return;
            detach(this.#loadAccounts(), 'account.list');
        });
        // The open chat's pictures that waited for it.
        this.#backend.on('account', 'Enabled', (args) => {
            if (wireStr(args.acc) === this.#state.activeAccount) this.rejudgeAttachments(true);
        });
        this.#backend.on('account', 'Removed', (args) => {
            this.dropUploadsOf(wireStr(args.acc));
            detach(this.#loadAccounts(), 'account.list');
        });
        // A restored backup brings its accounts in one go and leaves the
        // store encrypted: the list and the status are both stale.
        this.#backend.on('storage', 'Imported', () => {
            detach(this.#recheckStorage(), 'storage.status');
            detach(this.#loadAccounts(), 'account.list');
        });

        // Every account's rows land in the one list, stamped with the
        // account the event names -- once per burst (`#rowsIn`), not once
        // per row: a presence flood is one `<Item>` per contact that
        // changed, and filtering, re-sorting and publishing the whole list
        // for each is too slow.
        this.#backend.on('chatlist', 'Item', (args) => {
            const acc = wireStr(args.acc);
            const item = args.item as unknown as ChatEntry | undefined;
            if (!acc || !item) return;
            const { accounts, accountsKnown } = this.#state;
            if (accountsKnown && !accounts.includes(acc)) return;
            this.#rowsIn.add(rowKey(acc, item.jid), { ...item, acc });
        });

        // The other two of `chatlist`'s three events (`ChatListModel::handleEvent`):
        // a row gone -- a contact removed, a bookmark dropped -- and "start
        // over", which is answered by asking for that account's list again.
        // A row gone goes in the same batch, so an `<Item>` and a `<Remove>`
        // for one chat land in the order they came.
        this.#backend.on('chatlist', 'Remove', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (this.#rowsIn.has(rowKey(acc, jid)) || this.#state.chats.some((c) => sameChat(c, acc, jid))) {
                this.#rowsIn.add(rowKey(acc, jid), { acc, jid, gone: true });
            }
        });
        // A chat that is another chat JID from now on (libtacky 1.3.9: a
        // room's private chat following its occupant to a new nick). Told
        // before its rows' <Remove> and <Item>: the chat on screen goes on
        // under its new JID, its history read there (the draft moves in
        // state/draft-sync.ts).
        this.#backend.on('chatlist', 'Moved', (args) => {
            const acc = wireStr(args.acc);
            const from = wireStr(args.from);
            const to = wireStr(args.to);
            if (!acc || !from || !to || from === to) return;
            if (this.#state.activeAccount === acc && this.#state.openChat === from) {
                detach(this.openChat(to, acc), 'chat.open');
            }
        });
        // The roster in front follows its changes (a rename, an item added
        // or removed, here or on another device): `state.roster` is read
        // again, so whatever names a contact by it (state/person-name.ts)
        // says the new name without the chat being opened again.
        this.#backend.on('roster', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            if (!acc || acc !== this.#state.activeAccount) return;
            this.#rosterMoved(acc);
        });
        this.#backend.on('chatlist', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            if (!acc) return;
            // What came before goes in first: the list asked for below then
            // replaces that account's rows, and nothing older can land on
            // top of it (`#takeChats`).
            this.#rowsIn.flush();
            detach(this.#rereadChats(acc), 'chatlist.get');
        });

        // The window's own rows are `history.ts`'s; this is only the page's
        // upload row giving way to the message that replaces it, which must
        // happen whether or not the window is at the tail to show that row.
        for (const name of ['New', 'Edited']) {
            this.#backend.on('message', name, (args) => {
                if (wireStr(args.jid) !== this.#state.openChat) return;
                if (wireStr(args.acc) && wireStr(args.acc) !== this.#state.activeAccount) return;
                const m = args.message as unknown as Message | undefined;
                if (m) this.#uploadLanded(m);
            });
        }

        // A direct transfer's every step (JINGLE-FT.md §3.9). The page's own
        // HTTP fetches never come through here.
        this.#backend.on('file', 'Update', (args) => {
            // A tray's file going up ahead of Send (state/staging.ts), whichever account.
            if (this.#staging.progress(args)) return;
            if (wireStr(args.acc) && wireStr(args.acc) !== this.#state.activeAccount) return;
            this.#direct.handle(args);
            // A file the backend fetches for a row: a Telegram secret
            // chat's, or a card's kept on its disk. Only one the
            // page is waiting on moves (`progress`).
            if (wireStr(args.direction) === 'download' && wireStr(args.url)) {
                this.#attachments.progress(wireStr(args.url), Number(args.loaded) || 0, Number(args.total) || 0);
            }
            // The backend's own upload could not open its file (`file
            // upload`'s words): it is gone, and a retry would fail the same.
            if (wireStr(args.state) === 'failed' && wireStr(args.error) === 'file not readable' && wireStr(args.localpath)) {
                this.#fileGone(wireStr(args.localpath));
            }
        });
        // A direct transfer that could not be made, or a sealed file forwarded into the clear: the page uploads for the row.
        this.#backend.on('message', 'UploadNeeded', (args) => {
            // The row by its id, else its stamp (`eventKey`); never by a stanza
            // id, which is a UUID and no stamp.
            this.#uploadNeeded(
                { acc: wireStr(args.acc), chat: wireStr(args.chat) || wireStr(args.jid), key: eventKey(args), ts: Number(args.timestamp) || 0 },
                wireStr(args.path),
                wireStr(args.source),
            );
        });
        // A row deleted while the page fetches or puts up its file: nothing more is done for it.
        this.#backend.on('message', 'Deleted', (args) => {
            if (Array.isArray(args.ids)) this.#rowUploads.drop(wireStr(args.acc), args.ids.map(String));
        });

        // A correction (a retraction, a reaction) of ours refused after it went, or that never could: the
        // row is back as it was (its <Edited>, its <Reactions>), and it was not sent
        // (its words come back in drafts.ts).
        this.#backend.on('message', 'EditRefused', (args) => {
            if (wireStr(args.acc) && wireStr(args.acc) !== this.#state.activeAccount) return;
            this.ui.toast(refusalOf(args).words, 4000);
        });

        // A failed upload the contact's device could take instead: asked,
        // or said, once (state/upload-fallback.ts).
        this.#backend.on('message', 'Status', (args) => onUploadStatus(this, args));

        // libtacky refused a word for want of its main tier while the page
        // took it to be open: the word waits (Backend.onTierRefused), and
        // the status is read again to learn when it may go.
        this.#backend.onTierRefused(() => detach(this.checkMainTier(), 'storage.status'));

        // A backend error with no token behind it is the only way a module
        // reports a failure it was not asked about; surface it rather than
        // letting it vanish into the console.
        this.#backend.on('error', 'MethodError', (args) => {
            // Its module and method alone: its words and errorinfo name the
            // call's arguments (bodies, addresses), and this goes into a
            // log made to be shared (AUD-J B-2).
            const word = (v: unknown) => (typeof v === 'string' && /^[A-Za-z_][\w-]{0,31}$/.test(v) ? v : '?');
            console.error(`anotherim: backend method error in ${word(args.module)}.${word(args.method)}`);
        });
    }

    /**
     * libtacky's main tier from a `storage status` read, for the words that
     * need it (`Backend.setMainTier`): closed in `call` and `locked`, open
     * otherwise -- a close held back for a call (`#gateStatus`) keeps the
     * full clients, so it is open there. The status, as given.
     */
    #tierOf<S>(raw: S): S {
        this.#backend.setMainTier(raw === 'call' || raw === 'locked' ? 'closed' : 'open');
        return raw;
    }

    /**
     * Read the store's status again for the main tier alone (state/device-lock.ts:
     * a close on its way, the page back in sight): nothing else of the page
     * changes. A read that fails opens it, rather than holding the words
     * for good; libtacky refuses what its call tier cannot take anyway.
     */
    async checkMainTier(): Promise<void> {
        let raw: unknown;
        try {
            raw = await this.api.storageStatus();
        } catch {
            this.#backend.setMainTier('open');
            return;
        }
        // Closed under a page that shows the chats: the tier is on its way
        // -- closing (its `storage <Locked>` reloads the page) or opening
        // again (the phone's unlock reopens it, and its `<Unlocked>` reads
        // the status again, #recheckStorage). The words for it wait rather
        // than fail: failed, the open chat's history, calls and blocked
        // state stay empty under a raw "the main tier is closed" with
        // Retry the only way out.
        // And it is read again a little later while it stays so, in case
        // neither event reaches this page (a WebView that ran no script
        // meanwhile).
        if ((raw === 'call' || raw === 'locked') && !this.#state.storageBlocked) {
            this.#backend.setMainTier('unsure');
            this.#pollTier();
        } else {
            this.#tierPolls = 0;
            this.#tierOf(raw);
        }
    }

    /** How many status reads `#pollTier` has left for this wait. */
    #tierPolls = 0;
    #tierTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * Read the status again in TIER_POLL_MS while the tier is unsure under
     * the open chats, TIER_POLLS times at most. Past the last read it still
     * said closed: the tier is taken as closed, so what waited for it fails
     * with the tier's words rather than hanging -- a request with no timer
     * of its own would wait for good (RV18 L3); the page's return to sight
     * or the store's next event read it again.
     */
    #pollTier(): void {
        if (this.#tierTimer !== undefined) return;
        if (this.#tierPolls === 0) this.#tierPolls = TIER_POLLS;
        else if (--this.#tierPolls === 0) {
            if (this.#backend.mainTier === 'unsure') this.#backend.setMainTier('closed');
            return;
        }
        this.#tierTimer = setTimeout(() => {
            this.#tierTimer = undefined;
            if (this.#backend.mainTier === 'unsure' && !this.#state.storageBlocked) void this.checkMainTier();
            else this.#tierPolls = 0;
        }, TIER_POLL_MS);
    }

    /** Re-read the gate, and load once it is open. */
    async #recheckStorage(): Promise<void> {
        const status = this.#gateStatus(this.#tierOf(await this.api.storageStatus(true)));
        // `call` gates as `locked` does (storageGating): the store is open for
        // calls only and the chats stay behind the gate; a hold keeps it up
        // over an open store the gate is still splitting.
        if (status === 'unlocked' && this.#state.storageBlocked && !this.#hidOpen) this.#beforeOpen();
        const gating = storageGating(status) || this.#gateHolds > 0;
        const opening = this.#state.storageBlocked && !gating;
        /*
         * Once open, never shut again. A `pending-encrypt` reached from a
         * running app is a request for the next start, and honouring it here
         * would put the gate up over a live session with every account
         * connected -- `StorageController::gateActive` disarms on the first
         * status that does not gate, for the same reason.
         */
        this.#patch({ storageStatus: status, storageBlocked: this.#state.storageBlocked && gating });
        if (opening) {
            // Hidden over a held close (`holdClose`): everything is still
            // loaded, and the open hooks ran once already.
            if (this.#hidOpen) {
                this.#hidOpen = false;
                return;
            }
            this.#opened();
            await this.#loadAccounts();
        }
    }

    /** The hooks that may keep the gate up, once nothing else does (`onBeforeOpen`). */
    #beforeOpen(): void {
        if (!this.#gateHolds) for (const fn of [...beforeOpenHooks]) runOpenHook(fn, this);
    }

    #opened(): void {
        openStores.add(this);
        this.#tellLanguage();
        this.avatars.seed(this.#keptAvatars);
        this.#keptAvatars = null;
        for (const fn of [...openHooks]) runOpenHook(fn, this);
    }

    /**
     * The language the page speaks, as the installation setting `language`
     * (a BCP 47 tag): libtacky puts it on every stream it opens as xml:lang
     * (RFC 6120 §4.7.4), so a server's error texts, a
     * gateway's words and an outage notice come in it. Written when it
     * differs; a change of language reloads the page (Preferences), which
     * writes the new one, and the next connect carries it.
     */
    #tellLanguage(): void {
        const lang = language();
        this.settings.read(STREAM_LANGUAGE).then(
            (stored) => {
                if (stored !== lang) this.settings.set(STREAM_LANGUAGE, lang);
            },
            () => undefined,
        );
    }

    /** The accounts' read in flight, and whether another was asked for while it was out (`#loadAccounts`). */
    #accountsLoad: { again: boolean; asked: boolean; done: Promise<void> } | null = null; // asked: the list answered

    /**
     * Read the accounts and every account's chats, once at a time: asked
     * again while a read is out (a backend's `account <Added>` for each of
     * its accounts as it starts, the store's open beside them), one more
     * read follows it rather than one beside it for each ask -- a reopen
     * asked for the accounts seven times, and every account's chats, roster
     * and calls with each (the owner's calm reopen, 2026-12-17).
     */
    #loadAccounts(): Promise<void> {
        const out = this.#accountsLoad;
        if (out) {
            // Heard before the list's answer, the ask is in that answer.
            if (out.asked) out.again = true;
            return out.done;
        }
        const entry = { again: false, asked: false, done: Promise.resolve() };
        this.#accountsLoad = entry;
        entry.done = (async () => {
            try {
                do {
                    entry.again = false;
                    entry.asked = false;
                    await this.#readAccounts(entry);
                } while (entry.again);
            } finally {
                this.#accountsLoad = null;
            }
        })();
        return entry.done;
    }

    async #readAccounts(entry: { asked: boolean }): Promise<void> {
        // The three asked at once, one round trip rather than three in a
        // row before the chats can even be asked for; applied in the same
        // order as ever.
        const policy = this.#attachments.loadPolicy();
        // A backend without the method is an old one, which is native.
        const engine = this.#state.mediaEngine ? null : this.api.audioEngine().catch(() => 'native' as const);
        const listed = this.api.accountList();
        // Awaited below; a policy that throws first must not leave it unhandled.
        listed.catch(() => undefined);
        // Before anything is drawn, so no image is fetched under a policy
        // looser than the one the reader chose.
        await policy;
        if (engine) this.#patch({ mediaEngine: await engine });
        const accounts = await listed;
        // Replies come in the backend's order: an ask heard before this answer is in it.
        entry.asked = true;
        const last = this.#remembersFront ? (localGet(FRONT_KEY) ?? '') : '';
        // Kept as it was spelt then: a libtacky that normalised the stored
        // address since lists the same account in lower case.
        const front = last ? accounts.find((a) => sameJid(a, last)) : undefined;
        const was = this.#state.activeAccount || (front ?? '');
        // A removed account's chats are not ones to keep showing.
        const chats = this.#state.chats.filter((c) => !c.acc || accounts.includes(c.acc));
        const chatsListed = this.#state.chatsListed.filter((a) => accounts.includes(a));
        const chatsFailed = this.#state.chatsFailed.filter((a) => accounts.includes(a));
        if (was && !accounts.includes(was)) {
            this.#patch({ accounts, accountsKnown: true, chats, chatsListed, chatsFailed });
            // The open chat went with its account. The new front's roster is
            // read with every account's chats below.
            this.#toFront(accounts[0] ?? '', false);
            this.#closeOpen();
        } else {
            // In one patch, so whoever waits for the list finds the account in front with it.
            this.#patch({ accounts, accountsKnown: true, chats, chatsListed, chatsFailed, activeAccount: was || accounts[0] || '' });
            this.#keepFront();
        }
        // Every account's chats, side by side: one that does not answer
        // shows none rather than holding up the others.
        await Promise.all(accounts.map((acc) => this.#reseed(acc)));
    }

    /**
     * Re-read everything that depends on a live session: the account's
     * chats and calls, and for the account in front its roster too.
     */
    async #reseed(acc: string, list = true): Promise<void> {
        const front = acc === this.#state.activeAccount;
        // The chats land as soon as they are answered, not when the roster
        // and calls are too: replies and events come in the backend's order,
        // so a `chatlist <Item>` after this answer is newer and has to win
        // over it (a chat read meanwhile would otherwise get its unread back).
        // Nothing waits for another account's calls. A session heard up before
        // the accounts are known is read with them all in a moment (`#readAccounts`).
        if (!front && this.#state.accountsKnown) void this.#seedCalls(acc);
        await Promise.all([list ? this.#rereadChats(acc) : undefined, front ? this.#reseedFront(acc) : undefined]);
        // The open chat is not re-read: `history.ts` retries what failed on
        // this same `connected`, and a reload would empty the window the
        // reader is reading (`ChatModel::handleEvent`).
    }

    /**
     * `acc`'s rows read again for `#reseed` and on `chatlist <Changed>`. A
     * read that fails is no list: the rows the page holds stay, and the
     * read is made again, RESEED_RETRY_MS later and twice as late after
     * each failure (RESEED_RETRY_MAX_MS at most), until one answers. An
     * empty list in its place emptied the account's chat list after a
     * resumed stream until each chat's next event -- the room on screen
     * gone from the list and from the search, and the chat closed. An
     * account never listed yet stays unlisted: a start reads the accounts
     * while the gate is up (`account <Added>`, a session up in the call
     * tier), the read is refused there, and taken as an empty list it said
     * "No conversations yet." until the open store answered (issue #301).
     * A read that fails with the store open is told (`chatsFailed`).
     *
     * Until it answers, whatever the session does: the list is libtacky's
     * store, not the session's, and nothing else reads it again. The page
     * reloaded at a lock of the phone (state/device-lock.ts) holds no rows
     * but those the events since brought; its first read, once the
     * messages open, meets libtacky rebuilding the account's client and
     * filing what the call tier kept, and can go unanswered. Three tries,
     * only while the account read `connected`, left every 1:1 chat and
     * Saved messages out of the list until the app was killed, the rooms
     * back by their joins and a chat by its new message (the owner's
     * phone, 2026-12-04).
     */
    async #rereadChats(acc: string, failed = 0): Promise<void> {
        const stale = this.#staleLists.get(acc);
        if (stale) {
            clearTimeout(stale);
            this.#staleLists.delete(acc);
        }
        const read = this.#listsRead.get(acc) ?? 0;
        try {
            // As the answer comes: an `<Item>` right behind it, in the same run of frames, is newer.
            await this.#backend.taken(this.api.chatList(acc), (rows) => this.#takeAnswer(acc, rows));
        } catch (err) {
            console.warn(`anotherim: ${acc}'s chat list could not be read again`, err);
            // A read that answered meanwhile, or one already waiting to be made, is the one that counts.
            if (this.#staleLists.has(acc) || (this.#listsRead.get(acc) ?? 0) !== read) return;
            const { chatsFailed, storageBlocked } = this.#state;
            if (!storageBlocked && !chatsFailed.includes(acc)) this.#patch({ chatsFailed: [...chatsFailed, acc] });
            const wait = Math.min(RESEED_RETRY_MS * 2 ** failed, RESEED_RETRY_MAX_MS);
            this.#staleLists.set(
                acc,
                setTimeout(() => {
                    this.#staleLists.delete(acc);
                    // The open of the messages reads every account again (`#loadAccounts`), but not one hidden over a held close.
                    if (this.#state.accounts.includes(acc) && (!this.#state.storageBlocked || this.#hidOpen)) void this.#rereadChats(acc, failed + 1);
                }, wait),
            );
        }
    }

    /** `acc`'s list as `chatlist get` answered it: a read still to be made again is not needed any more. */
    #takeAnswer(acc: string, rows: readonly ChatEntry[]): void {
        this.#listsRead.set(acc, (this.#listsRead.get(acc) ?? 0) + 1);
        const stale = this.#staleLists.get(acc);
        if (stale) {
            clearTimeout(stale);
            this.#staleLists.delete(acc);
        }
        const { chatsFailed } = this.#state;
        if (chatsFailed.includes(acc)) this.#patch({ chatsFailed: chatsFailed.filter((a) => a !== acc) });
        this.#takeChats(acc, rows);
    }

    /** How many times each account's list was answered (`#takeAnswer`). */
    #listsRead = new Map<string, number>();

    /** The accounts whose list could not be read, and the timer of their next read (`#rereadChats`). */
    #staleLists = new Map<string, ReturnType<typeof setTimeout>>();

    /** The account in front's roster, then the calls that outlived a reload of the page (`CallsModel` re-seeds). */
    async #reseedFront(acc: string): Promise<void> {
        await this.#readRoster(acc);
        if (acc !== this.#state.activeAccount) return;
        await this.#seedCalls(acc);
    }

    /**
     * `acc`'s calls in progress, in front or not: one answered on the phone's
     * notification while the page was not up has its screen, whichever account
     * it came to.
     */
    async #seedCalls(acc: string): Promise<void> {
        if (this.#mirror) return;
        // As the answer comes: a call it names may end right behind it.
        await this.#backend.taken(this.api.callsList(acc), (rows) => this.#calls.seed(acc, rows)).catch(() => undefined);
    }

    /**
     * The roster's read in flight, per account, and whether a change came
     * while it was out (`#readRoster`).
     */
    #rosterReads = new Map<string, { again: boolean; done: Promise<void> }>();
    /** A read of the roster waiting for its changes to settle (`#rosterMoved`): its timer and when the first change came. */
    #rosterWait = new Map<string, { timer: ReturnType<typeof setTimeout>; since: number }>();

    /**
     * The roster of `acc` changed: read it again once the changes settle,
     * ROSTER_SETTLE_MS after the last, and at least every ROSTER_MAX_WAIT_MS
     * while they keep coming. A gateway's link pushes a roster item per
     * contact, and a whole roster read for each would cost the contacts
     * squared; a rename is one change. A contact's own row names them at
     * once meanwhile (libtacky says the row again on the change).
     */
    #rosterMoved(acc: string): void {
        const now = Date.now();
        const was = this.#rosterWait.get(acc);
        if (was) clearTimeout(was.timer);
        const since = was?.since ?? now;
        const delay = Math.max(0, Math.min(ROSTER_SETTLE_MS, since + ROSTER_MAX_WAIT_MS - now));
        const timer = setTimeout(() => {
            this.#rosterWait.delete(acc);
            if (acc === this.#state.activeAccount) detach(this.#readRoster(acc), 'roster.get');
        }, delay);
        this.#rosterWait.set(acc, { timer, since });
    }

    /**
     * Read the account in front's roster into `state.roster`. A change told
     * while a read is out asks for one more read after it, never a second
     * one beside it: a gateway's sync pushes many items at once. A roster
     * that could not be read is not an empty one: the one held stays.
     */
    #readRoster(acc: string): Promise<void> {
        const out = this.#rosterReads.get(acc);
        if (out) {
            out.again = true;
            return out.done;
        }
        const run = async (): Promise<void> => {
            for (;;) {
                const entry = this.#rosterReads.get(acc)!;
                entry.again = false;
                const roster = await this.api.rosterGet(acc).catch(() => null);
                // The same roster read again is no change to draw.
                if (roster && acc === this.#state.activeAccount && !sameRows(this.#state.roster, roster)) this.#patch({ roster });
                if (!entry.again || acc !== this.#state.activeAccount) return;
            }
        };
        const entry = { again: false, done: Promise.resolve() };
        this.#rosterReads.set(acc, entry);
        entry.done = run().finally(() => this.#rosterReads.delete(acc));
        return entry.done;
    }

    /**
     * One burst of `chatlist` rows into the list: one pass over the rows
     * held to drop the ones replaced or gone, one push, one sort, one
     * patch -- so one round of every listener however many rows came.
     * The account filter is applied again, for an account removed while
     * the rows gathered.
     */
    #takeRows(batch: Map<string, IncomingRow>): void {
        const { accounts, accountsKnown } = this.#state;
        // `sameChat`'s identity: a row stamped with an account is that
        // account's; one without (from before rows were stamped) is any
        // account's with that JID.
        const jids = new Set<string>();
        for (const r of batch.values()) jids.add(r.jid);
        const held = this.#state.chats;
        const chats = held.filter((c) => !(c.acc ? batch.has(rowKey(c.acc, c.jid)) : jids.has(c.jid)));
        let landed = 0;
        for (const r of batch.values()) {
            if ('gone' in r) continue;
            if (accountsKnown && !accounts.includes(r.acc)) continue;
            chats.push(this.#stampFollowed(this.#presence.take(r.acc, withKind(r))));
            landed++;
        }
        // A burst that came to nothing (a row that came and went) tells nobody.
        if (!landed && chats.length === held.length) return;
        this.#patch({ chats: byActivity(chats) });
    }

    /**
     * The rooms `acc` follows now (state/room-follow.ts), lower-case bare
     * JIDs: every row of the account re-stamped, one patch when any changed.
     */
    setFollowed(acc: string, rooms: ReadonlySet<string>): void {
        if (!acc) return;
        if (rooms.size) this.#followed.set(acc, new Set(rooms));
        else this.#followed.delete(acc);
        this.#rowsIn.flush();
        let changed = false;
        const chats = this.#state.chats.map((c) => {
            if (c.acc !== acc || !c.groupchat) return c;
            const next = this.#stampFollowed(c);
            if (next !== c) changed = true;
            return next;
        });
        if (changed) this.#patch({ chats });
    }

    /** `c` with its `followed` as the account's list has it; `c` itself when that is what it says already. */
    #stampFollowed<T extends ChatEntry>(c: T): T {
        const on = !!c.groupchat && !!c.acc && !!this.#followed.get(c.acc)?.has(roomOf(c.jid).toLowerCase());
        if (on === (c.followed === true)) return c;
        const { followed: _drop, ...rest } = c;
        return (on ? { ...rest, followed: true } : rest) as T;
    }

    /**
     * A person's presence as `presence <Changed>` says it now, into their
     * 1:1 row: the row waiting in the batch, else the one the list holds,
     * through the batch, so an older `<Item>` still gathering cannot land
     * on top of it. A row that says it already is left as it is.
     */
    #presenceIn(acc: string, jid: string, presence: string, idle: number): void {
        this.#presence.told(acc, jid, presence, idle);
        const waiting = this.#rowsIn.get(rowKey(acc, jid));
        const rows = waiting ? ('gone' in waiting ? [] : [waiting]) : this.#state.chats.filter((c) => c.acc === acc && c.jid.toLowerCase() === jid);
        for (const r of rows) {
            if (!tracks(r)) continue;
            if (r.jid !== jid) this.#presence.told(acc, r.jid, presence, idle);
            if ((r.presence ?? '') === presence && (r.idle_since ?? 0) === idle && !r.presence_stale) continue;
            this.#rowsIn.add(rowKey(acc, r.jid), { ...r, acc, presence, idle_since: idle, presence_stale: false });
        }
    }

    /** `acc`'s session is sure of its presence now: a row still kept stale is offline. */
    #presenceSettled(acc: string): void {
        this.#rowsIn.flush();
        const chats = this.#presence.settle(acc, this.#state.chats);
        if (chats) this.#patch({ chats });
    }

    /** Which channels a MUX room shows us may have moved: the rows looked at again, told only if one changed. */
    resight(): void {
        const rows = this.peekFeature<Mux>('mux')?.sighted(this.#state.chats);
        if (rows && rows !== this.#state.chats) this.#patch({ chats: rows });
    }

    #patch(part: Partial<AppState>): void {
        // A 1:1 row with a listed room's address is never a chat of its own (model.ts withoutRoomShadows).
        if (part.chats) {
            const rows = withoutRoomShadows(part.chats);
            // A MUX channel out of our sight counts nothing, whoever sums the rows (state/mux.ts).
            part = { ...part, chats: this.peekFeature<Mux>('mux')?.sighted(rows) ?? rows };
        }
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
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

/**
 * A failed upload's words on its row. A file the page could not read (a
 * folder taken for a file, one gone or locked since it was picked) is named
 * as such, never in the engine's own words -- WebView2's "A requested file
 * or directory could not be found at the time an operation was processed".
 */
/**
 * Whether `file`'s bytes can still be read: its first byte is asked for. A
 * share the shell holds (held-file.ts) is a stand-in with no bytes in the
 * page, and is the shell's to find.
 */
export async function readable(file: File): Promise<boolean> {
    if (heldOf(file)) return true;
    // A file of no bytes has nothing to send again (issue #193).
    if (!file.size) return false;
    try {
        await file.slice(0, 1).arrayBuffer();
        return true;
    } catch {
        return false;
    }
}

export function uploadError(err: unknown, file: File): string {
    if (err instanceof DOMException && (err.name === 'NotFoundError' || err.name === 'NotReadableError')) return t('Could not read {name}', { name: file.name || 'file' });
    // The backend's own words, without the command they came from.
    return saidLine(err) || reasonWords(rawReason(err).replace(/^send_(file|album): /, ''), errorCondition(err), detailed(err));
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** A `chatlist <Item>`'s row stamped with its account, or a `<Remove>`'s. */
/** What the store asks of a room's threads view (state/room-threads.ts), without importing it. */
interface RoomThreadsHook {
    scope(acc: string, jid: string): string | undefined;
    sendThread(acc: string, jid: string): ThreadSend;
}

type IncomingRow = (ChatEntry & { acc: string }) | { acc: string; jid: string; gone: true };

/** A chat's identity across accounts, as `sameChat` has it. */
function rowKey(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

/**
 * Whether a list read again holds what is held already: the same rows by
 * JID, each the same. Order aside: the list's is the store's sort.
 */
function sameRows<T extends { jid: string }>(held: readonly T[], next: readonly T[]): boolean {
    if (held.length !== next.length) return false;
    const by = new Map<string, T>();
    for (const r of held) by.set(r.jid, r);
    if (by.size !== held.length) return false;
    for (const r of next) {
        const h = by.get(r.jid);
        if (!h || (h !== r && JSON.stringify(h) !== JSON.stringify(r))) return false;
    }
    return true;
}

/** Rows newest first, across accounts; a stable sort, so equal stamps keep their order. */
function byActivity(rows: ChatEntry[]): ChatEntry[] {
    return rows.sort((a, b) => b.last_activity - a.last_activity);
}

/** A failed fetch's state, kept over a chat switch: the row still says it failed, with Retry. */
function failedOnly(transfers: Record<string, Transfer>): Record<string, Transfer> {
    const out: Record<string, Transfer> = {};
    for (const [url, t] of Object.entries(transfers)) if (t.state === 'failed') out[url] = t;
    return out;
}

// Where the account in front is kept between starts (this browser's, or
// this app's, storage) is FRONT_KEY, local-keys.ts.

/** What `shareExtras` makes of a file's bytes, as the shell made it for one it holds (held-file.ts). */
function heldExtras(h: HeldFile): { thumb: WireThumb | null; durationMs: number } {
    return { thumb: h.thumb ?? null, durationMs: h.durationMs };
}

/** A file a row draws as a card: not a picture, a clip, a sound, a circle or a sticker. */
function drawnAsCard(a: Attachment, m: Message): boolean {
    return a.type !== 'image' && a.kind !== 'video_note' && !isAnimation(a) && !isVideo(a) && !isAudio(a) && !m.sticker;
}

/**
 * Whether message `m` offers `a`'s url again under another media type, or
 * as a WebXDC app (`isWebxdc`): such a file is no picture to fetch by itself.
 */
export function sharedTwice(m: Message, a: Attachment): boolean {
    for (const o of messageAttachments(m)) {
        if (o === a || o.url !== a.url) continue;
        if (isWebxdc(m, o) || (o.mime || '').toLowerCase() !== (a.mime || '').toLowerCase()) return true;
    }
    return false;
}
