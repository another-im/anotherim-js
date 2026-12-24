import type { TackyApi } from '../protocol/api.js';
import type { JsonValue } from '../protocol/frames.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';

/**
 * Files that go straight to the contact's device (JINGLE-FT.md): XEP-0234
 * over a WebRTC data channel, SOCKS5 bytestreams (XEP-0260 over XEP-0065,
 * straight or through the server's proxy), or in-band
 * bytestreams when neither gets through.
 *
 * The backend runs the whole transfer -- the offer, the accept, the bytes --
 * and the page only watches: every step arrives as a `file <Update>` with
 * `transport` `p2p`, `socks5` or `ibb`, keyed by the message row it belongs to. That
 * is the one difference from an HTTP share, where the page carries the
 * bytes itself (`state/uploads.ts`, `state/attachments.ts`) and the backend
 * hears of a url when it is done. Every such update names its row: by its
 * id (`message_id`, libtacky 1.2), else by `message`, the row's stamp
 * (`message send_file`'s own_id going out, which is also the transfer's
 * `id`; the row the offer inserted coming in, whose `id` is the file
 * module's own counter), so a row finds its transfer by its own key
 * (`transferOf`), url or no url.
 *
 * What the page decides is small: whether to accept an offer the policy
 * held back (`file accept`/`decline`), and whether to give up
 * (`file cancel`). The bytes of a finished incoming file live in the
 * backend's store and are read through `file read` (a `p2p:` url,
 * `state/attachments.ts`).
 */
export interface DirectTransfer {
    /** The transfer's id as `file <Update>` names it, for accept/decline/cancel. */
    id: number;
    /** The message row's key (`message-key.ts`): what a row finds its transfer by. */
    message: MsgKey;
    acc: string;
    direction: 'upload' | 'download';
    /**
     * `offered` is an incoming file the policy did not take by itself, waiting
     * for the reader; `idle` is the neutral end (declined, cancelled before
     * it began); the rest are the file module's own words.
     */
    state: 'offered' | 'active' | 'done' | 'failed' | 'idle';
    loaded: number;
    total: number;
    /** `p2p` (a data channel), `socks5` (a bytestream), `ibb` (in-band), `http` once it fell back. */
    transport: string;
    /** The other device's full JID, for "sent directly to …". */
    peer: string;
    /** The `p2p:` url once done, which is what the row's attachment will quote. */
    url: string;
    /** Only ever set on `failed`. */
    error: string;
    /**
     * The file this update is about (`file <Update>`'s `localpath`): an
     * album's files go up one after the other under the one row's id
     * (libtacky's AlbumNext), and this says which of them is moving.
     */
    localpath?: string;
}

type Args = Record<string, JsonValue | undefined>;

/** Which `file <Update>`s are a direct transfer's: those that name a peer's transport, or their row. */
export function isDirectUpdate(args: Args): boolean {
    const transport = String(args.transport ?? '');
    return transport === 'p2p' || transport === 'socks5' || transport === 'ibb' || args.message !== undefined;
}

/** The state the update carries, in the page's words. */
function stateOf(v: unknown): DirectTransfer['state'] {
    switch (String(v ?? '')) {
        case 'offered':
            return 'offered';
        case 'active':
            return 'active';
        case 'done':
            return 'done';
        case 'failed':
            return 'failed';
        default:
            return 'idle';
    }
}

/**
 * The transfer of a row among those kept by row key: by its id, else by its
 * stamp, for an update that named the row by stamp alone.
 */
export function transferOf(all: Record<string, DirectTransfer>, m: { id?: string; timestamp: number }): DirectTransfer | undefined {
    return all[keyOf(m)] ?? all[`@${m.timestamp}`];
}

/**
 * Which of a row's files its transfer is about, by index. One file's row:
 * that file. An album's files go up one after the other under the one
 * row's id (libtacky's AlbumNext), so the transfer is one file's at a
 * time: the file at its url, else the one at its `localpath` (the first
 * not up yet, where the same file is there twice), else the first still
 * without a url (the one going up). -1 when none is.
 */
export function transferFileOf(d: DirectTransfer, files: readonly { path?: string; url?: string }[]): number {
    if (files.length < 2) return 0;
    const named = (f: { path?: string }) => !!d.localpath && f.path === d.localpath;
    const ways: Array<(f: { path?: string; url?: string }) => boolean> = [
        (f) => !!d.url && f.url === d.url,
        (f) => named(f) && !f.url,
        named,
        (f) => !f.url,
    ];
    for (const is of ways) {
        const i = files.findIndex(is);
        if (i >= 0) return i;
    }
    return -1;
}

export class DirectTransfers {
    #state: Record<string, DirectTransfer> = {};
    /** The row key each transfer id was last told under. */
    #rows = new Map<number, MsgKey>();
    /**
     * The incoming transfers accepted here. libtacky may leave such a
     * transfer `offered` until it is done or failed (its accept never says
     * `active`), so an `offered` update of one of these is read as
     * `active`: the row shows its progress, not the buttons again.
     */
    #accepted = new Set<number>();

