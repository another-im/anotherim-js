import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { t } from '../i18n/index.js';
import { DIRECT, routeOf, sameRoute, type Route } from './route.js';
import type { AccountsState } from './accounts.js';

/**
 * The editable side of one account -- its stored password, where it
 * connects (a hand-named host, port and TLS mode, or a WebSocket endpoint)
 * and its published nickname -- plus its own picture: the web twin of
 * `AccountSettings.cpp`, shared by every sheet that edits this account.
 *
 * Saving writes only what changed. The password goes out as `account add`,
 * which updates an account that already exists; the endpoint as one
 * `account set` carrying whichever of `websocket_url`, `host`, `port` and
 * `tls` changed, trimmed, with "" meaning unset (the URL outranks the TCP
 * endpoint; with nothing set the backend looks the domain up). Both are
 * notifies and neither reconnects:
 * the running session keeps what it had until the next connect. The nick is
 * a request, and the one write worth waiting on, so the save is done when it
 * replies.
 *
 * The route (proxy, Tor, I2P; `state/route.ts`) is the save's last step, as
 * `AccountSettings::saveProxy` makes it: one `account set` carrying `proxy`,
 * `tor` and `i2p`, so a changed route restarts an enabled account once, and
 * awaited (`TackyApi.accountSetRoute`), so libtacky's refusal ("Invalid
 * proxy: ...") is the save's outcome: "Not saved", and the reason in full
 * as `routeError`.
 *
 * The picture is not part of the save. Publishing is a server round trip
 * with its own progress (`avatar <Progress>`), so it happens the moment a
 * picture is picked, and success says nothing: the new picture arriving as
 * `avatar <Update>` is the confirmation.
 */
export class AccountSettings extends Observable {
    readonly acc: string;

    #store: Store;
    #password = '';
    #websocketUrl = '';
    #host = '';
    #port = 0;
    #directTls = false;
    #route: Route = DIRECT;
    #routeError = '';
    #nick = '';
    #status = '';
    #statusError = false;
    #saving = false;
    #avatarStatus = '';
    #avatarError = false;
    #avatarBusy = false;
    #savedFns = new Set<() => void>();

