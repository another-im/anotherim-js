import type { JsonValue } from '../protocol/frames.js';
import type { MtprotoChatInfo, MtprotoDevice, MtprotoKey } from '../protocol/generated/api.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';
import { t, tn } from '../i18n/index.js';
import { Observable } from './observable.js';
import { mtprotoEnabled, preservesHistory } from './preferences.js';
import { reason } from './reason.js';
import { onStoreOpen, type Store } from './store.js';
import { typing } from './typing.js';

/**
 * Telegram secret chats (libtacky's `mtproto` module; the design's §3.3 and
 * §5, the user, 2026-10-25: "Let's implement telegram secret chats"): a
 * Telegram contact's end-to-end encrypted chat, its key agreed and kept on
 * this device, the gateway carrying ciphertext. A chat is a chat-list row of
 * its own (`kind` `mtproto`) beside the contact's, its JID
 * `<peer>@<gateway>/e2e-<chat id>`, its `peer` the contact; one device of
 * ours owns it, as in Telegram.
 *
 * This controller holds what the views read beyond the row: each chat's
 * state with its timer, owner and key (from `mtproto <State>` and `mtproto
 * state`), the chats other devices of ours own (`mtproto chats`), and the
 * actions -- start, accept, decline, end, delete, clear, the timer, the key.
 * The peer's typing (`<Typing>`, Telegram's has no stop) goes to the typing
 * controller as a pulse; errors and screenshots are toasts; the offline
 * nudge is the notifications' (state/notifications.ts).
 *
 * The same rows, events and verbs carry the direct mode (libtacky 1.1.5,
 * urn:tacky:mtproto-direct:0, experimental; the user, 2026-10-26: "telegram
 * secret chats between two XMPP contacts - why not?"): a "Telegram-style
 * secret chat" with one device of an ordinary contact's, no gateway between,
 * its JID `<contact>/mtproto-<n>` and its row's `mtproto_direct` set. It
 * starts only when the user asks (`startDirect`, which asks which device
 * when there are several), carries text alone (libtacky refuses files
 * there), and is unverified until the user compares the key's picture with
 * the peer and says so (`verify`): no blind trust.
 */

export type MtprotoChatState = 'requested' | 'offered' | 'ready' | 'ended' | 'elsewhere';

export interface MtprotoInfo {
    state: MtprotoChatState | '';
    /** The self-destruct timer, seconds; 0 off. */
    ttl: number;
    /** The device of ours that owns the chat (a resource). */
    owner: string;
    /** On `ended`: why (`peer`, `owner`, `gateway`, ...). */
    reason: string;
    /** The five emoji of the key, space-separated; '' before `ready`. */
    emoji: string;
    /** A direct chat between two XMPP devices, not a gateway's. */
    direct: boolean;
    /** A direct chat's peer device, its full JID; '' for a gateway's or while unknown. */
    device: string;
    /** The user compared the key with the peer and marked it verified. */
    verified: boolean;
}

/** The self-destruct timers Telegram offers (design §1.6), in seconds; 0 is off. */
export const TTL_CHOICES: readonly number[] = [0, 5, 10, 30, 60, 3600, 86400, 604800];

/** How long a peer's typing lasts with nothing after it: Telegram's clients say it again every five seconds. */
export const MTPROTO_TYPING_MS = 6_000;

/** Telegram Android's identicon colours (IdenticonDrawable), by a cell's two bits. */
export const IDENTICON_COLORS: readonly string[] = ['#ffffff', '#d5e6f3', '#2d5775', '#2f99c9'];

/** Whether the row is a Telegram secret chat. */
export function isMtproto(c: Pick<ChatEntry, 'kind'> | null | undefined): boolean {
    return c?.kind === 'mtproto';
}

/**
 * Whether the row is a direct (Telegram-style) secret chat with an XMPP
 * contact's device: the row says so, or its JID has the direct form.
 */
export function isMtprotoDirect(c: Pick<ChatEntry, 'kind' | 'jid' | 'mtproto_direct'> | null | undefined): boolean {
    if (!c || c.kind !== 'mtproto') return false;
    return c.mtproto_direct === true || /\/mtproto-\d+$/.test(c.jid);
}

/** The device a direct chat lives on, for "on <device>": the row's resource of it. */
export function mtprotoDevice(c: Pick<ChatEntry, 'mtproto_device'>, info?: Pick<MtprotoInfo, 'device'>): string {
    if (c.mtproto_device) return c.mtproto_device;
    const full = info?.device ?? '';
    const slash = full.indexOf('/');
    return slash < 0 ? '' : full.slice(slash + 1);
}

