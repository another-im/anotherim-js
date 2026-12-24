import { t, tn } from '../i18n/index.js';
import { roomOf, type ChatEntry } from '../protocol/model.js';
import { gatewayFor } from './gateway-chat.js';
import { isPm } from './muc-pm.js';
import { ttlLabel } from './mtproto.js';
import { Observable } from './observable.js';
import { preservesHistory } from './preferences.js';
import { reason } from './reason.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Disappearing messages (XEP-0466 Ephemeral Messages, libtacky's `ephemeral`
 * module): one timer per chat, synced across our own devices and
 * agreed with the peer. A message sent while it runs carries its expiry
 * (Message.expires_at) and ends on every device when it passes: with
 * `preserve_history` on (the default) it is retracted and
 * reads "Message disappeared", its history kept (`message <Retracted>`,
 * model.ts retractedWords); off, it goes (`message <Expired>`,
 * state/history.ts). A change of the timer is a notice row in
 * the chat (content `ephemeral_timer`, views/rows/service-row.ts).
 *
 * This holds each chat's timer for the menus and the header's mark: asked
 * once per chat (`ephemeral get_timer`), then kept by `ephemeral
 * <TimerChanged>`. A libtacky without the module answers "not implemented"
 * and the account's whole surface stays hidden.
 */

/** The timers offered, in seconds; 0 is off. */
/** How long a room's PeopleChanged waits for the next before our role is asked again. */
const ROLE_ASK_MS = 250;

export const EPHEMERAL_CHOICES: readonly number[] = [0, 300, 3600, 28_800, 86_400, 604_800, 2_419_200];

/** Telegram's month, as its auto-delete counts one (31 days). */
export const TELEGRAM_MONTH = 2_678_400;

/**
 * A Telegram contact's timers, through the gateway: the three Telegram's
 * auto-delete has (the gateway maps them; it answers another with the
 * nearest, which `<TimerChanged>` then says).
 */
export const TELEGRAM_CHOICES: readonly number[] = [0, 86_400, 604_800, TELEGRAM_MONTH];

/**
 * A chat's id as libtacky's `ephemeral` takes it: a contact's bare JID, a
 * room's `room@service?join`, a room PM's `room@service/nick` whole (a PM
 * keeps a timer of its own).
 */
export function timerJid(chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'pm' | 'kind'>): string {
    if (chat.groupchat) return `${roomOf(chat.jid)}?join`;
    if (isPm(chat)) return chat.jid;
    return chat.jid.split('/')[0]!;
}

/** A chat's key: its id with the address's case folded (a nick keeps its own). */
function key(acc: string, jid: string): string {
    const cut = jid.search(/[/?]/);
    const bare = cut < 0 ? jid : jid.slice(0, cut);
    const rest = cut < 0 ? '' : jid.slice(cut);
    return `${acc}\n${bare.toLowerCase()}${rest}`;
}

/** Whether a role/affiliation pair moderates a room (XEP-0045: owners and admins are moderators). */
function moderating(role: unknown, affiliation: unknown): boolean {
    return role === 'moderator' || affiliation === 'owner' || affiliation === 'admin';
}

