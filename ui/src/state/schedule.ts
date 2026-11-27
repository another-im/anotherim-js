import type { Store } from './store.js';
import { roomOf, type ChatEntry, type Message } from '../protocol/model.js';
import type { ScheduleSupport } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';
import { t } from '../i18n/index.js';
import { mlsChannels } from './mls-channels.js';
import { mlsRooms } from './mls-rooms.js';
import { accChatKey } from './per-account.js';

/**
 * Scheduled messages (https://ns.another.im/schedule/0, libtacky 1.1.4; the user,
 * 2026-10-26: "set to send after 8 hours"). A message written now is handed
 * to the chat's scheduler -- the account's server, or a gateway that holds
 * it in its own network's scheduled messages (Telegram) -- and sent at its
 * time; until then it is a row of `schedule list`, never of the history.
 * Every device of the account sees the same list, and libtacky says
 * `schedule <Changed>` with the chat's count whenever it changed, here or
 * elsewhere, so each chat's list is read on first use and again on that
 * event.
 *
 * Whether a chat can be scheduled at all (`schedule supported`) is asked
 * once per chat and connection: a room only while we are its MUC/Sub
 * subscriber (the user's fourth answer), never a secret chat or a room's
 * private message. Sending without sound needs no scheduler and is offered
 * everywhere.
 *
 * Nor a room or channel MLS seals (libtacky 1.3.0, mls-0 §5: a scheduler
 * would send the message unencrypted): `supported` says `mls` there, and
 * the Send menu leaves "Schedule message…" out while the room's MLS
 * status or the channel says MLS (`mlsSeals`), read afresh at each `mls
 * <Status>` or `<ChannelStatus>`. What waited there when MLS came on
 * libtacky cancels, with a notice in the chat (`schedule_cancelled`).
 */
