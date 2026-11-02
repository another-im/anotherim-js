import { t } from '../i18n/index.js';
import { sameChat } from '../protocol/model.js';
import type { Call } from './calls.js';
import type { AppState, Store } from './store.js';
import { plainName } from './stranger-name.js';

/**
 * An incoming call's own desktop notice (linux-11, 2026-11-02): the caller's
 * name, "Incoming call", Answer and Decline, up while the call rings at us
 * and gone the moment it stops -- answered here or on another of our
 * devices, declined, called off, over. The shell posts it (src-tauri/src/
 * call_notice.rs: critical, resident, never expiring) and carries out its
 * buttons itself, as a call window's own (`call-window://action`), so all
 * this page does is say which calls ring.
 *
 * A message's notice (state/notifications.ts) is for a message; a call is
 * not one, and before this it had none of its own: a ringing call with the
 * window behind others was easy to miss, and on Wayland its window could
 * not come up by itself (no activation token without a click).
 *
 * The main window's alone (the owner of the calls); on desktops whose shell
 * has no call notice the command answers false and nothing changes.
 */
export interface CallNoticeShell {
    show(key: string, notice: { title: string; body: string; answer: string; decline: string; icon: string | null }): void;
    withdraw(key: string): void;
}

/** Whether `c` is a call ringing at us. */
export function ringingAtUs(c: Pick<Call, 'direction' | 'state'>): boolean {
    return c.direction === 'incoming' && c.state === 'ringing';
}

export class CallNotices {
    readonly #store: Store;
    readonly #shell: CallNoticeShell;
    /** The calls whose notice is up. */
    readonly #up = new Set<string>();

    constructor(store: Store, shell: CallNoticeShell) {
        this.#store = store;
        this.#shell = shell;
        store.subscribe((s) => this.#read(s));
        this.#read(store.state);
    }

    #read(s: AppState): void {
        for (const c of Object.values(s.calls)) {
            if (ringingAtUs(c) && !this.#up.has(c.key)) this.#show(c);
        }
        for (const key of [...this.#up]) {
            const c = s.calls[key];
            if (c && ringingAtUs(c)) continue;
            this.#up.delete(key);
            this.#shell.withdraw(key);
        }
    }

    #show(c: Call): void {
        this.#up.add(c.key);
        const row = this.#store.state.chats.find((x) => sameChat(x, c.acc, c.peer));
        this.#shell.show(c.key, {
            title: row ? plainName(this.#store, c.acc, row) : c.peer,
            body: c.video ? t('Incoming video call') : t('Incoming call'),
            answer: t('Answer'),
            decline: t('Decline'),
            icon: this.#store.avatars?.src(c.acc, c.peer) || null,
        });
    }
}

/** The desktop shell's: call_notice.rs behind two commands. */
export const tauriCallNotices: CallNoticeShell = {
    show(key, notice) {
        void invoke('notify_call', { key, ...notice });
    },
    withdraw(key) {
        void invoke('notify_call_withdraw', { key });
    },
};

async function invoke(cmd: string, args: Record<string, unknown>): Promise<void> {
    try {
        const { invoke: call } = await import('@tauri-apps/api/core');
        await call(cmd, args);
    } catch (err) {
        console.warn(`anotherim: ${cmd} failed`, err);
    }
}

/** The main window's call notices, once. */
export function useCallNotices(store: Store, shell: CallNoticeShell): CallNotices {
    return store.feature('call-notices', (s) => new CallNotices(s, shell));
}
