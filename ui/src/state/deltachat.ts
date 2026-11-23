import type { JsonValue } from '../protocol/frames.js';
import type { ChatmailInvite, ChatmailPrefs } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { gateways } from './gateways.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Delta Chat through the domain's mail gateway (libtacky 1.3's `chatmail`
 * and `ox` modules, https://ns.another.im/mail/0; round dg, lane APP). A server that
 * runs the gateway (deltagram, `delta.<domain>`) makes the account a Delta
 * Chat address at its own JID. A Delta Chat contact is an ordinary chat
 * with `bob\40example.org@delta.<domain>`, a group an ordinary room of the
 * gateway: no chat kind of their own. The library holds the OpenPGP key,
 * writes and reads the mail and keeps the verified state; this controller
 * holds what the views ask beyond the rows:
 *
 *   per account, `chatmail status` (the gateway, the key) and the gateway's
 *   three prefs (`chatmail prefs`), asked when a view first wants them and
 *   again when the account connects;
 *   the key's verbs (`ox ensure`, `ox backup`, `ox restore`), the invite
 *   (`chatmail invite`, the key made first when there is none), the join
 *   (`chatmail join`), a group made, renamed or given a picture;
 *   SecureJoin's progress per contact and room (`chatmail <SecureJoin>`,
 *   `<Verified>`), for the line in the chat that opens after a join;
 *   whether a contact is verified (`chatmail contact`), for our own rows'
 *   lock.
 */

/** The most a group's picture may weigh (chatmail.tcl AVATAR_MAX). */
export const GROUP_AVATAR_MAX = 65_536;

/** The extension a gateway, its contacts and rooms advertise. */
export const MAIL_NS = 'https://ns.another.im/mail/0';

export type KeyState = 'none' | 'ready' | 'unpublished' | 'elsewhere';

export interface DeltaStatus {
    /** OpenPGP is in this build. */
    built: boolean;
    /** The installation setting mail_enabled is on. */
    enabled: boolean;
    /** The gateway's domain, '' while none is known. */
    gateway: string;
    /** The account's key's fingerprint, '' for none. */
    fpr: string;
    key: KeyState;
}

/** A SecureJoin in progress or done, as the chat's line says it. */
export type JoinStep = 'verifying' | 'verified' | 'failed';

export type ClassicMail = 'none' | 'contacts' | 'all';

export interface DeltaPrefs {
    classic: ClassicMail;
    strangers: boolean;
    mdn: boolean;
}

/** A Delta Chat invite as scanned or pasted: the OPENPGP4FPR: code or its https://i.delta.chat/ link. */
export function isDeltaInvite(text: string): boolean {
    const s = text.trim();
    return /^openpgp4fpr:[0-9a-f]{40}#/i.test(s) || /^https:\/\/i\.delta\.chat\/#[0-9a-f]{40}&/i.test(s);
}

/** The domain of a JID. */
function domainOf(jid: string): string {
    const bare = jid.split('/')[0] ?? '';
    const at = bare.lastIndexOf('@');
    return (at < 0 ? bare : bare.slice(at + 1)).toLowerCase();
}

/** A contact of the gateway: its local part is an escaped address (XEP-0106 `\40`); a room's has none. */
export function isMailContactJid(jid: string): boolean {
    const bare = jid.split('/')[0] ?? '';
    const at = bare.lastIndexOf('@');
    return at > 0 && bare.slice(0, at).toLowerCase().includes('\\40');
}

