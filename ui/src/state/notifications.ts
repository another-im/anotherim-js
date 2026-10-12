import type { Store } from './store.js';
import { mutes } from './mute.js';
import { sameChat } from '../protocol/model.js';
import { noticeJid, noticeKey } from '../push/notice.js';
import type { AndroidShell } from './android-shell.js';
import { androidCallbacks } from './android-shell.js';

/**
 * Notifications from the live session: `NotificationController.cpp`'s job.
 *
 * tacky decides what deserves an alert -- a message past the read watermark,
 * after a short delay in which a chat being read marks it read, and never
 * one for the chat the user is looking at (`chats looking`: the chat shown,
 * state/chat-screen.ts, in an active app) -- so every `notify <Notify>` is
 * shown while the window lacks the focus, one notice per chat replaced as
 * more arrive, and `message <OwnRead>` withdraws a chat's notice wherever
 * the watermark moved (here, another tab, another device). A click opens
 * that chat.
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
    /** The chat's picture as a `data:` URL, when one is loaded. */
    icon?: string;
}

/** Whether the page's window is in front and has the keyboard. */
export function windowFocused(doc: Document | undefined = globalThis.document): boolean {
    return !!doc && doc.visibilityState === 'visible' && doc.hasFocus();
}

export interface Notifier {
    /** Whether notices can be shown right now (permission granted). */
    ready(): boolean;
    show(key: string, alert: Alert): void;
    withdraw(key: string): void;
    withdrawAll(): void;
}

/**
 * A chat's notice key: `acc\u001fjid`, both lower-cased but for a resource
 * (push/notice.ts `noticeKey`), as the worker's and the shells' push notices
 * are keyed from the server's nodeprepped account and sender.
 */
export function keyFor(acc: string, jid: string): string {
    return noticeKey(acc, jid);
}

export class Notifications {
    #store: Store;
    #notifier: Notifier;

    /**
     * `focused`: whether the user is looking at the app now, in which case
     * no notice goes up (the user, 2026-10-05: "when new message received,
     * we need dbus notify send just like Gajim and Dino -- avatar, chat,
     * message, if not focused / not muted"). The window having the focus by
     * default; boot passes `() => false` for Android, whose notices follow
     * the activity's own rules.
     */
    constructor(store: Store, notifier: Notifier, focused: () => boolean = windowFocused) {
        this.#store = store;
        this.#notifier = notifier;
        // The mute cache must be listening before the first row arrives.
        mutes(store);
        const onNotify = (args: Record<string, unknown>) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (!acc || !jid || !this.#notifier.ready()) return;
            // The app in front: the message is a click away. The chat on
            // screen tacky keeps quiet itself, on Android too.
            if (focused()) return;
            const mention = args.mention === true || args.mention === 1 || args.mention === '1';
            // A muted chat is quiet, not hidden (NOTIFY.md §2): its count moves,
            // no notice -- but a mention in a chat muted "mentions only" (a
            // room's default) is what tacky alerted for, and is shown.
            if (mutes(this.#store).silences(acc, jid, mention)) return;
            const unread = Number(args.unread ?? 0) || 0;
            const nick = str(args.nick);
            // As Gajim and Dino word it: the chat's name over the message --
            // a contact's name, or the room's with the sender's nick leading
            // the words -- and the chat's picture beside them.
            const row = this.#store.state.chats.find((c) => sameChat(c, acc, jid));
            const room = !!row?.groupchat;
            const chatName = row?.name || (room ? '' : nick) || jid;
            const body = str(args.body);
            this.#notifier.show(keyFor(acc, jid), {
                acc,
                jid,
                // An alert with a blank sender is worse than one naming the JID.
                title: chatName,
                body: room && nick ? `${nick}: ${body}` : body,
                unread,
                mention,
                icon: this.#store.avatars?.src(acc, jid) || undefined,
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
    }

    /**
     * A notice was clicked: raise the window and open that chat, on its
     * account (which comes to the front with it). A notice with no chat
     * brings its account forward alone.
     */
    activate(acc: string, jid: string): void {
        const { accounts, accountsKnown } = this.#store.state;
        // A push's notice names the account as the server writes it, lower
        // case (push/notice.ts noticeJid): the account is ours as typed.
        const lower = noticeJid(acc);
        const ours = accounts.find((a) => a === acc) ?? accounts.find((a) => noticeJid(a) === lower) ?? acc;
        const known = !!acc && (!accountsKnown || accounts.includes(ours));
        if (jid) void this.#store.openChat(jid, known ? ours : undefined);
        else if (known && ours !== this.#store.state.activeAccount) this.#store.selectAccount(ours);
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
            icon: a.icon || './icons/icon-192.png',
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
        void invoke('notify_show', { key, title: a.title, body: a.body, icon: a.icon ?? null });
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
