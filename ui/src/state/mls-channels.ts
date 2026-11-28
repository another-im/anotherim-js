import type { JsonValue } from '../protocol/frames.js';
import type { ChatEntry, Message } from '../protocol/model.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { FEATURE_NAMES, MLS1_NS, MLS_API, serviceAtFault, chatIsMls, isConflict, missingOf, requiresMls, requiresOf, type MlsChannelDevice, type MlsChannelStatus, type MlsVoiceKeys } from '../protocol/mls-channel.js';
import { MM_ELSEWHERE, MM_NS, channelOfRow, chatIsMegolm, type MegolmChannel } from '../protocol/mux-megolm.js';
import { t } from '../i18n/index.js';
import { megolmChannels } from './megolm-channels.js';
import { mux } from './mux.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';

/*
 * MLS channels for the page (https://ns.another.im/mls/1 over libtacky's
 * mls module; the names are protocol/mls-channel.ts's alone): whether the
 * build carries MLS, each channel's state and devices, the verbs -- join
 * by external commit (a `conflict` tried again without a word), leave,
 * turn it on for a channel, report an unvouched device, the owner's
 * history setting. Read when first
 * asked; the status event keeps it current.
 */

/** How many times a join that lost its epoch race is tried again before it is said. */
export const JOIN_RETRIES = 3;

/** What the page draws for a channel: the libtacky state, and `unsupported` where this build has no MLS. */
export type MlsView = 'off' | 'unsupported' | 'none' | 'joining' | 'verifying' | 'ready' | 'untrusted' | 'compromised' | 'refused' | 'locked' | 'removed' | 'left' | 'failed';

interface Account {
    available?: boolean;
    asking: Set<string>;
    status: Map<string, MlsChannelStatus>;
    members: Map<string, MlsChannelDevice[]>;
    voice: Map<string, MlsVoiceKeys>;
    /** Joins on their way, so a second tap does not start another. */
    joining: Map<string, Promise<string>>;
}