export class Schedule extends Observable {
    #store: Store;
    #lists = new Map<string, Message[]>();
    #reading = new Set<string>();
    /** A read that should run once more after the one out (a <Changed> during it). */
    #again = new Set<string>();
    #support = new Map<string, ScheduleSupport>();
    #asking = new Map<string, Promise<ScheduleSupport>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('schedule', 'Changed', (args) => {
            const acc = String(args.acc ?? '');
            const chat = String(args.chat ?? '');
            if (!acc || !chat) return;
            const count = Number(args.count) || 0;
            const k = this.#keyFor(acc, chat);
            if (!count) {
                // Nothing left: no need to ask.
                if (this.#lists.get(k)?.length) {
                    this.#lists.set(k, []);
                    this.changed();
                } else if (!this.#lists.has(k)) {
                    this.#lists.set(k, []);
                }
                return;
            }
            this.#read(acc, k.slice(acc.length + 1));
        });
        // MLS on or off in a room or channel: what libtacky said of its
        // scheduling is asked again.
        const sealedChanged = (args: Record<string, unknown>) => {
            const acc = String(args.acc ?? '');
            const bare = String(args.jid ?? '').replace(/\?join$/, '');
            if (!acc || !bare) return;
            const gone = [accChatKey(acc, bare), accChatKey(acc, `${bare}?join`)].filter((k) => this.#support.delete(k));
            if (gone.length) this.changed();
        };
        store.backend.on('mls', 'Status', sealedChanged);
        store.backend.on('mls', 'ChannelStatus', sealedChanged);
        store.onConnected((acc) => {
            // What the schedulers said may have changed while away, and a
            // chat's support was perhaps `offline`.
            for (const k of [...this.#support.keys()]) if (k.startsWith(`${acc}\n`)) this.#support.delete(k);
            for (const k of [...this.#lists.keys()]) {
                if (!k.startsWith(`${acc}\n`)) continue;
                this.#read(acc, k.slice(acc.length + 1));
            }
            this.changed();
        });
        // The reason, and that nothing was lost: the message is back in the
        // composer (drafts.ts, `restore`; the audit of 2026-10-26, finding 8).
        store.onScheduleRefused = (err) => store.ui.toast(`${refusalText(err)} ${t('The message is back in the field.')}`, 8000);
    }

    /** The chat's scheduled messages by their time; [] until read (and the read is started). */
    list(acc: string, jid: string): readonly Message[] {
        const k = accChatKey(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid) this.#read(acc, jid);
        return [];
    }

    /** How many the chat has, for the chip over the composer. */
    count(acc: string, jid: string): number {
        return this.list(acc, jid).length;
    }

    /** What was said of the chat's scheduling, or null while not asked yet (the ask is started). */
    support(acc: string, jid: string): ScheduleSupport | null {
        const k = accChatKey(acc, jid);
        const got = this.#support.get(k);
        if (got) return got;
        if (acc && jid) void this.supported(acc, jid).catch(() => undefined);
        return null;
    }

    /**
     * Whether what goes to the chat is sealed by MLS now: a room whose MLS
     * status is on (or whose group is on its way), or an MLS channel.
     * Nothing is scheduled there (libtacky refuses it: `mls`).
     */
    mlsSeals(acc: string, chat: ChatEntry): boolean {
        if (mlsChannels(this.#store).isMls(acc, chat)) return true;
        return !!chat.groupchat && mlsRooms(this.#store).status(acc, roomOf(chat.jid))?.on === true;
    }

    /** Whether the chat can be scheduled, asked once per connection. */
    supported(acc: string, jid: string): Promise<ScheduleSupport> {
        const k = accChatKey(acc, jid);
        const got = this.#support.get(k);
        if (got) return Promise.resolve(got);
        let asking = this.#asking.get(k);
        if (!asking) {
            asking = this.#store.api.scheduleSupported(acc, jid).then(
                (raw) => {
                    this.#asking.delete(k);
                    const s = normalSupport(raw);
                    // An answer for an account signed out is not kept: asked again once online.
                    if (s.reason !== 'offline') this.#support.set(k, s);
                    this.changed();
                    return s;
                },
                (err: unknown) => {
                    this.#asking.delete(k);
                    // A backend from before 1.1.4: nothing can be scheduled.
                    const s: ScheduleSupport = { supported: false, max_at: 0, reason: 'unsupported' };
                    this.#support.set(k, s);
                    this.changed();
                    console.warn('anotherim: schedule supported', errorText(err));
                    return s;
                },
            );
            this.#asking.set(k, asking);
        }
        return asking;
    }

    /** Send it now: it leaves the list, and reaches the history when its copy comes back. */
    sendNow(acc: string, jid: string, ts: number): Promise<void> {
        return this.#act(acc, jid, () => this.#store.api.scheduleSendNow(acc, jid, ts), (l) => l.filter((m) => m.timestamp !== ts));
    }

    /** Delete it: it is never sent. */
    cancel(acc: string, jid: string, ts: number): Promise<void> {
        return this.#act(acc, jid, () => this.#store.api.scheduleCancel(acc, jid, ts), (l) => l.filter((m) => m.timestamp !== ts));
    }

    /** A new time for it (microseconds). */
    reschedule(acc: string, jid: string, ts: number, at: number): Promise<void> {
        return this.#act(
            acc,
            jid,
            () => this.#store.api.scheduleEdit(acc, jid, ts, { at }),
            (l) => l.map((m) => (m.timestamp === ts ? { ...m, scheduled_at: at } : m)).sort(byTime),
        );
    }

    /** New words for it, from the composer's edit mode. */
    edit(acc: string, jid: string, ts: number, body: string): Promise<void> {
        return this.#act(
            acc,
            jid,
            () => this.#store.api.scheduleEdit(acc, jid, ts, { body }),
            (l) => l.map((m) => (m.timestamp === ts ? withBody(m, body) : m)),
        );
    }

    /**
     * One change: drawn at once as it will be (`guess`), then the list read
     * again; a refusal is the toast, and the read puts back what is true.
     */
    async #act(acc: string, jid: string, call: () => Promise<unknown>, guess: (l: Message[]) => Message[]): Promise<void> {
        const k = accChatKey(acc, jid);
        const held = this.#lists.get(k);
        if (held) {
            this.#lists.set(k, guess(held));
            this.changed();
        }
        try {
            await call();
        } catch (err) {
            this.#store.ui.toast(refusalText(err), 6000);
        }
        this.#read(acc, jid);
    }

    /** Read the chat's list; one read at a time per chat, a request during one runs once more after it. */
    #read(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (this.#reading.has(k)) {
            this.#again.add(k);
            return;
        }
        this.#reading.add(k);
        this.#store.api.scheduleList(acc, jid).then(
            (rows) => this.#done(acc, jid, k, rows),
            () => this.#done(acc, jid, k, this.#lists.get(k) ?? []),
        );
    }

    #done(acc: string, jid: string, k: string, rows: Message[]): void {
        this.#reading.delete(k);
        const list = rows.map(normalRow).sort(byTime);
        if (!same(this.#lists.get(k), list)) {
            this.#lists.set(k, list);
            this.changed();
        }
        if (this.#again.delete(k)) this.#read(acc, jid);
    }

    /** The list key of a chat an event names: as the views hold it (a room with `?join`), whichever form came. */
    #keyFor(acc: string, chat: string): string {
        const bare = chat.replace(/\?join$/, '');
        for (const k of [...this.#lists.keys(), ...this.#support.keys()]) {
            if (k === accChatKey(acc, chat) || k === accChatKey(acc, bare) || k === accChatKey(acc, `${bare}?join`)) return k;
        }
        return accChatKey(acc, chat);
    }
}

