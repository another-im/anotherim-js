import { isAescbcUrl, isAesgcmUrl } from './media.js';
import type { Backend } from './backend.js';
import type { Args } from './frames.js';
import { maskCodes } from '../log-mask.js';
import { fromBase64, toBase64 } from './bytes.js';
import { TackyWire, type MessageSendFileArgs } from './generated/api.js';
import { keyArgs, keyOf, replyArgs, type MsgKey } from './message-key.js';
import type {
    AccountOauthBeginArgs,
    AccountOauthFinishArgs,
    AccountXmlConsoleEvent,
    ChatsPinSharedArgs,
    ChatsUnpinSharedArgs,
    HttpDownloadArgs,
    HttpDownloadReply,
    HttpRequestArgs,
    HttpRequestReply,
    HttpUploadArgs,
    HttpUploadReply,
    LogTail,
    MatrixChatState,
    MatrixDevice,
    MatrixMember,
    MatrixOwnKeys,
    MatrixSas,
    MatrixTrust,
    Mention,
    MessageOwnReadReply,
    MessageReader,
    MessageRevision,
    Mood,
    MoodValue,
    OAuthBegin,
    OmemoChatState,
    OmemoMode,
    OmemoRoomStatus,
    OmemoWipe,
    PendingUpload,
    ServerInfo,
    SharedPin,
    Status,
    TrustedSender,
    ConversationsBackupInfo,
    ConversationsImport,
    ConversationsImportOmemo,
    BackupRestored,
    StorageExportArgs,
    StorageInfoReply,
    VcardCard,
    XmlConsoleState,
    CallsStatus,
} from './generated/api.js';
import type {
    AccountInfo,
    AudioDevice,
    BackupFormat,
    BackupInfo,
    BackupSummary,
    CallRow,
    CameraDevice,
    ChatEntry,
    DataForm,
    DeviceLink,
    GotoResult,
    MediaEngine,
    Message,
    Occupant,
    OmemoTrust,
    RosterItem,
    SearchPage,
    StorageStatus,
    ThreadRow,
    UploadSlot,
    VCardName,
} from './model.js';

/**
 * One element the backend kept before the console was turned on: the shape
 * of `account <XmlConsole>` without the account.
 */
export type XmlConsoleBacklogEntry = Pick<AccountXmlConsoleEvent, 'dir' | 'xml' | 'bytes' | 'ts'>;

/**
 * What `account xml_console` answers. `backlog` is the backend's in-memory
 * ring (the installation-wide `xml_console_backlog` setting, 0 = off),
 * oldest first, as it stood when the console was turned on; empty when the
 * ring is off or for `enabled: 0`. The generated `XmlConsoleState` (libtacky
 * v1.0.0-alpha4) has it required; optional here, as an older desktop shell's
 * xml_console_attach and the popup's bridge may leave it out.
 */
export type XmlConsoleReply = Omit<XmlConsoleState, 'backlog'> & { backlog?: XmlConsoleBacklogEntry[] };

/**
 * A typed face on the JSON protocol: one method per backend method, named as
 * the backend names it.
 *
 * The method list is anotherim-desktop's -- the C++ side is the complete surface,
 * because QML reaches the backend only through the models (libtacky's docs/using.md, "Requests, replies, events").
 * Anything the Qt client calls, this client may call; anything it does not is
 * not guaranteed to have a schema on the far side.
 *
 * Two rules of that protocol are encoded here rather than left to callers:
 *
 * - the account key is **`acc`**, never `jid`;
 * - `account.add`, `account.enable` and `account.disable` are **notifies**,
 *   so they return `void` and there is nothing to await.
 */
/**
 * Whether the pinned libtacky's `message send_file` takes `animation`
 * (the share's XEP-0446 <file/> carries https://ns.another.im/animation/0,
 * for image/gif, video/webm and video/mp4). Read off the generated schema
 * types: the line below fails to compile when the pin and the flag disagree
 * (a pin without it sends a GIF as a plain file, with the flag `false`).
 */
type SendFileTakesAnimation = 'animation' extends keyof MessageSendFileArgs ? true : false;
export const SEND_FILE_ANIMATION: boolean = true satisfies SendFileTakesAnimation;

/** What puts something into a chat, by libtacky's module: held to `TackyApi.refusal`. A retraction is not: it takes something back. */
const SENDS: Record<string, readonly string[]> = {
    message: ['send', 'send_file', 'send_album', 'send_contact', 'send_location', 'send_direct', 'uploaded', 'forward', 'resend', 'retry', 'retry_upload', 'edit', 'set_caption', 'react', 'select_action'],
    muc: ['pm', 'say'],
    polls: ['send', 'vote', 'close'],
    stickers: ['send'],
    webxdc: ['send_app', 'send_update', 'send_realtime'],
};

export class TackyApi {
    /**
     * Whether `messageSendFile` sends a share's `animation` mark
     * (`SEND_FILE_ANIMATION`); a test sets it to see the frame.
     */
    sendFileAnimation = SEND_FILE_ANIMATION;
    /**
     * The generated wire (protocol/generated/api.ts, from schema/tacky.schema.json):
     * every call below goes through it, so a module, method or argument the
     * schema lacks is a compile error here rather than a hang there. A
     * request-kind method this client does not wait on goes out through
     * `wire.tell`, as a notify, exactly as it did before.
     */
    readonly wire: TackyWire;
    readonly #backend: Backend;

    /** Why nothing may be sent into a chat, '' where it may (state/build-protocols.ts): asked before each of `SENDS`. */
    refusal: (acc: string, jid: string) => string = () => '';

    constructor(backend: Backend) {
        // Every send passes here, the page's own and an app's by itself: none is forgotten by the place that makes it.
        const shut = (mod: string, name: string, args?: Args) =>
            SENDS[mod]?.includes(name) ? this.refusal(String(args?.acc ?? ''), String((name === 'forward' ? args?.to : (args?.chat ?? args?.jid)) ?? '')) : '';
        this.wire = new TackyWire({
            request: <T>(mod: string, name: string, args?: Args) => {
                const why = shut(mod, name, args);
                return why ? Promise.reject<T>(new Error(why)) : backend.request<T>(mod, name, args);
            },
            notify: (mod, name, args) => {
                if (!shut(mod, name, args)) backend.notify(mod, name, args);
            },
        });
        this.#backend = backend;
    }

    // -- http (TRANSFER.md §10) --------------------------------------------

    /*
     * The HTTP of a page in the Tauri shell, made by Tacky: its own client
     * over rustls, with the account's certificate answers (or the
     * installation's) and its redirect rules. `protocol/http.ts` routes
     * uploads and downloads here there, and the SSO sign-in its token
     * exchange; a browser tab's worker has no sockets and keeps its fetch.
     */

    /** PUT or POST a file the backend can open (`path`) or bytes (`data`, base64). */
    httpUpload(args: HttpUploadArgs): Promise<HttpUploadReply> {
        return this.wire.http.upload<HttpUploadReply>(args);
    }

    /** GET into a file the backend writes (`path`) or into the answer's `data`. */
    httpDownload(args: HttpDownloadArgs): Promise<HttpDownloadReply> {
        return this.wire.http.download<HttpDownloadReply>(args);
    }

    /** One exchange with a text body, answered with any status. */
    httpRequest(args: HttpRequestArgs): Promise<HttpRequestReply> {
        return this.wire.http.request<HttpRequestReply>(args);
    }

    /** Stop the upload, download or request the page named `id`: it answers `cancelled`. */
    httpCancel(id: string): void {
        this.wire.http.cancel({ id });
    }