    constructor(
        private readonly api: TackyApi,
        private readonly onChange: (transfers: Record<string, DirectTransfer>) => void,
    ) {}

    get transfers(): Record<string, DirectTransfer> {
        return this.#state;
    }

    /** The transfer of one row (by the row's key), if the page has heard of one. */
    get(key: MsgKey): DirectTransfer | undefined {
        return this.#state[key];
    }

    /**
     * One `file <Update>`. Updates of the page's own HTTP fetches never come
     * here (the page does not use the file module for those), but a backend
     * from before direct transfers can still emit one for a desktop-style
     * download; without a transport it is not ours and is ignored.
     */
    handle(args: Args): void {
        if (!isDirectUpdate(args)) return;
        const id = Number(args.id ?? 0);
        // An outgoing transfer's id is its row's timestamp; an incoming one
        // names the row beside its own id. A backend that names neither has
        // nothing a row could be found by. The backend's own HTTP upload of
        // a row's file (`send_file -path` where it uploads itself) says
        // `-message 0`, and its id is the row's timestamp too; an HTTP
        // download of the file module's has an id that is no row's, and is
        // not this page's to draw.
        const known = id ? this.#rows.get(id) : undefined;
        const named = Number(args.message ?? 0) || Number(args.timestamp ?? 0);
        const upload = String(args.direction ?? (known ? this.#state[known]?.direction : '') ?? '') === 'upload';
        const stamp = named || (upload || args.message === undefined ? id : 0);
        const byId = typeof args.message_id === 'string' && args.message_id !== '' ? args.message_id : '';
        const row: MsgKey = byId || known || (stamp ? `@${stamp}` : '');
        if (!row) return;
        if (id) this.#rows.set(id, row);
        const prev = this.#state[row];
        const t: DirectTransfer = {
            id: id || prev?.id || stamp,
            message: row,
            acc: String(args.acc ?? prev?.acc ?? ''),
            direction: String(args.direction ?? prev?.direction ?? 'download') === 'upload' ? 'upload' : 'download',
            state: this.#stateFor(id || prev?.id || stamp, stateOf(args.state)),
            loaded: Number(args.loaded ?? 0),
            total: Number(args.total ?? prev?.total ?? 0),
            transport: String(args.transport ?? prev?.transport ?? ''),
            peer: String(args.peer ?? prev?.peer ?? ''),
            url: String(args.url ?? prev?.url ?? ''),
            error: String(args.error ?? ''),
            localpath: String(args.localpath ?? prev?.localpath ?? ''),
        };
        this.#state = { ...this.#state, [row]: t };
        this.onChange(this.#state);
    }

    /** An update's state, an accepted transfer's `offered` read as `active`. */
    #stateFor(id: number, state: DirectTransfer['state']): DirectTransfer['state'] {
        return state === 'offered' && this.#accepted.has(id) ? 'active' : state;
    }

    /**
     * Take an offered file. The row turns to its progress at once, at
     * nothing yet, while the transport is stood up: the buttons go, and a
     * second press cannot send a second accept.
     */
    accept(key: MsgKey): void {
        const t = this.get(key);
        if (!t || t.state !== 'offered') return;
        this.api.fileAccept(t.acc, t.id);
        this.#accepted.add(t.id);
        this.#state = { ...this.#state, [t.message]: { ...t, state: 'active', loaded: 0 } };
        this.onChange(this.#state);
    }

    /** Refuse an offered file; the row then says "Declined". */
    decline(key: MsgKey): void {
        const t = this.get(key);
        if (!t || t.state !== 'offered') return;
        this.api.fileDecline(t.acc, t.id);
        // The backend answers with an `idle` update too; this keeps the
        // buttons from being pressed twice while it does.
        this.#state = { ...this.#state, [t.message]: { ...t, state: 'idle' } };
        this.onChange(this.#state);
    }

    /** Stop one in flight, either way. */
    cancel(key: MsgKey, ts = 0): void {
        // An upload's transfer is told by the row's stamp (its id is the
        // timestamp), while a row with an id is keyed by that: either.
        const t = this.get(key) ?? (ts ? this.get(`@${ts}`) : undefined);
        // An album's upload between two files: the one told of is done, the next goes under the same id.
        const between = t?.state === 'done' && t.direction === 'upload' && t.transport === 'http';
        if (!t || (t.state !== 'active' && t.state !== 'offered' && !between)) return;
        this.api.fileCancel(t.acc, t.id);
    }

    /** Forget everything: the account changed. */
    clear(): void {
        this.#state = {};
        this.#rows.clear();
        this.#accepted.clear();
        this.onChange(this.#state);
    }
}
