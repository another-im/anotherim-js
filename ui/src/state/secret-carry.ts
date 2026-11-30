import { tclDict, tclList } from '../protocol/tcl-list.js';
import { attachDraftSync, SECRET_DRAFTS } from './draft-sync.js';
import { drafts } from './drafts.js';
import { pins, SECRET_PINS } from './pins.js';
import { isSecretChatJid } from './secret-chat.js';
import { onStoreOpen, type Store } from './store.js';

/*
 * A secret chat's draft and pinned messages from libtacky 1.2 (app 0.8),
 * moved once into this app's own place for them (FR13 D1, libtacky
 * b9e60a307). libtacky 1.2 kept every chat's draft and pins in the
 * account's settings; 1.3's one-time cleanup carries the other chats' into
 * the sync store, which every device reads, and leaves a secret chat's (an
 * OTR chat, a Telegram secret chat of version 1) where they were, on this
 * device only:
 *
 *  - `draft:<chat>`: a Tcl list {TS_µs TEXT};
 *  - `draft_cleared:<chat>`: TS_µs, the draft's clear (newer than its TS:
 *    no draft);
 *  - `chatsync_pins`: a Tcl dict, chat -> {{id ID at SECS} ...}, and
 *    `chatsync_pins_ts` beside it.
 *
 * Here they go into the installation settings the app keeps secret chats'
 * drafts and pins in (SECRET_DRAFTS, SECRET_PINS), a chat's only when the
 * app has none of its own for it, and the account settings are then
 * cleared (`setting set -acc A -key K -value ""`), which makes the move
 * happen once. Only a chat the app knows as secret is taken: once the
 * account's chat list has been read, an OTR chat by its row, a Telegram
 * one by its JID too; any other key is left alone.
 */

/** What 1.2 left for one chat. */
export interface Carried12 {
    /** The draft's words, '' for none (or one cleared since). */
    text: string;
    /** The draft's stamp, µs as 1.2 wrote it ('' for none). */
    ts: string;
    /** The pinned messages, oldest first as 1.2 kept them. */
    pins: Array<{ id: string; at: number }>;
}

/** 1.2's draft:<chat>, draft_cleared:<chat> and chatsync_pins read per chat (keys and their values). */
export function read12(values: Record<string, string>): Map<string, Carried12> {
    const out = new Map<string, Carried12>();
    const of = (chat: string) => {
        let c = out.get(chat);
        if (!c) out.set(chat, (c = { text: '', ts: '', pins: [] }));
        return c;
    };
    for (const [k, v] of Object.entries(values)) {
        const m = /^draft:(.+)$/.exec(k);
        if (!m || !v) continue;
        const l = tclList(v);
        if (!l || l.length !== 2 || !/^\d+$/.test(l[0]!) || !l[1]) continue;
        const cleared = values[`draft_cleared:${m[1]}`] ?? '';
        if (/^\d+$/.test(cleared) && BigInt(cleared) >= BigInt(l[0]!)) continue;
        Object.assign(of(m[1]!), { text: l[1], ts: l[0] });
    }
    for (const [chat, list] of tclDict(values.chatsync_pins ?? '') ?? []) {
        for (const p of tclList(list) ?? []) {
            const d = new Map(tclDict(p) ?? []);
            const id = d.get('id') ?? '';
            if (!id) continue;
            const at = Number(d.get('at') ?? 0);
            of(chat).pins.push({ id, at: Number.isFinite(at) && at > 0 ? at : 0 });
        }
    }
    return out;
}

