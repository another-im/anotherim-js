import type { JsonValue } from '../protocol/frames.js';
import type { OxChatState, OxKeyState, OxKeyTrust, OxStatus, OxTrust } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { wireBool, wireNum, wireStr } from '../protocol/coerce.js';
import { localJson, localSetJson } from './local.js';
import { Observable } from './observable.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { errorCode, rawReason, reasonWords } from './reason.js';
import type { Store } from './store.js';

/**
 * OpenPGP for XMPP (libtacky's module `ox`, XEP-0373 and XEP-0374), and the
 * account's two switches it and Delta Chat (state/chatmail.ts) hang on.
 *
 * Both are options of the build (`library version`'s `protocols`) and of the
 * account (`openpgp_enabled`, `chatmail_enabled`, off by default, taken at
 * once both ways). Where the build has neither, or the account has them off,
 * nothing of them is drawn or asked: `on()` is the one gate every entry point
 * reads. What stays is a chat set to OpenPGP while it is off (libtacky fails
 * its messages rather than send them another way): `chosenOff` says so, for
 * the one line in the composer's place.
 *
 * The backup code is never kept here, logged or told to a listener: `backup()`
 * hands it to the one view that shows it.
 */

export const OPENPGP_ENABLED = 'openpgp_enabled';
export const CHATMAIL_ENABLED = 'chatmail_enabled';

export type KeyedModule = 'openpgp' | 'chatmail';

/**
 * Whether this app offers Delta Chat. False leaves it out of a release whole:
 * no switch, and every way in reads `on()`; a chat it carried stays readable.
 */
const DELTA_CHAT = true;

const SWITCH: Record<KeyedModule, string> = { openpgp: OPENPGP_ENABLED, chatmail: CHATMAIL_ENABLED };

/** The setting libtacky keeps a chat's choice of OpenPGP in, read while its module is off and answers nothing. */
const chatSetting = (jid: string) => `openpgp.chat.${jid}`;

/** The other keys on an account's own list this device has shown, by account: a new one is told once. */
const SEEN_KEYS = 'aim.openpgp.own-keys';

/** An OpenPGP chat as the views read it. */
export interface PgpChat {
    known: boolean;
    /** The user set the chat to OpenPGP. */
    enabled: boolean;
    sendable: boolean;
    /** Why not (`OxChatState.reason`), "" when a message could go. */
    reason: string;
}

const NO_CHAT: PgpChat = { known: false, enabled: false, sendable: false, reason: '' };

const KEY_STATES: readonly OxKeyState[] = ['none', 'ready', 'unpublished', 'elsewhere'];

export function keyFrom(raw: unknown): OxTrust {
    const r = (raw ?? {}) as Record<string, unknown>;
    const trust = wireStr(r.trust) as OxKeyTrust;
    return {
        fingerprint: wireStr(r.fingerprint).toUpperCase(),
        trust: trust === 'trusted' || trust === 'untrusted' ? trust : 'undecided',
        active: wireBool(r.active),
        usable: wireBool(r.usable),
        revoked: wireBool(r.revoked),
        encrypts: wireBool(r.encrypts),
        created: wireStr(r.created),
        first_seen: wireNum(r.first_seen),
    };
}

/** What stands in a key's way, in the order a reader needs to hear it. */
export type KeyFault = 'revoked' | 'expired' | 'gone' | '';

/**
 * Revoked by its holder; no longer able to take a message (expired, which
 * `encrypts` also says of a key without an encryption subkey); off their list.
 */
export function keyFault(k: OxTrust): KeyFault {
    if (k.revoked) return 'revoked';
    if (!k.active) return 'gone';
    return k.encrypts ? '' : 'expired';
}

/**
 * A key that took another's place without the user's word: in use, undecided,
 * and first seen after a key of the same contact that is gone or revoked. The
 * contact may have a new phone, or somebody may be in between: a warning.
 */
export function keyChanged(k: OxTrust, all: readonly OxTrust[]): boolean {
    if (keyFault(k) || k.trust !== 'undecided') return false;
    return all.some((o) => o !== k && (!o.active || o.revoked) && o.first_seen < k.first_seen);
}

