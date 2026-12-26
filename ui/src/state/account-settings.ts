import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { errorCode, rawReason } from './reason.js';
import { t } from '../i18n/index.js';
import { fromBase64 } from '../protocol/bytes.js';
import { DIRECT, routeOf, routeProblem, sameRoute, type Route } from './route.js';
import type { AccountsState } from './accounts.js';
import { sasl2Of } from './sign-in-protocol.js';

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
 * The sign-in protocol (`sasl2`, state/sign-in-protocol.ts) is a switch,
 * not part of the save: `setSasl2` writes it at once with its own `account
 * set`, which libtacky hands to the account's next dial (at once when the
 * account is offline, as after the refusal that sends the reader there).
 * The switch shows what libtacky took: it moves when the write is answered,
 * and a refusal (turning it off without the confirmation an account that
 * used SASL2 needs) leaves it where it was, with libtacky's words.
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
    #sasl2 = true;
    #sasl2Used = false;
    #saslFloor = '';
    #sasl2Busy = false;
    #sasl2Error = '';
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

    /** The sign-in protocol: true for SASL2 only (the default), false for RFC 6120 SASL only. */
    get sasl2(): boolean {
        return this.#sasl2;
    }

    /** The account has signed in over SASL2 (its pin, libtacky's `sasl2_used`): turning it off asks twice. */
    get sasl2Used(): boolean {
        return this.#sasl2Used;
    }

    /** The account has a sign-in pin (libtacky's `sasl2_used` or `sasl_floor`): there is a history to forget. */
    get signInPinned(): boolean {
        return this.#sasl2Used || this.#saslFloor !== '';
    }

    /**
     * Forget the account's sign-in security history (libtacky's pin): the
     * next sign-in takes what the server offers. Shown only once taken.
     */
    async forgetSignInHistory(): Promise<void> {
        if (this.#sasl2Busy) return;
        this.#sasl2Busy = true;
        this.#sasl2Error = '';
        this.#sasl2At = ++this.#gen;
        this.changed();
        try {
            await this.#store.api.accountResetSaslPin(this.acc);
            this.#sasl2Used = false;
            this.#saslFloor = '';
        } catch (err) {
            this.#sasl2Error = errorText(err);
        } finally {
            this.#sasl2Busy = false;
            this.changed();
        }
    }

    /** A sign-in protocol write is out. */
    get sasl2Busy(): boolean {
        return this.#sasl2Busy;
    }

    /** libtacky's refusal of the last sign-in protocol write; "" when none. */
    get sasl2Error(): string {
        return this.#sasl2Error;
    }

    /**
     * Switch the sign-in protocol; written at once, not with the save, and
     * shown once libtacky took it. `confirmDowngrade`: the user confirmed
     * turning it off on an account that has used SASL2.
     */
    async setSasl2(on: boolean, confirmDowngrade = false): Promise<void> {
        if (on === this.#sasl2 || this.#sasl2Busy) return;
        this.#sasl2Busy = true;
        this.#sasl2Error = '';
        this.#sasl2At = ++this.#gen;
        this.changed();
        try {
            await this.#store.api.accountSetSasl2(this.acc, on, confirmDowngrade);
            this.#sasl2 = on;
            // Off forgets the pin (libtacky); on starts one at the next sign-in.
            if (!on) {
                this.#sasl2Used = false;
                this.#saslFloor = '';
            }
        } catch (err) {
            this.#sasl2Error = errorText(err);
        } finally {
            this.#sasl2Busy = false;
            this.changed();
        }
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
     * Change the password at the server, not only what the app keeps.
     * `current` must be the stored password
     * when one is stored -- what the account signs in with -- so a device
     * left open does not change it for someone who does not know it; an
     * account signed in by a token stores none, and the server's form
     * judges it, when it asks. On success libtacky stores the new one, and
     * the field follows. True when it went through.
     */
    async changePassword(current: string, next: string): Promise<boolean> {
        if (this.#pwBusy) return false;
        if (this.#password !== '' && current !== this.#password) {
            this.#setPasswordStatus(current ? t('The current password is not right.') : t('Type the current password.'), true);
            return false;
        }
        this.#pwBusy = true;
        this.#setPasswordStatus(t('Changing the password…'), false);
        try {
            await this.#store.api.accountChangePassword(this.acc, next, current);
        } catch (err) {
            this.#pwBusy = false;
            // libtacky's words when the server turned the current password
            // down (the change's own stream signs in with it).
            const text = errorText(err);
            // It wants the current password and libtacky knows none (a device
            // signed in by a link or a token): the field above is for it.
            if (errorCode(err) === 'TACKY ACCOUNT PASSWORD_NEEDED') {
                this.#setPasswordStatus(t('Type the current password.'), true);
                return false;
            }
            this.#setPasswordStatus(/^The current password is not correct\.?$/.test(rawReason(err)) ? t('The current password is not right.') : text, true);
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
    #sasl2At = 0;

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
                // A backend before the column: SASL2 as it was offered, read as on.
                if (this.#sasl2At < gen) {
                    this.#sasl2 = sasl2Of(row.sasl2);
                    // Before libtacky 1.3.8 there is no pin: nothing used.
                    const used = (row as { sasl2_used?: unknown }).sasl2_used;
                    this.#sasl2Used = used === true || Number(used) === 1;
                    this.#saslFloor = String((row as { sasl_floor?: unknown }).sasl_floor ?? '');
                }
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
        // Nothing of the save goes out beside a route that cannot be: the reader would take it for saved.
        const problem = routeChanged ? routeProblem(nextRoute) : '';
        if (problem) {
            this.#routeError = problem;
            this.#setStatus(t('Not saved'), true);
            return;
        }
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
 * The most bytes one rendition of our avatar may have: libtacky's
 * `avatar publish` refuses a PNG or other image over 72 KiB
 * ({TACKY AVATAR TOO_LARGE}), so its data item stays under 100 KiB as modern
 * XMPP asks. Fitting is ours: every publish path scales or compresses first.
 */
export const AVATAR_MAX_BYTES = 73_728;

/** The PNG's edges, largest first; the first whose PNG fits is published. */
const PNG_EDGES = [AVATAR_EDGE, 96, 64, 48];

/** A JPEG's longest edge and quality, tried in turn until one fits. */
const JPEG_STEPS: ReadonlyArray<readonly [number, number]> = [
    [512, 0.85],
    [512, 0.7],
    [384, 0.7],
    [256, 0.7],
    [256, 0.5],
    [192, 0.5],
    [128, 0.5],
];

/** How many bytes a base64 text decodes to. */
export function base64Bytes(b64: string): number {
    const text = b64.replace(/\s/g, '');
    const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    return Math.floor((text.length * 3) / 4) - pad;
}

/**
 * Centre-crop to a square, scale to 128x128 and encode as PNG: what
 * `QImageAvatarEncoder` does, on a canvas. A PNG over `AVATAR_MAX_BYTES` (a
 * noisy photo can come close at 128) is made again at 96, 64 and 48 until
 * one fits. Rejects with a reason fit for the status line when the file is
 * not a picture the browser can decode.
 *
 * `createImageBitmap` honours EXIF orientation where it is supported
 * (`imageOrientation: 'from-image'`, the default), so a phone photo does not
 * publish sideways -- the job `setAutoTransform(true)` does in Qt.
 */
export async function encodeAvatar(file: Blob, maxBytes = AVATAR_MAX_BYTES): Promise<{ data: string; width: number; height: number }> {
    const source = await decodeOrRefuse(file);
    try {
        const w = source.width;
        const h = source.height;
        const side = Math.min(w, h);
        for (const edge of PNG_EDGES) {
            // Crop first, so scaling never stretches the face.
            const data = draw(source, [(w - side) / 2, (h - side) / 2, side, side], edge, edge, 'image/png');
            if (base64Bytes(data) <= maxBytes) return { data, width: edge, height: edge };
        }
        throw new Error(t('The picture is too large to publish'));
    } finally {
        if ('close' in source) source.close();
    }
}

/**
 * A picture given as base64 bytes and their type, made to fit
 * `AVATAR_MAX_BYTES`: as it is when it does; a PNG as `encodeAvatar` makes
 * one; anything else as a JPEG, its shape kept, its longest edge and quality
 * lowered stepwise (`JPEG_STEPS`) until it fits, never scaled up.
 */
export async function fitAvatarImage(data: string, type: string): Promise<{ data: string; type: string }> {
    if (base64Bytes(data) <= AVATAR_MAX_BYTES) return { data, type };
    const blob = new Blob([fromBase64(data)], { type });
    if (type === 'image/png') return { data: (await encodeAvatar(blob)).data, type };
    const source = await decodeOrRefuse(blob);
    try {
        const w = source.width;
        const h = source.height;
        for (const [longest, quality] of JPEG_STEPS) {
            const k = Math.min(1, longest / Math.max(w, h));
            const out = draw(source, [0, 0, w, h], Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), 'image/jpeg', quality);
            if (base64Bytes(out) <= AVATAR_MAX_BYTES) return { data: out, type: 'image/jpeg' };
        }
        throw new Error(t('The picture is too large to publish'));
    } finally {
        if ('close' in source) source.close();
    }
}

/** A cover's shape, wide as Telegram's and Twitter's: three by one. */
export const COVER_ASPECT = 3;

/** A cover's widths and JPEG qualities, tried in turn until one fits `AVATAR_MAX_BYTES` (libtacky's cap for a cover too). */
const COVER_STEPS: ReadonlyArray<readonly [number, number]> = [
    [1080, 0.82],
    [1080, 0.7],
    [900, 0.7],
    [720, 0.7],
    [720, 0.55],
    [600, 0.5],
    [480, 0.5],
];

/**
 * A profile cover from a picked file (state/covers.ts): the middle of the
 * picture cropped to three by one, scaled down to 1080 wide at most (never
 * up) and encoded as a JPEG, smaller and plainer until it fits 72 KiB.
 */
export async function encodeCover(file: Blob): Promise<{ data: string; type: string; width: number; height: number }> {
    const source = await decodeOrRefuse(file);
    try {
        const w = source.width;
        const h = source.height;
        const cw = Math.min(w, h * COVER_ASPECT);
        const ch = cw / COVER_ASPECT;
        const crop = [(w - cw) / 2, (h - ch) / 2, cw, ch] as const;
        for (const [wide, quality] of COVER_STEPS) {
            const width = Math.max(1, Math.round(Math.min(wide, cw)));
            const height = Math.max(1, Math.round(width / COVER_ASPECT));
            const data = draw(source, crop, width, height, 'image/jpeg', quality);
            if (base64Bytes(data) <= AVATAR_MAX_BYTES) return { data, type: 'image/jpeg', width, height };
        }
        throw new Error(t('The picture is too large to publish'));
    } finally {
        if ('close' in source) source.close();
    }
}

/** A profile wallpaper's longest edges and JPEG qualities, tried in turn until one fits a shared item's blob (72 KiB). */
const PROFILE_WALLPAPER_STEPS: ReadonlyArray<readonly [number, number]> = [
    [1600, 0.8],
    [1600, 0.68],
    [1280, 0.68],
    [1080, 0.62],
    [900, 0.55],
    [720, 0.5],
    [600, 0.45],
    [480, 0.45],
    [360, 0.4],
];

/** libtacky's cap for a shared item's blob (`shared put_blob`, sync-0.md §5), a profile wallpaper's. */
export const PROFILE_WALLPAPER_MAX_BYTES = 73_728;

/**
 * A profile wallpaper from a picked file (state/profile-styles.ts): the
 * whole picture, scaled down (never up) and encoded as a JPEG, smaller and
 * plainer until it fits 72 KiB.
 */
export async function encodeProfileWallpaper(file: Blob): Promise<{ data: string; type: string; width: number; height: number }> {
    const source = await decodeOrRefuse(file);
    try {
        const w = source.width;
        const h = source.height;
        for (const [longest, quality] of PROFILE_WALLPAPER_STEPS) {
            const k = Math.min(1, longest / Math.max(w, h));
            const width = Math.max(1, Math.round(w * k));
            const height = Math.max(1, Math.round(h * k));
            const data = draw(source, [0, 0, w, h], width, height, 'image/jpeg', quality);
            if (base64Bytes(data) <= PROFILE_WALLPAPER_MAX_BYTES) return { data, type: 'image/jpeg', width, height };
        }
        throw new Error(t('The picture is too large to publish'));
    } finally {
        if ('close' in source) source.close();
    }
}

/** Whether base64 bytes of `type` are a picture this browser can decode. */
export async function isPicture(data: string, type: string): Promise<boolean> {
    try {
        const source = await decodeOrRefuse(new Blob([fromBase64(data)], { type }));
        if ('close' in source) source.close();
        return true;
    } catch {
        return false;
    }
}

async function decodeOrRefuse(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
    let source: ImageBitmap | HTMLImageElement;
    try {
        source = await decode(file);
    } catch {
        throw new Error(t('That picture could not be read.'));
    }
    if (!source.width || !source.height) {
        if ('close' in source) source.close();
        throw new Error(t('That picture could not be read.'));
    }
    return source;
}

/** One rendition on a canvas of `width` x `height`, as base64. */
function draw(
    source: ImageBitmap | HTMLImageElement,
    crop: readonly [number, number, number, number],
    width: number,
    height: number,
    mime: 'image/png' | 'image/jpeg',
    quality?: number,
): string {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not encode the picture');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, crop[0], crop[1], crop[2], crop[3], 0, 0, width, height);
    const url = canvas.toDataURL(mime, quality);
    const data = url.slice(url.indexOf(',') + 1);
    if (!url.startsWith(`data:${mime}`) || !data) throw new Error('Could not encode the picture');
    return data;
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