    /** `http <Progress>` for one transfer. @returns an unsubscribe function. */
    onHttpProgress(id: string, fn: (p: { loaded: number; total: number }) => void): () => void {
        return this.#backend.on('http', 'Progress', (args) => {
            if (args.id === id) fn({ loaded: Number(args.loaded) || 0, total: Number(args.total) || 0 });
        });
    }

    // -- accounts ------------------------------------------------------

    /** The bare JIDs of every configured account. */
    accountList(): Promise<string[]> {
        return this.wire.account.list<string[]>({});
    }

    /**
     * The enabled ones only. `enabled` must be the integer 1, not JSON true:
     * the filter is `WHERE enabled=$v` on an INTEGER column, and a `true`
     * compares as 0 and hands back the disabled accounts (`AccountsModel`).
     */
    accountListEnabled(): Promise<string[]> {
        return this.wire.account.list<string[]>({ enabled: 1 });
    }

    /**
     * What the account's server is and does, and what we advertise: the
     * connection's terms, disco#info, the XEP checklist, upload and push.
     */
    accountServerInfo(acc: string): Promise<ServerInfo> {
        return this.wire.account.server_info<ServerInfo>({ acc });
    }

    /**
     * Turn the account's XML console on or off: while on, every top-level
     * element sent or received comes as `account <XmlConsole>`.
     */
    accountXmlConsole(acc: string, enabled: boolean): Promise<XmlConsoleReply> {
        return this.wire.account.xml_console<XmlConsoleReply>({ acc, enabled: enabled ? 1 : 0 });
    }

    /**
     * Send one element, as XML text, on the account's stream: the XML
     * console's Send raw XML. A debug tap is opened for the send alone and
     * closed after it (`debugtap on`, `write`, `off`), so no tap is left
     * copying the stream. The text is read in the jabber:client namespace,
     * so an <iq/> needs no xmlns; anything but exactly one element is
     * refused with nothing sent, and the promise rejects with libtacky's
     * words. What goes out shows in the console as any element sent does.
     */
    async accountSendRaw(acc: string, stanza: string): Promise<void> {
        const tap = await this.wire.debugtap.on<number>({ acc });
        try {
            // A request since libtacky 1.3.9: it answers once the stanza went, its refusal as the error.
            await this.wire.debugtap.write({ tap, stanza });
        } finally {
            this.wire.debugtap.off({ tap });
        }
    }

    /** `account <XmlConsole>` for one account. @returns an unsubscribe function. */
    onXmlConsole(acc: string, fn: (e: AccountXmlConsoleEvent) => void): () => void {
        return this.#backend.on('account', 'XmlConsole', (args) => {
            if (args.acc !== acc) return;
            fn({
                acc,
                dir: args.dir === 'out' ? 'out' : 'in',
                xml: String(args.xml ?? ''),
                bytes: Number(args.bytes) || 0,
                ts: Number(args.ts) || Date.now(),
            });
        });
    }

    accountGet(acc: string): Promise<AccountInfo> {
        return this.wire.account.get<AccountInfo>({ acc });
    }

    /**
     * The account's password changed at the server (XEP-0077, libtacky's
     * `account change_password`), which stores the new one on success.
     * `oldPassword` goes to a server whose password form asks for it, and
     * signs in the change's own stream where the account's may not change
     * it (ejabberd after a FAST sign-in).
     */
    accountChangePassword(acc: string, password: string, oldPassword = ''): Promise<string> {
        return this.wire.account.change_password<string>(oldPassword ? { acc, password, old_password: oldPassword } : { acc, password });
    }

    /**
     * A notify: no reply comes, and a bad password is reported as `conn AuthError`.
     * `websocket_url` is the account's RFC 7395 endpoint and `host`, `port`
     * and `tls` its hand-named TCP one (see `AccountInfo`); leave each out to
     * keep whatever the account has.
     */
    accountAdd(fields: {
        acc: string;
        username?: string;
        password?: string;
        host?: string;
        port?: number;
        tls?: string;
        websocket_url?: string;
        /** The route (state/route.ts): a SOCKS5 URL, through Tor, through I2P; left out dials directly. */
        proxy?: string;
        tor?: boolean;
        i2p?: boolean;
        /** The sign-in protocol (state/sign-in-protocol.ts): false signs in over RFC 6120 SASL; left out keeps the account's (SASL2 for a new one). */
        sasl2?: boolean;
    }): void {
        this.wire.account.add({ ...fields });
    }

    /**
     * Change stored settings of an existing account: the same columns `add`
     * takes, without creating or enabling anything. An empty string clears a
     * column: `websocket_url: ''` drops the URL, `host: ''` and `port: ''`
     * go back to the domain and its default port, `tls: ''` to STARTTLS. A
     * notify, like `add`.
     */
    accountSet(
        acc: string,
        fields: {
            password?: string;
            websocket_url?: string;
            host?: string;
            port?: number | '';
            tls?: string;
            proxy?: string;
            tor?: boolean;
            i2p?: boolean;
            sasl2?: boolean;
        },
    ): void {
        this.wire.account.set({ acc, ...fields });
    }

    /**
     * The sign-in protocol's switch (state/sign-in-protocol.ts), heard
     * through as `accountSetRoute` is: on writes "" (libtacky 1.3.8: SASL2
     * where offered, held to the account's pin), off writes 0, with
     * `confirmDowngrade` when the user confirmed it for an account that has
     * signed in over SASL2 (libtacky refuses it otherwise, errorcode
     * {TACKY ACCOUNT DOWNGRADE}). Rejects with libtacky's words.
     */
    /**
     * Forget what the account signed in with before (libtacky 1.3.8's pin):
     * its next sign-in records it afresh, taking what the server offers.
     * A notify, heard through as `accountSetSasl2` is.
     */
    async accountResetSaslPin(acc: string): Promise<void> {
        let refused: unknown = null;
        let fenced = false;
        this.#backend.request('account', 'reset_sasl_pin', { acc }).then(
            () => undefined,
            (err: unknown) => {
                if (!fenced) refused = err;
            },
        );
        try {
            await this.wire.account.get({ acc, field: 'sasl2' });
        } finally {
            fenced = true;
        }
        if (refused) throw refused;
    }

    async accountSetSasl2(acc: string, on: boolean, confirmDowngrade = false): Promise<void> {
        const args: Args = { acc, sasl2: on ? '' : false };
        if (!on && confirmDowngrade) args.confirm_downgrade = true;
        let refused: unknown = null;
        let fenced = false;
        this.#backend.request('account', 'set', args).then(
            () => undefined,
            (err: unknown) => {
                if (!fenced) refused = err;
            },
        );
        try {
            await this.wire.account.get({ acc, field: 'sasl2' });
        } finally {
            fenced = true;
        }
        if (refused) throw refused;
    }

    /**
     * Change the account's route (proxy, tor and i2p in one `account set`,
     * so an enabled account restarts its connection once), and hear whether
     * it was taken. `account set` is a notify in the schema: libtacky answers
     * a token sent with it only when it refuses ("Invalid proxy: ..."), and
     * that refusal is synchronous. So the set goes as a request and an
     * `account get` follows it as a fence, as AccountSettings.cpp's saveProxy
     * does: frames are answered in order, so once the get is answered the set
     * was either refused before it or taken. Rejects with libtacky's words.
     */
    async accountSetRoute(acc: string, route: { proxy: string; tor: boolean; i2p: boolean }): Promise<void> {
        let refused: unknown = null;
        let fenced = false;
        // A taken set is never answered, and its token runs out quietly.
        this.#backend.request('account', 'set', { acc, proxy: route.proxy, tor: route.tor, i2p: route.i2p }).then(
            () => undefined,
            (err: unknown) => {
                if (!fenced) refused = err;
            },
        );
        try {
            await this.wire.account.get({ acc, field: 'proxy' });
        } finally {
            fenced = true;
        }
        if (refused) throw refused;
    }

    accountEnable(acc: string): void {
        this.wire.account.enable({ acc });
    }

    accountDisable(acc: string): void {
        this.wire.account.disable({ acc });
    }

    accountRemove(acc: string): void {
        this.wire.account.remove({ acc });
    }

    /**
     * Ask the server for a token another device can sign in with, as
     * `account link_device` does: a second session under the account's
     * password, a fresh user agent id, HT-SHA-256-NONE. The reply takes as
     * long as a connect and is refused when the account holds no password,
     * the sign-in fails, or the server offers no FAST token for that
     * mechanism (XEP-0484); the error text is the backend's, for the sheet.
     */
    accountLinkDevice(acc: string): Promise<DeviceLink> {
        return this.wire.account.link_device<DeviceLink>({ acc });
    }

    /**
     * The other side of `accountLinkDevice`: add the account the `xmpp:…?login`
     * URI a QR code carried names, with its token in place of a password.
     * A request, unlike `accountAdd`, since a URI that is not a sign-in link
     * is refused and the caller must hear so; it answers the bare JID, which
     * the caller then enables. The account's `websocket_url` is the URI's `ws`.
     */
    accountAddFromUri(uri: string): Promise<string> {
        return this.wire.account.add_from_uri<string>({ uri });
    }

    /**
     * What a Conversations backup (`.ceb`, Android's Conversations and its
     * forks) says before its password: the app, the account, when it was
     * made, whether that account is here already, and (libtacky 1.4.1) the
     * device id of the OMEMO identity it has here, `omemo_device`, 0 for
     * none. `path` is where the transport's file bridge put the picked file.
     */
    accountInspectConversationsBackup(path: string): Promise<ConversationsBackupInfo> {
        return this.wire.account.inspect_conversations_backup<ConversationsBackupInfo>({ path });
    }

    /**
     * Import a Conversations backup: the account (made when it is not here,
     * with the backup's password, which is the account's), its history, and
     * its OMEMO device, which goes on here under the same id. Over an OMEMO
     * identity of another device here, `omemo` says what to do (libtacky
     * 1.4.1): `keep` imports the messages and chats alone and leaves the key
     * here as it is, `replace` lets the backup's device replace it; left
     * out, such an import is refused (`OMEMO_CONFLICT`) and nothing changes.
     * The account is enabled afterwards unless `enable` is false.
     */
    accountImportConversationsBackup(
        path: string,
        password: string,
        options: { omemo?: ConversationsImportOmemo; enable?: boolean } = {},
    ): Promise<ConversationsImport> {
        return this.wire.account.import_conversations_backup<ConversationsImport>({
            path,
            password,
            ...(options.omemo ? { omemo: options.omemo } : {}),
            enable: options.enable ?? true,
        });
    }

    /**
     * Start an OAuth sign-in (XEP-0493): libtacky learns the account's
     * authorization server and answers the URL to open in a browser and the
     * state its redirect brings back. `redirect_uri` is the host's (a
     * loopback http URL), or out-of-band when left out.
     */
    accountOauthBegin(args: AccountOauthBeginArgs): Promise<OAuthBegin> {
        return this.wire.account.oauth_begin<OAuthBegin>(args);
    }

    /** Trade the code the redirect brought back; libtacky stores the tokens, adds and enables the account, and answers its JID. */
    accountOauthFinish(args: AccountOauthFinishArgs): Promise<string> {
        return this.wire.account.oauth_finish<string>(args);
    }

    // -- storage gate --------------------------------------------------

    /**
     * Read before the UI is shown. `StorageGate.qml` blocks on this in the Qt
     * client, so the web shell does the same and must never leave it pending
     * (README.md §6, "worth knowing"). The answer is a bare string.
     * `opening`: read for the store's open, which it may wait on for
     * minutes (`Backend.OPENING`).
     */
    storageStatus(opening = false): Promise<StorageStatus> {
        if (opening) return this.#backend.request<StorageStatus>('storage', 'status', {}, { opening });
        return this.wire.storage.status<StorageStatus>({});
    }

    /**
     * What the keyring says, in any state: which `slots` open the store
     * (`passphrase`, `pin`, `device`), empty for a plaintext one; with the
     * split vault also whether the store
     * is `split` into its two tiers, which `tier` is open (`none`, `call`:
     * accounts.db only, `main`: everything), and the main keyring's own
     * `mainSlots` and `mainHardware`. An older backend leaves those out,
     * which reads as an unsplit store.
     */
    storageInfo(): Promise<StorageInfoReply> {
        return this.wire.storage.info<StorageInfoReply>({});
    }

    /** Open a locked store. Rejects with "incorrect passphrase" on a bad one. */
    storageUnlock(passphrase: string): Promise<unknown> {
        return this.wire.storage.unlock({ passphrase });
    }

    /**
     * Open a locked store with its device key (base64, 32 bytes): the
     * desktop keyring's (state/desktop-key.ts). On a split store K1 alone
     * opens the call tier (status `call`); with `mainKey`, the presence key,
     * both tiers at once. An unsplit store ignores `mainKey`.
     */
    storageUnlockWithKey(key: string, mainKey?: string): Promise<unknown> {
        return this.wire.storage.unlock(mainKey ? { key, mainKey } : { key });
    }

    /**
     * Close the main tier of an unlocked split store (`storage close_main`):
     * its stores shut and its key dropped, the accounts kept connected in
     * the call tier; libtacky then tells `storage <Locked> -reason main`.
     * A call or a transfer under way holds the close until it ends.
     */
    storageCloseMain(): Promise<unknown> {
        return this.wire.storage.close_main({});
    }

    /** Call a close of the main tier that waits on a call or a transfer off (`storage close_main -cancel 1`); `closed` says whether it went already. */
    storageCloseMainCancel(): Promise<unknown> {
        return this.wire.storage.close_main({ cancel: true });
    }

    /**
     * Take a store in `call` to `unlocked`: the main tier's secret alone,
     * the presence key or the passphrase (the call tier is open already, so
     * libtacky does not ask for its secret again). Rejects with "storage is
     * in call state; a main-tier secret is required" when neither is given
     * or the main keyring has no such slot.
     */
    storageUnlockMain(args: { mainKey?: string; passphrase?: string }): Promise<unknown> {
        return this.wire.storage.unlock(args.mainKey ? { mainKey: args.mainKey } : { passphrase: args.passphrase ?? '' });
    }

    /**
     * Split an unlocked, unsplit store into its two tiers: the main keyring
     * `data.keys` with a slot for each secret given (the passphrase, checked
     * against the call keyring first; the presence key as its device slot),
     * every per-account store re-encrypted through the staged migration.
     */
    storageSplit(args: { passphrase?: string; mainKey?: string }): Promise<unknown> {
        const a: { passphrase?: string; mainKey?: string } = {};
        if (args.passphrase) a.passphrase = args.passphrase;
        if (args.mainKey) a.mainKey = args.mainKey;
        return this.wire.storage.split(a);
    }

    /**
     * Add or replace the store's `device` slot (base64, 32 bytes); the store
     * must be unlocked. A split store needs `mainKey`, the presence key, for
     * the main keyring's device slot.
     */
    storageSetDeviceKey(key: string, mainKey?: string): Promise<unknown> {
        return this.wire.storage.set_device_key(mainKey ? { key, mainKey } : { key });
    }

    /*
     * The migration controls. All requests, as `StorageController::act` sends
     * them, so an error comes back to the gate or the Preferences card rather
     * than vanishing; after any of them, the caller asks `status` again.
     */

    /** Answer `pending-encrypt`: encrypt now, with this passphrase. */
    storageEncrypt(passphrase: string): Promise<unknown> {
        return this.wire.storage.encrypt({ passphrase });
    }

    /**
     * Encrypt a plaintext store with this device's key (base64, 32 bytes) as
     * its first and only slot: no passphrase at all.
     * The desktop's K1 from the platform's credential store
     * (state/desktop-key.ts); runs at once, in this process.
     */
    storageEncryptWithKey(key: string): Promise<unknown> {
        return this.wire.storage.encrypt({ key });
    }

    /**
     * Destroy the whole store and every keyring that opened it, locked or
     * not; the backend reopens a fresh, empty, plaintext store. What the
     * storage gate's Start over and a restore onto an empty encrypted store
     * run, each behind the person's confirm.
     */
    storageDestroy(): Promise<unknown> {
        return this.wire.storage.destroy({});
    }

    /** Answer `pending-decrypt`: write the store back out as plaintext. */
    storageDecrypt(): Promise<unknown> {
        return this.wire.storage.decrypt({});
    }

    /** Ask for decryption at the next start. */
    storageRequestDecrypt(): Promise<unknown> {
        return this.wire.storage.request_decrypt({});
    }

    /** Drop a pending migration; the store stays as it is. */
    storageCancelPending(): Promise<unknown> {
        return this.wire.storage.cancel_pending({});
    }

    // -- the backup file -----------------------------------------------

    /*
     * `path` is the backend's, never the page's: a `File` in a browser has no
     * path, so the bytes cross through the transport's file bridge first
     * (`TransportFiles`), and the path that comes back is what these take.
     */

    /**
     * Write the install to `path` as a XEP-0227 document: `sealed` under
     * `passphrase` (the `.aimbak`), or `plain` (the `.xml` any XEP-0227
     * importer reads), which sends no passphrase at all. `passwords` false
     * leaves the accounts' passwords out; only the exception is sent.
     */
    storageExport(path: string, passphrase: string, format: BackupFormat = 'sealed', passwords = true): Promise<BackupSummary> {
        const args: StorageExportArgs = { path, format };
        if (format === 'sealed') args.passphrase = passphrase;
        if (!passwords) args.passwords = false;
        return this.wire.storage.export<BackupSummary>(args);
    }

    /** What a backup says about itself, without its passphrase. */
    storageInspectBackup(path: string): Promise<BackupInfo> {
        return this.wire.storage.inspect_backup<BackupInfo>({ path });
    }

    /**
     * Restore a backup onto this install, which has to be fresh (plaintext,
     * no accounts). The install ends up encrypted under `passphrase`; `pin`
     * adds a second way to unlock it. Rejects with "incorrect passphrase",
     * "storage already has accounts", "storage is not plaintext" and the
     * file's own faults ("not a backup", "truncated"). Every account comes
     * back disabled, and `enabled` names those the backup had enabled:
     * nothing connects before the page has seen to its route.
     */
    storageImport(path: string, passphrase: string, pin = ''): Promise<BackupSummary & Pick<BackupRestored, 'enabled'>> {
        return this.wire.storage.import<BackupSummary & Pick<BackupRestored, 'enabled'>>({ path, passphrase, ...(pin ? { pin } : {}), enable: 0 });
    }

    // -- muting, pins and blocking (NOTIFY.md §2-§4) ----------------------

    /**
     * Quiet a chat: no notices until `until` -- `never`, or seconds from now.
     * `mentions`, for a room, says whether its mentions still get through
     * (mentions only for the time); left out, libtacky silences everything.
     */
    chatMute(acc: string, jid: string, until: 'never' | number, mentions?: boolean): void {
        this.wire.tell.chats.mute(mentions === undefined ? { acc, jid, until } : { acc, jid, until, mentions });
    }

    /** Back to what the chat was on before its mute; a room that is not muted stays as it is (libtacky 1.5). */
    chatUnmute(acc: string, jid: string): void {
        this.wire.tell.chats.unmute({ acc, jid });
    }

    /** Alert on every message of the chat (a room's "Every message"): `notify set -muted 0`. */
    chatNotifyAll(acc: string, jid: string): void {
        this.wire.tell.notify.set({ acc, chat: jid, muted: '0', quiet: false });
    }

    /** Only a room's mentions alert, with no end: `notify set -muted 1 -mentions 1`, whatever the room was on. */
    chatMentionsOnly(acc: string, jid: string): void {
        this.wire.tell.notify.set({ acc, chat: jid, muted: '1', mentions: true, until: '' });
    }

    /** Every message with no sound unless it mentions us (`notify set -quiet 1`). */
    chatNotifyQuiet(acc: string, jid: string): void {
        this.wire.tell.notify.set({ acc, chat: jid, muted: '0', quiet: true });
    }

    /**
     * Pin a message for everyone in the chat (https://ns.another.im/pin/0);
     * answers the chat's shared pins, oldest first. `jid` as the
     * chat's messages are filed: a room's `room@service?join`. Refused where
     * we may not pin for everyone (state/shared-pins.ts `canPinShared`).
     */
    chatPinShared(acc: string, jid: string, key: MsgKey): Promise<SharedPin[]> {
        return this.wire.chats.pin_shared<SharedPin[]>({ acc, jid, ...keyArgs(key) } as ChatsPinSharedArgs);
    }

    chatUnpinShared(acc: string, jid: string, key: MsgKey): Promise<SharedPin[]> {
        return this.wire.chats.unpin_shared<SharedPin[]>({ acc, jid, ...keyArgs(key) } as ChatsUnpinSharedArgs);
    }

    /** A chat's shared pins, oldest first; `message_id` '' (`timestamp` 0) for one not stored here. */
    chatSharedPins(acc: string, jid: string): Promise<SharedPin[]> {
        return this.wire.chats.shared_pins<SharedPin[]>({ acc, jid });
    }

    // -- the chat on screen (chats show, hide, view) ----------------------

    /**
     * The chat is on screen (`chats show`): membership, not a count. While
     * it is shown and the app active (`conn set_active`), libtacky reads it
     * through `chats view` and never alerts for it. Memory-only on its side.
     */
    chatShow(acc: string, jid: string): void {
        this.wire.tell.chats.show({ acc, jid });
    }

    /** The chat is off screen (`chats hide`): it alerts again, and a held view is dropped. */
    chatHide(acc: string, jid: string): void {
        this.wire.tell.chats.hide({ acc, jid });
    }

    /**
     * The newest message on screen in a shown chat (`chats view`): libtacky
     * reads up to it (`mark_own_read`, and a 1:1's XEP-0333 marker or a
     * room's XEP-0490 read point), forward only.
     *
     * A call whose failure is only logged (`quietly`), never a tell: a tell
     * libtacky refuses -- a row the view still drew that the store has no
     * more, "no message <id> in <chat>" -- comes back as `error
     * <Background>`, which the page shows as the red notice over whatever
     * chat is open (0.9.3, a room's id over a 1:1 chat). Nobody asked for
     * this read, so nobody is told it did not happen.
     */
    chatView(acc: string, jid: string, key: MsgKey): void {
        quietly(this.wire.chats.view({ acc, jid, ...keyArgs(key) }), 'chats.view');
    }

    /**
     * Read a chat that is not shown, up to `key` (its newest message):
     * `mark_own_read` moves the read point, `mark_displayed` sends the
     * marker, as `chats view` does for a chat on screen. Calls whose
     * failure is only logged, as chatView's: a row gone since names no
     * message, and there is nothing left to read up to.
     */
    chatMarkRead(acc: string, jid: string, key: MsgKey): void {
        quietly(this.wire.message.mark_own_read({ acc, chat: jid, ...keyArgs(key) }), 'message.mark_own_read');
        quietly(this.wire.message.mark_displayed({ acc, chat: jid, ...keyArgs(key) }), 'message.mark_displayed');
    }

    /** A chat read whole without opening it, up to its newest message, which takes its mark of unread away too; with no message, the mark alone. */
    chatRead(acc: string, c: Pick<ChatEntry, 'jid' | 'last_message' | 'marked_unread'>): void {
        if (c.last_message) this.chatMarkRead(acc, c.jid, keyOf(c.last_message));
        else if (c.marked_unread) this.wire.tell.chatlist.mark_unread({ acc, jid: c.jid, on: false });
    }

    /** The marker and the read point for our other devices of a chat whose own read point is past `key` already. Only logged when it fails. */
    messageDisplayed(acc: string, jid: string, key: MsgKey): void {
        quietly(this.wire.message.mark_displayed({ acc, chat: jid, ...keyArgs(key) }), 'message.mark_displayed');
    }

    /**
     * A message a correction made unread again (`Message.unread_again`) has
     * been seen: `mark_own_read` naming it reads it, and libtacky tells the
     * row and the chat's counts again. Never `mark_displayed`: the row is
     * below the read point, which does not move, and no marker goes back
     * for it. Only logged when it fails, as chatView's.
     */
    messageReadAgain(acc: string, jid: string, key: MsgKey): void {
        quietly(this.wire.message.mark_own_read({ acc, chat: jid, ...keyArgs(key) }), 'message.mark_own_read');
    }

    /**
     * One thread of a chat read up to `key` (`mark_own_read` `thread`), or
     * its messages in no thread (`general`): libtacky moves that one's read
     * point, the chat's as far as is safe, and sends the marker itself.
     * Its failure is only logged, as chatView's.
     */
    threadMarkRead(acc: string, jid: string, key: MsgKey, scope: { thread: string } | { general: true }): void {
        quietly(this.wire.message.mark_own_read({ acc, chat: jid, ...keyArgs(key), ...scope }), 'message.mark_own_read');
    }

    /** Whether the server has confirmed XEP-0191 (tacky's `blocking supported`). */
    async blockingSupported(acc: string): Promise<boolean> {
        const v = await this.wire.blocking.supported<unknown>({ acc });
        return v === 1 || v === true || v === '1';
    }

    blockingList(acc: string): Promise<string[]> {
        return this.wire.blocking.list<string[]>({ acc });
    }

    block(acc: string, jids: string[]): Promise<unknown> {
        return this.wire.blocking.block({ acc, jid: jids });
    }

    unblock(acc: string, jids: string[]): Promise<unknown> {
        return this.wire.blocking.unblock({ acc, jid: jids });
    }

    // -- chats and history ---------------------------------------------

    /**
     * The account's whole list. One `chatlist get` out per account at a
     * time, shared by whoever asks while it is out: the list itself
     * (`Store.refreshChats`), the unread count (`unread.ts`) and the tray's
     * (`tray.ts`) each re-read on every `chatlist <Changed>`, and a connect
     * brings two of those (the roster's and the bookmarks' clear) besides
     * the store's own re-read on `connected` -- seven reads of every chat's
     * tail and tally on libtacky's one thread, in the middle of the
     * catch-up that thread is walking. Sharing is exact, not
     * an approximation: `get` answers at once, and the backend's frames
     * come in its order, so an answer still to come is computed after
     * every event the page has already heard -- the change that made a
     * second caller ask included. The rows are shared too, and read only.
     */
    chatList(acc: string): Promise<ChatEntry[]> {
        // Still waiting, checked by its token rather than by the promise
        // settling: a reply resolves its promise in the same pass over the
        // shell's run of frames as the events after it, and a caller moved
        // by one of those must not be handed the answer that came before.
        const out = this.#lists.get(acc);
        if (out && this.#backend.waiting(out.token)) return out.rows;
        const before = this.#backend.lastToken;
        const rows = this.wire.chatlist.get<ChatEntry[]>({ acc });
        // A request refused before it went out (no backend) took no token.
        const token = this.#backend.lastToken;
        if (token !== before) this.#lists.set(acc, { rows, token });
        else this.#lists.delete(acc);
        return rows;
    }

    /** The last `chatlist get` sent for each account, and its token (`chatList`). */
    readonly #lists = new Map<string, { rows: Promise<ChatEntry[]>; token: number }>();

    /*
     * Everything under `message` keys the conversation as **`chat`**, not
     * `jid`. The account is `acc` and the conversation is `chat`, and the two
     * are not interchangeable vocabulary: `taco`'s message module reads
     * `-chat` and nothing else, so a `jid` here is not a wrong-looking request
     * but an absent key -- `key "-chat" not known in dictionary`, thrown from
     * inside the backend, after the request was accepted. The JID is still the
     * argument this class takes; only the wire name differs, and this is the
     * file that knows the difference.
     */

    /**
     * Ask libtacky to say the chat's newest row again (`message <Tail>`): a
     * window learns where the tail is without waiting for the next message.
     */
    messagePullTail(acc: string, jid: string): void {
        this.wire.tell.message.pull({ acc, event: 'Tail', jid });
    }

    /**
     * One window of a chat's history, oldest first. `tag` names the request
     * for `message cancel`; `ChatModel` uses `<chat>/<dir>`. `thread` is the
     * XEP-0201 scope (THREADS.md §3): `""` the timeline without its threads'
     * rows, an id one thread; left out, every row of the chat.
     */
    messageHistory(
        acc: string,
        jid: string,
        opts: { before?: number; after?: number; limit?: number; tag?: string; thread?: string; general?: boolean } = {},
    ): Promise<Message[]> {
        return this.wire.message.history<Message[]>({ acc, chat: jid, ...opts });
    }

    /**
     * Jump to a point in time. `date` is the backend's name for it; `local`
     * answers from the store, where a search hit is by definition.
     */
    messageGoto(
        acc: string,
        jid: string,
        date: number,
        opts: { limit?: number; tag?: string; source?: 'local' | 'remote'; thread?: string; general?: boolean } = {},
    ): Promise<GotoResult> {
        return this.wire.message.goto<GotoResult>({ acc, chat: jid, date, ...opts });
    }

    /** Jump to a reply's target; `anchor` 0 (or "") when the store has not got it. */
    messageGotoReply(
        acc: string,
        jid: string,
        opts: { reply_id: string; reply_to?: string; limit?: number; tag?: string; thread?: string },
    ): Promise<GotoResult> {
        return this.wire.message.goto_reply<GotoResult>({
            acc,
            chat: jid,
            ...opts,
            reply_to: opts.reply_to ?? '',
        });
    }

    /**
     * Message text search, one chat's (`chat`) or the account's. Only the
     * first page may say `both`; a `before` cursor is always `local`.
     */
    messageSearch(
        acc: string,
        opts: {
            chat?: string;
            query: string;
            limit: number;
            tag: string;
            source: 'local' | 'both';
            before?: number;
            before_chat_jid?: string;
        },
    ): Promise<SearchPage> {
        return this.wire.message.search<SearchPage>({ acc, ...opts });
    }

    /** tacky's stored stanza for a row, one line; `""` when none was kept. */
    messageRawXml(acc: string, jid: string, key: MsgKey): Promise<string> {
        return this.wire.message.raw_xml<string>({ acc, chat: jid, ...keyArgs(key) });
    }

    /**
     * A notify: tacky forwards from its own row, and the copy arrives as a
     * `<New>` in `to`. `files`: only those files of
     * the row, by their places in `content.attachments`.
     */
    messageForward(acc: string, jid: string, key: MsgKey, to: string, files?: readonly number[]): void {
        this.wire.tell.message.forward({ acc, chat: jid, ...keyArgs(key), to, ...(files ? { files: [...files] } : {}) });
    }

    /** Try again an upload the backend carried and lost. */
    messageRetryUpload(acc: string, jid: string, key: MsgKey): void {
        this.wire.tell.message.retry_upload({ acc, chat: jid, ...keyArgs(key) });
    }

    /**
     * Every row of ours whose file is still only on this device --
     * `uploading`, or `failed` and waiting for `retry_upload` -- with the
     * path it is sent from, oldest first (`message pending_uploads`): what
     * the shell's bound on the kept copies must leave alone (`state/outbox.ts`).
     */
    async messagePendingUploads(acc: string): Promise<PendingUpload[]> {
        const r = await this.wire.message.pending_uploads({ acc });
        return Array.isArray(r) ? r : [];
    }

    /**
     * Answers the stored row's timestamp (the key its `message <New>`, which
     * comes first, carries); delivery is reported later as `message <Status>`.
     * A send tacky refuses before storing anything rejects.
     * `replyTo` (a row's key) makes it a XEP-0461 reply to that row; the body stays
     * unquoted, since tacky builds the reference and the fallback itself.
     * `thread` puts it in a XEP-0201 thread (with `thread_parent` when that
     * thread branched from another); tacky then makes it a reply to the
     * thread's root unless `replyTo` named another target (THREADS.md §2).
     */
    messageSend(
        acc: string,
        jid: string,
        body: string,
        opts: { replyTo?: MsgKey; thread?: string; thread_parent?: string; mentions?: Mention[] } & SendOptions = {},
    ): Promise<number> {
        return this.wire.message.send<number>({
            acc,
            chat: jid,
            body,
            ...sendOptions(opts),
            ...spoilerArgs(opts),
            ...(opts.linkPreview === false ? { link_preview: 0 as const } : {}),
            ...replyArgs(opts.replyTo),
            ...(opts.mentions?.length ? { mentions: opts.mentions } : {}),
            ...(opts.thread ? { thread: opts.thread } : {}),
            ...(opts.thread && opts.thread_parent ? { thread_parent: opts.thread_parent } : {}),
        });
    }

    /**
     * The chat's XEP-0201 threads, newest activity first, roots included
     * where stored; `general` adds the row of the messages in no thread
     * (`thread` "", the threads view's General); `light` leaves out roots,
     * newest messages, titles and unread counts, which cost a read each.
     */
    messageThreads(acc: string, jid: string, opts: { general?: boolean; light?: boolean } = {}): Promise<ThreadRow[]> {
        return this.wire.message.threads<ThreadRow[]>({ acc, chat: jid, ...(opts.general ? { general: true } : {}), ...(opts.light ? { light: true } : {}) });
    }

    /**
     * The thread the message `key` opens (THREADS.md §2): its id and the
     * thread the message is itself in. `thread` is `""` for a message that
     * has no stanza id yet and so cannot anchor one.
     */
    messageThreadId(acc: string, jid: string, key: MsgKey): Promise<{ thread: string; parent: string }> {
        return this.wire.message.thread_id<{ thread: string; parent: string }>({
            acc,
            chat: jid,
            ...keyArgs(key),
        });
    }

    /**
     * Correct our message (XEP-0308). A call, not a tell: an edit that
     * cannot go (no such message, not ours, no id to
     * name it by, no encryption for it) is an error, and the caller says
     * so; one refused after it went comes back as `message <EditRefused>`.
     */
    messageEdit(acc: string, jid: string, key: MsgKey, body: string): Promise<void> {
        return this.wire.message.edit<string>({ acc, chat: jid, ...keyArgs(key), body }).then(() => undefined);
    }

    /**
     * Retract our message for everyone (XEP-0424). A call, not a tell: a
     * retraction that cannot go (no such message, not
     * ours, no id to name it by) is an error rather than nothing at all,
     * and the caller says so.
     */
    messageRetract(acc: string, jid: string, key: MsgKey): Promise<void> {
        return this.wire.message.retract<string>({ acc, chat: jid, ...keyArgs(key) }).then(() => undefined);
    }

    /**
     * Delete messages from this device's history (`message
     * delete`): the rows of `ids` (Message.id) in one chat, and the captions
     * folded into them, archived while `preserve_history` is on, else
     * deleted with their files; nothing on the server or for the other side.
     * Answers the count that went; message <Deleted> drops them from a view.
     */
    messageDelete(acc: string, jid: string, ids: string[]): Promise<string> {
        return this.wire.message.delete<string>({ acc, chat: jid, ids });
    }

    /**
     * Delete some files of one message from this device (`message
     * delete_files`): those at `files`, places in
     * `content.attachments`, leave it, the message staying with the rest
     * (`<Edited>`); every file is the message deleted. Nothing on the
     * server or for the other side. Answers the count of files that went.
     */
    messageDeleteFiles(acc: string, jid: string, id: string, files: readonly number[]): Promise<number> {
        return this.wire.message.delete_files<number>({ acc, chat: jid, id, files: [...files] });
    }

    /**
     * Clear a chat's history on this device (`message clear_history`): its
     * rows archived while `preserve_history` is on, else deleted; message
     * <Cleared> empties a view.
     */
    messageClearHistory(acc: string, jid: string): Promise<string> {
        return this.wire.message.clear_history<string>({ acc, chat: jid });
    }

    /**
     * The earlier forms of a message, oldest first: what it said before each
     * edit and before its retraction. tacky keeps them always (a message is
     * never deleted); a row edited by an older build may have none.
     */
    messageRevisions(acc: string, jid: string, key: MsgKey): Promise<MessageRevision[]> {
        return this.wire.message.revisions<MessageRevision[]>({ acc, chat: jid, ...keyArgs(key) });
    }

    /**
     * Who read a room (`message readers`): each occupant's
     * newest displayed marker, newest first; with `key`, only those who
     * read that message. A 1:1 chat answers [].
     */
    messageReaders(acc: string, jid: string, key: MsgKey = ''): Promise<MessageReader[]> {
        return this.wire.message.readers<MessageReader[]>({ acc, chat: jid, ...(key ? keyArgs(key) : {}) });
    }

    /**
     * Toggle one emoji in our reactions. A request, not a notify: tacky
     * refuses anything that is not a single emoji (XEP-0444) -- text, two
     * emoji -- and the refusal is its reply.
     */
    messageReact(acc: string, jid: string, key: MsgKey, emoji: string): Promise<void> {
        return this.wire.message.react<string>({ acc, chat: jid, ...keyArgs(key), emoji }).then(() => undefined);
    }

    /** Send a failed row again; `plaintext` drops OMEMO for this one send. */
    messageResend(acc: string, jid: string, key: MsgKey, plaintext = false): void {
        this.wire.message.resend({ acc, chat: jid, ...keyArgs(key), plaintext: plaintext ? 1 : 0 });
    }

    /**
     * Drop a pending `history`/`goto`/`search` callback, by the `tag` the
     * request carried. Not a way to unsend a message -- that is `retract`.
     */
    messageCancel(acc: string, tag: string): void {
        this.wire.message.cancel({ acc, tag });
    }

    /**
     * A XEP-0363 slot for a file this client will upload itself.
     *
     * The browser is the HTTP client here: it holds a `File`, not a path, and
     * has an upload stack better than any the backend could carry into a page.
     * So the backend does the half that is XMPP -- discovering the component
     * and asking it for a slot -- and answers with where to PUT, what headers
     * to send, and whether the bytes must be AES-GCM'd on the way (XEP-0454).
     *
     * `size` is the **plaintext** size. The backend adds the GCM tag's 16
     * bytes itself when it is going to say `encrypt`, because the slot has to
     * be asked for the number of bytes that will actually arrive.
     */
    messageUploadSlot(
        acc: string,
        jid: string,
        file: { name: string; size: number; mime?: string },
        opts: { own?: boolean } = {},
    ): Promise<UploadSlot> {
        return this.wire.message.upload_slot<UploadSlot>({
            acc,
            chat: jid,
            name: file.name,
            size: file.size,
            mime: file.mime ?? '',
            // The account's own service, for the second try after a PUT into a gateway's slot failed.
            ...(opts.own ? { own: true } : {}),
        });
    }

    /**
     * Put a file up ahead of its send (`message upload_file`): the upload
     * `send_file -path` would make for the chat,
     * from a path the backend reads, under the host's number `id` (negative:
     * `file <Update>` carries it, `file cancel -id` stops it), with no row
     * and nothing sent; the url, the plaintext's hash and whether it went up
     * encrypted, for a later `send_file -url`. Asked by name until this
     * client's generated wire has it.
     */
    messageUploadFile(acc: string, chat: string, path: string, name: string, id: number, encrypt = false): Promise<UploadedFile> {
        // `encrypt` (libtacky 1.4.1): put it up only if it goes up encrypted now, else nothing and UPLOAD_CLEAR.
        return this.#backend.request<UploadedFile>('message', 'upload_file', { acc, chat, path, name, id, ...(encrypt ? { encrypt: true } : {}) });
    }

    /**
     * Take a file of ours off the upload service (`file delete_upload`,
     * libtacky 1.5.0): '' once it is gone. Rejects where the service does not
     * offer it, or refuses. The link's key is not sent. Asked by name until
     * this client's generated wire has it.
     */
    fileDeleteUpload(acc: string, url: string): Promise<unknown> {
        return this.#backend.request('file', 'delete_upload', { acc, url });
    }

    /** Whether a file for the chat goes up encrypted now (`message upload_encrypt`). */
    messageUploadEncrypt(acc: string, chat: string): Promise<boolean | number | string> {
        return this.#backend.request<boolean | number | string>('message', 'upload_encrypt', { acc, chat });
    }

    #linkMay = false;

    /** `call` may hand over a sealed file's link: state/link-guard.ts alone, which asked how the chat goes. */
    withLink<T>(call: () => T): T {
        this.#linkMay = true;
        try {
            return call();
        } finally {
            this.#linkMay = false;
        }
    }

    /** A sealed file's link carries its key: none goes to libtacky but through `withLink`. */
    #checkLink(...urls: Array<string | undefined>): void {
        if (!this.#linkMay && urls.some((u) => isAesgcmUrl(u ?? '') || isAescbcUrl(u ?? ''))) throw new Error('a sealed link was not checked');
    }

    /**
     * Send a share whose bytes are already on a server.
     *
     * The other half of `messageUploadSlot`, and the same `message send_file`
     * the desktop clients call with a local `path`: everything after the
     * upload -- the stored row, the OOB stanza or the OMEMO body, and every
     * status that follows -- is the backend's and is not reimplemented here.
     *
     * A notify: the row arrives as `message <New>`.
     */
    messageSendFile(
        acc: string,
        jid: string,
        share: {
            url: string;
            /**
             * A path in the backend's filesystem instead of a url (JINGLE-FT.md
             * §3.2, "Stream J"): the bytes were put there through the
             * transport's file bridge, and the backend decides how they travel
             * -- straight to the contact's device, or by an HTTP upload it
             * asks the page to make (`message <UploadNeeded>`).
             */
            path?: string;
            name?: string;
            size?: number;
            mime?: string;
            /** A `data:` URI; the backend re-checks it and emits XEP-0231. */
            thumb?: string;
            thumbWidth?: number;
            thumbHeight?: number;
            /** A tiny `data:image/png` of the same picture, named first for Dino 0.5 (`thumb-png`). */
            thumbPng?: string;
            /** `voice` or `video_note` for a recorded note; the backend marks the share with it. */
            kind?: 'voice' | 'video_note';
            /** The note's length in milliseconds. */
            duration?: number;
            /** A picture's or a video's size in pixels (XEP-0446), a video note's square. */
            width?: number;
            height?: number;
            /** The file's SHA-256, base64: what a url share needs for anotherim-desktop to take it. */
            hash?: string;
            /** Words under the file: sent after it as its caption (XEP-0367). */
            caption?: string;
            /** The message this one answers (its key): carried by the caption when there is one. */
            replyTo?: MsgKey;
            /** Mentions in the caption (code points into it): they ride on the caption message. */
            mentions?: Mention[];
            /**
             * A GIF (image/gif, or a short silent video/webm or video/mp4):
             * sent as `-animation 1`, which the receiver plays muted and
             * looping. Left off while the pin lacks it (`sendFileAnimation`).
             */
            animation?: boolean;
        } & SendOptions & ThreadSend,
        /**
         * Asked, not told: the answer comes back, so a send refused before
         * any row (an empty file, issue #193) rejects and the page's own row
         * keeps the file with the reason and its Retry.
         */
        ask = false,
    ): Promise<unknown> | undefined {
        this.#checkLink(share.url);
        // A send not `ask`ed stays the notify it always was.
        const args = {
            ...keyedArgs(share.url),
            ...(share.hash ? { hash: share.hash } : {}),
            ...(share.caption?.trim() ? { caption: share.caption } : {}),
            ...replyArgs(share.replyTo),
            ...(share.caption?.trim() && share.mentions?.length ? { mentions: share.mentions } : {}),
            acc,
            chat: jid,
            ...sendOptions(share),
            ...spoilerArgs(share),
            url: share.url,
            ...(share.path ? { path: share.path } : {}),
            name: share.name ?? '',
            size: share.size ?? '',
            mime: share.mime ?? '',
            thumb: share.thumb ?? '',
            'thumb-width': share.thumbWidth ?? 0,
            'thumb-height': share.thumbHeight ?? 0,
            ...(share.thumb && share.thumbPng ? { 'thumb-png': share.thumbPng } : {}),
            ...(share.kind ? { kind: share.kind, duration: Math.round(share.duration ?? 0) } : {}),
            ...(share.width && share.height ? { width: Math.round(share.width), height: Math.round(share.height) } : {}),
            ...(share.animation && this.sendFileAnimation ? { animation: 1 as const } : {}),
            ...threadArgs(share),
        };
        if (ask) return this.wire.message.send_file(args);
        this.wire.tell.message.send_file(args);
        return undefined;
    }

    /**
     * Several files as one message, an album (anotherim-desktop's): each a
     * path the backend uploads or a url the page already uploaded, the
     * caption with them. Into an encrypted chat the backend sends them one
     * by one and the caption after; either way every row comes back as
     * `message <New>`.
     */
    messageSendAlbum(
        acc: string,
        jid: string,
        files: AlbumShare[],
        caption = '',
        replyTo: MsgKey = '',
        mentions: Mention[] = [],
        opts: SendOptions & ThreadSend = {},
        /** As `messageSendFile`'s. */
        ask = false,
    ): Promise<unknown> | undefined {
        this.#checkLink(...files.map((f) => f.url));
        const args = {
            acc,
            chat: jid,
            ...keyedArgs(...files.map((f) => f.url)),
            ...sendOptions(opts),
            ...threadArgs(opts),
            caption,
            ...replyArgs(replyTo),
            ...(caption.trim() && mentions.length ? { mentions } : {}),
            files: files.map((f) => ({
                // A file put up ahead of Send (state/staging.ts) has both: its
                // url, and the path it was read from, which its row names.
                ...(f.url ? { url: f.url, ...(f.path ? { path: f.path } : {}) } : f.path ? { path: f.path } : { url: '' }),
                ...(f.hash && f.url ? { hash: f.hash } : {}),
                name: f.name ?? '',
                size: f.size ?? '',
                mime: f.mime ?? '',
                ...(f.thumb ? { thumb: f.thumb, 'thumb-width': f.thumbWidth ?? 0, 'thumb-height': f.thumbHeight ?? 0 } : {}),
                ...(f.thumb && f.thumbPng ? { 'thumb-png': f.thumbPng } : {}),
                ...(f.duration ? { duration: Math.round(f.duration) } : {}),
                ...(f.width && f.height ? { width: Math.round(f.width), height: Math.round(f.height) } : {}),
            })),
        };
        if (ask) return this.wire.message.send_album(args);
        this.wire.tell.message.send_album(args);
        return undefined;
    }

    /**
     * Whether a file for this chat would go straight to the contact's device
     * (JINGLE-FT.md §3.2): the full JID of the device it would go to, or ''
     * for a room, a chat with oneself, a contact with no capable device
     * online, or the setting off. Rejects on a backend from before direct
     * transfers, which the caller reads as ''.
     */
    messageP2pTarget(acc: string, jid: string, size = 0): Promise<string> {
        return this.wire.message.p2p_target<string>(size > 0 ? { acc, chat: jid, size } : { acc, chat: jid });
    }

    /**
     * The url of a file the page uploaded for a row the backend already has
     * (JINGLE-FT.md, "Stream J"): the answer to `message <UploadNeeded>`,
     * which is a direct transfer that could not be made and, in a browser,
     * an upload only the page can do. The backend takes it from where
     * `OnUploaded` takes a desktop client's.
     *
     * `as`: the size and the SHA-256 (base64) of the file as it went up,
     * before any encryption, for what the message says of it (libtacky
     * 1.5.0; one from before does not read them). Not with an empty url.
     */
    messageUploaded(acc: string, jid: string, key: MsgKey, url: string, as?: { size: number; hash: string }): void {
        this.#checkLink(url);
        this.wire.tell.message.uploaded({ acc, chat: jid, ...keyArgs(key), url, ...(url && as ? { size: as.size, hash: as.hash } : {}) });
    }

    /**
     * Send a file whose upload failed straight to the contact's device
     * instead (`message send_direct`): the answer to a failed
     * `message <Status>` that said `direct` 1. The same row goes on as a
     * direct transfer; rejects when no device can take it now.
     */
    messageSendDirect(acc: string, jid: string, key: MsgKey): Promise<string> {
        return this.wire.message.send_direct<string>({ acc, chat: jid, ...keyArgs(key) });
    }

    /**
     * Where this chat is read up to here (`message own_read`): the
     * watermark's timestamp (0 for none), and the oldest row a correction
     * made unread again. Asked with `count: 0` (since libtacky 1.3.0-rc4):
     * the page reads no count, so the chat's unread rows are not tallied.
     */
    messageOwnRead(acc: string, chat: string): Promise<MessageOwnReadReply> {
        return this.wire.message.own_read<MessageOwnReadReply>({ acc, chat, count: 0 });
    }

    // -- direct file transfers (JINGLE-FT.md §3.9) ---------------------

    /** Take a file a contact offered (`file <Update>` with state `offered`). */
    fileAccept(acc: string, id: number): void {
        this.wire.tell.file.accept({ acc, id });
    }

    /** Refuse one. */
    fileDecline(acc: string, id: number): void {
        this.wire.tell.file.decline({ acc, id });
    }

    /** Stop a transfer, in either direction. */
    fileCancel(acc: string, id: number): void {
        this.wire.file.cancel({ acc, id });
    }

    /**
     * Have the backend fetch a file to its own store (`file download`) and
     * wait for it: what a Telegram secret chat's `mtproto:` file needs
     * before `fileRead`, since only the backend can ask the gateway for it.
     * Answers the local path, '' for a file kept encrypted at rest (always
     * so for an `mtproto:` file, unless attachments
     * are kept decrypted); a failure is the error reply. Untimed
     * (`Backend.UNTIMED`): the backend bounds the transfer itself.
     *
     * `auto` with `from` (the sender) is a download the page starts by
     * itself: the backend judges it under its own autofetch policy and size
     * cap, and one it holds back answers '' with nothing kept, so the
     * `file read` after it fails (an `aescbc://` share from a contact).
     * `occupantId`, with a room's `room/nick` as `from`, is the message's
     * occupant id the backend judges the occupant by.
     */
    async fileDownload(acc: string, url: string, opts: { auto?: boolean; from?: string; occupantId?: string } = {}): Promise<string> {
        const gated = opts.auto
            ? {
                  auto: true,
                  ...(opts.from ? { from: opts.from } : {}),
                  ...(opts.from && opts.occupantId ? { occupant_id: opts.occupantId } : {}),
              }
            : {};
        return String((await this.wire.file.download<string>({ acc, url, ...gated })) ?? '');
    }

    /**
     * The plain bytes of a file the backend holds (`file read`): a `p2p:`
     * url, which no HTTP GET could fetch since the file never touched a
     * server. Decrypted by the backend when it keeps ciphertext, so the page
     * sees what it would have seen from its own cache. Base64 on the wire.
     * With `path`, our own file the backend was handed by path is read from
     * there first, and the url is what it falls back to.
     */
    async fileRead(acc: string, url: string, path = ''): Promise<Uint8Array> {
        const r = await this.wire.file.read<{ bytes: string } | string>(path ? { acc, url, path } : { acc, url });
        const b64 = typeof r === 'string' ? r : (r?.bytes ?? '');
        return fromBase64(b64);
    }

    /**
     * The thumbnail this client drew for an attachment and kept in the
     * account's store (`file get_thumbnail`), or `null` when none is kept.
     * `width` and `height` are the original's, as they were kept.
     *
     * An older libtacky does not decode `set_thumbnail`'s `data`
     * (its wire has no `base64` hint for the argument), so it keeps the
     * base64 text this page sent and `get_thumbnail` hands that text back,
     * base64'd once more: an image of text, which a row draws as nothing
     * until tapped. Such a value is decoded once more
     * here, so every thumbnail kept so far draws, and one kept by a
     * libtacky that decodes it passes through as it is.
     */
    async fileThumbnail(acc: string, url: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string; width: number; height: number } | null> {
        const r = await this.wire.file.get_thumbnail<{ data?: string; mime?: string; width?: number; height?: number }>({ acc, url });
        if (!r?.data) return null;
        return { bytes: keptImage(fromBase64(r.data)), mime: r.mime ?? '', width: Number(r.width) || 0, height: Number(r.height) || 0 };
    }

    /**
     * The senders trusted for auto-download (`file trusted_senders`): their
     * files come by themselves as a mutual
     * contact's do. A bare JID, or a room's occupant by the occupant id that
     * room vouches for (`jid` '' then).
     */
    async fileTrustedSenders(acc: string): Promise<TrustedSender[]> {
        const r = await this.wire.file.trusted_senders<TrustedSender[]>({ acc });
        return Array.isArray(r) ? r.map(trustedSender) : [];
    }

    /** Trust a sender for auto-download (`file trust_sender`): a JID, or a room's occupant by its occupant id. The list. */
    async fileTrustSender(acc: string, who: SenderRef, nick = ''): Promise<TrustedSender[]> {
        const r = await this.wire.file.trust_sender<TrustedSender[]>({ acc, ...senderArgs(who), ...(who.room && nick ? { nick } : {}) });
        return Array.isArray(r) ? r.map(trustedSender) : [];
    }

    /** No longer (`file untrust_sender`); an occupant the room shows goes by both forms. The list. */
    async fileUntrustSender(acc: string, who: SenderRef): Promise<TrustedSender[]> {
        const r = await this.wire.file.untrust_sender<TrustedSender[]>({ acc, ...senderArgs(who) });
        return Array.isArray(r) ? r.map(trustedSender) : [];
    }

    /**
     * Whether the backend's `contacts` auto-download policy admits a
     * sender's files (`file sender_admitted`): a mutual contact, ourselves,
     * our own server's service, or a trusted sender; a room's occupant
     * (`room/nick`) judged by the real JID the room shows, or by the
     * message's occupant id.
     */
    async fileSenderAdmitted(acc: string, from: string, occupantId = ''): Promise<boolean> {
        const r = await this.wire.file.sender_admitted<boolean | number | string>({ acc, from, ...(occupantId ? { occupant_id: occupantId } : {}) });
        return r === true || r === 1 || r === '1';
    }

    /** Drop what the backend keeps for an attachment, its kept thumbnail included (`file uncache`). */
    fileUncache(acc: string, url: string): void {
        this.wire.file.uncache({ acc, url });
    }

    /** Keep a thumbnail drawn for an attachment in the account's store (`file set_thumbnail`). */
    fileKeepThumbnail(acc: string, url: string, bytes: Uint8Array, mime: string, width: number, height: number): void {
        this.wire.file.set_thumbnail({ acc, url, data: toBase64(bytes), mime, width, height });
    }

    /**
     * Whether the backend holds the file behind `url` on its disk (`file
     * describe`, its `downloaded`): a file a card shows as here, which the
     * page never read.
     */
    async fileHeld(acc: string, url: string): Promise<boolean> {
        const r = await this.wire.file.describe<{ downloaded?: boolean | number }>({ acc, path: '', url });
        return r?.downloaded === true || r?.downloaded === 1;
    }

    /**
     * The plain file behind `url` (or our own at `path`) written by the
     * backend to `to` (`file export`): decrypted where it keeps it sealed,
     * and never through the page. Untimed: a large file takes its time.
     */
    async fileExport(acc: string, url: string, to: string, path = ''): Promise<void> {
        await this.wire.file.export<string>(path ? { acc, url, path, to } : { acc, url, to });
    }

    /** Stop the backend's own download of `url` (`file cancel -url`): it ends `idle`. */
    fileCancelUrl(acc: string, url: string): void {
        this.wire.file.cancel({ acc, url });
    }

    /**
     * Whether a file the backend was handed by path is still there
     * (`file describe -path`, its `downloaded`): what a failed upload is
     * retried from.
     */
    async fileOnDisk(acc: string, path: string): Promise<boolean> {
        const r = await this.wire.file.describe<{ downloaded?: boolean | number }>({ acc, path, url: '' });
        return r?.downloaded === true || r?.downloaded === 1;
    }

    // -- sender names --------------------------------------------------

    /** `{from_jid: name}` for everyone who has written in a chat. */
    authorGet(acc: string, chat: string): Promise<Record<string, string>> {
        return this.wire.author.get<Record<string, string>>({ acc, chat });
    }

    /** Whether a chat's archive can search text, so a "Server" leg is worth offering. */
    mamFulltextSupported(acc: string, chat: string): Promise<boolean> {
        return this.wire.mam.fulltext_supported<boolean>({ acc, chat });
    }

    // -- roster, presence, nicknames -----------------------------------

    rosterGet(acc: string): Promise<RosterItem[]> {
        return this.wire.roster.get<RosterItem[]>({ acc });
    }

    nickGet(acc: string, jid: string): Promise<string> {
        return this.wire.nick.get<string>({ acc, jid });
    }

    /** A request, as `AccountSettings` sends it: a save is done when this replies. */
    nickSet(acc: string, nick: string): Promise<unknown> {
        return this.wire.nick.set({ acc, nick });
    }

    /**
     * Our own presence (presencemod.tcl's `set`): the show, sent now and
     * kept for the next bind; the priority is left alone. Without a
     * `status` the status text follows the account's mood (XEP-0107,
     * `moodSet`), which is where OwnPresence.set puts the typed text; a
     * `status` given is this device's own explicit text, the fallback for
     * a server that takes no mood.
     */
    presenceSet(acc: string, show: string, status = ''): Promise<unknown> {
        return this.wire.presence.set(status ? { acc, show, status } : { acc, show, follow_mood: true });
    }

    /** The show alone (the tray's Status menu): the status text, and whether it follows the mood, stay as they are. */
    presenceShow(acc: string, show: string): Promise<unknown> {
        return this.wire.presence.set({ acc, show });
    }

    // -- mood (XEP-0107 over PEP): where the status text lives ---------

    /** A JID's last mood as tacky keeps it, ours included: `mood` '' for none, `text` '' for none. */
    moodGet(acc: string, jid: string): Promise<Mood> {
        return this.wire.mood.get<Mood>({ acc, jid });
    }

    /** Publish our mood: a value ('' for none, which goes out as the XEP's `undefined`) and a text. */
    moodSet(acc: string, mood: MoodValue | '', text: string): Promise<unknown> {
        return this.wire.mood.set(mood ? { acc, mood, text } : { acc, text });
    }

    /** Take our mood back: an empty <mood/>, and a status following it empties too. */
    moodClear(acc: string): Promise<unknown> {
        return this.wire.mood.clear({ acc });
    }

    // -- the one status (libtacky's status module) ---------

    /**
     * A JID's one status, ours included: their mood's text, else the
     * presence <status/> of the device they used last that has one; all ''
     * for none. A leading emoji comes apart as `emoji`.
     */
    statusGet(acc: string, jid: string): Promise<Status> {
        return this.wire.status.get<Status>({ acc, jid });
    }

    /**
     * Set our one status: published as our mood (<undefined/> with the line
     * "EMOJI TEXT"), which every device of ours mirrors into its presence
     * <status/>, so a client that reads only presence sees it too.
     */
    statusSet(acc: string, emoji: string, text: string): Promise<unknown> {
        return this.wire.status.set({ acc, ...(emoji ? { emoji } : {}), ...(text ? { text } : {}) });
    }

    /** Take our status back: an empty <mood/>, and every device's presence status empties. */
    statusClear(acc: string): Promise<unknown> {
        return this.wire.status.clear({ acc });
    }

    // -- MUC -----------------------------------------------------------

    mucOccupants(acc: string, jid: string): Promise<Occupant[]> {
        return this.wire.muc.occupants<Occupant[]>({ acc, jid });
    }

    // -- vCard ---------------------------------------------------------

    /**
     * Another JID's vCard name fields out of `vcard fetch`'s VcardCard:
     * {fn, given, family, nickname} and what a gateway's contact card adds
     * (desc, tel, bday, url), each empty when they published none. A field
     * the backend leaves out reads as empty; email, org, title and role are
     * not shown yet.
     */
    async vcardFetch(acc: string, jid: string): Promise<VCardName> {
        const v = await this.wire.vcard.fetch<VcardCard>({ acc, jid });
        const pick = (k: 'fn' | 'given' | 'family' | 'nickname' | 'desc' | 'bday' | 'url') => (typeof v?.[k] === 'string' ? (v[k] as string) : '');
        const tel = Array.isArray(v?.tel) ? v.tel.map(String).filter((x) => x.trim() !== '') : [];
        return {
            fn: pick('fn'),
            given: pick('given'),
            family: pick('family'),
            nickname: pick('nickname'),
            desc: pick('desc'),
            tel,
            bday: pick('bday'),
            url: pick('url'),
        };
    }

    // -- registration --------------------------------------------------

    /*
     * XEP-0077 in-band sign-up, as `RegistrationController` drives it. Every
     * call names the sign-up by a `token` the client picks, and the answers
     * are events carrying it: `register <Form>`, `<MediaReady>`, `<Success>`,
     * `<Error>`. There is no `form` without a `connect` first -- the session
     * the token names is made by `connect`.
     */

    /**
     * Open a registration session with a server. A notify: the outcome is a
     * `<Form>` or an `<Error>`. `domain` is the server registered at, which
     * libtacky dials as an account on it would be: through its SRV records
     * (`_xmpps-client`, then `_xmpp-client`), then the domain on 5222.
     * `host`, `port` and `tls` (`starttls` or `direct`) override the dial as
     * `account add`'s do; `url` is an RFC 7395 endpoint to dial instead (the
     * browser's only way in). Sending it again with the same token replaces
     * the session, which is what a retry is. `preauth` is an invitation's
     * token (XEP-0445), presented before the form is asked for.
     */
    registerConnect(
        token: string,
        domain: string,
        opts: { host?: string; port?: number; tls?: 'starttls' | 'direct'; url?: string; proxy?: string; tor?: boolean; i2p?: boolean; preauth?: string } = {},
    ): void {
        this.wire.register.connect({
            token,
            domain,
            ...(opts.host ? { host: opts.host } : {}),
            ...(opts.port ? { port: opts.port } : {}),
            ...(opts.tls === 'direct' ? { tls: 'direct' } : {}),
            ...(opts.url ? { url: opts.url } : {}),
            // The route, only when there is one (state/route.ts routeFields).
            ...(opts.proxy ? { proxy: opts.proxy } : {}),
            ...(opts.tor ? { tor: true } : opts.i2p ? { i2p: true } : {}),
            ...(opts.preauth ? { preauth: opts.preauth } : {}),
        });
    }

    /** The server's questions, once `<Form>` has said they are here. */
    registerForm(token: string): Promise<DataForm> {
        return this.wire.register.form<DataForm>({ token });
    }

    /** A CAPTCHA's bytes, base64, once `<MediaReady>` has named the field. */
    registerMedia(token: string, fieldVar: string): Promise<string> {
        return this.wire.register.media<string>({ token, var: fieldVar });
    }

    /**
     * Send the answers: a string per field, a list for a `*-multi` one. A
     * notify; the verdict is `<Success>` or `<Error>`.
     */
    registerSubmit(token: string, values: Record<string, string | string[]>): void {
        this.wire.register.submit({ token, values });
    }

    /** Let go of the session and the connection tacky holds for it. */
    registerCancel(token: string): void {
        this.wire.register.cancel({ token });
    }

    // -- Matrix end-to-end encryption (the design's §3.3, module `matrix`) --

    /** A Matrix chat's encryption: the room, whether it is encrypted, its members and their devices. */
    matrixState(acc: string, jid: string): Promise<MatrixChatState> {
        return this.wire.matrix.state<MatrixChatState>({ acc, jid });
    }

    /** Turn encryption on in a Matrix chat (m.room.encryption); {MATRIX FORBIDDEN} without the power to. */
    async matrixSetEncrypted(acc: string, jid: string): Promise<void> {
        await this.wire.matrix.set_encrypted({ acc, jid });
    }

    matrixMembers(acc: string, jid: string): Promise<MatrixMember[]> {
        return this.wire.matrix.members<MatrixMember[]>({ acc, jid });
    }

    matrixDevices(acc: string, mxid: string): Promise<MatrixDevice[]> {
        return this.wire.matrix.devices<MatrixDevice[]>({ acc, mxid });
    }

    /** A device's trust set by hand; `<Members>` follows. */
    matrixTrust(acc: string, mxid: string, device: string, trust: MatrixTrust): void {
        this.wire.tell.matrix.trust({ acc, mxid, device, trust });
    }

    /**
     * Take the new master key of a user whose `identity` is `changed`, this
     * one alone, nothing compared (after libtacky 1.5-rc9, which alone says
     * `changed`). {MATRIX KEY_MISMATCH}: they have another by now.
     */
    async matrixAcceptIdentity(acc: string, mxid: string, masterKey: string): Promise<void> {
        await this.#backend.request('matrix', 'accept_identity', { acc, mxid, master_key: masterKey });
    }

    /** Start an emoji verification: with one of their devices, or in the DM when `device` is empty. */
    matrixVerifyUser(acc: string, mxid: string, device = ''): Promise<MatrixSas> {
        return this.wire.matrix.verify_user<MatrixSas>(device ? { acc, mxid, device } : { acc, mxid });
    }

    /** The user's answer to a verification: accept a request, the emoji match or not, cancel. */
    async matrixSas(acc: string, txn: string, answer: 'accept' | 'match' | 'mismatch' | 'cancel'): Promise<void> {
        const m = this.wire.matrix;
        if (answer === 'accept') await m.sas_accept({ acc, txn });
        else if (answer === 'match') await m.sas_match({ acc, txn });
        else if (answer === 'mismatch') await m.sas_mismatch({ acc, txn });
        else await m.sas_cancel({ acc, txn });
    }

    matrixOwnKeys(acc: string): Promise<MatrixOwnKeys> {
        return this.wire.matrix.own_keys<MatrixOwnKeys>({ acc });
    }

    /** New Matrix cross-signing keys for the account (`matrix reset_cross_signing`): uploaded and synced sealed to our verified devices. */
    async matrixResetCrossSigning(acc: string): Promise<void> {
        await this.wire.matrix.reset_cross_signing({ acc });
    }

    /** Ask our own devices again for the keys of every message of the chat still waiting for one. */
    async matrixRequestKeys(acc: string, jid: string): Promise<void> {
        await this.wire.matrix.request_keys({ acc, jid });
    }

    // -- OMEMO ---------------------------------------------------------

    omemoTrustList(acc: string, jid: string): Promise<OmemoTrust[]> {
        return this.wire.omemo.trust_list<OmemoTrust[]>({ acc, jid });
    }

    /** Every device on record, of any JID, whose key is `fingerprint`: whose trust list a room's private message's key is in. */
    omemoFindKey(acc: string, fingerprint: string): Promise<OmemoTrust[]> {
        return this.wire.omemo.find_key<OmemoTrust[]>({ acc, fingerprint });
    }

    /**
     * Apply a XEP-0434 Trust Message URI the user gave (`omemo
     * apply_trust_uri`): the device ids whose trust changed; a key no device
     * holds yet is kept by libtacky for when it comes.
     */
    omemoApplyTrustUri(acc: string, uri: string): Promise<number[]> {
        return this.wire.omemo.apply_trust_uri<number[]>({ acc, uri });
    }

    /** Notifies, as `OmemoChat` sends them; the outcome is `omemo <Enabled>`. */
    omemoSetEnabled(acc: string, jid: string, value: boolean): void {
        this.wire.tell.omemo.set_enabled({ acc, jid, value: value ? 1 : 0 });
    }

    /** `omemoSetEnabled` asked, so a refusal is heard (a 1:1 chat's padlock puts its old state back). */
    async omemoSetEnabledAsked(acc: string, jid: string, value: boolean): Promise<void> {
        await this.wire.omemo.set_enabled({ acc, jid, value: value ? 1 : 0 });
    }

    /** Which OMEMO versions a chat (or a room, by its bare JID) is written in: `auto` until `set_mode` chose another. */
    omemoMode(acc: string, jid: string): Promise<OmemoMode> {
        return this.wire.omemo.mode<OmemoMode>({ acc, jid });
    }

    /** Choose a chat's OMEMO mode, kept per chat; `<ChatState>` follows with the versions a send now uses. */
    async omemoSetMode(acc: string, jid: string, mode: OmemoMode): Promise<void> {
        await this.wire.omemo.set_mode({ acc, jid, mode });
    }

    /** Whether a chat is encrypted, whether that is the user's choice, and why (`omemo chat_state`). */
    omemoChatState(acc: string, jid: string): Promise<OmemoChatState> {
        return this.wire.omemo.chat_state<OmemoChatState>({ acc, jid });
    }

    /** What OMEMO can do in a room, by its bare JID (`omemo room_status`); `<RoomStatus>` follows each change. */
    omemoRoomStatus(acc: string, jid: string): Promise<OmemoRoomStatus> {
        return this.wire.omemo.room_status<OmemoRoomStatus>({ acc, jid });
    }

    /** Take one of our other devices off our device lists and delete its keys (`omemo wipe_own_device`). */
    omemoWipeOwnDevice(acc: string, device: number): Promise<OmemoWipe> {
        return this.wire.omemo.wipe_own_device<OmemoWipe>({ acc, device });
    }

    /** "Clear inactive devices": the keys of a JID's devices no list names any more; answers how many. */
    omemoForgetInactive(acc: string, jid: string): Promise<number> {
        return this.wire.omemo.forget_inactive<number>({ acc, jid });
    }

    /** This device's published name (OMEMO 2's label); the outcome is the next `<TrustList>`. */
    omemoSetDeviceLabel(acc: string, label: string): void {
        this.wire.tell.omemo.set_device_label({ acc, label });
    }

    /** The outcome is `omemo <BlindTrust>`. */
    omemoSetBlindTrust(acc: string, value: boolean): void {
        this.wire.tell.omemo.set_blind_trust({ acc, value: value ? 1 : 0 });
    }

    omemoBlindTrust(acc: string): Promise<boolean> {
        return this.wire.omemo.blind_trust<boolean>({ acc });
    }

    /** This device's own fingerprint, hex. */
    omemoOwnFingerprint(acc: string): Promise<string> {
        return this.wire.omemo.own_fingerprint<string>({ acc });
    }

    omemoDeviceId(acc: string): Promise<number> {
        return this.wire.omemo.device_id<number>({ acc });
    }

    /** `blind` (with `trusted` only): trusted without being verified, the new-device prompt's "Blind trust". */
    omemoTrust(acc: string, jid: string, device: number, trust: string, blind = false): void {
        this.wire.tell.omemo.trust(blind ? { acc, jid, device, state: trust, blind: 1 } : { acc, jid, device, state: trust });
    }

    /**
     * Accept a device's new identity key (`omemo accept_identity`) with the
     * fingerprint the user was shown: refused with OMEMO FINGERPRINT_MISMATCH
     * when the device has claimed another key since. `<TrustList>` follows.
     */
    async omemoAcceptIdentity(acc: string, jid: string, device: number, fingerprint: string): Promise<void> {
        await this.wire.omemo.accept_identity({ acc, jid, device, fingerprint });
    }

    omemoPrepareChat(acc: string, jid: string): void {
        this.wire.tell.omemo.prepare_chat({ acc, jid });
    }

    // -- avatars -------------------------------------------------------

    /**
     * The published bytes, base64, addressed by the `hash` an `avatar <Update>`
     * carried -- content-addressed, not by JID, and the backend never resizes.
     */
    avatarData(acc: string, hash: string): Promise<string> {
        return this.wire.avatar.data<string>({ acc, hash });
    }

    /**
     * Keep this JID's avatar current and push its hash as an `avatar
     * <Update>` -- including one tacky already held, so it doubles as the
     * first read. See `state/avatars.ts`.
     */
    avatarVisible(acc: string, jid: string): void {
        this.wire.avatar.visible({ acc, jid });
    }

    avatarRefresh(acc: string, jid: string): void {
        this.wire.tell.avatar.refresh({ acc, jid });
    }

    /**
     * XEP-0392 colours for a list of JIDs and a list of nicks in one round
     * trip, keyed by the input as given (a JID by the JID asked with, not its
     * prepared form). tacky hashes and converts; the page never does. See
     * `state/colors.ts`.
     */
    colorBatch(jids: string[], nicks: string[]): Promise<Record<string, string>> {
        return this.wire.color.batch<Record<string, string>>({ jids, nicks });
    }

    /**
     * Publish this account's own picture (XEP-0084). `data` is base64 -- the
     * transport is JSON, so tacky declares the argument base64 and decodes it
     * before publishing. A request; an empty reply is success, and the new
     * picture arrives as an ordinary `avatar <Update>`. `avatar <Progress>`
     * narrates it meanwhile.
     */
    avatarPublish(acc: string, png: { data: string; width: number; height: number }): Promise<unknown> {
        return this.wire.avatar.publish({
            acc,
            data: png.data,
            type: 'image/png',
            width: png.width,
            height: png.height,
        });
    }

    /** Withdraw the published picture. A request, like `publish`. */
    avatarDisable(acc: string): Promise<unknown> {
        return this.wire.avatar.disable({ acc });
    }

    // -- logging -------------------------------------------------------

    /*
     * The backend's own log, which is where the answer to "what is it doing?"
     * lives. Records go to stderr, and in the worker build Emscripten forwards
     * stderr to the page's console, so raising the level is the whole of
     * turning verbose output on. `debug` adds `stanza in` / `stanza out` for
     * every stanza in both directions.
     */

    /** `verbose`, `debug`, `info`, `warning` (the default), `error`, `fatal`, `none`. */
    logSetLevel(level: string, obj?: string): void {
        this.wire.tell.log.set_level(obj ? { level, obj } : { level });
    }

    /** The threshold in force, for the whole log or for one object's subtree. */
    logGetLevel(obj?: string): Promise<string> {
        return this.wire.log.get_level<string>(obj ? { obj } : {});
    }

    /** Start or stop writing the log to a file in the backend's cache dir. */
    logSetEnabled(enabled: boolean): void {
        this.wire.tell.log.set_enabled({ enabled });
    }

    /** Write the log to `path` (a day's file, state/log-days.ts), or to stderr for "". */
    logSetFile(path: string): void {
        this.wire.tell.log.set_file({ path });
    }

    /** The file the log goes to, or "" when it goes to stderr only. */
    logGetFile(): Promise<string> {
        return this.wire.log.get_file<string>({});
    }

    /**
     * The end of the log file, newest last: the last `lines` lines (the
     * backend's default, 2000, when left out) of at most its last 2 MiB.
     * `path` is "" where there is no log file, as in a browser. A backup
     * code in it is masked: every view, copy and file of the log is this one's.
     */
    async logRead(lines?: number): Promise<LogTail> {
        const tail = await this.wire.log.read<LogTail>(lines ? { lines } : {});
        return tail?.text ? { ...tail, text: maskCodes(tail.text) } : tail;
    }

    /** The native (WebRTC) loggers: `debug` or `none`. */
    logSetNativeLevel(level: 'debug' | 'none'): void {
        this.wire.tell.log.set_native_level({ level });
    }

    /**
     * What one native logger is set to; an error means there are none here.
     * `source` is required (jlog.tcl answers "-source is required" without
     * it), and libdatachannel is the one every a/v build has -- the one the
     * Qt client asks about too.
     */
    logGetNativeLevel(source = 'libdatachannel'): Promise<string> {
        return this.wire.log.get_native_level<string>({ source });
    }

    /** Put a line of the frontend's own into the backend's log, a backup code in it masked. */
    logWrite(level: string, text: string, obj = 'frontend'): void {
        this.wire.tell.log.write({ level, text: maskCodes(text), obj });
    }

    // -- settings ------------------------------------------------------

    settingGet(key: string): Promise<string> {
        return this.wire.setting.get<string>({ key });
    }

    /**
     * Several settings in one request (`setting get_many`): each
     * key asked to what `settingGet` answers for it. A backend that does not
     * know the method is asked key by key instead, and a key whose own read
     * fails is left out of the map.
     */
    async settingGetMany(keys: readonly string[]): Promise<Record<string, string>> {
        if (!keys.length) return {};
        try {
            const values = await this.wire.setting.get_many<Record<string, string> | null>({ keys: [...keys] });
            if (values && typeof values === 'object') return values;
        } catch {
            // Asked one by one below.
        }
        const out: Record<string, string> = {};
        await Promise.all(
            keys.map((key) =>
                this.settingGet(key).then(
                    (v) => {
                        out[key] = v ?? '';
                    },
                    () => undefined,
                ),
            ),
        );
        return out;
    }

    settingSet(key: string, value: string): void {
        this.wire.setting.set({ key, value });
    }

    // -- audio (calls) -------------------------------------------------

    audioEnumerateDevices(): Promise<{ capture: AudioDevice[]; playback: AudioDevice[] }> {
        return this.wire.audio.enumerate_devices<{ capture: AudioDevice[]; playback: AudioDevice[] }>({},
        );
    }

    /** 0..1 for the microphone (`capture`) or the speaker (`playback`). */
    audioSetVolume(kind: 'capture' | 'playback', volume: number): void {
        this.wire.tell.audio.set_volume({ kind, volume });
    }

    /*
     * The rest of `audio.tcl` and `video.tcl`, as `AudioDevices.cpp` and
     * `CameraDevices.cpp` send them. Process-wide, so no `acc`: a microphone
     * belongs to the machine, and one pick applies to every live call on
     * every account. The setters are notifies; `<PreferredDevice>`,
     * `<Volume>` and `<PreferredCamera>` confirm them.
     */

    /** `""` is the system default, which is also what a never-set pref reads as. */
    audioGetPreferredDevice(kind: 'capture' | 'playback'): Promise<string> {
        return this.wire.audio.get_preferred_device<string>({ kind });
    }

    audioSetPreferredDevice(kind: 'capture' | 'playback', id: string): void {
        this.wire.tell.audio.set_preferred_device({ kind, id });
    }

    /** Linear gain, 1.0 when never set. The setting table stores text, so this may be a string. */
    audioGetVolume(kind: 'capture' | 'playback'): Promise<number | string> {
        return this.wire.audio.get_volume<number | string>({ kind });
    }

    videoEnumerateCameras(): Promise<CameraDevice[]> {
        return this.wire.video.enumerate_cameras<CameraDevice[]>({});
    }

    videoGetPreferredCamera(): Promise<string> {
        return this.wire.video.get_preferred_camera<string>({});
    }

    videoSetPreferredCamera(id: string): void {
        this.wire.tell.video.set_preferred_camera({ id });
    }

    /**
     * `native` when the backend does a call's media itself (the desktop shell,
     * where libdatachannel and rtc-ma are linked in), `remote` when it hands
     * the peer connection to this page (the browser). Decides whether the
     * `calls <Media*>` events below will ever arrive, and whether video can be
     * offered: the native engine has no camera path.
     */
    audioEngine(): Promise<MediaEngine> {
        return this.wire.audio.engine<MediaEngine>({});
    }

    // -- calls ---------------------------------------------------------

    /** Ring a contact; the reply is the call's sid, and `calls <Outgoing>` precedes it. */
    callsStart(acc: string, to: string, video = false): Promise<string> {
        return this.wire.calls.start<string>({ acc, to, video: video ? 1 : 0 });
    }

    callsAccept(acc: string, sid: string): void {
        this.wire.tell.calls.accept({ acc, sid });
    }

    callsReject(acc: string, sid: string, reason = 'decline'): void {
        this.wire.tell.calls.reject({ acc, sid, reason });
    }

    callsHangup(acc: string, sid: string, reason = 'success'): void {
        this.wire.tell.calls.hangup({ acc, sid, reason });
    }

    /**
     * The camera on or off on a live call, where the backend owns it; the
     * peer is told (a Jingle <mute/>). On an audio call whose backend
     * renegotiates (webrtc) on adds a video content,
     * and `<Renegotiated>` says how it went. `source` picks what it sends:
     * the screen the user picks (where `calls status` says `screen`) or
     * the camera; left out, the source stays. `parentWindow` (with the
     * screen) is the window the desktop portal's
     * picker comes up over, `wayland:<handle>` or `x11:<XID>`.
     */
    callsSetVideo(acc: string, sid: string, on: boolean, source?: 'camera' | 'screen', parentWindow = ''): Promise<string> {
        return this.wire.calls.set_video<string>({ acc, sid, on: on ? 1 : 0, ...(source ? { source } : {}), ...(source === 'screen' && on && parentWindow ? { parent_window: parentWindow } : {}) });
    }

    /** What calls can do here (`screen`, set_video's screen source), and the media backend that opened. */
    callsStatus(acc: string): Promise<CallsStatus> {
        return this.wire.calls.status<CallsStatus>({ acc });
    }

    /**
     * Tell the peer we stopped (or started again) sending one medium: a
     * Jingle <mute/> or <unmute/> session-info, which its screen shows. With
     * the native engine the backend also silences that medium for the call.
     * Refused while the call has no session on the wire yet.
     */
    callsSetMute(acc: string, sid: string, media: 'audio' | 'video', on: boolean): Promise<string> {
        return this.wire.calls.set_mute<string>({ acc, sid, media, on: on ? 1 : 0 });
    }

    /**
     * Mark the call's video as our screen (1) or our camera again (0): a
     * Jingle description-info with the XEP-0507 category, which the peer
     * lays out as a screen. The pixels are the page's to switch. Refused on
     * a call with no video content. Where the call takes camera and screen
     * together (`screen_with_camera`, libtacky 1.5.0) it starts and ends the
     * screen itself, the camera untouched: `parentWindow` is the picker's
     * parent then, as set_video's.
     */
    callsSetScreenShare(acc: string, sid: string, enabled: boolean, parentWindow = ''): Promise<string> {
        return this.wire.calls.set_screen_share<string>({ acc, sid, enabled: enabled ? 1 : 0, ...(enabled && parentWindow ? { parent_window: parentWindow } : {}) });
    }

    /** Every call in flight for an account: what a page that reloaded has to ask. */
    callsList(acc: string): Promise<CallRow[]> {
        return this.wire.calls.list<CallRow[]>({ acc });
    }

    /*
     * The remote media engine's four reports, in reply to the backend's
     * `calls <MediaOpen>`/`<MediaRemote>`/`<MediaCandidate>`/`<MediaClose>`.
     * All notifies: the backend turns them into Jingle and has nothing to
     * answer. The strings are the peer connection's own -- an SDP as
     * `RTCSessionDescription.sdp` gives it, a candidate as
     * `RTCIceCandidate.candidate` gives it, a state as `connectionState`.
     */

    callsLocalDescription(acc: string, sid: string, sdp: string, type: 'offer' | 'answer'): void {
        this.wire.tell.calls.local_description({ acc, sid, sdp, type });
    }

    callsLocalCandidate(acc: string, sid: string, candidate: string, mid: string): void {
        this.wire.tell.calls.local_candidate({ acc, sid, candidate, mid });
    }

    callsMediaState(acc: string, sid: string, state: RTCPeerConnectionState): void {
        this.wire.tell.calls.media_state({ acc, sid, state });
    }

    /** The peer's media comes though the pc does not say `connected`: at most once a second. */
    callsMediaReceived(acc: string, sid: string): void {
        this.wire.tell.calls.media_received({ acc, sid });
    }

    /** The page could not do its half; the backend ends the session properly. */
    callsMediaFailed(acc: string, sid: string, reason: string): void {
        this.wire.tell.calls.media_failed({ acc, sid, reason });
    }

    /**
     * A track an SFU call's subscriber pc receives: the
     * participant it is then shows `track` as their stream, the id the
     * grid's tile finds it by.
     */
    callsMediaTrack(acc: string, sid: string, track: string, kind: string, mid: string): void {
        this.wire.calls.media_track({ acc, sid, track, kind, ...(mid ? { mid } : {}) }).catch(() => undefined);
    }

    /** A leg's audio levels now, 0 to 1 (-1 unknown), for a group call's speaking indicator. */
    callsAudioLevel(acc: string, sid: string, local: number, remote: number): void {
        this.wire.calls.audio_level({ acc, sid, local, remote }).catch(() => undefined);
    }

    /*
     * The data channel's three reports (JINGLE-FT.md §2.3), for a peer
     * connection the backend opened with `data 1`: it carries a file, not a
     * call, and the bytes cross this pipe base64.
     */

    callsDataState(acc: string, sid: string, state: 'open' | 'closed'): void {
        this.wire.tell.calls.data_state({ acc, sid, state });
    }

    callsDataMessage(acc: string, sid: string, bytes: Uint8Array): void {
        this.wire.tell.calls.data_message({ acc, sid, b64: toBase64(bytes) });
    }

    /** The send buffer fell under the low mark: the backend may hand over another window. */
    callsDataLow(acc: string, sid: string): void {
        this.wire.tell.calls.data_low({ acc, sid });
    }

    // -- connection ----------------------------------------------------

    /**
     * Ask the session to repeat its last event of one kind -- `State`, or
     * `ConnError` -- as the rail does when it attaches.
     */
    connPull(acc: string, event: 'State' | 'ConnError' = 'State'): void {
        this.wire.conn.pull({ acc, event });
    }

    /**
     * Tell the session the network may have changed: a reconnect that is
     * waiting out its backoff dials now, a live connection is probed with
     * an `<r/>`. (Once what the corner bubble's "Retry now" sent.)
     */
    connNetworkChanged(acc: string): void {
        this.wire.conn.network_changed({ acc });
    }
}

