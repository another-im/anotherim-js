import type { Store } from './store.js';
import { groupCalls, ringsForVoice, voiceAlertText, voiceOf } from './group-calls.js';
import { muc3Channels } from './muc3-channel.js';
import { mutes } from './mute.js';
import type { AndroidShell } from './android-shell.js';
import { androidCallbacks } from './android-shell.js';

/**
 * Notifications from the live session: `NotificationController.cpp`'s job.
 *
 * tacky decides what deserves an alert -- a message past the read watermark,
 * after a short delay in which a chat being read marks it read -- so every
 * `notify <Notify>` is shown, one notice per chat replaced as more arrive,
 * and `message <OwnRead>` withdraws a chat's notice wherever the watermark
 * moved (here, another tab, another device). A click opens that chat.
 *
 * Where it is shown is the notifier's business: the service worker's
 * `showNotification` in a browser (the only kind Android Chrome allows, and
 * the one whose click survives the tab being in the background), the
 * `Notification` constructor where there is no worker, and the desktop
 * shell's own (`src-tauri`, freedesktop notifications) in Tauri, whose
 * webview grants no notification permission of its own.
 *
 * Pushes while no page is open are `push.ts` and the service worker.
 */

export interface Alert {
    acc: string;
    jid: string;
    title: string;
    body: string;
    unread: number;
    mention: boolean;
}

export interface Notifier {
    /** Whether notices can be shown right now (permission granted). */
    ready(): boolean;
    show(key: string, alert: Alert): void;
    withdraw(key: string): void;
    withdrawAll(): void;
}

/** A JID cannot contain a control character, so this cannot collide. */
export function keyFor(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

/** The voice notice's key: beside the room's message notice, never in its place. */
export function voiceKeyFor(acc: string, jid: string): string {
    return `${acc}\u001fvoice\u001f${jid}`;
}

export class Notifications {
    #store: Store;
    #notifier: Notifier;

    constructor(store: Store, notifier: Notifier) {
        this.#store = store;
        this.#notifier = notifier;
        // The mute cache must be listening before the first row arrives.
        mutes(store);
        const onNotify = (args: Record<string, unknown>) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (!acc || !jid || !this.#notifier.ready()) return;
            // A muted chat is quiet, not hidden (NOTIFY.md §2): its count moves, no notice.
            if (mutes(this.#store).isMuted(acc, jid)) return;
            const unread = Number(args.unread ?? 0) || 0;
            const nick = str(args.nick) || jid;
            this.#notifier.show(keyFor(acc, jid), {
                acc,
                jid,
                // An alert with a blank sender is worse than one naming the JID.
                title: unread > 1 ? `${nick} (${unread})` : nick,
                body: str(args.body),
                unread,
                mention: args.mention === true || args.mention === 1 || args.mention === '1',
            });
        };
        const onRead = (args: Record<string, unknown>) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (acc && jid) this.#notifier.withdraw(keyFor(acc, jid));
        };
        // Bare on the JSON wire, bracketed in the Qt client's C++; both.
        for (const name of ['Notify', '<Notify>']) store.backend.on('notify', name, onNotify);
        for (const name of ['OwnRead', '<OwnRead>']) store.backend.on('message', name, onRead);
        this.#wireVoice();
    }

    /**
     * Voice started by someone else (GROUPCALLS.md §3.1): "Voice in <room>",
     * "N in voice", under a key of its own beside the chat's message notice,
     * withdrawn when the session ends or we join. Where the rule rings
     * (`ringsForVoice`: a text channel of at most five members) the
     * incoming-call host draws its dialog as well; this client has no call
     * sound to play for either, which is reported rather than faked.
     */
    #wireVoice(): void {
        const gc = groupCalls(this.#store);
        const chatOf = (acc: string, jid: string) =>
            acc === this.#store.state.activeAccount ? this.#store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === jid) : undefined;
        gc.onAvailable = (c) => {
            if (!this.#notifier.ready() || mutes(this.#store).isMuted(c.acc, c.jid)) return;
            const chat = chatOf(c.acc, c.jid);
            const info = muc3Channels(this.#store).infoFor(c.acc, c.jid);
            const kind = chat ? voiceOf(chat).kind : info?.voice ?? 'text';
            const name = chat?.name || info?.name || c.jid;
            const { title, body } = voiceAlertText(name, c.participants);
            this.#notifier.show(voiceKeyFor(c.acc, c.jid), {
                acc: c.acc,
                jid: c.jid,
                title,
                body,
                unread: 0,
                mention: ringsForVoice(kind, info?.members ?? 0),
            });
        };
        gc.onSettled = (acc, jid) => this.#notifier.withdraw(voiceKeyFor(acc, jid));
    }

    /** A notice was clicked: raise the window and open that chat. */
    activate(acc: string, jid: string): void {
        if (acc && acc !== this.#store.state.activeAccount && this.#store.state.accounts.includes(acc)) {
            this.#store.selectAccount(acc);
        }
        if (jid) void this.#store.openChat(jid);
    }

    /** Nothing is coming to withdraw what is on screen. */
    withdrawAll(): void {
        this.#notifier.withdrawAll();
    }
}