export class OpenPgp extends Observable {
    #store: Store;
    #built: ReadonlySet<string> | null = null;
    #askedBuild = false;
    #on = new Map<string, Record<KeyedModule, boolean>>();
    #askedOn = new Set<string>();
    /** The accounts whose OpenPGP switch was never touched: no chat of theirs can be set to it, and none is asked about. */
    #never = new Set<string>();
    #status = new Map<string, OxStatus>();
    #askedStatus = new Set<string>();
    #chats = new Map<string, PgpChat>();
    #askedChats = new Set<string>();
    #keys = new Map<string, OxTrust[]>();
    #askedKeys = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (module: string, name: string, fn: (args: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`]) store.backend.on(module, n, fn);
        };
        onAccountRemoved(store.backend, (acc) => {
            const seen = (localJson(SEEN_KEYS) ?? {}) as Record<string, unknown>;
            if (acc in seen) {
                delete seen[acc];
                localSetJson(SEEN_KEYS, seen);
            }
            if (dropAccount(acc, this.#on, this.#askedOn, this.#never, this.#status, this.#askedStatus, this.#chats, this.#askedChats, this.#keys, this.#askedKeys)) this.changed();
        });
        on('setting', 'Changed', (args) => {
            const acc = wireStr(args.acc);
            const key = wireStr(args.key);
            if (!acc) return;
            if (key === OPENPGP_ENABLED || key === CHATMAIL_ENABLED) {
                this.#switched(acc, key === OPENPGP_ENABLED ? 'openpgp' : 'chatmail', wireStr(args.value) === '1');
            } else if (key.startsWith('openpgp.chat.')) this.#forgetChat(acc, key.slice('openpgp.chat.'.length));
        });
        on('ox', 'State', (args) => {
            const acc = wireStr(args.acc);
            if (!acc) return;
            this.#status.set(acc, statusFrom({ ...this.#status.get(acc), fpr: args.fpr, state: args.state }));
            // `backup` is not in the event, and the account's own list may have moved with it.
            this.#askedStatus.delete(acc);
            this.#askedKeys.delete(accChatKey(acc, acc));
            for (const k of [...this.#askedChats]) if (k.startsWith(`${acc}\n`)) this.#askedChats.delete(k);
            this.changed();
        });
        on('ox', 'Enabled', (args) => this.#forgetChat(wireStr(args.acc), wireStr(args.jid)));
        on('ox', 'TrustList', (args) => {
            const acc = wireStr(args.acc);
            const jid = wireStr(args.jid);
            if (!acc || !jid) return;
            this.#setKeys(acc, jid, args.trustList);
            this.#askedChats.delete(accChatKey(acc, jid));
            this.changed();
        });
        this.#askBuild();
        store.onConnected((acc) => {
            // Asked again: PEP is read afresh with each session.
            for (const s of [this.#askedStatus, this.#askedChats, this.#askedKeys]) for (const k of [...s]) if (k === acc || k.startsWith(`${acc}\n`)) s.delete(k);
            if (this.built('openpgp') || this.built('chatmail')) this.#readSwitches(acc);
            this.changed();
        });
    }

    // -- the build and the switches

    /** Asked as the store opens (state/chatmail.ts makes this then), so that no menu has to: what the library carries. */
    #askBuild(): void {
        if (this.#askedBuild) return;
        this.#askedBuild = true;
        this.#store.api.wire.library.version().then(
            (v) => {
                this.#built = new Set(Array.isArray(v?.protocols) ? v.protocols : []);
                if (this.#built.has('openpgp') || this.#built.has('chatmail')) for (const acc of this.#store.state.accounts) this.#readSwitches(acc);
                this.changed();
            },
            // Asked again with the next look.
            () => (this.#askedBuild = false),
        );
    }

    /** Whether the library has said what it carries: until then a module may be there. */
    get told(): boolean {
        return this.#built !== null;
    }

    /** Whether the library carries the module at all; false until it has said. */
    built(module: KeyedModule): boolean {
        this.#askBuild();
        return (module !== 'chatmail' || DELTA_CHAT) && (this.#built?.has(module) ?? false);
    }

    /** Whether the account has the module on, in a build that has it. */
    on(acc: string, module: KeyedModule): boolean {
        if (!acc || !this.built(module)) return false;
        this.#readSwitches(acc);
        return this.#on.get(acc)?.[module] ?? false;
    }

    /** Whether the account's switches have been read: before it nothing is drawn as off either. */
    switchesKnown(acc: string): boolean {
        this.#readSwitches(acc);
        return this.#on.has(acc);
    }

    /** Once the build and the account's switches have been read, or `ms` later: a link followed at the start is not judged before. */
    whenKnown(acc: string, ms = 5000): Promise<void> {
        const known = () => this.told && (!(this.built('openpgp') || this.built('chatmail')) || this.switchesKnown(acc));
        if (known()) return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => (clearTimeout(timer), off(), resolve());
            const timer = setTimeout(done, ms);
            const off = this.subscribe(() => known() && done());
        });
    }

    /** The account has an OpenPGP key in use: either module needs it. */
    keyed(acc: string): boolean {
        return this.on(acc, 'openpgp') || this.on(acc, 'chatmail');
    }

    setOn(acc: string, module: KeyedModule, on: boolean): void {
        this.#store.api.wire.setting.set({ acc, key: SWITCH[module], value: on ? '1' : '0' });
        this.#switched(acc, module, on);
        // A setting is told, not asked: what libtacky holds after it is read, and the switch says that.
        this.#store.api.wire.setting.get({ acc, key: SWITCH[module] }).then(
            (v) => {
                const held = wireStr(v) === '1';
                if (this.#on.get(acc)?.[module] === on && held !== on) this.#switched(acc, module, held);
            },
            () => undefined,
        );
    }

    #readSwitches(acc: string): void {
        if (!acc || this.#askedOn.has(acc)) return;
        this.#askedOn.add(acc);
        this.#store.api.wire.setting.get_many<Record<string, string>>({ acc, keys: [OPENPGP_ENABLED, CHATMAIL_ENABLED] }).then(
            (got) => {
                if (this.#on.has(acc)) return;
                if (!wireStr(got?.[OPENPGP_ENABLED])) this.#never.add(acc);
                this.#on.set(acc, { openpgp: wireStr(got?.[OPENPGP_ENABLED]) === '1', chatmail: wireStr(got?.[CHATMAIL_ENABLED]) === '1' });
                this.changed();
            },
            // Asked again with the next look.
            () => this.#askedOn.delete(acc),
        );
    }

    #switched(acc: string, module: KeyedModule, on: boolean): void {
        const was = this.#on.get(acc) ?? { openpgp: false, chatmail: false };
        if (module === 'openpgp') this.#never.delete(acc);
        this.#askedOn.add(acc);
        if (this.#on.has(acc) && was[module] === on) return;
        this.#on.set(acc, { ...was, [module]: on });
        // What was read while it was the other way does not hold.
        dropAccount(acc, this.#status, this.#askedStatus, this.#chats, this.#askedChats, this.#keys, this.#askedKeys);
        this.changed();
    }

    // -- the account's key

    /** The account's key as this device sees it; null until read, and while neither module is on. */
    status(acc: string): OxStatus | null {
        if (!this.keyed(acc)) return null;
        if (!this.#askedStatus.has(acc)) {
            this.#askedStatus.add(acc);
            this.#store.api.wire.ox.status({ acc }).then(
                (s) => {
                    this.#status.set(acc, statusFrom(s));
                    this.#judgeOwn(acc);
                    this.changed();
                },
                () => undefined,
            );
        }
        return this.#status.get(acc) ?? null;
    }

    /** The key made and published when there is none; `fresh`: one of this device's own beside a lost one. */
    async ensure(acc: string, fresh = false): Promise<void> {
        await this.#store.api.wire.ox.ensure({ acc, ...(fresh ? { new: true } : {}) });
        this.#reread(acc);
    }

    /** A new backup code. The caller shows it once; nothing here keeps it. */
    async backup(acc: string): Promise<string> {
        const r = await this.#store.api.wire.ox.backup({ acc });
        this.#reread(acc);
        return wireStr(r?.code);
    }

    /** The key out of the server's backup with its code. */
    async restore(acc: string, code: string): Promise<void> {
        await this.#store.api.wire.ox.restore({ acc, code });
        this.#reread(acc);
    }

    #reread(acc: string): void {
        this.#askedStatus.delete(acc);
        this.#askedKeys.delete(accChatKey(acc, acc));
        this.changed();
    }

    // -- a chat

    /** The chat's OpenPGP, asked on first use; a contact's bare JID only. */
    chat(acc: string, jid: string): PgpChat {
        if (!acc || !jid.includes('@') || jid.includes('/') || jid.endsWith('?join') || jid === acc) return NO_CHAT;
        // In a build without OpenPGP too: a chat set to it by another build must have its way out.
        this.#askBuild();
        if (!this.told || !this.switchesKnown(acc) || this.#never.has(acc)) return NO_CHAT;
        const k = accChatKey(acc, jid);
        if (!this.#askedChats.has(k)) {
            this.#askedChats.add(k);
            const set = (c: PgpChat) => {
                if (!this.#askedChats.has(k)) return;
                this.#chats.set(k, c);
                this.changed();
            };
            if (this.on(acc, 'openpgp')) {
                this.#store.api.wire.ox.chat_state({ acc, jid }).then(
                    (s: OxChatState) => set({ known: true, enabled: wireBool(s?.enabled), sendable: wireBool(s?.sendable), reason: wireStr(s?.reason) }),
                    () => undefined,
                );
            } else {
                this.#store.api.wire.setting.get({ acc, key: chatSetting(jid) }).then(
                    (v) => set({ known: true, enabled: wireStr(v) === '1', sendable: false, reason: 'off' }),
                    () => undefined,
                );
            }
        }
        return this.#chats.get(k) ?? NO_CHAT;
    }

    /** The chat goes under OpenPGP: the user chose it, and the module is there to do it. */
    chosen(acc: string, jid: string): boolean {
        return this.on(acc, 'openpgp') && this.chat(acc, jid).enabled;
    }

    /** The chat is set to OpenPGP and OpenPGP is off: nothing can be sent there until one of the two changes. */
    chosenOff(acc: string, jid: string): boolean {
        const c = this.chat(acc, jid);
        return c.known && c.enabled && !this.on(acc, 'openpgp');
    }

    /** Whether the padlock offers OpenPGP: it is on, and the contact has a key a message can go to (or it is chosen). */
    offered(acc: string, jid: string): boolean {
        if (!this.on(acc, 'openpgp')) return false;
        const c = this.chat(acc, jid);
        if (!c.known) return false;
        return c.enabled || this.keys(acc, jid).some((k) => !keyFault(k) && k.trust !== 'untrusted');
    }

    async setChat(acc: string, jid: string, on: boolean): Promise<void> {
        // Off while the module is off: it answers nothing, the setting is the choice.
        if (!on && !this.on(acc, 'openpgp')) this.#store.api.wire.setting.set({ acc, key: chatSetting(jid), value: '0' });
        else await this.#store.api.wire.ox.set_enabled({ acc, jid, value: on });
        const k = accChatKey(acc, jid);
        this.#chats.set(k, { ...(this.#chats.get(k) ?? NO_CHAT), known: true, enabled: on });
        this.#askedChats.delete(k);
        this.changed();
    }

    #forgetChat(acc: string, jid: string): void {
        if (!acc || !jid) return;
        if (this.#askedChats.delete(accChatKey(acc, jid))) this.changed();
    }

    // -- keys

    /** A contact's keys, or the account's own; read from their server on first use. */
    keys(acc: string, jid: string): readonly OxTrust[] {
        if (!this.keyed(acc) || !jid.includes('@')) return [];
        const k = accChatKey(acc, jid);
        if (!this.#askedKeys.has(k)) {
            this.#askedKeys.add(k);
            this.#store.api.wire.ox.trust_list({ acc, jid }).then(
                (l) => {
                    this.#setKeys(acc, jid, l as unknown);
                    this.changed();
                },
                () => undefined,
            );
        }
        return this.#keys.get(k) ?? [];
    }

    async trust(acc: string, jid: string, fingerprint: string, state: OxKeyTrust): Promise<void> {
        await this.#store.api.wire.ox.trust({ acc, jid, fingerprint, state });
        const k = accChatKey(acc, jid);
        this.#keys.set(k, (this.#keys.get(k) ?? []).map((x) => (x.fingerprint === fingerprint ? { ...x, trust: state } : x)));
        this.#askedKeys.delete(k);
        this.#askedChats.delete(k);
        this.changed();
    }

    /** A key of theirs changed and nobody has said a word about it yet. */
    changedKeys(acc: string, jid: string): OxTrust[] {
        const all = this.keys(acc, jid);
        return all.filter((k) => keyChanged(k, all));
    }

    /** The keys on the account's own list that are not this device's. */
    others(acc: string): OxTrust[] {
        const s = this.status(acc);
        return s ? this.keys(acc, acc).filter((k) => k.active && (s.state === 'elsewhere' || s.fpr !== k.fingerprint)) : [];
    }

    /**
     * Those of them nobody has said a word about: the review card's, on every
     * chat OpenPGP seals, until each is accepted or blocked. libtacky seals
     * our own messages for the accepted ones alone (ox.tcl Seal), so one
     * that waits reads nothing. On a device without the key there is
     * nothing to decide yet: its code is asked for.
     */
    toReview(acc: string): OxTrust[] {
        const s = this.status(acc);
        return s?.state === 'ready' || s?.state === 'unpublished' ? this.others(acc).filter((k) => k.trust === 'undecided' && !keyFault(k)) : [];
    }

    #setKeys(acc: string, jid: string, raw: unknown): void {
        const list = Array.isArray(raw) ? raw.map(keyFrom).filter((k) => k.fingerprint) : [];
        this.#keys.set(accChatKey(acc, jid), list);
        // Which of our own is this device's may not be known yet: judged once it is.
        if (jid === acc && this.status(acc)) this.#judgeOwn(acc);
    }

    /** Our own list as it stands: a key that was not there before is told, once. */
    #judgeOwn(acc: string): void {
        const list = this.#keys.get(accChatKey(acc, acc));
        if (!list) return;
        const now = list.filter((k) => k.active).map((k) => k.fingerprint);
        const held = (localJson(SEEN_KEYS) ?? {}) as Record<string, unknown>;
        const seen = Array.isArray(held[acc]) ? (held[acc] as unknown[]).map(String) : null;
        const own = this.#status.get(acc)?.fpr ?? '';
        if (!own) return;
        const added = now.filter((f) => f !== own && !seen?.includes(f));
        // The first list seen is no news: it is how things stood when OpenPGP was turned on.
        if (seen && added.length) this.#store.ui.toast(t('A new OpenPGP key was added to your account'), 6000);
        if (!seen || now.length !== seen.length || added.length || now.some((f) => !seen.includes(f))) localSetJson(SEEN_KEYS, { ...held, [acc]: now });
    }
}

function statusFrom(raw: unknown): OxStatus {
    const r = (raw ?? {}) as Record<string, unknown>;
    const state = wireStr(r.state) as OxKeyState;
    return { fpr: wireStr(r.fpr).toUpperCase(), state: KEY_STATES.includes(state) ? state : 'none', backup: wireBool(r.backup) };
}

/** Why nothing can go in an OpenPGP chat now, in a line; "" for the reasons the first message settles by itself. */
export function pgpWhyNot(reason: string, name: string): string {
    switch (reason) {
        case 'key_elsewhere':
            return t('Your OpenPGP key is on another device. Enter its backup code here.');
        case 'peer_no_key':
            return t('{name} has no OpenPGP key', { name });
        case 'peer_key_unusable':
            return t("{name}'s OpenPGP key is revoked or has expired", { name });
        case 'peer_untrusted':
            return t('You trust none of the keys of {name}', { name });
        default:
            return '';
    }
}

/** Never a code: libtacky's alphabet (ox.tcl CODE_ALPHABET) has no zero. What `backedUp` asks with. */
const NO_CODE = '0000-0000-0000-0000-0000-0000';

/**
 * Whether the server holds a backup of the account's key, asked by a restore
 * that cannot open one; for a device that has no key, where it changes
 * nothing. Only "there is none" is a no: with no answer there may be one.
 */
export async function backedUp(store: Store, acc: string): Promise<boolean> {
    try {
        await store.api.wire.ox.restore({ acc, code: NO_CODE });
        return true;
    } catch (err) {
        return errorCode(err) ? errorCode(err) !== 'OX NO_BACKUP' : !/no key backup/i.test(rawReason(err));
    }
}

/** Why the key could not be made, backed up or taken over: by libtacky's code first, else by its text; its own words for the rest. */
export function keyRefusal(err: unknown): string {
    const code = errorCode(err);
    const text = rawReason(err);
    const is = (c: string, words: RegExp) => (code ? code === `OX ${c}` : words.test(text));
    if (is('NO_BACKUP', /no key backup/i)) return t('There is no backup of the key on the server.');
    if (is('KEY_KIND', /\(RSA\)/)) return t("This backup is another app's and can't be used here.");
    if (is('BAD_CODE', /backup code does not open/i)) return t('Wrong code. Check it and try again.');
    if (is('OTHER_KEY', /this device holds another OpenPGP key/i)) return t('This device already has another OpenPGP key.');
    if (is('OFFLINE', /^not connected$/i)) return t('Not connected.');
    return reasonWords(text);
}

export function openPgp(store: Store): OpenPgp {
    return store.feature('openpgp', (s) => new OpenPgp(s));
}
