import type { Backend } from './backend.js';
import { fromBase64, toBase64 } from './bytes.js';
import type {
    AccountInfo,
    AudioDevice,
    BackupFormat,
    BackupInfo,
    BackupSummary,
    Bookmark,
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
 * A typed face on the JSON protocol: one method per backend method, named as
 * the backend names it.
 *
 * The method list is another-im-qt's -- the C++ side is the complete surface,
 * because QML reaches the backend only through the models (README.md §4.5).
 * Anything the Qt client calls, this client may call; anything it does not is
 * not guaranteed to have a schema on the far side.
 *
 * Two rules from §4.5 are encoded here rather than left to callers:
 *
 * - the account key is **`acc`**, never `jid`;
 * - `account.add`, `account.enable` and `account.disable` are **notifies**,
 *   so they return `void` and there is nothing to await.
 */
export class TackyApi {
    constructor(private readonly backend: Backend) {}

    // -- accounts ------------------------------------------------------

    /** The bare JIDs of every configured account. */
    accountList(): Promise<string[]> {
        return this.backend.request<string[]>('account', 'list', {});
    }

    /**
     * The enabled ones only. `enabled` must be the integer 1, not JSON true:
     * the filter is `WHERE enabled=$v` on an INTEGER column, and a `true`
     * compares as 0 and hands back the disabled accounts (`AccountsModel`).
     */
    accountListEnabled(): Promise<string[]> {
        return this.backend.request<string[]>('account', 'list', { enabled: 1 });
    }

    accountGet(acc: string): Promise<AccountInfo> {
        return this.backend.request<AccountInfo>('account', 'get', { acc });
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
    }): void {
        this.backend.notify('account', 'add', { ...fields });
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
        fields: { password?: string; websocket_url?: string; host?: string; port?: number | ''; tls?: string },
    ): void {
        this.backend.notify('account', 'set', { acc, ...fields });
    }

    accountEnable(acc: string): void {
        this.backend.notify('account', 'enable', { acc });
    }

    accountDisable(acc: string): void {
        this.backend.notify('account', 'disable', { acc });
    }

    accountRemove(acc: string): void {
        this.backend.notify('account', 'remove', { acc });
    }

    /**
     * Ask the server for a token another device can sign in with, as
     * `account linkDevice` does: a second session under the account's
     * password, a fresh user agent id, HT-SHA-256-NONE. The reply takes as
     * long as a connect and is refused when the account holds no password,
     * the sign-in fails, or the server offers no FAST token for that
     * mechanism (XEP-0484); the error text is the backend's, for the sheet.
     */
    accountLinkDevice(acc: string): Promise<DeviceLink> {
        return this.backend.request<DeviceLink>('account', 'linkDevice', { acc });
    }

    /**
     * The other side of `accountLinkDevice`: add the account the `xmpp:…?login`
     * URI a QR code carried names, with its token in place of a password.
     * A request, unlike `accountAdd`, since a URI that is not a sign-in link
     * is refused and the caller must hear so; it answers the bare JID, which
     * the caller then enables. The account's `websocket_url` is the URI's `ws`.
     */
    accountAddFromUri(uri: string): Promise<string> {
        return this.backend.request<string>('account', 'addFromUri', { uri });
    }

    // -- storage gate --------------------------------------------------

    /**
     * Read before the UI is shown. `StorageGate.qml` blocks on this in the Qt
     * client, so the web shell does the same and must never leave it pending
     * (README.md §6, "worth knowing"). The answer is a bare string.
     */
    storageStatus(): Promise<StorageStatus> {
        return this.backend.request<StorageStatus>('storage', 'status', {});
    }

    /** Open a locked store. Rejects with "incorrect passphrase" on a bad one. */
    storageUnlock(passphrase: string): Promise<unknown> {
        return this.backend.request('storage', 'unlock', { passphrase });
    }

    /*
     * The migration controls. All requests, as `StorageController::act` sends
     * them, so an error comes back to the gate or the Preferences card rather
     * than vanishing; after any of them, the caller asks `status` again.
     */

    /** Answer `pending-encrypt`: encrypt now, with this passphrase. */
    storageEncrypt(passphrase: string): Promise<unknown> {
        return this.backend.request('storage', 'encrypt', { passphrase });
    }

    /** Answer `pending-decrypt`: write the store back out as plaintext. */
    storageDecrypt(): Promise<unknown> {
        return this.backend.request('storage', 'decrypt', {});
    }

    /** Ask for encryption at the next start. */
    storageRequestEncrypt(): Promise<unknown> {
        return this.backend.request('storage', 'requestEncrypt', {});
    }

    /** Ask for decryption at the next start. */
    storageRequestDecrypt(): Promise<unknown> {
        return this.backend.request('storage', 'requestDecrypt', {});
    }

    /** Drop a pending migration; the store stays as it is. */
    storageCancelPending(): Promise<unknown> {
        return this.backend.request('storage', 'cancelPending', {});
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
        const args: Record<string, string | boolean> = { path, format };
        if (format === 'sealed') args.passphrase = passphrase;
        if (!passwords) args.passwords = false;
        return this.backend.request<BackupSummary>('storage', 'export', args);
    }

    /** What a backup says about itself, without its passphrase. */
    storageInspectBackup(path: string): Promise<BackupInfo> {
        return this.backend.request<BackupInfo>('storage', 'inspectBackup', { path });
    }

    /**
     * Restore a backup onto this install, which has to be fresh (plaintext,
     * no accounts). The install ends up encrypted under `passphrase`; `pin`
     * adds a second way to unlock it. Rejects with "incorrect passphrase",
     * "storage already has accounts", "storage is not plaintext" and the
     * file's own faults ("not a backup", "truncated").
     */
    storageImport(path: string, passphrase: string, pin = ''): Promise<BackupSummary> {
        return this.backend.request<BackupSummary>('storage', 'import', pin ? { path, passphrase, pin } : { path, passphrase });
    }

    // -- muting, drafts and blocking (NOTIFY.md §2-§4) --------------------

    /** Quiet a chat: no notices until `until` -- `never`, or seconds from now. */
    chatMute(acc: string, jid: string, until: 'never' | number): void {
        this.backend.notify('chats', 'mute', { acc, jid, until });
    }

    chatUnmute(acc: string, jid: string): void {
        this.backend.notify('chats', 'unmute', { acc, jid });
    }

    /** Publish the chat's draft for the other devices; an empty text retracts it. */
    chatDraft(acc: string, jid: string, text: string): void {
        this.backend.notify('chats', 'draft', { acc, jid, text });
    }

    chatDrafts(acc: string): Promise<Record<string, { text: string; ts: number }>> {
        return this.backend.request('chats', 'drafts', { acc });
    }

    /** Whether the server has confirmed XEP-0191 (tacky's `blocking supported`). */
    async blockingSupported(acc: string): Promise<boolean> {
        const v = await this.backend.request<unknown>('blocking', 'supported', { acc });
        return v === 1 || v === true || v === '1';
    }

    blockingList(acc: string): Promise<string[]> {
        return this.backend.request<string[]>('blocking', 'list', { acc });
    }

    block(acc: string, jids: string[]): void {
        this.backend.notify('blocking', 'block', { acc, jid: jids });
    }

    unblock(acc: string, jids: string[]): void {
        this.backend.notify('blocking', 'unblock', { acc, jid: jids });
    }

    unblockAll(acc: string): void {
        this.backend.notify('blocking', 'unblockAll', { acc });
    }

    // -- chats and history ---------------------------------------------

    chatList(acc: string): Promise<ChatEntry[]> {
        return this.backend.request<ChatEntry[]>('chatlist', 'get', { acc });
    }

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
     * One window of a chat's history, oldest first. `tag` names the request
     * for `message cancel`; `ChatModel` uses `<chat>/<dir>`. `thread` is the
     * XEP-0201 scope (THREADS.md §3): `""` the timeline without its threads'
     * rows, an id one thread; left out, every row of the chat.
     */
    messageHistory(
        acc: string,
        jid: string,
        opts: { before?: number; after?: number; limit?: number; tag?: string; thread?: string } = {},
    ): Promise<Message[]> {
        return this.backend.request<Message[]>('message', 'history', { acc, chat: jid, ...opts });
    }

    /**
     * Jump to a point in time. `date` is the backend's name for it; `local`
     * answers from the store, where a search hit is by definition.
     */
    messageGoto(
        acc: string,
        jid: string,
        date: number,
        opts: { limit?: number; tag?: string; source?: 'local' | 'remote'; thread?: string } = {},
    ): Promise<GotoResult> {
        return this.backend.request<GotoResult>('message', 'goto', { acc, chat: jid, date, ...opts });
    }

    /** Jump to a reply's target; `anchor` 0 (or "") when the store has not got it. */
    messageGotoReply(
        acc: string,
        jid: string,
        opts: { reply_id: string; reply_to?: string; limit?: number; tag?: string; thread?: string },
    ): Promise<GotoResult> {
        return this.backend.request<GotoResult>('message', 'gotoReply', {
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
        return this.backend.request<SearchPage>('message', 'search', { acc, ...opts });
    }

    /** tacky's stored stanza for a row, one line; `""` when none was kept. */
    messageRawXml(acc: string, jid: string, timestamp: number): Promise<string> {
        return this.backend.request<string>('message', 'rawxml', { acc, chat: jid, timestamp });
    }

    /** A notify: tacky forwards from its own row, and the copy arrives as a `<New>` in `to`. */
    messageForward(acc: string, jid: string, timestamp: number, to: string): void {
        this.backend.notify('message', 'forward', { acc, chat: jid, timestamp, to });
    }

    /** Try again an upload the backend carried and lost. */
    messageRetryUpload(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'retryUpload', { acc, chat: jid, timestamp });
    }

    /**
     * A notify: delivery is reported later as `message <Status>`.
     * `reply_to_ts` makes it a XEP-0461 reply to that row; the body stays
     * unquoted, since tacky builds the reference and the fallback itself.
     * `thread` puts it in a XEP-0201 thread (with `thread_parent` when that
     * thread branched from another); tacky then makes it a reply to the
     * thread's root unless `reply_to_ts` named another target (THREADS.md §2).
     */
    messageSend(
        acc: string,
        jid: string,
        body: string,
        opts: { reply_to_ts?: number; thread?: string; thread_parent?: string } = {},
    ): void {
        this.backend.notify('message', 'send', {
            acc,
            chat: jid,
            body,
            ...(opts.reply_to_ts ? { reply_to_ts: opts.reply_to_ts } : {}),
            ...(opts.thread ? { thread: opts.thread } : {}),
            ...(opts.thread && opts.thread_parent ? { thread_parent: opts.thread_parent } : {}),
        });
    }

    /** The chat's XEP-0201 threads, newest activity first, roots included where stored. */
    messageThreads(acc: string, jid: string): Promise<ThreadRow[]> {
        return this.backend.request<ThreadRow[]>('message', 'threads', { acc, chat: jid });
    }

    /**
     * The thread the message at `timestamp` opens (THREADS.md §2): its id and
     * the thread the message is itself in. `thread` is `""` for a message
     * that has no id yet and so cannot anchor one.
     */
    messageThreadId(acc: string, jid: string, timestamp: number): Promise<{ thread: string; parent: string }> {
        return this.backend.request<{ thread: string; parent: string }>('message', 'threadId', {
            acc,
            chat: jid,
            timestamp,
        });
    }

    messageEdit(acc: string, jid: string, timestamp: number, body: string): void {
        this.backend.notify('message', 'edit', { acc, chat: jid, timestamp, body });
    }

    messageRetract(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'retract', { acc, chat: jid, timestamp });
    }

    messageReact(acc: string, jid: string, timestamp: number, emoji: string): void {
        this.backend.notify('message', 'react', { acc, chat: jid, timestamp, emoji });
    }

    messageReactClear(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'reactClear', { acc, chat: jid, timestamp });
    }

    /** Send a failed row again; `plaintext` drops OMEMO for this one send. */
    messageResend(acc: string, jid: string, timestamp: number, plaintext = false): void {
        this.backend.notify('message', 'resend', { acc, chat: jid, timestamp, plaintext: plaintext ? 1 : 0 });
    }

    /**
     * Drop a pending `history`/`goto`/`search` callback, by the `tag` the
     * request carried. Not a way to unsend a message -- that is `retract`.
     */
    messageCancel(acc: string, tag: string): void {
        this.backend.notify('message', 'cancel', { acc, tag });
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
    messageUploadSlot(acc: string, jid: string, file: { name: string; size: number; mime?: string }): Promise<UploadSlot> {
        return this.backend.request<UploadSlot>('message', 'uploadSlot', {
            acc,
            chat: jid,
            name: file.name,
            size: file.size,
            mime: file.mime ?? '',
        });
    }

    /**
     * Send a share whose bytes are already on a server.
     *
     * The other half of `messageUploadSlot`, and the same `message sendFile`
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
            /** `voice` for a recorded note; the backend marks the share with it. */
            kind?: 'voice' | 'video_note';
            /** The note's length in milliseconds. */
            duration?: number;
        },
    ): void {
        this.backend.notify('message', 'sendFile', {
            acc,
            chat: jid,
            url: share.url,
            ...(share.path ? { path: share.path } : {}),
            name: share.name ?? '',
            size: share.size ?? '',
            mime: share.mime ?? '',
            thumb: share.thumb ?? '',
            'thumb-width': share.thumbWidth ?? 0,
            'thumb-height': share.thumbHeight ?? 0,
            ...(share.kind ? { kind: share.kind, duration: Math.round(share.duration ?? 0) } : {}),
        });
    }

    /**
     * Whether a file for this chat would go straight to the contact's device
     * (JINGLE-FT.md §3.2): the full JID of the device it would go to, or ''
     * for a room, a chat with oneself, a contact with no capable device
     * online, or the setting off. Rejects on a backend from before direct
     * transfers, which the caller reads as ''.
     */
    messageP2pTarget(acc: string, jid: string, size = 0): Promise<string> {
        return this.backend.request<string>('message', 'p2pTarget', size > 0 ? { acc, chat: jid, size } : { acc, chat: jid });
    }

    /**
     * The url of a file the page uploaded for a row the backend already has
     * (JINGLE-FT.md, "Stream J"): the answer to `message <UploadNeeded>`,
     * which is a direct transfer that could not be made and, in a browser,
     * an upload only the page can do. The backend takes it from where
     * `OnUploaded` takes a desktop client's.
     */
    messageUploaded(acc: string, jid: string, timestamp: number, url: string): void {
        this.backend.notify('message', 'uploaded', { acc, chat: jid, timestamp, url });
    }

    messageMarkOwnRead(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'markOwnRead', { acc, chat: jid, timestamp });
    }

    // -- direct file transfers (JINGLE-FT.md §3.9) ---------------------

    /** Take a file a contact offered (`file <Update>` with state `offered`). */
    fileAccept(acc: string, id: number): void {
        this.backend.notify('file', 'accept', { acc, id });
    }

    /** Refuse one. */
    fileDecline(acc: string, id: number): void {
        this.backend.notify('file', 'decline', { acc, id });
    }

    /** Stop a transfer, in either direction. */
    fileCancel(acc: string, id: number): void {
        this.backend.notify('file', 'cancel', { acc, id });
    }

    /**
     * The plain bytes of a file the backend holds (`file read`): a `p2p:`
     * url, which no HTTP GET could fetch since the file never touched a
     * server. Decrypted by the backend when it keeps ciphertext, so the page
     * sees what it would have seen from its own cache. Base64 on the wire.
     */
    async fileRead(acc: string, url: string): Promise<Uint8Array> {
        const r = await this.backend.request<{ bytes: string } | string>('file', 'read', { acc, url });
        const b64 = typeof r === 'string' ? r : (r?.bytes ?? '');
        return fromBase64(b64);
    }

    /** The XEP-0333 `displayed` marker; tacky skips it in a room. */
    messageMarkDisplayed(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'markDisplayed', { acc, chat: jid, timestamp });
    }

    // -- sender names --------------------------------------------------

    /** `{from_jid: name}` for everyone who has written in a chat. */
    authorGet(acc: string, chat: string): Promise<Record<string, string>> {
        return this.backend.request<Record<string, string>>('author', 'get', { acc, chat });
    }

    /** Whether a chat's archive can search text, so a "Server" leg is worth offering. */
    mamFulltextSupported(acc: string, chat: string): Promise<boolean> {
        return this.backend.request<boolean>('mam', 'fulltextSupported', { acc, chat });
    }

    // -- roster, presence, nicknames -----------------------------------

    rosterRequest(acc: string): void {
        this.backend.notify('roster', 'request', { acc });
    }

    rosterGet(acc: string): Promise<RosterItem[]> {
        return this.backend.request<RosterItem[]>('roster', 'get', { acc });
    }

    nickGet(acc: string, jid: string): Promise<string> {
        return this.backend.request<string>('nick', 'get', { acc, jid });
    }

    /** A request, as `AccountSettings` sends it: a save is done when this replies. */
    nickSet(acc: string, nick: string): Promise<unknown> {
        return this.backend.request('nick', 'set', { acc, nick });
    }

    /**
     * Our own presence (presencemod.tcl's `set`): the show and the status
     * text, sent now and kept for the next bind. The status may be '' to
     * clear it; the priority is left alone.
     */
    presenceSet(acc: string, show: string, status: string): Promise<unknown> {
        return this.backend.request('presence', 'set', { acc, show, status });
    }

    // -- MUC -----------------------------------------------------------

    mucIsJoined(acc: string, jid: string): Promise<boolean> {
        return this.backend.request<boolean>('muc', 'isJoined', { acc, jid });
    }

    mucMyNick(acc: string, jid: string): Promise<string> {
        return this.backend.request<string>('muc', 'myNick', { acc, jid });
    }

    mucGetSubject(acc: string, jid: string): Promise<string> {
        return this.backend.request<string>('muc', 'getSubject', { acc, jid });
    }

    mucOccupants(acc: string, jid: string): Promise<Occupant[]> {
        return this.backend.request<Occupant[]>('muc', 'occupants', { acc, jid });
    }

    mucConfigGet(acc: string, jid: string): Promise<DataForm> {
        return this.backend.request<DataForm>('muc', 'configGet', { acc, jid });
    }

    // -- bookmarks -----------------------------------------------------

    bookmarksRequest(acc: string): void {
        this.backend.notify('bookmarks', 'request', { acc });
    }

    bookmarksGet(acc: string): Promise<Bookmark[]> {
        return this.backend.request<Bookmark[]>('bookmarks', 'get', { acc });
    }

    bookmarksNick(acc: string, jid: string, nick: string): void {
        this.backend.notify('bookmarks', 'nick', { acc, jid, nick });
    }

    /** Join a room and keep it: a bookmark with autojoin set (`bookmarks item`). */
    bookmarksJoin(acc: string, jid: string, nick = '', password = ''): void {
        this.backend.notify('bookmarks', 'item', {
            acc,
            jid,
            autojoin: 1,
            ...(nick ? { nick } : {}),
            ...(password ? { password } : {}),
        });
    }

    /** Leave the room; the bookmark stays with autojoin off (`bookmarks leave`). */
    bookmarksLeave(acc: string, jid: string): void {
        this.backend.notify('bookmarks', 'leave', { acc, jid });
    }

    /** Leave the room and forget it: the bookmark is retracted (`bookmarks remove`). */
    bookmarksRemove(acc: string, jid: string): void {
        this.backend.notify('bookmarks', 'remove', { acc, jid });
    }

    // -- vCard ---------------------------------------------------------

    /**
     * Another JID's vCard name fields (vcard.tcl's `fetch`): {fn, given,
     * family, nickname}, each empty when they published none. A field the
     * backend leaves out reads as empty.
     */
    async vcardFetch(acc: string, jid: string): Promise<VCardName> {
        const v = await this.backend.request<Record<string, unknown>>('vcard', 'fetch', { acc, jid });
        const pick = (k: keyof VCardName) => (typeof v?.[k] === 'string' ? (v[k] as string) : '');
        return { fn: pick('fn'), given: pick('given'), family: pick('family'), nickname: pick('nickname') };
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
     * `<Form>` or an `<Error>`. `url` is an RFC 7395 endpoint to dial instead
     * of the host's TCP port (the browser's only way in); `host` stays the
     * domain the form is asked of. Sending it again with the same token
     * replaces the session, which is what a retry is.
     */
    registerConnect(token: string, host: string, opts: { port?: number; url?: string } = {}): void {
        this.backend.notify('register', 'connect', {
            token,
            host,
            ...(opts.port ? { port: opts.port } : {}),
            ...(opts.url ? { url: opts.url } : {}),
        });
    }

    /** The server's questions, once `<Form>` has said they are here. */
    registerForm(token: string): Promise<DataForm> {
        return this.backend.request<DataForm>('register', 'form', { token });
    }

    /** A CAPTCHA's bytes, base64, once `<MediaReady>` has named the field. */
    registerMedia(token: string, fieldVar: string): Promise<string> {
        return this.backend.request<string>('register', 'media', { token, var: fieldVar });
    }

    /**
     * Send the answers: a string per field, a list for a `*-multi` one. A
     * notify; the verdict is `<Success>` or `<Error>`.
     */
    registerSubmit(token: string, values: Record<string, string | string[]>): void {
        this.backend.notify('register', 'submit', { token, values });
    }

    /** Let go of the session and the connection tacky holds for it. */
    registerCancel(token: string): void {
        this.backend.notify('register', 'cancel', { token });
    }

    // -- OMEMO ---------------------------------------------------------

    omemoTrustList(acc: string, jid: string): Promise<OmemoTrust[]> {
        return this.backend.request<OmemoTrust[]>('omemo', 'trustList', { acc, jid });
    }

    /** Notifies, as `OmemoChat` sends them; the outcome is `omemo <Enabled>`. */
    omemoSetEnabled(acc: string, jid: string, value: boolean): void {
        this.backend.notify('omemo', 'setEnabled', { acc, jid, value: value ? 1 : 0 });
    }

    omemoIsEnabled(acc: string, jid: string): Promise<boolean> {
        return this.backend.request<boolean>('omemo', 'isEnabled', { acc, jid });
    }

    /** This device's published name (OMEMO 2's label); the outcome is the next `<TrustList>`. */
    omemoSetDeviceLabel(acc: string, label: string): void {
        this.backend.notify('omemo', 'setDeviceLabel', { acc, label });
    }

    /** The outcome is `omemo <BlindTrust>`. */
    omemoSetBlindTrust(acc: string, value: boolean): void {
        this.backend.notify('omemo', 'setBlindTrust', { acc, value: value ? 1 : 0 });
    }

    omemoBlindTrust(acc: string): Promise<boolean> {
        return this.backend.request<boolean>('omemo', 'blindTrust', { acc });
    }

    /** This device's own fingerprint, hex. */
    omemoOwnFingerprint(acc: string): Promise<string> {
        return this.backend.request<string>('omemo', 'own_fingerprint', { acc });
    }

    omemoDeviceId(acc: string): Promise<number> {
        return this.backend.request<number>('omemo', 'device_id', { acc });
    }

    omemoTrust(acc: string, jid: string, device: number, trust: string): void {
        this.backend.notify('omemo', 'trust', { acc, jid, device, state: trust });
    }

    omemoPrepareChat(acc: string, jid: string): void {
        this.backend.notify('omemo', 'prepareChat', { acc, jid });
    }

    // -- avatars -------------------------------------------------------

    /**
     * The published bytes, base64, addressed by the `hash` an `avatar <Update>`
     * carried -- content-addressed, not by JID, and the backend never resizes.
     */
    avatarData(acc: string, hash: string): Promise<string> {
        return this.backend.request<string>('avatar', 'data', { acc, hash });
    }

    /**
     * Keep this JID's avatar current and push its hash as an `avatar
     * <Update>` -- including one tacky already held, so it doubles as the
     * first read. See `state/avatars.ts`.
     */
    avatarVisible(acc: string, jid: string): void {
        this.backend.notify('avatar', 'visible', { acc, jid });
    }

    avatarRefresh(acc: string, jid: string): void {
        this.backend.notify('avatar', 'refresh', { acc, jid });
    }

    /**
     * XEP-0392 colours for a list of JIDs and a list of nicks in one round
     * trip, keyed by the input as given (a JID by the JID asked with, not its
     * prepared form). tacky hashes and converts; the page never does. See
     * `state/colors.ts`.
     */
    colorBatch(jids: string[], nicks: string[]): Promise<Record<string, string>> {
        return this.backend.request<Record<string, string>>('color', 'batch', { jids, nicks });
    }

    /** One XEP-0392 colour, with the angle and the bytes beside the hex. */
    colorFor(text: string): Promise<{ text: string; angle: number; hex: string; rgb: number[] }> {
        return this.backend.request<{ text: string; angle: number; hex: string; rgb: number[] }>('color', 'for', {
            text,
        });
    }

    /**
     * Publish this account's own picture (XEP-0084). `data` is base64 -- the
     * transport is JSON, so tacky declares the argument base64 and decodes it
     * before publishing. A request; an empty reply is success, and the new
     * picture arrives as an ordinary `avatar <Update>`. `avatar <Progress>`
     * narrates it meanwhile.
     */
    avatarPublish(acc: string, png: { data: string; width: number; height: number }): Promise<unknown> {
        return this.backend.request('avatar', 'publish', {
            acc,
            data: png.data,
            type: 'image/png',
            width: png.width,
            height: png.height,
        });
    }

    /** Withdraw the published picture. A request, like `publish`. */
    avatarDisable(acc: string): Promise<unknown> {
        return this.backend.request('avatar', 'disable', { acc });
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
        this.backend.notify('log', 'setlevel', obj ? { level, obj } : { level });
    }

    /** The threshold in force, for the whole log or for one object's subtree. */
    logGetLevel(obj?: string): Promise<string> {
        return this.backend.request<string>('log', 'getlevel', obj ? { obj } : {});
    }

    /** Start or stop writing the log to a file in the backend's cache dir. */
    logSetEnabled(enabled: boolean): void {
        this.backend.notify('log', 'setenabled', { enabled });
    }

    /** The file the log goes to, or "" when it goes to stderr only. */
    logGetFile(): Promise<string> {
        return this.backend.request<string>('log', 'getfile', {});
    }

    /** The native (WebRTC) loggers: `debug` or `none`. */
    logSetNativeLevel(level: 'debug' | 'none'): void {
        this.backend.notify('log', 'setnativelevel', { level });
    }

    /**
     * What one native logger is set to; an error means there are none here.
     * `source` is required (jlog.tcl answers "-source is required" without
     * it), and libdatachannel is the one every a/v build has -- the one the
     * Qt client asks about too.
     */
    logGetNativeLevel(source = 'libdatachannel'): Promise<string> {
        return this.backend.request<string>('log', 'getnativelevel', { source });
    }

    /** Put a line of the frontend's own into the backend's log. */
    logWrite(level: string, text: string, obj = 'frontend'): void {
        this.backend.notify('log', 'write', { level, text, obj });
    }

    // -- settings ------------------------------------------------------

    settingGet(key: string): Promise<string> {
        return this.backend.request<string>('setting', 'get', { key });
    }

    settingSet(key: string, value: string): void {
        this.backend.notify('setting', 'set', { key, value });
    }

    // -- audio (calls) -------------------------------------------------

    audioEnumerateDevices(): Promise<{ capture: AudioDevice[]; playback: AudioDevice[] }> {
        return this.backend.request<{ capture: AudioDevice[]; playback: AudioDevice[] }>(
            'audio',
            'enumerateDevices',
            {},
        );
    }

    /** 0..1 for the microphone (`capture`) or the speaker (`playback`). */
    audioSetVolume(kind: 'capture' | 'playback', volume: number): void {
        this.backend.notify('audio', 'setVolume', { kind, volume });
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
        return this.backend.request<string>('audio', 'getPreferredDevice', { kind });
    }

    audioSetPreferredDevice(kind: 'capture' | 'playback', id: string): void {
        this.backend.notify('audio', 'setPreferredDevice', { kind, id });
    }

    /** Linear gain, 1.0 when never set. The setting table stores text, so this may be a string. */
    audioGetVolume(kind: 'capture' | 'playback'): Promise<number | string> {
        return this.backend.request<number | string>('audio', 'getVolume', { kind });
    }

    videoEnumerateCameras(): Promise<CameraDevice[]> {
        return this.backend.request<CameraDevice[]>('video', 'enumerateCameras', {});
    }

    videoGetPreferredCamera(): Promise<string> {
        return this.backend.request<string>('video', 'getPreferredCamera', {});
    }

    videoSetPreferredCamera(id: string): void {
        this.backend.notify('video', 'setPreferredCamera', { id });
    }

    /**
     * `native` when the backend does a call's media itself (the desktop shell,
     * where libdatachannel and rtc-ma are linked in), `remote` when it hands
     * the peer connection to this page (the browser). Decides whether the
     * `calls <Media*>` events below will ever arrive, and whether video can be
     * offered: the native engine has no camera path.
     */
    audioEngine(): Promise<MediaEngine> {
        return this.backend.request<MediaEngine>('audio', 'engine', {});
    }

    // -- calls ---------------------------------------------------------

    /** Ring a contact; the reply is the call's sid, and `calls <Outgoing>` precedes it. */
    callsStart(acc: string, to: string, video = false): Promise<string> {
        return this.backend.request<string>('calls', 'start', { acc, to, video: video ? 1 : 0 });
    }

    callsAccept(acc: string, sid: string): void {
        this.backend.notify('calls', 'accept', { acc, sid });
    }

    callsReject(acc: string, sid: string, reason = 'decline'): void {
        this.backend.notify('calls', 'reject', { acc, sid, reason });
    }

    callsHangup(acc: string, sid: string, reason = 'success'): void {
        this.backend.notify('calls', 'hangup', { acc, sid, reason });
    }

    /** Every call in flight for an account: what a page that reloaded has to ask. */
    callsList(acc: string): Promise<CallRow[]> {
        return this.backend.request<CallRow[]>('calls', 'list', { acc });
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
        this.backend.notify('calls', 'localDescription', { acc, sid, sdp, type });
    }

    callsLocalCandidate(acc: string, sid: string, candidate: string, mid: string): void {
        this.backend.notify('calls', 'localCandidate', { acc, sid, candidate, mid });
    }

    callsMediaState(acc: string, sid: string, state: RTCPeerConnectionState): void {
        this.backend.notify('calls', 'mediaState', { acc, sid, state });
    }

    /** The page could not do its half; the backend ends the session properly. */
    callsMediaFailed(acc: string, sid: string, reason: string): void {
        this.backend.notify('calls', 'mediaFailed', { acc, sid, reason });
    }

    /*
     * The data channel's three reports (JINGLE-FT.md §2.3), for a peer
     * connection the backend opened with `data 1`: it carries a file, not a
     * call, and the bytes cross this pipe base64.
     */

    callsDataState(acc: string, sid: string, state: 'open' | 'closed'): void {
        this.backend.notify('calls', 'dataState', { acc, sid, state });
    }

    callsDataMessage(acc: string, sid: string, bytes: Uint8Array): void {
        this.backend.notify('calls', 'dataMessage', { acc, sid, b64: toBase64(bytes) });
    }

    /** The send buffer fell under the low mark: the backend may hand over another window. */
    callsDataLow(acc: string, sid: string): void {
        this.backend.notify('calls', 'dataLow', { acc, sid });
    }

    // -- connection ----------------------------------------------------

    /**
     * Ask the session to repeat its last event of one kind -- `State`, or
     * `ConnError` -- as the rail does when it attaches.
     */
    connPull(acc: string, event: 'State' | 'ConnError' = 'State'): void {
        this.backend.notify('conn', 'pull', { acc, event });
    }

    /**
     * Tell the session the network may have changed: a reconnect that is
     * waiting out its backoff dials now, a live connection is probed with
     * an `<r/>`. What the corner bubble's "Retry now" sends.
     */
    connNetworkChanged(acc: string): void {
        this.backend.notify('conn', 'networkChanged', { acc });
    }

    /**
     * Whether the host has a network at all (LIVENESS.md §9). Without an
     * account it reaches every session and is remembered for those built
     * later. Told there is none, a session that would be reconnecting is
     * `offline` instead -- held, nothing counted -- and dials the moment it
     * is told the network is back.
     */
    connSetOnline(online: boolean, acc?: string): void {
        this.backend.notify('conn', 'setOnline', acc ? { acc, online: online ? 1 : 0 } : { online: online ? 1 : 0 });
    }
}