export class MlsChannels extends Observable {
    #store: Store;
    #accounts = new Map<string, Account>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on(MLS_API.module, MLS_API.event, (a: Record<string, JsonValue>) => {
            const s = this.#account(String(a.acc ?? ''));
            const k = low(String(a.jid ?? ''));
            if (!k) return;
            const { acc: _acc, jid: _jid, ...rest } = a;
            const was = s.status.get(k);
            const now = rest as unknown as MlsChannelStatus;
            if ((now.state === 'failed' || now.state === 'compromised') && (was?.state !== now.state || was?.error !== now.error))
                this.#log(`mls ${k}: ${now.state}${now.error ? `: ${now.error}` : ''}`);
            s.status.set(k, { ...(was ?? { state: 'off' }), ...now });
            // The devices (and a voice channel's keys) changed with the epoch: read again when next asked.
            s.members.delete(k);
            s.voice.delete(k);
            this.changed();
        });
        // A voice channel's keys have no event of their own: asked again at every call <State>.
        store.backend.on('groupcall', 'State', (a: Record<string, JsonValue>) => {
            if (String(a.kind ?? '') !== 'muxvoice' || String(a.e2ee ?? '') !== 'mls') return;
            const s = this.#accounts.get(String(a.acc ?? ''));
            if (s?.voice.delete(low(String(a.jid ?? '')))) this.changed();
        });
        store.backend.on('conn', 'State', (a: Record<string, JsonValue>) => {
            if (a.state !== 'connected') return;
            const s = this.#accounts.get(String(a.acc ?? ''));
            if (!s) return;
            s.status.clear();
            s.members.clear();
            this.changed();
        });
    }

    /** A failure into the app's log (libtacky's file, at warning: the default level shows it). */
    #log(text: string): void {
        try {
            this.#store.api.logWrite('warning', text);
        } catch {
            /* no log in this host */
        }
    }

    #account(acc: string): Account {
        let s = this.#accounts.get(acc);
        if (!s) {
            s = { asking: new Set(), status: new Map(), members: new Map(), voice: new Map(), joining: new Map() };
            this.#accounts.set(acc, s);
        }
        return s;
    }

    #ask<T>(method: string, args: Record<string, JsonValue>): Promise<T> {
        return this.#store.backend.request<T>(MLS_API.module, method, args);
    }

    /** Read once per key while nothing holds it; `put` keeps the answer. */
    #read<T>(acc: string, key: string, method: string, args: Record<string, JsonValue>, put: (v: T) => void, fail?: () => void): void {
        const s = this.#account(acc);
        if (!acc || s.asking.has(key)) return;
        s.asking.add(key);
        this.#ask<T>(method, { acc, ...args })
            .then(put)
            .catch(() => fail?.())
            .finally(() => {
                s.asking.delete(key);
                this.changed();
            });
    }

    /** Whether this build carries MLS; undefined until read. */
    available(acc: string): boolean | undefined {
        const s = this.#account(acc);
        if (s.available === undefined) this.#read<boolean>(acc, 'available', MLS_API.available, {}, (v) => void (s.available = v === true), () => void (s.available = false));
        return s.available;
    }

    /**
     * Whether a channel is MLS, as the row or the room's channel list says;
     * never in a build without MLS (the app's, since 2026-11-28: a MUX
     * channel is an OMEMO room, one the service has moved off MLS too).
     */
    isMls(acc: string, chat: ChatEntry | string | undefined): boolean {
        if (!chat || this.available(acc) === false) return false;
        if (typeof chat !== 'string') {
            if (chatIsMls(chat)) return true;
            if (!chat.mux_room) return false;
            return requiresMls(mux(this.#store).channel(acc, chat.mux_room, chat.jid));
        }
        const row = this.#row(acc, chat);
        if (row) return this.isMls(acc, row);
        return this.#account(acc).status.get(low(chat))?.state !== undefined && this.#account(acc).status.get(low(chat))?.state !== 'off';
    }

    /**
     * What a channel requires that this build lacks (the row's `requires`,
     * else the room's channel list's): an unknown feature always, MLS where
     * the build carries none. Empty for a channel this app can open.
     */
    missing(acc: string, c: ChatEntry | { jid: string; requires?: string[]; room?: string } | undefined): string[] {
        if (!c) return [];
        let req = requiresOf(c);
        // A row, or a ghost of the room's list: the listed channel (a Megolm row's is its mux_channel).
        const room = (c as ChatEntry).mux_room ?? (c as { room?: string }).room;
        const listed = room ? mux(this.#store).channel(acc, room, channelOfRow(c)) : undefined;
        if (!req.length) req = requiresOf(listed);
        if (!req.length) return [];
        const out = missingOf(
            req.filter((ns) => ns !== MM_NS),
            req.includes(MLS1_NS) ? this.available(acc) : true,
        );
        // A Megolm channel: this device's Matrix device and its room's server (state/megolm-channels.ts); its row is proof enough.
        if (req.includes(MM_NS) && !chatIsMegolm(c as ChatEntry)) out.push(...megolmChannels(this.#store).missing(acc, { ...(listed ?? {}), ...c, ...(listed ? { jid: listed.jid } : {}) } as MegolmChannel));
        return out;
    }

    #row(acc: string, jid: string): ChatEntry | undefined {
        const k = low(jid);
        const st = this.#store.state;
        return st.chats.find((c) => c.groupchat && low(c.jid) === k && chatAcc(c, st.activeAccount) === acc);
    }

    /** A channel's status as libtacky reports it; null until read. */
    status(acc: string, jid: string): MlsChannelStatus | null {
        const s = this.#account(acc);
        const k = low(jid);
        const have = s.status.get(k);
        if (!have) this.#read<MlsChannelStatus>(acc, `s ${k}`, MLS_API.status, { jid: k }, (v) => void (v && typeof v === 'object' && s.status.set(k, v)));
        return have ?? null;
    }

    /** What the page draws for an MLS channel; `off` for any other chat. */
    view(acc: string, chat: ChatEntry | string | undefined): MlsView {
        if (!chat || !this.isMls(acc, chat)) return 'off';
        if (this.available(acc) === false || (typeof chat !== 'string' && this.missing(acc, chat).length)) return 'unsupported';
        const jid = typeof chat === 'string' ? chat : chat.jid;
        return stateView(this.status(acc, jid));
    }

    /**
     * A channel the room's list says is MLS, by its JID alone (the room's
     * page): its own state, so a room of many MLS channels, joined one after
     * another as the service's rate allows, shows each one's way in.
     */
    channelView(acc: string, jid: string): MlsView {
        if (this.available(acc) === false) return 'unsupported';
        return stateView(this.status(acc, jid));
    }

    /** The group's devices; null until read. */
    members(acc: string, jid: string): MlsChannelDevice[] | null {
        const s = this.#account(acc);
        const k = low(jid);
        const have = s.members.get(k);
        if (!have) this.#read<MlsChannelDevice[]>(acc, `m ${k}`, MLS_API.members, { jid: k }, (v) => void s.members.set(k, Array.isArray(v) ? v : []));
        return have ?? null;
    }

    /**
     * An incoming MLS row's sender as the shield reads it: `verified`,
     * `trusted`, `undecided`, `untrusted` (an unvouched device's row is
     * never trusted); '' while the devices are not read.
     */
    senderTrust(acc: string, jid: string, m: Pick<Message, 'sender_fp' | 'is_outgoing' | 'untrusted_sender'>): string {
        if (m.is_outgoing) {
            const st = this.status(acc, jid);
            if (!st) return '';
            return st.state === 'compromised' ? 'untrusted' : 'trusted';
        }
        const d = (this.members(acc, jid) ?? []).find((x) => x.fingerprint && x.fingerprint === m.sender_fp);
        if (!d) return m.untrusted_sender ? 'untrusted' : '';
        if (!d.vouched) return 'untrusted';
        if (d.trust === 'trusted' && d.verified) return 'verified';
        return d.trust === 'own' ? 'trusted' : d.trust;
    }

    /**
     * Join a channel's group: '' once in, else a short reason. A join that
     * lost the epoch race (`conflict`, the GroupInfo moved under it) is
     * tried again, JOIN_RETRIES times, without a word.
     */
    join(acc: string, jid: string): Promise<string> {
        const s = this.#account(acc);
        const k = low(jid);
        const on = s.joining.get(k);
        if (on) return on;
        const p = (async () => {
            s.status.set(k, { ...(s.status.get(k) ?? {}), state: 'joining' });
            this.changed();
            let why = '';
            for (let i = 0; i <= JOIN_RETRIES; i++) {
                try {
                    await this.#ask(MLS_API.join, { acc, jid: k });
                    why = '';
                    break;
                } catch (err) {
                    why = errorText(err);
                    if (!isConflict(why)) break;
                }
            }
            if (why) {
                this.#log(`mls channel_join ${k}: ${why}`);
                s.status.set(k, { ...(s.status.get(k) ?? {}), state: 'failed', error: why });
            } else s.status.delete(k);
            s.members.delete(k);
            this.changed();
            return why ? joinErrorText(why) : '';
        })().finally(() => s.joining.delete(k));
        s.joining.set(k, p);
        return p;
    }

    /** Leave the channel's group (SelfRemove): '' when done, else the words. */
    async leave(acc: string, jid: string): Promise<string> {
        return this.#run(acc, MLS_API.leave, { jid: low(jid) });
    }

    /** Turn MLS on for a channel (an owner's or an admin's): '' when done, else the words. */
    async enable(acc: string, jid: string): Promise<string> {
        const why = await this.#run(acc, MLS_API.enable, { jid: low(jid), on: 1 });
        const room = this.#row(acc, jid)?.mux_room;
        if (!why && room) await mux(this.#store).refreshChannels(acc, room);
        return why;
    }

    /**
     * A new room's text channels made MLS (the room dialog's Create, its
     * Advanced tick): every text channel but the lobby, which is the room's
     * open face. '' when done, else the first refusal's words.
     */
    async encryptRoom(acc: string, room: string): Promise<string> {
        const k = low(room);
        const list = mux(this.#store).channels(acc, k) ?? [];
        let why = '';
        for (const c of list) {
            if ((c.kind ?? 'text') !== 'text' || low(c.jid) === k || requiresMls(c)) continue;
            const w = await this.#run(acc, MLS_API.enable, { jid: low(c.jid), on: 1 });
            why ||= w;
            // Its maker's device makes the group at once (the channel,
            // joined as a room a moment before, has no other way in).
            if (!w) void this.join(acc, c.jid);
        }
        if (list.length) await mux(this.#store).refreshChannels(acc, k);
        return why;
    }

    /**
     * Whether the channel's group should be asked for: not joined (`none`,
     * `off`) or a join that failed; never while its status is not read yet
     * (it may be `left`), never after the user left (the gate's Join again
     * is theirs) nor while in or on the way.
     */
    wantsJoin(acc: string, jid: string): boolean {
        const st = this.status(acc, jid);
        return !!st && (st.state === 'none' || st.state === 'failed' || st.state === 'off');
    }

    /**
     * Join the group when wantsJoin says so, its status read first when it
     * is not known (at start, after a reconnect, after a verb): '' when
     * joined or not wanted, else the join's reason.
     */
    async joinWanted(acc: string, jid: string): Promise<string> {
        const s = this.#account(acc);
        const k = low(jid);
        if (!s.status.get(k)) {
            try {
                const v = await this.#ask<MlsChannelStatus>(MLS_API.status, { acc, jid: k });
                // A status event that came meanwhile is newer than this read.
                if (v && typeof v === 'object' && !s.status.get(k)) s.status.set(k, v);
            } catch {
                return '';
            }
            this.changed();
        }
        return this.wantsJoin(acc, jid) ? this.join(acc, jid) : '';
    }

    /**
     * Invite someone into the channel (the only way in: they accept the
     * invitation themselves): '' when sent, else the words.
     */
    async invite(acc: string, jid: string, to: string): Promise<string> {
        return this.#run(acc, MLS_API.invite, { jid: low(jid), to: to.trim() });
    }

    /** The user's word on a `locked` channel: plaintext from then on, or the new group. */
    async unlock(acc: string, jid: string): Promise<string> {
        return this.#run(acc, MLS_API.unlock, { jid: low(jid) });
    }

    /** Ask the service to take an unvouched device out. */
    async removeDevice(acc: string, jid: string, d: MlsChannelDevice): Promise<string> {
        return this.#run(acc, MLS_API.remove, { jid: low(jid), leaf: d.leaf ?? -1, reason: 'unvouched' });
    }

    /** The owner's switch: verified members may fill in older history. */
    async setHistoryFromMembers(acc: string, jid: string, on: boolean): Promise<string> {
        return this.#run(acc, MLS_API.set, { jid: low(jid), history_from_members: on ? 1 : 0 });
    }

    /**
     * A voice channel's frame keys (§12); null until read. Asked again
     * whenever a status event comes for the channel (a commit moves the keys).
     */
    voiceKeys(acc: string, jid: string): MlsVoiceKeys | null {
        const s = this.#account(acc);
        const k = low(jid);
        const have = s.voice.get(k);
        if (!have) this.#read<MlsVoiceKeys>(acc, `v ${k}`, MLS_API.voice, { jid: k }, (v) => void (v && typeof v === 'object' && s.voice.set(k, v)), () => void s.voice.set(k, { state: 'none' }));
        return have ?? null;
    }

    async #run(acc: string, method: string, args: Record<string, JsonValue>): Promise<string> {
        let failed = false;
        try {
            await this.#ask(method, { acc, ...args });
            return '';
        } catch (err) {
            failed = true;
            const raw = errorText(err);
            this.#log(`mls ${method} ${String(args.jid ?? '')}: ${raw}`);
            const why = shortError(raw);
            this.#store.ui.toast(why, 5000);
            return why;
        } finally {
            const k = low(String(args.jid ?? ''));
            const s = this.#account(acc);
            // Left: kept as such until libtacky says otherwise, so nothing joins it again meanwhile.
            if (method === MLS_API.leave && !failed) s.status.set(k, { ...(s.status.get(k) ?? {}), state: 'left' });
            else s.status.delete(k);
            s.members.delete(k);
            this.changed();
        }
    }
}

/** What a channel needs that this app lacks, in one line: "Needs an app with MLS.", or for a feature it does not know, "Needs a newer app.". */
export function needsAppText(features: readonly string[]): string {
    if (features.includes(MM_ELSEWHERE)) return t('Its Matrix room is on another server.');
    if (features.length === 1 && features[0] === MM_NS) return t('Needs Matrix encryption.');
    const named = features.map((ns) => FEATURE_NAMES[ns]).filter((x): x is string => !!x);
    if (named.length && named.length === features.length) return t('Needs an app with {feature}.', { feature: named.join(', ') });
    return t('Needs a newer app.');
}

/**
 * What libtacky's state means for the page. `verifying` stays what it is
 * however long it lasts (a key fetch retried for minutes): never an error.
 * `compromised` is the state alone, a fact libtacky established; `unvouched`
 * may still count a device for a few seconds after the state moved on (the
 * service's removals are paced), so it says nothing by itself.
 */
function stateView(st: MlsChannelStatus | null): MlsView {
    if (!st) return 'joining';
    // The service's own fault (a commit it should have forbidden): only leaving or joining again helps.
    if (serviceAtFault(st)) return 'refused';
    if (
        st.state === 'compromised' ||
        st.state === 'ready' ||
        st.state === 'untrusted' ||
        st.state === 'locked' ||
        st.state === 'none' ||
        st.state === 'verifying' ||
        st.state === 'removed' ||
        st.state === 'left' ||
        st.state === 'failed'
    )
        return st.state as MlsView;
    // `off` from a status read before the row said MLS: still on its way in.
    return 'joining';
}

/** A failed join in a few words. */
export function joinErrorText(why: string): string {
    // The service's rate (resource-constraint), refused after libtacky's paced retries: busy, not broken.
    if (/\bresource-constraint\b/.test(why)) return t('The channel is busy. Try again.');
    const word = why.trim().split(/[\s:]/)[0] ?? '';
    switch (word) {
        case 'forbidden':
        case 'registration-required':
            return t("You can't see this channel.");
        case 'not_available':
        case 'feature-not-implemented':
        case 'missing_features':
        case 'no_muc_face':
            return t('Encryption is not available here.');
        case 'conflict':
            return t('The channel is busy. Try again.');
        default:
            return t("Couldn't join the encrypted channel.");
    }
}

/** Any other refusal, short: the condition's words, else the service's first line. */
export function shortError(why: string): string {
    const word = why.trim().split(/[\s:]/)[0] ?? '';
    switch (word) {
        case 'forbidden':
        case 'not-allowed':
            return t('Not allowed.');
        case 'not-acceptable':
            return t('Not possible for this channel.');
        case 'resource-constraint':
            return t('Too often. Try later.');
        default:
            return why.split('\n')[0] ?? why;
    }
}

function low(jid: string): string {
    return roomOf(jid).toLowerCase();
}

export function mlsChannels(store: Store): MlsChannels {
    return store.feature('mlsChannels', (s) => new MlsChannels(s));
}
