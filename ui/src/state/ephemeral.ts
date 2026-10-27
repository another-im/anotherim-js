import { t, tn } from '../i18n/index.js';
import { gatewayFor } from './gateway-chat.js';
import { ttlLabel } from './mtproto.js';
import { Observable } from './observable.js';
import { reason } from './reason.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Disappearing messages (XEP-0466 Ephemeral Messages, libtacky's `ephemeral`
 * module; app 0.7.9): one timer per chat, synced across our own devices and
 * agreed with the peer. A message sent while it runs carries its expiry
 * (Message.expires_at) and goes from every device when it passes (`message
 * <Expired>`, state/history.ts); a change of the timer is a notice row in
 * the chat (content `ephemeral_timer`, views/rows/service-row.ts).
 *
 * This holds each chat's timer for the menus and the header's mark: asked
 * once per chat (`ephemeral get_timer`), then kept by `ephemeral
 * <TimerChanged>`. A libtacky without the module answers "not implemented"
 * and the account's whole surface stays hidden.
 */

/** The timers offered, in seconds; 0 is off. */
export const EPHEMERAL_CHOICES: readonly number[] = [0, 300, 3600, 28_800, 86_400, 604_800, 2_419_200];

/** Telegram's month, as its auto-delete counts one (31 days). */
export const TELEGRAM_MONTH = 2_678_400;

/**
 * A Telegram contact's timers, through the gateway: the three Telegram's
 * auto-delete has (tackygram 0.3.9 maps them; it answers another with the
 * nearest, which `<TimerChanged>` then says).
 */
export const TELEGRAM_CHOICES: readonly number[] = [0, 86_400, 604_800, TELEGRAM_MONTH];

/** A chat's key: its bare JID, a room's without the `?join` its chat JID carries. */
function key(acc: string, jid: string): string {
    return `${acc}\n${jid.split('/')[0]!.replace(/\?join$/, '').toLowerCase()}`;
}

export class Ephemeral extends Observable {
    #store: Store;
    #timers = new Map<string, number>();
    #asked = new Set<string>();
    /** Accounts whose libtacky answered: the module is there. */
    #working = new Set<string>();
    /** Accounts whose libtacky has no such module. */
    #missing = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const onChanged = (a: Record<string, unknown>) => {
            const acc = typeof a.acc === 'string' ? a.acc : '';
            const jid = typeof a.jid === 'string' ? a.jid : '';
            if (!acc || !jid) return;
            this.#working.add(acc);
            this.#timers.set(key(acc, jid), Math.max(0, Number(a.seconds) || 0));
            this.changed();
        };
        for (const name of ['TimerChanged', '<TimerChanged>']) store.backend.on('ephemeral', name, onChanged);
    }

    /** The chat's timer in seconds, 0 when off or not known yet. */
    timer(acc: string, jid: string): number {
        return this.#timers.get(key(acc, jid)) ?? 0;
    }

    /** Whether the account's libtacky keeps timers: known once it has answered one. */
    supported(acc: string): boolean {
        return this.#working.has(acc);
    }

    /** Ask the chat's timer once; a menu or a header drawing calls it. */
    ensure(acc: string, jid: string): void {
        const k = key(acc, jid);
        if (!acc || !jid || this.#asked.has(k) || this.#missing.has(acc)) return;
        this.#asked.add(k);
        void this.#store.backend
            .request<number>('ephemeral', 'get_timer', { acc, jid: jid.split('/')[0]! })
            .then((v) => {
                this.#working.add(acc);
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
        this.changed();
        try {
            await this.#store.backend.request('ephemeral', 'set_timer', { acc, jid: jid.split('/')[0]!, seconds });
        } catch (err) {
            if (was === undefined) this.#timers.delete(k);
            else this.#timers.set(k, was);
            this.changed();
            this.#store.ui.toast(t('Could not set the timer: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /** Pick the timer, from a menu at `at`: Telegram's three for a contact through its gateway. */
    menu(acc: string, jid: string, at: { x: number; y: number }): void {
        const now = this.timer(acc, jid);
        const choices = gatewayFor(this.#store, acc, jid)?.kind === 'telegram' ? TELEGRAM_CHOICES : EPHEMERAL_CHOICES;
        this.#store.ui.menu({
            x: at.x,
            y: at.y,
            title: t('Disappearing messages'),
            subtitle: t('New messages in this chat disappear from every device, on both sides, this long after they are sent.'),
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