/** One file of an album (`messageSendAlbum`): a path the backend uploads, or the url the page uploaded it to. */
/** A file `message upload_file` put up, not sent yet. */
export interface UploadedFile {
    url: string;
    /** The plaintext's SHA-256, base64; '' when it could not be read. */
    hash: string;
    /** It went up encrypted: `url` is an `aesgcm://` one. */
    encrypt: boolean | number | string;
}

export interface AlbumShare {
    path?: string;
    url?: string;
    name?: string;
    size?: number;
    mime?: string;
    /** A `data:` URI of the thumbnail. */
    thumb?: string;
    thumbWidth?: number;
    thumbHeight?: number;
    /** A tiny `data:image/png` of the same picture (`thumb-png`). */
    thumbPng?: string;
    /** A clip's length in milliseconds. */
    duration?: number;
    width?: number;
    height?: number;
    /** A url file's SHA-256, base64: without it the album goes as separate files. */
    hash?: string;
}

/** Whether `b` opens like an image a thumbnail is kept as: PNG, JPEG, GIF, WebP, AVIF or BMP. */
function looksLikeImage(b: Uint8Array): boolean {
    const at = (i: number, text: string) => [...text].every((c, k) => b[i + k] === c.charCodeAt(0));
    return (
        (b[0] === 0x89 && at(1, 'PNG')) ||
        (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
        at(0, 'GIF8') ||
        (at(0, 'RIFF') && at(8, 'WEBP')) ||
        at(4, 'ftyp') ||
        at(0, 'BM')
    );
}

/**
 * A kept thumbnail's image: `b` itself, or, when `b` is not an image but
 * base64 text of one (what libtacky up to rc4 keeps, `fileThumbnail`),
 * that text decoded.
 */
export function keptImage(b: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    if (looksLikeImage(b) || b.length === 0) return b;
    const text = new TextDecoder().decode(b);
    // Only the base64 alphabet, its padding and line breaks.
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(text)) return b;
    try {
        const inner = fromBase64(text.replace(/[\r\n]/g, ''));
        return looksLikeImage(inner) ? inner : b;
    } catch {
        return b;
    }
}

