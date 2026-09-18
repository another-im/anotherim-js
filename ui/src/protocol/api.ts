import type { Backend } from './backend.js';
import type {
    AccountInfo,
    AudioDevice,
    Bookmark,
    ChatEntry,
    DataForm,
    GotoResult,
    Message,
    Occupant,
    OmemoTrust,
    RosterItem,
    StorageStatus,
} from './model.js';

/**
 * A typed face on the JSON protocol: one method per backend method, named as
 * the backend names it.
 *
 * The method list is anotherim-qt's -- the C++ side is the complete surface,
 * because QML reaches the backend only through the models (PROJECT.md §4.5).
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

    accountGet(acc: string): Promise<AccountInfo> {
        return this.backend.request<AccountInfo>('account', 'get', { acc });
    }

    /** A notify: no reply comes, and a bad password is reported as `conn AuthError`. */
    accountAdd(fields: { acc: string; username?: string; password?: string; host?: string; port?: string }): void {
        this.backend.notify('account', 'add', { ...fields });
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

    // -- storage gate --------------------------------------------------

    /**
     * Read before the UI is shown. `StorageGate.qml` blocks on this in the Qt
     * client, so the web shell does the same and must never leave it pending
     * (PROJECT.md §6, "worth knowing"). The answer is a bare string.
     */
    storageStatus(): Promise<StorageStatus> {
        return this.backend.request<StorageStatus>('storage', 'status', {});
    }

    /** Open a locked store. Rejects with "incorrect passphrase" on a bad one. */
    storageUnlock(passphrase: string): Promise<unknown> {
        return this.backend.request('storage', 'unlock', { passphrase });
    }

    storageCancelPending(): void {
        this.backend.notify('storage', 'cancelPending', {});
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

    /** One window of a chat's history, newest last. */
    messageHistory(
        acc: string,
        jid: string,
        opts: { before?: number; after?: number; limit?: number } = {},
    ): Promise<Message[]> {
        return this.backend.request<Message[]>('message', 'history', { acc, chat: jid, ...opts });
    }

    /** Jump to a point in time. `date` is the backend's name for it. */
    messageGoto(acc: string, jid: string, date: number): Promise<GotoResult> {
        return this.backend.request<GotoResult>('message', 'goto', { acc, chat: jid, date });
    }

    /** A notify: delivery is reported later as `message <Status>`. */
    messageSend(acc: string, jid: string, body: string): void {
        this.backend.notify('message', 'send', { acc, chat: jid, body });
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

    messageResend(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'resend', { acc, chat: jid, timestamp });
    }

    /**
     * Drop a pending `history`/`goto`/`search` callback, by the `tag` the
     * request carried. Not a way to unsend a message -- that is `retract`.
     */
    messageCancel(acc: string, tag: string): void {
        this.backend.notify('message', 'cancel', { acc, tag });
    }

    messageMarkOwnRead(acc: string, jid: string, timestamp: number): void {
        this.backend.notify('message', 'markOwnRead', { acc, chat: jid, timestamp });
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

    nickSet(acc: string, nick: string): void {
        this.backend.notify('nick', 'set', { acc, nick });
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

    // -- registration --------------------------------------------------

    /** The server's registration questions, as one XEP-0004 form. */
    registerForm(host: string): Promise<DataForm> {
        return this.backend.request<DataForm>('register', 'form', { host });
    }

    /** A CAPTCHA image, base64 in a string, keyed by the field's `cid`. */
    registerMedia(host: string, cid: string): Promise<string> {
        return this.backend.request<string>('register', 'media', { host, cid });
    }

    // -- OMEMO ---------------------------------------------------------

    omemoTrustList(acc: string, jid: string): Promise<OmemoTrust[]> {
        return this.backend.request<OmemoTrust[]>('omemo', 'trustList', { acc, jid });
    }

    omemoSetEnabled(acc: string, jid: string, value: boolean): Promise<boolean> {
        return this.backend.request<boolean>('omemo', 'setEnabled', { acc, jid, value });
    }

    omemoSetBlindTrust(acc: string, value: boolean): Promise<boolean> {
        return this.backend.request<boolean>('omemo', 'setBlindTrust', { acc, value });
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

    avatarRefresh(acc: string, jid: string): void {
        this.backend.notify('avatar', 'refresh', { acc, jid });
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

    audioSetVolume(volume: number): void {
        this.backend.notify('audio', 'setVolume', { volume });
    }

    // -- connection ----------------------------------------------------

    /** Ask the session to report its state again; the reply is `conn <State>`. */
    connPull(acc: string): void {
        this.backend.notify('conn', 'pull', { acc });
    }
}