export class Ephemeral extends Observable {
    #store: Store;
    #timers = new Map<string, number>();
    #asked = new Set<string>();
    /** A PeopleChanged burst's one role ask to come, by room. */
    #roleSoon = new Map<string, ReturnType<typeof setTimeout>>();
    /** Accounts whose libtacky answered: the module is there. */
    #working = new Set<string>();
    /** Accounts whose libtacky has no such module. */
    #missing = new Set<string>();
    /** Rooms (by key) we moderate, as `muc my_role`/`my_affiliation` last said. */
    #moderates = new Set<string>();
    /**
     * Every `get_timer` sent and every timer written (our `set`, a
     * `<TimerChanged>`) takes the next number, and each chat keeps the
     * number of its last write: an answer to a read that went out before it
     * says what was there before, and does not put it back.
     */
    #gen = 0;
    #timerAt = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const onChanged = (a: Record<string, unknown>) => {
            const acc = typeof a.acc === 'string' ? a.acc : '';
            const jid = typeof a.jid === 'string' ? a.jid : '';
            if (!acc || !jid) return;
            this.#working.add(acc);
            this.#timers.set(key(acc, jid), Math.max(0, Number(a.seconds) || 0));
            this.#timerAt.set(key(acc, jid), ++this.#gen);
            this.changed();
        };
        for (const name of ['TimerChanged', '<TimerChanged>']) store.backend.on('ephemeral', name, onChanged);
        // Our role in a room asked about changes during the session (made or
        // no longer a moderator, an admin or an owner): asked again, so the
        // timers' menu follows it without a reload. `PeopleChanged` covers every role and
        // affiliation seen in a presence, `AffiliationChanged` ours while we
        // were out, `Joined` a rejoin.
        // A join's burst tells PeopleChanged once per occupant: asked once
        // it is over (ROLE_ASK_MS), not twice a presence (2026-12-17).
        const onRoom = (a: Record<string, unknown>, soon: boolean) => {
            const acc = typeof a.acc === 'string' ? a.acc : '';
            const room = typeof a.jid === 'string' ? roomOf(a.jid) : '';
            if (!acc || !room) return;
            const jid = `${room}?join`;
            if (!this.#asked.has(key(acc, jid))) return;
            if (!soon) {
                void this.askRole(acc, jid);
                return;
            }
            const k = key(acc, jid);
            if (this.#roleSoon.has(k)) return;
            this.#roleSoon.set(
                k,
                setTimeout(() => {
                    this.#roleSoon.delete(k);
                    void this.askRole(acc, jid);
                }, ROLE_ASK_MS),
            );
        };
        for (const name of ['PeopleChanged', 'AffiliationChanged', 'Joined']) {
            const soon = name === 'PeopleChanged';
            store.backend.on('muc', name, (a) => onRoom(a, soon));
            store.backend.on('muc', `<${name}>`, (a) => onRoom(a, soon));
        }
    }

    /** The chat's timer in seconds, 0 when off or not known yet. */
    timer(acc: string, jid: string): number {
        return this.#timers.get(key(acc, jid)) ?? 0;
    }

    /** Whether the account's libtacky keeps timers: known once it has answered one. */
    supported(acc: string): boolean {
        return this.#working.has(acc);
    }

    /**
     * Whether we may set a room's timer: we moderate it. libtacky takes a
     * room's timer only from the room or a moderator, so a timer anyone else picks would hold on this device
     * alone.
     */
    moderates(acc: string, jid: string): boolean {
        return this.#moderates.has(key(acc, jid));
    }

    /** Ask whether we moderate the room `jid` (`room@service?join`). */
    async askRole(acc: string, jid: string): Promise<boolean> {
        const k = key(acc, jid);
        const room = roomOf(jid);
        try {
            const [role, affiliation] = await Promise.all([
                this.#store.backend.request<string>('muc', 'my_role', { acc, jid: room }),
                this.#store.backend.request<string>('muc', 'my_affiliation', { acc, jid: room }),
            ]);
            const was = this.#moderates.has(k);
            const now = moderating(role, affiliation);
            if (now) this.#moderates.add(k);
            else this.#moderates.delete(k);
            if (was !== now) this.changed();
            return now;
        } catch {
            return this.#moderates.has(k);
        }
    }

    /** Ask the chat's timer once (and in a room our role); a menu or a header drawing calls it. */
    ensure(acc: string, jid: string): void {
        const k = key(acc, jid);
        if (!acc || !jid || this.#asked.has(k) || this.#missing.has(acc)) return;
        this.#asked.add(k);
        if (jid.endsWith('?join')) void this.askRole(acc, jid);
        const gen = ++this.#gen;
        void this.#store.backend
            .request<number>('ephemeral', 'get_timer', { acc, jid })
            .then((v) => {
                this.#working.add(acc);
                if ((this.#timerAt.get(k) ?? 0) > gen) return;
                this.#timers.set(k, Math.max(0, Number(v) || 0));
                this.changed();
            })
            .catch((err: unknown) => {
                // "not implemented: ephemeral get_timer (XEP-0466; ...)": no module, no surface.
                if (/not implemented/i.test(String((err as Error)?.message ?? err))) this.#missing.add(acc);
                else this.#asked.delete(k);
            });
    }

    /** Set the chat's timer for both sides; 0 turns it off. Optimistic, put back on a refusal. */
    async set(acc: string, jid: string, seconds: number): Promise<void> {
        const k = key(acc, jid);
        const was = this.#timers.get(k);
        this.#timers.set(k, seconds);
        this.#timerAt.set(k, ++this.#gen);
        this.changed();
        try {
            await this.#store.backend.request('ephemeral', 'set_timer', { acc, jid, seconds });
        } catch (err) {
            if (was === undefined) this.#timers.delete(k);
            else this.#timers.set(k, was);
            this.changed();
            this.#store.ui.toast(t('Could not set the timer: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** Pick the timer, from a menu at `at`: Telegram's three for a contact through its gateway; a room's for its moderators. */
    menu(acc: string, jid: string, at: { x: number; y: number }): void {
        const now = this.timer(acc, jid);
        const room = jid.endsWith('?join');
        const choices = !room && gatewayFor(this.#store, acc, jid)?.kind === 'telegram' ? TELEGRAM_CHOICES : EPHEMERAL_CHOICES;
        this.#store.ui.menu({
            x: at.x,
            y: at.y,
            title: t('Disappearing messages'),
            // "History of edits and deletions" on (its default): libtacky lets no
            // timer delete a message on this device (disappearing messages
            // obey preserve_history), and
            // the menu says so rather than promise every device.
            subtitle: preservesHistory(this.#store.settings)
                ? room
                    ? t('Messages vanish this long after sending; with full history on, a copy stays here. Moderators only.')
                    : t('Messages vanish this long after sending; with full history on, this device keeps a copy.')
                : room
                  ? t("Messages vanish from every member's device this long after sending. Moderators only.")
                  : t('Messages vanish on both sides this long after sending.'),
            items: choices.map((s) => ({
                label: ephemeralLabel(s),
                icon: s ? 'timer' : 'close',
                checked: s === now,
                run: () => void this.set(acc, jid, s),
            })),
        });
    }
}

/** A timer in words: "Off", "5 minutes", "8 hours", "4 weeks", as a Telegram secret chat's (state/mtproto.ts); Telegram's month "1 month". */
export function ephemeralLabel(seconds: number): string {
    return seconds === TELEGRAM_MONTH ? tn('{n} month', '{n} months', 1) : ttlLabel(seconds);
}

export function ephemeral(store: Store): Ephemeral {
    return store.feature('ephemeral', (s) => new Ephemeral(s));
}

// Made when a store opens, so a <TimerChanged> before any chat is drawn is kept.
onStoreOpen((s) => void ephemeral(s));