/**
 * How a send goes out besides its content: `silent` asks
 * the recipient's client and push to announce it quietly
 * (https://ns.another.im/silent/0).
 */
export interface SendOptions {
    silent?: boolean;
    /**
     * `false`: the words go without a XEP-0511 preview, nothing fetched
     * (the composer's chip removed, state/link-previews.ts); libtacky reads
     * it only under `link_previews` `always`. A message's own; files and
     * albums take no such option.
     */
    linkPreview?: boolean;
    /**
     * XEP-0382: the whole message a spoiler (the Send menu's "Send as
     * spoiler…"), with an optional hint. `message send` and `send_file`
     * take it; an album with one goes file by file (state/drafts.ts).
     */
    spoiler?: boolean;
    spoilerHint?: string;
}

/** A send into a XEP-0201 thread (a thread pane's): the thread, and the one it branched from. */
export interface ThreadSend {
    thread?: string;
    threadParent?: string;
}

/** A thread's arguments, each only when set: `thread_parent` only with a thread. */
export function threadArgs(o: ThreadSend): { thread?: string; thread_parent?: string } {
    return {
        ...(o.thread ? { thread: o.thread } : {}),
        ...(o.thread && o.threadParent ? { thread_parent: o.threadParent } : {}),
    };
}

/**
 * A ready link that carries its file's key goes encrypted or not at all
 * (libtacky 1.5): refused, errorcode TACKY_MESSAGE SEND NOT_ENCRYPTED, where
 * the chat stopped being encrypted after the page asked (state/link-guard.ts).
 */