function json(raw: string): Record<string, unknown> {
    if (!raw) return {};
    try {
        const o = JSON.parse(raw) as unknown;
        return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** The 1.2 keys an account still has: `setting list -acc`, else the ones its secret chats would have. */
async function keysOf(store: Store, acc: string): Promise<string[]> {
    try {
        const keys = await store.backend.request<unknown>('setting', 'list', { acc });
        if (Array.isArray(keys)) return keys.filter((k): k is string => typeof k === 'string');
    } catch {
        // Asked by name below.
    }
    const chats = store.state.chats.filter((c) => (c.kind === 'secret' || c.kind === 'mtproto') && (!c.acc || c.acc === acc)).map((c) => c.jid);
    return ['chatsync_pins', 'chatsync_pins_ts', ...chats.flatMap((j) => [`draft:${j}`, `draft_cleared:${j}`])];
}

/**
 * Move `acc`'s secret chats' 1.2 drafts and pins (see the head of this
 * file); resolves to how many chats were taken. Nothing is cleared that
 * was not written first.
 */
export async function carrySecret12(store: Store, acc: string): Promise<number> {
    const keys = (await keysOf(store, acc)).filter((k) => /^draft(?:_cleared)?:./.test(k) || k === 'chatsync_pins' || k === 'chatsync_pins_ts');
    if (!keys.length) return 0;
    const values = await store.backend.request<Record<string, string> | null>('setting', 'get_many', { acc, keys });
    if (!values || typeof values !== 'object') return 0;
    const present = keys.filter((k) => typeof values[k] === 'string' && values[k] !== '');
    if (!present.length) return 0;
    const secret = (jid: string) => isSecretChatJid(store.state.chats, acc, jid);
    const found = [...read12(values)].filter(([jid]) => secret(jid));
    const [draftsRaw, pinsRaw] = await Promise.all([store.settings.read(SECRET_DRAFTS), store.settings.read(SECRET_PINS)]);
    const sd = json(draftsRaw);
    const sp = json(pinsRaw);
    const told: Array<[string, Carried12]> = [];
    for (const [jid, c] of found) {
        const k = `${acc}\u001f${jid}`;
        let took = false;
        if (c.text && typeof sd[k] !== 'string') {
            sd[k] = c.text;
            took = true;
        }
        if (c.pins.length && !Array.isArray(sp[k])) {
            sp[k] = c.pins.map((p) => ({ id: p.id, at: p.at }));
            took = true;
        }
        if (took) told.push([jid, c]);
    }
    if (told.length) {
        store.settings.set(SECRET_DRAFTS, JSON.stringify(sd));
        store.settings.set(SECRET_PINS, JSON.stringify(sp));
    }
    // Written (or this device had its own already): the 1.2 keys of the secret chats go.
    const mine = (k: string) => {
        const m = /^draft(?:_cleared)?:(.+)$/.exec(k);
        return m ? secret(m[1]!) : false;
    };
    const clear = present.filter((k) => mine(k));
    // chatsync_pins holds the secret chats' pins alone after 1.3's cleanup: cleared once every chat in it was secret.
    const pinChats = (tclDict(values.chatsync_pins ?? '') ?? []).map(([chat]) => chat);
    if (pinChats.every((chat) => secret(chat))) clear.push(...present.filter((k) => k === 'chatsync_pins' || k === 'chatsync_pins_ts'));
    for (const key of clear) store.api.wire.setting.set({ acc, key, value: '' });
    // Shown at once: the chat's draft in its field, its pins on its bar.
    const sync = attachDraftSync(store, drafts(store));
    const p = pins(store);
    for (const [jid, c] of told) {
        if (c.text) sync.secretCarried(acc, jid, c.text, c.ts);
        if (c.pins.length) p.secretCarried(acc, jid);
    }
    return told.length;
}

/** Each account's move, once its chat list has been read, once a session. */
export function attachSecretCarry(store: Store): void {
    const done = new Set<string>();
    const run = () => {
        for (const acc of store.state.chatsListed) {
            if (done.has(acc)) continue;
            done.add(acc);
            // Not asked again this session on a failure: the keys stay, and the next start tries.
            carrySecret12(store, acc).catch(() => undefined);
        }
    };
    store.subscribe(run);
    run();
}

onStoreOpen((store) => attachSecretCarry(store));
