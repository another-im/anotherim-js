import type { JsonValue } from '../protocol/frames.js';
import type { ChatmailContact, ChatmailInvite } from '../protocol/generated/api.js';
import { roomOf, sameChat, type Message } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { wireBool, wireStr } from '../protocol/coerce.js';
import { domainOf, escapeNode, unescapeNode } from '../protocol/jid.js';
import { drafts } from './drafts.js';
import { localJson, localSetJson } from './local.js';
import { Observable } from './observable.js';
import { openPgp } from './openpgp.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { errorCode, rawReason, reasonWords } from './reason.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Delta Chat (libtacky's module `chatmail`), through the mail gateway of the
 * account's own server: its contacts are JIDs there, its groups rooms there,
 * and libtacky encrypts what goes to them on this device.
 *
 * `carries()` is the one answer to "is this chat Delta Chat's", with the
 * module on or off; `ready()` whether it can be written to. Everything a view
 * draws or leaves out in such a chat asks those two.
 *
 * Off, nothing of the module is asked (openpgp.ts `on`). A chat that was
 * carried stays, readable, with `carries()` true and `ready()` false.
 */

/** The gateway each account was last told of, kept on this device: what tells its chats while the module is off. */
const GATEWAYS = 'aim.chatmail.gateway';

/** How often, and how far apart, a send waits for the gateway to be known after sign-in. */
const SETTLE_TRIES = 6;
/** What a mail gateway says of itself in its disco#info (libtacky's chatmail.tcl NS). */
const MAIL_FEATURE = 'https://ns.another.im/mail/0';
export const SETTLE_MS = 2000;
let settleMs = SETTLE_MS;
/** The tests' shorter wait; none puts it back. */
export function settleForTest(ms = SETTLE_MS): void {
    settleMs = ms;
}

/** Where an exchange of an invite stands. */
export interface MailJoin {
    acc: string;
    /** The contact. */
    jid: string;
    /** The group's id for an invite into a group, "" for a contact's. */
    group: string;
    role: 'inviter' | 'joiner';
    step: string;
    /** Why it failed, libtacky's word. */
    reason: string;
}

/** A contact's key that waits for the user's word. */
export interface MailOffer {
    fpr: string;
    /** The old key had been verified. */
    verified: boolean;
}

/** What a Delta Chat invite says about itself, read without libtacky, for the question before it is taken. */
export interface MailInvite {
    code: string;
    fpr: string;
    addr: string;
    name: string;
    group: string;
}

/** `ChatmailContact.joining`, the step our own exchange stands at, as `<SecureJoin>` names it. */
const JOINING: Record<string, string> = { requested: 'request', 'auth-sent': 'request-with-auth', failed: 'failed' };
const STEPS: readonly string[] = ['request', 'auth-required', 'request-with-auth', 'done', 'failed'];

function decode(s: string): string {
    try {
        return decodeURIComponent(s.replace(/\+/g, ' '));
    } catch {
        return s;
    }
}

/** The invite `text` is (`OPENPGP4FPR:…#…` or its https link), else null. libtacky judges it; this only reads it. */
export function parseMailInvite(text: string): MailInvite | null {
    const code = text.trim();
    const m = /^OPENPGP4FPR:([0-9A-F]{40})#(\S+)$/i.exec(code) ?? /^https:\/\/i\.delta\.chat\/#([0-9A-F]{40})&(\S+)$/i.exec(code);
    if (!m) return null;
    const p = new Map<string, string>();
    for (const pair of m[2]!.split('&')) {
        const eq = pair.indexOf('=');
        if (eq > 0) p.set(pair.slice(0, eq), decode(pair.slice(eq + 1)));
    }
    const addr = p.get('a') ?? '';
    if (!addr.includes('@')) return null;
    return { code, fpr: m[1]!.toUpperCase(), addr, name: p.get('n') ?? '', group: p.get('g') ?? '' };
}

export class MailChats extends Observable {
    #store: Store;
    #gateway = new Map<string, string>();
    /** Every gateway known, the account's own first: another serves its own contacts only. */
    #gateways = new Map<string, readonly string[]>();
    #asked = new Set<string>();
    #contacts = new Map<string, ChatmailContact>();
    #askedContacts = new Set<string>();
    #offers = new Map<string, MailOffer>();
    #joins = new Map<string, MailJoin>();
    #invites = new Map<string, ChatmailInvite>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const held = (localJson(GATEWAYS) ?? {}) as Record<string, unknown>;
        for (const [acc, d] of Object.entries(held)) {
            if (typeof d !== 'string' || !d) continue;
            const all = d.split(' ');
            this.#gateway.set(acc, all[0]!);
            this.#gateways.set(acc, all);
        }
        openPgp(store).subscribe(() => this.changed());
        onAccountRemoved(store.backend, (acc) => {
            if (!dropAccount(acc, this.#gateway, this.#gateways, this.#empty, this.#none, this.#silent, this.#asked, this.#contacts, this.#askedContacts, this.#offers, this.#joins, this.#invites)) return;
            this.#keepGateways();
            this.changed();
        });
        const on = (name: string, fn: (acc: string, jid: string, args: Record<string, JsonValue>) => void) => {
            for (const n of [name, `<${name}>`])
                store.backend.on('chatmail', n, (args) => {
                    const acc = wireStr(args.acc);
                    const jid = wireStr(args.jid);
                    if (acc && jid) fn(acc, jid, args);
                });
        };
        on('SecureJoin', (acc, jid, args) => {
            const step = wireStr(args.step);
            if (!STEPS.includes(step)) return;
            // Last again: `newest` reads the order.
            this.#joins.delete(accChatKey(acc, jid));
            this.#joins.set(accChatKey(acc, jid), {
                acc,
                jid,
                group: wireStr(args.group),
                role: wireStr(args.role) === 'inviter' ? 'inviter' : 'joiner',
                step,
                reason: wireStr(args.reason),
            });
            this.#askedContacts.delete(accChatKey(acc, jid));
            this.changed();
        });
        on('Verified', (acc, jid) => {
            const k = accChatKey(acc, jid);
            this.#offers.delete(k);
            this.#askedContacts.delete(k);
            this.changed();
        });
        on('KeyChanged', (acc, jid, args) => {
            const k = accChatKey(acc, jid);
            this.#offers.set(k, { fpr: wireStr(args.fpr).toUpperCase(), verified: wireBool(args.verified) });
            this.#askedContacts.delete(k);
            this.changed();
        });
        // Taken, then not sent: the others still have the message as it was.
        on('ChangeFailed', (_acc, _jid, args) => {
            const why = { reason: mailRefusal(new Error(wireStr(args.reason))) };
            const kind = wireStr(args.kind);
            store.ui.toast(kind === 'retraction' ? t('Message not deleted: {reason}', why) : kind === 'reaction' ? t('Reaction not sent: {reason}', why) : t('Edit not sent: {reason}', why));
        });
        store.onConnected((acc) => {
            this.#empty.delete(acc);
            for (const s of [this.#asked, this.#askedContacts]) for (const k of [...s]) if (k === acc || k.startsWith(`${acc}\n`)) s.delete(k);
            this.changed();
        });
    }

    #keepGateways(): void {
        localSetJson(GATEWAYS, Object.fromEntries([...this.#gateways].filter(([, all]) => all.length).map(([acc, all]) => [acc, all.join(' ')])));
    }

    /** The account has Delta Chat on, in a build that has it. */
    on(acc: string): boolean {
        return openPgp(this.#store).on(acc, 'chatmail');
    }

    /** Whether any account has: what a link's handling asks before it knows whose it is. */
    account(prefer = ''): string {
        const { accounts, activeAccount } = this.#store.state;
        return [prefer, activeAccount, ...accounts].find((a) => a && this.on(a)) ?? '';
    }

    /** `chatmail status` read and kept; whether it was answered. */
    async #ask(acc: string): Promise<boolean> {
        try {
            const s = await this.#store.api.wire.chatmail.status({ acc });
            const d = wireStr(s?.gateway).toLowerCase();
            // Not found yet this session: the ones known before still name their chats.
            const own = d || this.#gateway.get(acc) || '';
            const all = [...new Set([own, ...(s?.gateways ?? []).map((g) => g.toLowerCase()), ...(this.#gateways.get(acc) ?? [])])].filter(Boolean);
            this.#gateway.set(acc, own);
            this.#gateways.set(acc, all);
            if (all.length) this.#keepGateways();
            if (own) this.#empty.delete(acc);
            this.changed();
            return true;
        } catch {
            return false;
        }
    }

    /** How often each account's gateway was asked for and none was named; SETTLE_TRIES of them is an answer. */
    #empty = new Map<string, number>();

    /** The account's gateway: "" while none is known, null before libtacky was asked. */
    gateway(acc: string): string | null {
        if (this.on(acc) && !this.#asked.has(acc)) {
            this.#asked.add(acc);
            void this.#ask(acc).then((answered) => {
                if (this.#gateway.get(acc) || !this.#asked.has(acc)) return;
                // libtacky finds it a moment after sign-in: asked again, a few times.
                const n = (this.#empty.get(acc) ?? 0) + (answered && this.#online(acc) ? 1 : 0);
                this.#empty.set(acc, n);
                if (n >= SETTLE_TRIES) return this.changed();
                setTimeout(() => {
                    if (!this.#gateway.get(acc) && this.on(acc)) this.recheck(acc), this.gateway(acc);
                }, settleMs);
            });
        }
        return this.#gateway.get(acc) ?? null;
    }

    #online(acc: string): boolean {
        return this.#store.state.connState[acc] === 'connected';
    }

    /** The server has no gateway: asked for long enough while connected, not merely not found yet. */
    unreachable(acc: string): boolean {
        return this.on(acc) && !this.gateway(acc) && (this.#empty.get(acc) ?? 0) >= SETTLE_TRIES;
    }

    /** My keys opened again on a server that named none: it may have one by now. */
    retry(acc: string): void {
        if (!this.unreachable(acc)) return;
        this.#empty.delete(acc);
        this.recheck(acc);
    }

    /** Asked again: the server's list may have come since. */
    recheck(acc: string): void {
        this.#asked.delete(acc);
        this.changed();
    }

    /** Domains that said themselves they are no mail gateway: true over a reconnect too. */
    #none = new Set<string>();
    /** When a domain was last given up on unanswered: what is sent again at once hears it at once. */
    #silent = new Map<string, number>();
    #probes = new Map<string, Promise<'mail' | 'none' | 'unknown'>>();

    /**
     * Whether the chat may be Delta Chat's with nothing having said so yet: a
     * mail address in the local part, no `carrier` on its row, a domain not
     * known for a gateway nor for none, and Delta Chat on, or not known to be
     * off. Nothing goes in the clear there meanwhile (state/store.ts).
     */
    undecided(acc: string, jid: string): boolean {
        const bare = jid.split('/')[0] ?? '';
        if (!acc || jid.endsWith('?join') || !/\\40/.test(bare.slice(0, Math.max(0, bare.lastIndexOf('@'))))) return false;
        const pgp = openPgp(this.#store);
        if (pgp.told && !pgp.built('chatmail')) return false;
        if (pgp.told && pgp.switchesKnown(acc) && !this.on(acc)) return false;
        return !this.carries(acc, jid) && !this.#none.has(accChatKey(acc, domainOf(bare).toLowerCase()));
    }

    /** What the chat is, waited for: `unknown` when neither libtacky nor the domain said (`#probe`). */
    decided(acc: string, jid: string): Promise<'mail' | 'none' | 'unknown'> {
        if (!this.undecided(acc, jid)) return Promise.resolve(this.carries(acc, jid) ? 'mail' : 'none');
        const k = accChatKey(acc, domainOf(jid.split('/')[0] ?? '').toLowerCase());
        if (Date.now() - (this.#silent.get(k) ?? 0) < settleMs) return Promise.resolve('unknown');
        let p = this.#probes.get(k);
        if (!p) {
            p = this.#probe(acc, jid, k).finally(() => this.#probes.delete(k));
            this.#probes.set(k, p);
        }
        return p;
    }

    /**
     * `none` is the domain's own word: its disco#info answered without the
     * mail feature, as libtacky judges it. How long nobody answered says
     * nothing of it: silence ends in `unknown`, and what waits on it fails.
     * Tried SETTLE_TRIES times while connected; one that never connects ends too.
     */
    async #probe(acc: string, jid: string, k: string): Promise<'mail' | 'none' | 'unknown'> {
        const domain = domainOf(jid.split('/')[0] ?? '').toLowerCase();
        let said: boolean | null = null;
        let asking: Promise<void> | null = null;
        for (let tries = 1, asked = 0; ; tries++) {
            if (this.#online(acc)) {
                asked++;
                if (said === null)
                    asking ??= this.#store.api.wire.disco.info({ acc, jid: domain }).then(
                        (i) => void (said = (i?.features ?? []).includes(MAIL_FEATURE)),
                        // No answer is no word: asked again with the next try.
                        () => void (asking = null),
                    );
            }
            // Naming the contact is what has libtacky ask the domain.
            await this.#store.api.wire.chatmail.contact({ acc, jid }).catch(() => undefined);
            await this.#ask(acc);
            if (!this.undecided(acc, jid)) return this.carries(acc, jid) ? 'mail' : 'none';
            if ((said as boolean | null) === false) {
                this.#none.add(k);
                this.changed();
                return 'none';
            }
            if (asked >= SETTLE_TRIES || tries >= 3 * SETTLE_TRIES) {
                this.#silent.set(k, Date.now());
                return 'unknown';
            }
            const wait = new Promise<void>((r) => setTimeout(r, settleMs));
            await (asking && said === null ? Promise.race([wait, asking]) : wait);
        }
    }

    /**
     * Whether the chat is Delta Chat's, the module on or off. libtacky's own
     * word is the row's `carrier`, which a chat has once an encrypted mail came
     * or went; for one just joined, or with no row yet, the domain of a
     * gateway this device knows. This is the only place that decides it.
     */
    carries(acc: string, jid: string): boolean {
        const bare = roomOf(jid).split('/')[0] ?? '';
        if (!acc || !bare.includes('@')) return false;
        const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
        if (row?.carrier) return row.carrier === 'chatmail';
        const d = this.gateway(acc);
        const at = domainOf(bare).toLowerCase();
        return at === d || (this.#gateways.get(acc)?.includes(at) ?? false);
    }

    /** The chat is carried, and can be written to: the module is on. */
    ready(acc: string, jid: string): boolean {
        return this.on(acc) && this.carries(acc, jid);
    }

    /**
     * The key known so far of whoever has the mail address: asked under the
     * address their chat or roster item really has, else under each of the
     * server's gateways. '' where libtacky names none.
     */
    async knownKey(acc: string, addr: string): Promise<string> {
        const { chats, roster } = this.#store.state;
        const theirs = (jid: string) => jid.includes('@') && mailAddress(jid).toLowerCase() === addr.toLowerCase() && this.carries(acc, jid);
        const jids = [
            ...chats.filter((c) => !c.groupchat && (c.acc ?? acc) === acc).map((c) => c.jid),
            ...roster.map((r) => r.jid),
        ].filter(theirs);
        for (const g of this.#gateways.get(acc) ?? []) jids.push(`${escapeNode(addr.toLowerCase())}@${g}`);
        for (const jid of new Set(jids)) {
            const fpr = await this.#store.api.wire.chatmail.contact({ acc, jid }).then((c) => c.fpr, () => '');
            if (fpr) return fpr.toUpperCase();
        }
        return '';
    }

    /** What is known of a contact's key; null until read. */
    contact(acc: string, jid: string): ChatmailContact | null {
        if (!this.ready(acc, jid) || jid.endsWith('?join')) return null;
        const k = accChatKey(acc, jid);
        if (!this.#askedContacts.has(k)) {
            this.#askedContacts.add(k);
            this.#store.api.wire.chatmail.contact({ acc, jid }).then(
                (c) => {
                    this.#contacts.set(k, c);
                    // 1.5.0-rc1 says which key waits for an answer, also after a restart.
                    const fpr = c.offered || c.changed;
                    if (fpr) this.#offers.set(k, { fpr: fpr.toUpperCase(), verified: !!c.offered });
                    else this.#offers.delete(k);
                    if (c.joining && !this.#joins.has(k)) this.#joins.set(k, { acc, jid, group: '', role: 'joiner', step: JOINING[c.joining] ?? 'request', reason: '' });
                    this.changed();
                },
                () => undefined,
            );
        }
        return this.#contacts.get(k) ?? null;
    }

    /** Another key of the contact that waits for the user's word. */
    offer(acc: string, jid: string): MailOffer | null {
        if (!this.ready(acc, jid)) return null;
        this.contact(acc, jid);
        return this.#offers.get(accChatKey(acc, jid)) ?? null;
    }

    async acceptKey(acc: string, jid: string, fpr: string): Promise<void> {
        await this.#store.api.wire.chatmail.accept_key({ acc, jid, fpr });
        const k = accChatKey(acc, jid);
        this.#offers.delete(k);
        this.#askedContacts.delete(k);
        this.changed();
    }

    /** The exchange an invite used here began: its contact's, or for a group's the inviter's that names the group. */
    begun(acc: string, joined: string): MailJoin | null {
        const own = this.joining(acc, joined);
        if (own) return own;
        const j = this.newest(acc, 'joiner');
        return j?.group ? j : null;
    }

    /** The exchange with a contact that is not over, or just ended. */
    joining(acc: string, jid: string): MailJoin | null {
        return this.#joins.get(accChatKey(acc, jid)) ?? null;
    }

    /** The exchange that moved last, of an invite of ours (`inviter`) or of one used here, for the sheet that shows it. */
    newest(acc: string, role: MailJoin['role']): MailJoin | null {
        return [...this.#joins.values()].reverse().find((j) => j.acc === acc && j.role === role) ?? null;
    }

    /** The account's invite, or a group's: the one made already while it holds, unless `fresh`. */
    async invite(acc: string, room = '', fresh = false): Promise<ChatmailInvite> {
        const k = accChatKey(acc, room);
        const held = this.#invites.get(k);
        if (!fresh && held && held.expires * 1000 > Date.now() + 3600_000) return held;
        const made = await this.#store.api.wire.chatmail.invite({ acc, ...(room ? { room: roomOf(room) } : {}) });
        this.#invites.set(k, made);
        return made;
    }

    /** Take an invite: the chat's JID, a room's for a group. `replaceKey`: the user took the code's key over the verified one. */
    async join(acc: string, code: string, replaceKey = false): Promise<string> {
        const jid = wireStr(await this.#store.api.wire.chatmail.join({ acc, code, ...(replaceKey ? { replace_key: true } : {}) }));
        this.recheck(acc);
        return jid;
    }

    /** The last text on its way into each chat: the next one goes after it, so a retry does not turn them round. */
    #line = new Map<string, Promise<void>>();

    /**
     * A text sent into a Delta Chat chat. libtacky refuses it before it has a
     * row, so nothing in the chat would say so: while the gateway has not
     * answered yet (a moment after sign-in) it is tried again by itself; any
     * other refusal is told, and the words go back into the field, before
     * what was typed meanwhile, with the message they answered.
     */
    send(acc: string, jid: string, body: string, go: () => Promise<unknown>, answers?: Message): Promise<void> {
        const k = accChatKey(acc, jid);
        const before = this.#line.get(k);
        const p = (before ? before.then(() => this.#send(acc, jid, body, go, answers)) : this.#send(acc, jid, body, go, answers)).finally(() => {
            if (this.#line.get(k) === p) this.#line.delete(k);
        });
        this.#line.set(k, p);
        return p;
    }

    async #send(acc: string, jid: string, body: string, go: () => Promise<unknown>, answers?: Message): Promise<void> {
        for (let tries = 1; ; tries++) {
            try {
                await go();
                return;
            } catch (err) {
                if (isGatewayUnknown(err) && tries < SETTLE_TRIES) {
                    await new Promise((r) => setTimeout(r, settleMs));
                    continue;
                }
                const d = drafts(this.#store);
                const now = d.get(acc, jid);
                if (!now.editing) {
                    d.setText(acc, jid, now.text.trim() ? `${body}\n${now.text}` : body);
                    if (answers && !now.reply && !now.forward) d.replyTo(acc, jid, answers);
                } else d.addWords(acc, jid, body);
                this.#store.ui.toast(t('Not sent: {reason}', { reason: mailRefusal(err) }), 5000);
                return;
            }
        }
    }

    // -- groups

    async addMembers(acc: string, room: string, jids: readonly string[]): Promise<void> {
        for (const jid of jids) await this.#store.api.wire.chatmail.add_member({ acc, room: roomOf(room), jid });
    }

    async removeMember(acc: string, room: string, jid: string): Promise<void> {
        await this.#store.api.wire.chatmail.remove_member({ acc, room: roomOf(room), jid });
    }
}

/** A Delta Chat contact's mail address, which is what a person knows them by: the localpart of their JID, unescaped (XEP-0106). */
export function mailAddress(jid: string): string {
    return unescapeNode(jid.slice(0, Math.max(0, jid.lastIndexOf('@'))));
}

/** libtacky's words for two refusals the page acts on, for a library that sends no code. */
const NO_KEY_WORDS = /no (Delta Chat )?key (is )?(known|here) for/i;
const GATEWAY_WORDS = /is a mail gateway is not known yet|gateway.*not answered/i;

/** Another key than the one verified before: the one refusal that is a question. */
export function isKeyDiffers(err: unknown): boolean {
    return errorCode(err).startsWith('CHATMAIL KEY_DIFFERS') || /names another key/i.test(rawReason(err));
}

/** For a moment after sign-in the gateway has not answered yet: nothing to tell the person. */
export function isGatewayUnknown(err: unknown): boolean {
    return errorCode(err).startsWith('CHATMAIL GATEWAY_UNKNOWN') || GATEWAY_WORDS.test(rawReason(err));
}

/** The contact's key is not known: an invite is the way on, not another try. */
export function isNoContactKey(err: unknown): boolean {
    const code = errorCode(err);
    return (code.startsWith('CHATMAIL NO_KEY') && !/ox ensure/.test(rawReason(err))) || (!code && NO_KEY_WORDS.test(rawReason(err)));
}

/** Why Delta Chat refused, in the reader's words. */
export function mailRefusal(err: unknown): string {
    const code = errorCode(err);
    const text = rawReason(err);
    const is = (c: string, words: RegExp) => code.startsWith(`CHATMAIL ${c}`) || words.test(text);
    if (is('SECUREJOIN BAD_CODE', /not a Delta Chat invite|an invite needs|in the code is not/i)) return t('This is not an invite.');
    if (is('REFUSED v3', /newer SecureJoin/i)) return t('This invite is too new for this app.');
    if (/our own invite/i.test(text)) return t('This is your own invite.');
    if (isKeyDiffers(err)) return t('This invite has another key than the one known so far.');
    if (is('NO_GATEWAY', /no Delta Chat gateway/i)) return t("Your server can't reach Delta Chat.");
    if (is('GATEWAY_UNKNOWN', GATEWAY_WORDS)) return t('Try again in a moment.');
    if (is('NO_MEMBER_KEY', /no key yet for/i)) return t('Exchange invites with them first.');
    if (is('NOT_MEMBER', /not in this group/i)) return t('You are not in this group.');
    if (is('GROUP_UNKNOWN', /who is in this group/i)) return t('Nobody you know has written in this group yet.');
    if (/ox ensure/i.test(text)) return t('Set up your OpenPGP key first.');
    if (is('NO_KEY', NO_KEY_WORDS)) return t('Exchange invites with them first.');
    return reasonWords(text);
}

/** Where an exchange stands, in a line; `name` is the contact's. */
export function joinWords(j: MailJoin, name: string): string {
    switch (j.step) {
        case 'request':
            return t('Waiting for {name}…', { name });
        case 'auth-required':
        case 'request-with-auth':
            return t('Checking the keys…');
        case 'done':
            return t('You and {name} have verified each other.', { name });
        default:
            if (j.reason === 'expired') return t('The invite has expired. Ask {name} for a new one.', { name });
            return t('The keys did not match. Ask {name} for a new invite.', { name });
    }
}

export function mailChats(store: Store): MailChats {
    return store.feature('chatmail', (s) => new MailChats(s));
}

// A <KeyChanged> or an exchange that moved before any view looked is not lost.
onStoreOpen((store) => void mailChats(store));