    constructor(store: Store, acc: string) {
        super();
        this.#store = store;
        this.acc = acc;
        const { backend } = store;
        // tacky narrates a publish in two steps, which is the only progress
        // there is to show while the upload is out.
        backend.on('avatar', 'Progress', (args) => {
            if (this.#avatarBusy && args.acc === acc) this.#setAvatarStatus(String(args.message ?? ''), false);
        });
        // <Changed> carries the JID, not the nick; the cache holds the new value.
        backend.on('nick', 'Changed', (args) => {
            if (args.acc === acc && args.jid === acc) this.#readNick();
        });
        // The nick is server state, so a fresh session may carry another one.
        store.onConnected((a) => {
            if (a === acc) this.#readNick();
        });
        this.refresh();
    }

    get password(): string {
        return this.#password;
    }

    /** The stored `websocket_url`, or "" when the account dials TCP. */
    get websocketUrl(): string {
        return this.#websocketUrl;
    }

    /** The stored `host`, or "" when the account dials its domain (or what SRV names). */
    get host(): string {
        return this.#host;
    }

    /** The stored `port`, or 0 for the default: 5222, or 5223 under direct TLS. */
    get port(): number {
        return this.#port;
    }

    /** Whether `tls` is `direct` (TLS from the first byte) rather than STARTTLS. */
    get directTls(): boolean {
        return this.#directTls;
    }

    /** The stored route: `proxy`, `tor` and `i2p` as the row has them. */
    get route(): Route {
        return this.#route;
    }

    /** libtacky's reason for refusing the route last saved, in full; "" when none. */
    get routeError(): string {
        return this.#routeError;
    }

    get nick(): string {
        return this.#nick;
    }

    /** The last save's outcome, for the line under the form ("Saving", "Saved", or why not). */
    get status(): string {
        return this.#status;
    }

    get statusError(): boolean {
        return this.#statusError;
    }

    /** A `nick set` or the route's `account set` is out. */
    get saving(): boolean {
        return this.#saving;
    }

    get avatarStatus(): string {
        return this.#avatarStatus;
    }

    get avatarError(): boolean {
        return this.#avatarError;
    }

    /** A publish or a removal is out; nothing else can be done to the picture meanwhile. */
    get avatarBusy(): boolean {
        return this.#avatarBusy;
    }

    #pwBusy = false;
    #pwStatus = '';
    #pwError = false;

    /** The password change at the server (`changePassword`): out, and its last word. */
    get passwordChange(): { busy: boolean; status: string; error: boolean } {
        return { busy: this.#pwBusy, status: this.#pwStatus, error: this.#pwError };
    }

    /**
     * Change the password at the server (#94: the Password field only ever
     * changed what the app keeps). `current` must be the stored password
     * when one is stored -- what the account signs in with -- so a device
     * left open does not change it for someone who does not know it; an
     * account signed in by a token stores none, and the server's form
     * judges it, when it asks. On success libtacky stores the new one, and
     * the field follows. True when it went through.
     */
    async changePassword(current: string, next: string): Promise<boolean> {
        if (this.#pwBusy) return false;
        if (this.#password !== '' && current !== this.#password) {
            this.#setPasswordStatus(t('The current password is not right.'), true);
            return false;
        }
        this.#pwBusy = true;
        this.#setPasswordStatus(t('Changing the password…'), false);
        try {
            await this.#store.api.accountChangePassword(this.acc, next, current);
        } catch (err) {
            this.#pwBusy = false;
            this.#setPasswordStatus(errorText(err), true);
            return false;
        }
        this.#pwBusy = false;
        this.#password = next;
        this.#passwordAt = ++this.#gen;
        this.#setPasswordStatus(t('Password changed. This app keeps the new one.'), false);
        return true;
    }

    /** The password change's word put away (its fields closed). */
    clearPasswordStatus(): void {
        if (this.#pwBusy || !this.#pwStatus) return;
        this.#setPasswordStatus('', false);
    }

    #setPasswordStatus(text: string, error: boolean): void {
        this.#pwStatus = text;
        this.#pwError = error;
        this.changed();
    }

    /** Run `fn` when a save has gone through -- which is when the Qt page closes. */
    onSaved(fn: () => void): () => void {
        this.#savedFns.add(fn);
        return () => this.#savedFns.delete(fn);
    }

    #refreshedAt = 0;
    /**
     * Every read's start and every write takes the next number; the last
     * write of each part of the row keeps its number, so a read that went
     * out before it does not put back what the save replaced.
     */
    #gen = 0;
    #endpointAt = 0;
    #passwordAt = 0;
    #routeAt = 0;

    /** (Re)read the stored credential and the cached nickname. */
    refresh(): void {
        // The sheet asks on every opening and the constructor once, so a
        // first opening read the account twice; a read within half a second
        // of the last is the same read.
        const now = Date.now();
        if (now - this.#refreshedAt < 500) return;
        this.#refreshedAt = now;
        const gen = ++this.#gen;
        // A failed read (no such account yet) leaves the fields alone rather
        // than blanking what the reader typed; only a write is reported.
        this.#store.api.accountGet(this.acc).then(
            (row) => {
                // A save made while the read was out wrote its fields
                // already; the answer has what was there before it.
                if (this.#endpointAt < gen) {
                    // An older backend's row has no `websocket_url`, which reads
                    // as "" -- TCP, which is what such a backend dials.
                    this.#websocketUrl = String(row.websocket_url ?? '');
                    // Likewise the TCP endpoint (schema v8): absent, null or ""
                    // is unset, and the port arrives as a number.
                    this.#host = String(row.host ?? '');
                    this.#port = portOf(row.port);
                    this.#directTls = row.tls === 'direct';
                }
                // A backend before the route columns: direct.
                if (this.#routeAt < gen) this.#route = routeOf(row);
                if (this.#passwordAt < gen) this.#password = String(row.password ?? '');
                this.changed();
            },
            () => undefined,
        );
        this.#readNick();
    }

    /**
     * Write whatever differs from what was loaded. The endpoint arguments
     * left out keep their stored values; `port` 0 and `host` "" clear theirs.
     * `route` left out keeps the stored one.
     */
    save(
        password: string,
        nick: string,
        websocketUrl: string = this.#websocketUrl,
        host: string = this.#host,
        port: number = this.#port,
        directTls: boolean = this.#directTls,
        route: Route = this.#route,
    ): void {
        const nextRoute: Route = { proxy: route.proxy.trim(), tor: route.tor, i2p: !route.tor && route.i2p };
        const routeChanged = !sameRoute(nextRoute, this.#route);
        const { api } = this.#store;
        let wrote = false;
        // One `account set` for whatever part of the endpoint changed: the
        // port as a number or "" for none; the mode as `direct` or "", since
        // an unset column already means STARTTLS.
        const fields: Parameters<typeof api.accountSet>[1] = {};
        const url = websocketUrl.trim();
        if (url !== this.#websocketUrl) fields.websocket_url = url;
        const hostTrimmed = host.trim();
        if (hostTrimmed !== this.#host) fields.host = hostTrimmed;
        const portValue = portOf(port);
        if (portValue !== this.#port) fields.port = portValue || '';
        if (directTls !== this.#directTls) fields.tls = directTls ? 'direct' : '';
        if (Object.keys(fields).length) {
            api.accountSet(this.acc, fields);
            this.#websocketUrl = url;
            this.#host = hostTrimmed;
            this.#port = portValue;
            this.#directTls = directTls;
            this.#endpointAt = ++this.#gen;
            wrote = true;
        }
        if (password !== this.#password) {
            api.accountAdd({ acc: this.acc, password });
            this.#password = password;
            this.#passwordAt = ++this.#gen;
            wrote = true;
        }
        if (nick !== this.#nick) {
            this.#saving = true;
            this.#setStatus(t('Saving'), false);
            api.nickSet(this.acc, nick).then(
                () => {
                    this.#saving = false;
                    if (routeChanged) {
                        this.#saveRoute(nextRoute);
                        return;
                    }
                    this.#setStatus(t('Saved'), false);
                    this.#saved();
                },
                (err: unknown) => {
                    this.#saving = false;
                    this.#setStatus(errorText(err), true);
                },
            );
            return;
        }
        if (routeChanged) {
            this.#saveRoute(nextRoute);
            return;
        }
        this.#setStatus(wrote ? t('Saved') : '', false);
        this.#saved();
    }

    /** The save's last step: the route, whose answer ends it. */
    #saveRoute(route: Route): void {
        this.#saving = true;
        this.#routeError = '';
        this.#setStatus(t('Saving'), false);
        this.#store.api.accountSetRoute(this.acc, route).then(
            () => {
                this.#saving = false;
                this.#route = route;
                this.#routeAt = ++this.#gen;
                // The rail's "via Tor" follows at once.
                this.#store.peekFeature<AccountsState>('accounts')?.setRoute(this.acc, route);
                this.#setStatus(t('Saved'), false);
                this.#saved();
            },
            (err: unknown) => {
                this.#saving = false;
                this.#routeError = errorText(err) || t('The proxy was refused');
                this.#setStatus(t('Not saved'), true);
            },
        );
    }

    /** Publish a picture `encodeAvatar` made. */
    publishAvatar(png: { data: string; width: number; height: number }): void {
        if (this.#avatarBusy) return;
        this.#avatarBusy = true;
        this.#setAvatarStatus(t('Publishing'), false);
        this.#store.api.avatarPublish(this.acc, png).then(
            () => this.#finishAvatar(''),
            (err: unknown) => this.#finishAvatar(errorText(err) || t('Could not publish the picture')),
        );
    }

    /**
     * Report a picture that could not be read. Synchronous, as `setAvatar`'s
     * decode failure is: nothing was sent, so there is no round trip to wait.
     */
    avatarUnreadable(why: string): void {
        this.#setAvatarStatus(why || t('Could not read that picture'), true);
    }

    clearAvatar(): void {
        if (this.#avatarBusy) return;
        this.#avatarBusy = true;
        this.#setAvatarStatus(t('Removing'), false);
        this.#store.api.avatarDisable(this.acc).then(
            () => this.#finishAvatar(''),
            (err: unknown) => this.#finishAvatar(errorText(err) || t('Could not remove the picture')),
        );
    }

    #readNick(): void {
        // Our own nick, so the subject is the account itself.
        this.#store.api.nickGet(this.acc, this.acc).then(
            (nick) => {
                const next = typeof nick === 'string' ? nick : '';
                if (next === this.#nick) return;
                this.#nick = next;
                this.changed();
            },
            () => undefined,
        );
    }

    #finishAvatar(error: string): void {
        this.#avatarBusy = false;
        // Success says nothing: the picture itself is the confirmation.
        this.#setAvatarStatus(error, error !== '');
    }

    #setStatus(text: string, error: boolean): void {
        this.#status = text;
        this.#statusError = error;
        this.changed();
    }

    #setAvatarStatus(text: string, error: boolean): void {
        this.#avatarStatus = text;
        this.#avatarError = error;
        this.changed();
    }

    #saved(): void {
        for (const fn of [...this.#savedFns]) fn();
    }
}

/** The shared controller for one account. */
export function accountSettings(store: Store, acc: string): AccountSettings {
    return store.feature(`account-settings:${acc}`, (s) => new AccountSettings(s, acc));
}

/** The edge of a published avatar, as `QImageAvatarEncoder::kEdge`. */
export const AVATAR_EDGE = 128;

/**
 * Centre-crop to a square, scale to 128x128 and encode as PNG: what
 * `QImageAvatarEncoder` does, on a canvas. Rejects with a reason fit for the
 * status line when the file is not a picture the browser can decode.
 *
 * `createImageBitmap` honours EXIF orientation where it is supported
 * (`imageOrientation: 'from-image'`, the default), so a phone photo does not
 * publish sideways -- the job `setAutoTransform(true)` does in Qt.
 */
export async function encodeAvatar(file: Blob): Promise<{ data: string; width: number; height: number }> {
    let source: ImageBitmap | HTMLImageElement;
    try {
        source = await decode(file);
    } catch {
        throw new Error('Unsupported image format');
    }
    const w = source.width;
    const h = source.height;
    if (!w || !h) throw new Error('Unsupported image format');
    const side = Math.min(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_EDGE;
    canvas.height = AVATAR_EDGE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not encode the picture');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Crop first, so scaling never stretches the face.
    ctx.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, AVATAR_EDGE, AVATAR_EDGE);
    if ('close' in source) source.close();
    const url = canvas.toDataURL('image/png');
    const data = url.slice(url.indexOf(',') + 1);
    if (!url.startsWith('data:image/png') || !data) throw new Error('Could not encode the picture');
    return { data, width: AVATAR_EDGE, height: AVATAR_EDGE };
}

/**
 * `createImageBitmap` where there is one, else an <img> -- WebKitGTK 2.4x
 * has the first for blobs, but an embedding that lacks it still has the
 * second.
 */
async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
    if (typeof createImageBitmap === 'function') return createImageBitmap(file);
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.src = url;
        await img.decode();
        return img;
    } finally {
        URL.revokeObjectURL(url);
    }
}

/** A stored or typed port as a number in 1..65535, or 0 for none/default. */
function portOf(v: unknown): number {
    const n = typeof v === 'number' ? v : Number(v ?? 0);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0;
}