/** The address a gateway contact stands for (`bob\40example.org@delta.x` is bob@example.org), '' for none. */
export function mailAddressOf(jid: string): string {
    if (!isMailContactJid(jid)) return '';
    const bare = jid.split('/')[0]!;
    const local = bare.slice(0, bare.lastIndexOf('@'));
    return local.replace(/\\([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

/** A mail address, as Add contact takes one for the gateway: one @, a dot in the domain, no spaces. */
export function mailShaped(text: string): boolean {
    return /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text.trim());
}

/** SecureJoin's step names, as the library says them, in the chat line's three words. */
export function joinStepOf(step: string): JoinStep {
    if (step === 'done' || step === 'verified') return 'verified';
    if (step === 'failed') return 'failed';
    return 'verifying';
}

export function joinStepWords(step: JoinStep): string {
    switch (step) {
        case 'verified':
            return t('Verified');
        case 'failed':
            return t('Could not verify');
        default:
            return t('Verifying…');
    }
}

/**
 * A Delta Chat (openpgp) row's lock, on positive evidence only (review of
 * 2026-11-17, #1): `unverified` when the row says its sender is untrusted;
 * `verified` when an incoming row is served with `untrusted_sender` false,
 * or when the 1:1 chat's contact is verified by SecureJoin; else
 * `unverified`, a row without the flag included.
 */
export function pgpRowTrust(m: { is_outgoing: boolean; untrusted_sender?: boolean }, contactVerified: boolean): 'verified' | 'unverified' {
    if (m.untrusted_sender === true) return 'unverified';
    if (!m.is_outgoing && m.untrusted_sender === false) return 'verified';
    return contactVerified ? 'verified' : 'unverified';
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function keyState(v: unknown): KeyState {
    const s = str(v);
    return s === 'ready' || s === 'unpublished' || s === 'elsewhere' ? s : 'none';
}

function asPrefs(v: Partial<ChatmailPrefs> | null | undefined): DeltaPrefs {
    const c = str(v?.classic);
    return {
        classic: c === 'none' || c === 'all' ? c : 'contacts',
        strangers: v?.strangers !== false,
        mdn: v?.mdn !== false,
    };
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid.split('/')[0]!.toLowerCase()}`;
}

/** A Delta Chat chat's OpenPGP state (`DeltaChat.pgpState`), as the padlock, the contact card and Encryption information say it. */
export type PgpState = 'verified' | 'key' | 'none';

/** The state in a few words: what the chat's padlock says too. */
export function pgpWord(s: PgpState): string {
    return s === 'verified' ? t('Verified (OpenPGP)') : s === 'key' ? t('Encrypted, not verified (OpenPGP)') : t('No key yet (OpenPGP)');
}

/** One line under it: how the state came, or what it waits for. */
export function pgpWhy(s: PgpState): string {
    return s === 'verified'
        ? t('Verified by SecureJoin. Encrypted on this device.')
        : s === 'key'
          ? t('Encrypted on this device. Join their invite to verify.')
          : t('Encrypted once their key is known.');
}

export class DeltaChat extends Observable {
    #store: Store;
    #status = new Map<string, DeltaStatus>();
    #asked = new Set<string>();
    #prefs = new Map<string, DeltaPrefs>();
    #prefsAsked = new Set<string>();
    #joins = new Map<string, JoinStep>();
    #verified = new Map<string, boolean>();
    #verifiedAsked = new Set<string>();
    /** A contact's key as `chatmail contact` said ("" for none), once asked. */
    #fpr = new Map<string, string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (module: string, name: string, fn: (a: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`]) store.backend.on(module, n, fn);
        };
        on('chatmail', 'SecureJoin', (a) => {
            const acc = str(a.acc);
            const jid = str(a.jid);
            if (!acc || !jid) return;
            const step = joinStepOf(str(a.step));
            this.#joins.set(key(acc, jid), step);
            const group = str(a.group);
            const gw = this.#status.get(acc)?.gateway;
            if (group && gw) this.#joins.set(key(acc, `${group}@${gw}`), step);
            // `done` words the line only: the contact is verified by <Verified> or `chatmail contact` alone.
            this.changed();
        });
        on('chatmail', 'Verified', (a) => {
            const acc = str(a.acc);
            const jid = str(a.jid);
            if (!acc || !jid) return;
            this.#verified.set(key(acc, jid), true);
            // The verified key's fingerprint, for Encryption information.
            if (str(a.fpr)) this.#fpr.set(key(acc, jid), str(a.fpr));
            if (this.#joins.has(key(acc, jid))) this.#joins.set(key(acc, jid), 'verified');
            this.changed();
        });
        // A message went in the clear to a contact who prefers encryption and whose key is not known yet: said once per send.
        on('chatmail', 'NoKey', (a) => {
            const acc = str(a.acc);
            const jid = str(a.jid);
            if (!acc || !jid) return;
            const who = mailAddressOf(jid) || jid.split('/')[0]!;
            store.ui.toast(t("Sent unencrypted: {name}'s key is not known yet", { name: who }), 5000);
        });
        on('ox', 'State', (a) => {
            const acc = str(a.acc);
            const was = this.#status.get(acc);
            if (!acc || !was) return;
            this.#status.set(acc, { ...was, fpr: str(a.fpr), key: keyState(a.state) });
            this.changed();
        });
    }

    #watching = false;

    /**
     * Follow the domain's services and the accounts' connections, from the
     * first time anything asks about a gateway (not at the store's opening,
     * so a window that never meets Delta Chat changes nothing of its order).
     */
    #watch(): void {
        if (this.#watching) return;
        this.#watching = true;
        const store = this.#store;
        // The domain's services as tacky lists them name the gateway too.
        gateways(store).subscribe(() => this.changed());
        // A gateway is found at login: ask again when an account we asked about connects.
        store.onConnected((acc) => {
            if (!this.#asked.has(acc)) return;
            this.#prefsAsked.delete(acc);
            void this.load(acc);
        });
    }

    /** What `chatmail status` said for the account, once asked (`ensure`). */
    status(acc: string): DeltaStatus | undefined {
        return this.#status.get(acc);
    }

    /** Ask `chatmail status` once for the account: the views that show the key call this. */
    ensure(acc: string): void {
        this.#watch();
        if (acc && !this.#asked.has(acc)) void this.load(acc);
    }

    /**
     * The gateway's domain, '' for none: as `chatmail status` said, else
     * the domain's services as tacky listed them (`search <Services>`: a
     * gateway advertising https://ns.another.im/mail/0). A build without OpenPGP, or
     * with mail_enabled off, has none -- and only `chatmail status` says
     * which build this is, so a listed gateway asks it (once) and counts
     * for nothing until it answered: nothing Delta Chat is offered by a
     * build that cannot speak to it.
     */
    gateway(acc: string): string {
        this.#watch();
        const s = this.#status.get(acc);
        if (s && (!s.built || !s.enabled)) return '';
        if (s?.gateway) return s.gateway;
        const g = gateways(this.#store).list(acc).find((x) => (x.features ?? []).includes(MAIL_NS));
        if (!g) return '';
        if (!s) {
            this.ensure(acc);
            return '';
        }
        return g.jid.toLowerCase();
    }

    /** The account's server has a gateway and this build speaks to it. */
    available(acc: string): boolean {
        return this.gateway(acc) !== '';
    }

    /** A contact or a room of the account's gateway. */
    isGatewayJid(acc: string, jid: string): boolean {
        const gw = this.gateway(acc);
        // The gateway's own JID (no local part) is neither a contact nor a group.
        return !!gw && (jid.split('/')[0] ?? '').includes('@') && domainOf(jid) === gw;
    }

    /** A Delta Chat group: a room of the gateway. */
    isGroup(acc: string, jid: string): boolean {
        return this.isGatewayJid(acc, jid) && !isMailContactJid(jid);
    }

    async load(acc: string): Promise<DeltaStatus | undefined> {
        this.#asked.add(acc);
        try {
            const s = await this.#store.api.wire.chatmail.status({ acc });
            const status: DeltaStatus = {
                built: s.built === true,
                enabled: s.enabled !== false,
                gateway: str(s.gateway).toLowerCase(),
                fpr: str(s.fpr),
                key: keyState(s.key_state),
            };
            this.#status.set(acc, status);
            this.changed();
            return status;
        } catch {
            // A library without the module, or an account not online: no gateway.
            return undefined;
        }
    }

    /** The gateway's settings for the account; asked the first time. */
    prefs(acc: string): DeltaPrefs | undefined {
        if (acc && !this.#prefsAsked.has(acc) && this.available(acc)) {
            this.#prefsAsked.add(acc);
            this.#store.api.wire.chatmail.prefs({ acc }).then(
                (p) => {
                    this.#prefs.set(acc, asPrefs(p));
                    this.changed();
                },
                () => this.#prefsAsked.delete(acc),
            );
        }
        return this.#prefs.get(acc);
    }

    /** One pref changed: shown at once, then as the gateway answers it. */
    async setPrefs(acc: string, part: Partial<DeltaPrefs>): Promise<void> {
        const was = this.#prefs.get(acc);
        if (was) {
            this.#prefs.set(acc, { ...was, ...part });
            this.changed();
        }
        try {
            const p = await this.#store.api.wire.chatmail.prefs({ acc, ...part });
            this.#prefs.set(acc, asPrefs(p));
        } catch (err) {
            if (was) this.#prefs.set(acc, was);
            this.#store.ui.toast(reason(err), 5000);
        }
        this.changed();
    }

    /** The account's key made and published (`ox ensure`): its fingerprint. */
    async makeKey(acc: string): Promise<string> {
        const fpr = String(await this.#store.api.wire.ox.ensure({ acc }));
        await this.load(acc);
        return fpr;
    }

    /** A backup code for the key, shown once and kept nowhere. */
    async backup(acc: string): Promise<string> {
        const b = await this.#store.api.wire.ox.backup({ acc });
        return str(b.code);
    }

    /** The key brought from another device with its backup code. */
    async restore(acc: string, code: string): Promise<void> {
        await this.#store.api.wire.ox.restore({ acc, code: code.trim() });
        await this.load(acc);
    }

    /** The key, made first when the account has none: what invite and join need. */
    async #keyed(acc: string): Promise<void> {
        const s = this.#status.get(acc) ?? (await this.load(acc));
        if (s?.key === 'elsewhere') throw new Error(t('Your key is on another device. Restore it with its backup code.'));
        if (!s || s.key === 'none') await this.makeKey(acc);
    }

    /** An invite (QR code and link) to the account, or to a group's room. */
    async invite(acc: string, room = ''): Promise<ChatmailInvite> {
        await this.#keyed(acc);
        return this.#store.api.wire.chatmail.invite(room ? { acc, room } : { acc });
    }

    /** Join with a scanned or pasted invite: the contact's or the room's JID, its line "Verifying…" until done. */
    async join(acc: string, code: string): Promise<string> {
        await this.#keyed(acc);
        const jid = String(await this.#store.api.wire.chatmail.join({ acc, code: code.trim() }));
        if (jid) {
            this.#joins.set(key(acc, jid), 'verifying');
            this.changed();
        }
        return jid;
    }

    /** SecureJoin's state with a contact or in a room, `undefined` when none ran here. */
    joinStep(acc: string, jid: string): JoinStep | undefined {
        return this.#joins.get(key(acc, jid));
    }

    /** The line dismissed: the chat no longer shows it. */
    clearJoin(acc: string, jid: string): void {
        if (this.#joins.delete(key(acc, jid))) this.changed();
    }

    /** The contact's key is known verified (<Verified>, or `chatmail contact` answered so): no request. */
    knownVerified(acc: string, jid: string): boolean {
        return this.#verified.get(key(acc, jid)) === true;
    }

    /** Whether the contact's key is verified by SecureJoin, asked once (`chatmail contact`). */
    verified(acc: string, jid: string): boolean {
        const k = key(acc, jid);
        if (!this.#verifiedAsked.has(k) && isMailContactJid(jid)) {
            this.#verifiedAsked.add(k);
            this.#store.api.wire.chatmail.contact({ acc, jid: jid.split('/')[0]! }).then(
                (c) => {
                    const fpr = typeof c.fpr === 'string' ? c.fpr : '';
                    const was = this.#fpr.get(k);
                    this.#fpr.set(k, fpr);
                    if (c.verified !== (this.#verified.get(k) ?? false)) {
                        this.#verified.set(k, c.verified === true);
                        this.changed();
                    } else if (was !== fpr) {
                        this.changed();
                    }
                },
                () => undefined,
            );
        }
        return this.#verified.get(k) ?? false;
    }

    /**
     * Whether mail to the contact goes out encrypted: its key is known
     * (`chatmail contact`'s `fpr`, asked once with `verified`) or it is
     * verified. False while not known: the first mail to a contact whose
     * key nobody has seen goes in the clear.
     */
    keyKnown(acc: string, jid: string): boolean {
        if (this.verified(acc, jid)) return true;
        return !!this.#fpr.get(key(acc, jid));
    }

    /**
     * A Delta Chat chat's encryption, by its OpenPGP state, null for any
     * other chat: a group is always encrypted (mail-0.md: never sent in the
     * clear); a contact `verified` once SecureJoin verified them, `key` once
     * their key is known (`chatmail contact`), else `none` (the first mail
     * goes in the clear). The gateway only passes the mail on, so this, not
     * the gateway's "not end-to-end encrypted", is what is said of the chat.
     */
    pgpState(acc: string, jid: string, groupchat = false): PgpState | null {
        const bare = jid.split('/')[0]!.replace(/\?join$/, '');
        if (!this.isGatewayJid(acc, bare)) return null;
        if (groupchat || !isMailContactJid(bare)) return 'key';
        if (this.verified(acc, bare)) return 'verified';
        return this.keyKnown(acc, bare) ? 'key' : 'none';
    }

    /** The contact's OpenPGP fingerprint as `chatmail contact` gave it, '' while not known. */
    fingerprint(acc: string, jid: string): string {
        return this.#fpr.get(key(acc, jid.split('/')[0]!)) ?? '';
    }

    /** A new Delta Chat group with these members: its room. */
    async createGroup(acc: string, name: string, members: string[]): Promise<string> {
        await this.#keyed(acc);
        return String(await this.#store.api.wire.chatmail.create_group({ acc, name: name.trim(), members }));
    }

    /** A member added to a group: Delta Chat's member-added mail, encrypted, to every member. */
    async addMember(acc: string, room: string, jid: string): Promise<void> {
        await this.#store.api.wire.chatmail.add_member({ acc, room, jid: jid.split('/')[0]! });
    }

    /** A member removed: the member-removed mail to every member, the removed one too. */
    async removeMember(acc: string, room: string, jid: string): Promise<void> {
        await this.#store.api.wire.chatmail.remove_member({ acc, room, jid: jid.split('/')[0]! });
    }

    async renameGroup(acc: string, room: string, name: string): Promise<void> {
        await this.#store.api.wire.chatmail.rename_group({ acc, room, name: name.trim() });
    }

    /** The group's picture, as a file the library can open; `null` removes it. */
    async setGroupAvatar(acc: string, room: string, png: Uint8Array | null): Promise<void> {
        if (png && png.length > GROUP_AVATAR_MAX) throw new Error(t('The picture is too large to publish'));
        if (!png) {
            await this.#store.api.wire.chatmail.set_group_avatar({ acc, room });
            return;
        }
        const files = this.#store.backend.files;
        if (!files) throw new Error(t('Could not publish the picture'));
        const path = await files.put('group-avatar.png', png);
        try {
            await this.#store.api.wire.chatmail.set_group_avatar({ acc, room, path });
        } finally {
            await files.drop?.(path).catch(() => undefined);
        }
    }
}

export function deltaChat(store: Store): DeltaChat {
    return store.feature('deltachat', (s) => new DeltaChat(s));
}

// Listening from the start: a SecureJoin step may come before any view asked.
onStoreOpen((store) => void deltaChat(store));