/** A Telegram secret chat's contact: its `peer`, else the bare part of its JID. */
export function mtprotoPeer(c: Pick<ChatEntry, 'jid' | 'peer'>): string {
    return c.peer || c.jid.split('/')[0] || c.jid;
}

/**
 * The identicon's cells, row by row, as Telegram Android draws a 36-byte
 * key hash: 12 x 12, each cell two bits of the hash read from the low bits
 * of each byte up (`(data[bit / 8] >> (bit % 8)) & 3`), its value 0..3 the
 * index of its colour in IDENTICON_COLORS.
 */
export function identiconCells(hash: Uint8Array): number[] {
    const cells: number[] = [];
    for (let i = 0; i < 144; i++) {
        const bit = i * 2;
        cells.push(((hash[bit >> 3] ?? 0) >> (bit & 7)) & 3);
    }
    return cells;
}

/** Bytes from base64, '' for none. */
export function fromB64(b64: string): Uint8Array {
    try {
        const s = atob(b64 || '');
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
    } catch {
        return new Uint8Array(0);
    }
}

/** A timer's length in words: "Off", "5 seconds", "1 minute", "1 week". */
export function ttlLabel(seconds: number): string {
    if (!seconds) return t('Off');
    if (seconds % 604800 === 0) return tn('{n} week', '{n} weeks', seconds / 604800);
    if (seconds % 86400 === 0) return tn('{n} day', '{n} days', seconds / 86400);
    if (seconds % 3600 === 0) return tn('{n} hour', '{n} hours', seconds / 3600);
    if (seconds % 60 === 0) return tn('{n} minute', '{n} minutes', seconds / 60);
    return tn('{n} second', '{n} seconds', seconds);
}

/** The timer in a few characters, for the bar's button and a bubble: "5s", "1m", "1h", "1d", "1w". */
export function ttlShort(seconds: number): string {
    if (seconds <= 0) return '';
    if (seconds % 604800 === 0) return t('{n}w', { n: seconds / 604800 });
    if (seconds % 86400 === 0) return t('{n}d', { n: seconds / 86400 });
    if (seconds % 3600 === 0) return t('{n}h', { n: seconds / 3600 });
    if (seconds % 60 === 0) return t('{n}m', { n: seconds / 60 });
    return t('{n}s', { n: seconds });
}

/** What is left of a running timer, "0:07", "4:59", "23:59:01", "6d". */
export function ttlLeft(ms: number): string {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s >= 86400) return t('{n}d', { n: Math.floor(s / 86400) });
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Actions a Telegram secret chat does not have: refused here with a line, never sent in clear. */
export type Refused = 'edit' | 'react' | 'forward' | 'file' | 'other';

/** The one-line note for a refused action. */
export function refusalText(what: Refused): string {
    switch (what) {
        case 'edit':
            return t('Messages in a Telegram secret chat cannot be edited');
        case 'react':
            return t('A Telegram secret chat has no reactions');
        case 'forward':
            return t('Messages cannot be forwarded into or out of a Telegram secret chat');
        case 'file':
            return t('A Telegram-style secret chat carries text only for now');
        default:
            return t('A Telegram secret chat cannot do this');
    }
}

/** A chat's state in words, for the bar and the list row; `direct` for a Telegram-style one with an XMPP contact. */
export function stateText(state: string, name: string, owner = '', direct = false, why = ''): string {
    switch (state) {
        case 'requested':
            return t('Waiting for {name} to accept', { name });
        case 'offered':
            return direct ? t('{name} invites you to a Telegram-style secret chat', { name }) : t('{name} invites you to a Telegram secret chat', { name });
        case 'ready':
            return t('End-to-end encrypted');
        case 'ended':
            return direct && why === 'lost' ? t('Ended: their device no longer has this chat') : t('Secret chat ended');
        case 'elsewhere':
            return owner ? t('Telegram secret chat on {device}', { device: owner }) : t('On another device of yours');
        default:
            return '';
    }
}

const EMPTY: MtprotoInfo = { state: '', ttl: 0, owner: '', reason: '', emoji: '', direct: false, device: '', verified: false };

/** A device's presence in words, for the device picker. */
export function showText(show: string): string {
    switch (show) {
        case 'chat':
            return t('Free to chat');
        case 'away':
            return t('Away');
        case 'xa':
            return t('Extended away');
        case 'dnd':
            return t('Do not disturb');
        default:
            return t('Online');
    }
}

function key(acc: string, chat: string): string {
    return `${acc}\n${chat}`;
}