/** The browser's notices, through the service worker when there is one. */
export class WebNotifier implements Notifier {
    #open = new Map<string, Notification>();
    #onClick: (acc: string, jid: string) => void;

    constructor(onClick: (acc: string, jid: string) => void) {
        this.#onClick = onClick;
    }

    ready(): boolean {
        return typeof Notification !== 'undefined' && Notification.permission === 'granted';
    }

    show(key: string, a: Alert): void {
        const options: NotificationOptions & { renotify?: boolean } = {
            body: a.body,
            tag: key,
            renotify: true,
            icon: './icons/icon-192.png',
            badge: './icons/badge-96.png',
            data: { acc: a.acc, jid: a.jid },
        };
        void this.#registration().then((reg) => {
            if (reg) {
                // Its click goes to the worker, which messages the page back
                // (`anotherim:open-chat`, main.ts).
                return reg.showNotification(a.title, options);
            }
            this.#open.get(key)?.close();
            const n = new Notification(a.title, options);
            n.onclick = () => {
                window.focus();
                n.close();
                this.#onClick(a.acc, a.jid);
            };
            this.#open.set(key, n);
            return undefined;
        });
    }

    withdraw(key: string): void {
        this.#open.get(key)?.close();
        this.#open.delete(key);
        void this.#registration().then(async (reg) => {
            for (const n of (await reg?.getNotifications({ tag: key })) ?? []) n.close();
        });
    }

    withdrawAll(): void {
        for (const n of this.#open.values()) n.close();
        this.#open.clear();
        void this.#registration().then(async (reg) => {
            for (const n of (await reg?.getNotifications()) ?? []) n.close();
        });
    }

    async #registration(): Promise<ServiceWorkerRegistration | null> {
        if (!('serviceWorker' in navigator)) return null;
        try {
            return (await navigator.serviceWorker.getRegistration()) ?? null;
        } catch {
            return null;
        }
    }
}

/** The desktop shell's notices: `src-tauri/src/notify.rs` behind two commands. */
export class TauriNotifier implements Notifier {
    #alerts = new Map<string, Alert>();

    constructor(onClick: (acc: string, jid: string) => void) {
        void import('@tauri-apps/api/event').then(({ listen }) =>
            listen<{ key: string }>('notification://activated', (e) => {
                const a = this.#alerts.get(e.payload.key);
                if (a) onClick(a.acc, a.jid);
            }),
        );
    }

    ready(): boolean {
        return true;
    }

    show(key: string, a: Alert): void {
        this.#alerts.set(key, a);
        void invoke('notify_show', { key, title: a.title, body: a.body });
    }

    withdraw(key: string): void {
        this.#alerts.delete(key);
        void invoke('notify_withdraw', { key });
    }

    withdrawAll(): void {
        for (const key of [...this.#alerts.keys()]) this.withdraw(key);
    }
}

/**
 * The Android app's notices: the shell's NotificationManager behind the
 * bridge (ShellNotifications.kt), which also shows the pushes that arrive
 * while the page is not in front. A tap comes back as `__anotherActivate`,
 * or through `takeActivation` when the tap is what started the app.
 */
export class AndroidNotifier implements Notifier {
    #shell: AndroidShell;

    constructor(shell: AndroidShell, onClick: (acc: string, jid: string) => void) {
        this.#shell = shell;
        androidCallbacks().__anotherActivate = onClick;
        try {
            const first = shell.takeActivation();
            if (first) {
                const { acc, jid } = JSON.parse(first) as { acc?: string; jid?: string };
                if (jid) onClick(str(acc), jid);
            }
        } catch (err) {
            console.warn('anotherim: the activation could not be read', err);
        }
    }

    ready(): boolean {
        return this.#shell.notificationsAllowed();
    }

    show(key: string, a: Alert): void {
        this.#shell.notify(key, a.title, a.body, a.acc, a.jid);
    }

    withdraw(key: string): void {
        this.#shell.withdraw(key);
    }

    withdrawAll(): void {
        this.#shell.withdrawAll();
    }
}

async function invoke(cmd: string, args: Record<string, unknown>): Promise<void> {
    try {
        const { invoke: call } = await import('@tauri-apps/api/core');
        await call(cmd, args);
    } catch (err) {
        console.warn(`anotherim: ${cmd} failed`, err);
    }
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}