function keyedArgs(...urls: Array<string | undefined>): { require_encryption?: 1 } {
    return urls.some((u) => isAesgcmUrl(u ?? '')) ? { require_encryption: 1 } : {};
}

/** A spoiler's arguments (`message send`, `send_file`), only when it is one: the hint only when set. */
export function spoilerArgs(o: SendOptions): { spoiler?: 1; spoiler_hint?: string } {
    if (!o.spoiler) return {};
    const hint = (o.spoilerHint ?? '').trim();
    return { spoiler: 1, ...(hint ? { spoiler_hint: hint } : {}) };
}

/** The send's `silent`, only when set: a send without it is as before. */
export function sendOptions(o: SendOptions): { silent?: 1 } {
    return o.silent ? { silent: 1 } : {};
}

/** Who a trust for auto-download names: a person's JID, or a room's occupant by the occupant id that room vouches for. */
export interface SenderRef {
    jid?: string;
    room?: string;
    occupantId?: string;
}

/** `file trust_sender`'s and `untrust_sender`'s naming arguments. */
function senderArgs(who: SenderRef): { jid?: string; room?: string; occupant_id?: string } {
    if (who.room && who.occupantId) return { room: who.room, occupant_id: who.occupantId };
    return { jid: who.jid ?? '' };
}

/** A TrustedSender with every field a string, whatever the backend left out. */
function trustedSender(r: Partial<TrustedSender>): TrustedSender {
    return { jid: String(r?.jid ?? ''), room: String(r?.room ?? ''), occupant_id: String(r?.occupant_id ?? ''), nick: String(r?.nick ?? '') };
}

/**
 * Whether `err` is libtacky's refusal of a row it has no more ("no
 * message <id> in <chat>", RowArgs and `message delete`): what was asked of
 * the row is moot, the row being gone already.
 */
export function noSuchMessage(err: unknown): boolean {
    const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    return /\bno message \S+ in \S+/.test(text);
}

/** A call nobody waits on, whose failure is logged, never shown: see TackyApi.chatView. */
function quietly(work: Promise<unknown>, what: string): void {
    work.catch((err: unknown) => console.debug(`anotherim: ${what} not done:`, err instanceof Error ? err.message : String(err)));
}