/** The key's emoji as the wire gives them (a list), space-separated. */
function emojiText(v: unknown): string {
    return Array.isArray(v) ? v.map(String).join(' ') : str(v);
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function asState(v: unknown): MtprotoChatState | '' {
    const s = str(v);
    return s === 'requested' || s === 'offered' || s === 'ready' || s === 'ended' || s === 'elsewhere' ? s : '';
}

export class Mtproto extends Observable {
    #store: Store;
    #info = new Map<string, MtprotoInfo>();
    #asked = new Set<string>();
    /** `mtproto chats` per account, this device's and the others'. */
    #chats = new Map<string, MtprotoChatInfo[]>();
    #chatsAsked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (name: string, fn: (args: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`]) store.backend.on('mtproto', n, fn);
        };
        on('State', (a) => {
            const acc = str(a.acc);
            const chat = str(a.chat);
            if (!acc || !chat) return;
            const was = this.#info.get(key(acc, chat)) ?? EMPTY;
            this.#set(acc, chat, {
                state: asState(a.state),
                ttl: Number(a.ttl ?? 0) || 0,
                owner: str(a.owner),
                reason: str(a.reason),
                emoji: emojiText(a.emoji),
                direct: a.direct === true || was.direct,
                device: was.device,
                verified: a.verified === undefined ? was.verified : a.verified === true,
            });
            // Where the chats are listed, the list moves with it.
            if (this.#chats.has(acc)) this.#loadChats(acc);
        });
        on('Request', (a) => {
            const acc = str(a.acc);
            const chat = str(a.chat);
            if (!acc || !chat) return;
            const direct = a.direct === true;
            this.#set(acc, chat, { ...this.info(acc, chat), state: 'offered', direct, device: direct ? str(a.device) : '' });
        });
        on('Typing', (a) => {
            const acc = str(a.acc);
            const chat = str(a.chat);
            if (acc && chat) typing(store).pulse(acc, chat, MTPROTO_TYPING_MS);
        });
        on('Error', (a) => {
            const text = str(a.text);
            if (text) store.ui.toast(t('Telegram secret chat: {reason}', { reason: text }), 5000);
        });
        on('Screenshot', (a) => {
            const acc = str(a.acc);
            const chat = str(a.chat);
            const row = store.state.chats.find((c) => sameChat(c, acc, chat));
            store.ui.toast(t('{name} took a screenshot of the secret chat', { name: row?.name || mtprotoPeer({ jid: chat }) }), 5000);
        });
        store.onConnected((acc) => {
            for (const k of [...this.#asked]) if (k.startsWith(`${acc}\n`)) this.#asked.delete(k);
            this.#chatsAsked.delete(acc);
        });
    }

    /** A chat's state as far as is known: the events', else its row's, its `mtproto state` asked once. */
    info(acc: string, chat: string): MtprotoInfo {
        const k = key(acc, chat);
        const known = this.#info.get(k);
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, chat));
        if (!known && !this.#asked.has(k)) {
            this.#asked.add(k);
            this.#read(acc, chat);
        }
        const base: MtprotoInfo = known ?? EMPTY;
        // What the module said last (<State>, `mtproto state`, an answer)
        // first, the row's word while it has said nothing.
        return {
            ...base,
            state: base.state || asState(row?.mtproto_state),
            owner: base.owner || row?.mtproto_owner || '',
            direct: base.direct || row?.mtproto_direct === true,
            verified: known ? base.verified : row?.mtproto_verified === true,
        };
    }

    /**
     * Whether a Telegram secret chat can be started with this contact: their
     * gateway relays them, and Expert settings' "Telegram secret chats" is on
     * (`mtproto_enabled`; the rows' word is only redrawn with the row).
     */
    capable(acc: string, jid: string): boolean {
        if (!mtprotoEnabled(this.#store.settings)) return false;
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
        return !!row && !isMtproto(row) && !row.groupchat && row.mtproto_capable === true;
    }

    /**
     * Whether a Telegram-style secret chat can be started with this contact:
     * an ordinary contact (no gateway's user) with a device online that
     * speaks the direct mode, as libtacky's row says, while MTProto secret
     * chats are on (`mtproto_enabled`).
     */
    directCapable(acc: string, jid: string): boolean {
        if (!mtprotoEnabled(this.#store.settings)) return false;
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
        return !!row && !isMtproto(row) && !row.groupchat && row.mtproto_direct_capable === true;
    }

    /** The contact's online devices that speak the direct mode, best first (`mtproto devices`). */
    async devices(acc: string, jid: string): Promise<MtprotoDevice[]> {
        const list = await this.#store.backend.request<MtprotoDevice[]>('mtproto', 'devices', { acc, jid: jid.split('/')[0] || jid });
        return Array.isArray(list) ? list : [];
    }

    /**
     * Start a Telegram-style secret chat with a contact, only ever on the
     * user's word: with one capable device online it starts at once, with
     * several OTR's picker asks which (sheet `secret-start`, protocol
     * `mtproto`), with
     * none the user is told. Nothing is trusted by starting it.
     */
    async startDirect(acc: string, jid: string): Promise<void> {
        const contact = jid.split('/')[0] || jid;
        let devices: MtprotoDevice[];
        try {
            devices = await this.devices(acc, contact);
        } catch (err) {
            this.#store.ui.toast(t('Could not start a Telegram-style secret chat: {reason}', { reason: reason(err) }), 5000);
            return;
        }
        if (devices.length === 0) {
            this.#store.ui.toast(t('No device of theirs that can take a Telegram-style secret chat is online.'), 5000);
            return;
        }
        if (devices.length === 1) {
            await this.start(acc, devices[0]!.jid, true);
            return;
        }
        const notes: Record<string, string> = {};
        for (const d of devices) notes[d.jid] = [d.client, showText(d.show)].filter(Boolean).join(' · ');
        this.#store.ui.open('secret-start', { acc, jid: contact, protocol: 'mtproto', devices: devices.map((d) => d.jid), notes });
    }

    /** Mark the key compared with the peer (or take it back); the row and the bar follow `<State>`. */
    async verify(acc: string, chat: string, verified: boolean): Promise<void> {
        const was = this.info(acc, chat);
        this.#set(acc, chat, { ...was, verified });
        try {
            await this.#store.backend.request('mtproto', 'verify', { acc, chat, verified });
        } catch (err) {
            this.#set(acc, chat, was);
            this.#store.ui.toast(t('Could not change the verification: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** The account's Telegram secret chats with a contact that another device of ours owns. */
    elsewhere(acc: string, peer: string): MtprotoChatInfo[] {
        if (!this.#chatsAsked.has(acc)) {
            this.#chatsAsked.add(acc);
            this.#loadChats(acc);
        }
        return (this.#chats.get(acc) ?? []).filter((c) => c.peer === peer && c.state === 'elsewhere');
    }

    /** Start one with a contact (a device's full JID for a direct one), and open it. */
    async start(acc: string, peer: string, direct = false): Promise<string> {
        try {
            const chat = String(await this.#store.backend.request<string>('mtproto', 'start', { acc, jid: peer }));
            if (chat && direct) this.#set(acc, chat, { ...this.info(acc, chat), direct: true, device: peer.includes('/') ? peer : '' });
            if (chat) await this.#store.openChat(chat, acc);
            return chat;
        } catch (err) {
            const why = reason(err);
            this.#store.ui.toast(
                direct
                    ? t('Could not start a Telegram-style secret chat: {reason}', { reason: why })
                    : t('Could not start a Telegram secret chat: {reason}', { reason: why }),
                5000,
            );
            return '';
        }
    }

    /** Accept an offer, and open the chat. */
    async accept(acc: string, chat: string): Promise<void> {
        try {
            await this.#store.backend.request('mtproto', 'accept', { acc, chat });
            this.#set(acc, chat, { ...this.info(acc, chat), state: 'ready' });
            await this.#store.openChat(chat, acc);
        } catch (err) {
            this.#store.ui.toast(t('Could not accept the secret chat: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** Decline an offer: its row goes, and its pane if it was open. */
    async decline(acc: string, chat: string): Promise<void> {
        try {
            await this.#store.backend.request('mtproto', 'decline', { acc, chat });
            this.#closeIfOpen(acc, chat);
        } catch (err) {
            this.#store.ui.toast(t('Could not decline the secret chat: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** End the chat, asked first: the history stays here, the chat is over on both sides. */
    async end(acc: string, chat: string, name: string): Promise<void> {
        const ok = await this.#store.ui.confirm({
            title: t('End the secret chat with {name}?', { name }),
            text: t('Nothing more can be sent or received in it. Its messages stay on this device.'),
            confirm: t('End chat'),
            danger: true,
        });
        if (!ok) return;
        await this.#act('end', acc, chat);
    }

    /** Delete the chat and its history on both sides, asked first. */
    async forget(acc: string, chat: string, name: string): Promise<void> {
        const ok = await this.#store.ui.confirm({
            title: t('Delete the secret chat with {name}?', { name }),
            // Kept here only while preserve_history is on (the audit of 2026-10-27, U8).
            text: preservesHistory(this.#store.settings)
                ? t('The chat ends and its messages are deleted on {name}\'s side. Here they are cleared from the chat but kept on this device.', { name })
                : t('The chat ends and its messages are deleted on {name}\'s side and on this device too.', { name }),
            confirm: t('Delete'),
            danger: true,
        });
        if (!ok) return;
        if (await this.#act('forget', acc, chat)) this.#closeIfOpen(acc, chat);
    }

    /** Clear the history on both sides, asked first. */
    async clearHistory(acc: string, chat: string): Promise<void> {
        const ok = await this.#store.ui.confirm({
            title: t('Clear the history?'),
            text: preservesHistory(this.#store.settings)
                ? t('The messages are deleted on the other side. Here they are cleared from the chat but kept on this device.')
                : t('The messages are deleted on the other side and on this device too.'),
            confirm: t('Clear history'),
            danger: true,
        });
        if (!ok) return;
        await this.#act('clear_history', acc, chat);
    }

    /** Set the self-destruct timer; 0 off. */
    async setTtl(acc: string, chat: string, seconds: number): Promise<void> {
        const was = this.info(acc, chat);
        this.#set(acc, chat, { ...was, ttl: seconds });
        try {
            await this.#store.backend.request('mtproto', 'set_ttl', { acc, chat, seconds });
        } catch (err) {
            this.#set(acc, chat, was);
            this.#store.ui.toast(t('Could not set the timer: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** The key's picture, hex and emoji, to compare with the peer's Telegram. */
    fingerprint(acc: string, chat: string): Promise<MtprotoKey> {
        return this.#store.backend.request<MtprotoKey>('mtproto', 'fingerprint', { acc, chat });
    }

    /** Pick the timer from Telegram's choices, from a menu at `at`. */
    ttlMenu(acc: string, chat: string, at: { x: number; y: number }): void {
        const now = this.info(acc, chat).ttl;
        this.#store.ui.menu({
            x: at.x,
            y: at.y,
            title: t('Self-destruct timer'),
            subtitle: t('This long after a message is read, the other side deletes it and here it reads “Message disappeared”.'),
            items: TTL_CHOICES.map((s) => ({
                label: ttlLabel(s),
                icon: s ? 'timer' : 'close',
                checked: s === now,
                run: () => void this.setTtl(acc, chat, s),
            })),
        });
    }

    /** Say a refused action, as the composer's one-line note. */
    refuse(what: Refused): void {
        this.#store.ui.toast(refusalText(what), 3500);
    }

    async #act(method: string, acc: string, chat: string): Promise<boolean> {
        try {
            await this.#store.backend.request('mtproto', method, { acc, chat });
            return true;
        } catch (err) {
            this.#store.ui.toast(reason(err), 5000);
            return false;
        }
    }

    #closeIfOpen(acc: string, chat: string): void {
        const st = this.#store.state;
        if (st.openChat === chat && st.activeAccount === acc) this.#store.closeChat();
    }

    #read(acc: string, chat: string): void {
        let p: Promise<Record<string, JsonValue>>;
        try {
            p = this.#store.backend.request<Record<string, JsonValue>>('mtproto', 'state', { acc, chat });
        } catch {
            return;
        }
        p.then(
            (r) => {
                if (this.#info.has(key(acc, chat))) return;
                this.#set(acc, chat, {
                    state: asState(r?.state),
                    ttl: Number(r?.ttl ?? 0) || 0,
                    owner: str(r?.owner),
                    reason: str(r?.reason),
                    emoji: emojiText(r?.emoji),
                    direct: r?.direct === true,
                    device: str(r?.device),
                    verified: r?.verified === true,
                });
            },
            () => {},
        );
    }

    #loadChats(acc: string): void {
        let p: Promise<MtprotoChatInfo[]>;
        try {
            p = this.#store.backend.request<MtprotoChatInfo[]>('mtproto', 'chats', { acc });
        } catch {
            return;
        }
        p.then(
            (list) => {
                this.#chats.set(acc, Array.isArray(list) ? list : []);
                this.changed();
            },
            () => {},
        );
    }

    #set(acc: string, chat: string, info: MtprotoInfo): void {
        this.#info.set(key(acc, chat), info);
        this.changed();
    }
}

export function mtproto(store: Store): Mtproto {
    return store.feature('mtproto', (s) => new Mtproto(s));
}

// Listening from the start: an offer or a typing peer before any view asked.
onStoreOpen((store) => void mtproto(store));

/** What a Telegram-style secret chat's lock says: whether the user compared the key. */
export function directLockLabel(verified: boolean): string {
    return verified ? t('Telegram-style secret chat, key verified') : t('Telegram-style secret chat, key not verified');
}