function normalSupport(raw: unknown): ScheduleSupport {
    const r = (raw ?? {}) as Partial<ScheduleSupport>;
    const supported = r.supported === true || (r.supported as unknown) === 1 || (r.supported as unknown) === '1';
    return { supported, max_at: Number(r.max_at) || 0, reason: supported ? '' : String(r.reason ?? 'unsupported') };
}

function normalRow(m: Message): Message {
    return {
        ...m,
        timestamp: Number(m.timestamp) || 0,
        scheduled_at: Number(m.scheduled_at) || 0,
        is_outgoing: true,
        silent: m.silent === true || (m.silent as unknown) === 1 || (m.silent as unknown) === '1',
    };
}

function withBody(m: Message, body: string): Message {
    const c = m.content ?? { type: 'text' };
    return { ...m, content: c.type === 'text' ? { ...c, body } : { ...c, caption: body } };
}

function byTime(a: Message, b: Message): number {
    return (a.scheduled_at ?? 0) - (b.scheduled_at ?? 0) || a.timestamp - b.timestamp;
}

function same(a: readonly Message[] | undefined, b: readonly Message[]): boolean {
    return (
        !!a &&
        a.length === b.length &&
        a.every((m, i) => {
            const n = b[i]!;
            return (
                m.timestamp === n.timestamp &&
                m.scheduled_at === n.scheduled_at &&
                m.server_status === n.server_status &&
                m.error === n.error &&
                !!m.silent === !!n.silent &&
                JSON.stringify(m.content) === JSON.stringify(n.content)
            );
        })
    );
}

/**
 * Why a chat cannot be scheduled, in words for the greyed menu item; ''
 * when it can.
 */
export function unsupportedText(s: ScheduleSupport | null): string {
    if (!s) return t('Checking whether this chat can be scheduled…');
    if (s.supported) return '';
    switch (s.reason) {
        case 'secret':
            return t('Secret chats cannot be scheduled');
        case 'pm':
            return t('Private messages in a room cannot be scheduled');
        case 'not_subscribed':
            return t('Subscribed rooms only');
        case 'offline':
            return t('Available once you are online');
        case 'matrix':
            return t('Encrypted Matrix chats cannot be scheduled');
        case 'mls':
            return t('Messages cannot be scheduled where MLS is on');
        default:
            return t('Your server cannot schedule messages');
    }
}

/** A scheduling refused, in words for a toast. */
export function refusalText(err: unknown): string {
    const why = errorText(err);
    if (/past what the scheduler takes|too-far|TOO_FAR/i.test(why)) return t('That time is too far ahead to schedule.');
    if (/as many scheduled messages|too-many|TOO_MANY/i.test(why)) return t('Too many scheduled messages already.');
    if (/SCHEDULE MLS|MLS seals/i.test(why)) return t('Messages cannot be scheduled where MLS is on');
    if (/MUC\/Sub subscriber/i.test(why)) return t('Messages to a room can be scheduled only while you are subscribed to it.');
    if (/keys are still being fetched|NOT_READY/i.test(why)) return t('The encryption keys are still being fetched. Try again in a moment.');
    return t('Could not schedule the message: {error}', { error: why });
}

/** The store's one `Schedule`. */
export function schedule(store: Store): Schedule {
    return store.feature('schedule', (s) => new Schedule(s));
}

// -- times -------------------------------------------------------------------

/** The sheet's presets, in microseconds from `now` (ms). */
export function presetTimes(now: number): { hour: number; eight: number; tomorrow: number } {
    const morning = new Date(now);
    morning.setDate(morning.getDate() + 1);
    morning.setHours(9, 0, 0, 0);
    return {
        hour: (now + 3_600_000) * 1000,
        eight: (now + 8 * 3_600_000) * 1000,
        tomorrow: morning.getTime() * 1000,
    };
}

/** A local `datetime-local` value (`YYYY-MM-DDTHH:MM`) for a time in microseconds. */
export function localInput(us: number): string {
    const d = new Date(Math.floor(us / 1000));
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A `datetime-local` value as microseconds since the epoch, local time; 0 when it is not one. */
export function fromLocalInput(v: string): number {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
    if (!m) return 0;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
    const ms = d.getTime();
    return Number.isFinite(ms) ? ms * 1000 : 0;
}

/**
 * Whether a picked time can be scheduled: ahead of now (a minute's grace,
 * since a time a few seconds past would go at once anyway) and not past the
 * scheduler's horizon (`maxAt`, 0 for none known). '' when fine, else why not.
 */
export function pickedTimeProblem(at: number, nowMs: number, maxAt: number): string {
    if (!at) return t('Pick a date and a time.');
    if (at <= nowMs * 1000) return t('Pick a time in the future.');
    if (maxAt && at > maxAt) return t('That time is too far ahead to schedule.');
    return '';
}
