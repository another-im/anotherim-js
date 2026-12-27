import type { Store } from './store.js';
import { fileKindWord, unreadableWords } from '../protocol/model.js';
import { noticeChats } from './notice-context.js';
import { noticeSoundName, soundOn, throttleMs } from './notifications.js';
import { t } from '../i18n/index.js';

/*
 * What the Mac's shell is told of the notices
 * (src-tauri/src/notify.rs `notify_context`): every chat's name, whether it
 * is a room and how quiet (state/notice-context.ts), whether the throttle
 * runs, the notice sound, and the words of the notices' Reply and Mark as
 * read. While the main window is hidden macOS throttles this page (App Nap,
 * WebKit's hidden-page timers), so the shell posts a message's notice from
 * libtacky's own frame, worded and muted as this page would; the page's
 * notice for the same message then only replaces it quietly.
 */

export interface NoticeShell {
    context(json: string): Promise<unknown> | void;
}

/** How long after a change the shell is told, so a burst of changes is told once. */
export const NOTICE_SHELL_DELAY_MS = 1_000;

/** The context as the shell reads it. */
export function noticeShellContext(store: Store): string {
    return JSON.stringify({
        chats: noticeChats(store),
        throttle: throttleMs(store) > 0,
        sound: soundOn(store) ? noticeSoundName(store) : '',
        words: {
            reply: t('Reply'),
            read: t('Mark read'),
            send: t('Send'),
            placeholder: t('Message'),
            unreadable: unreadableWords(),
            // A file sent with no caption, by `notify <Notify>`'s `file_kind` (libtacky 1.5.0).
            // `app` leads what an app says (`app_id`).
            files: { ...Object.fromEntries(['picture', 'video', 'voice', 'audio', 'file'].map((k) => [k, fileKindWord(k)])), app: t('App') },
        },
    });
}

/**
 * Keep `shell` told of the context as the store changes: at once, then at
 * most once per NOTICE_SHELL_DELAY_MS, and only when it changed. Answers the
 * function that stops it.
 */
export function noticeShellSync(store: Store, shell: NoticeShell, timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'> = globalThis): () => void {
    let sent = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () => {
        timer = undefined;
        const json = noticeShellContext(store);
        if (json === sent) return;
        sent = json;
        try {
            const r = shell.context(json);
            if (r && typeof (r as Promise<unknown>).catch === 'function')
                (r as Promise<unknown>).catch((err: unknown) => {
                    if (sent === json) sent = '';
                    console.warn('anotherim: the notice context did not reach the shell', err);
                });
        } catch (err) {
            sent = '';
            console.warn('anotherim: the notice context did not reach the shell', err);
        }
    };
    send();
    const later = () => {
        if (timer === undefined) timer = timers.setTimeout(send, NOTICE_SHELL_DELAY_MS);
    };
    // The chats and their mutes are the store's; the sound and the throttle Settings'.
    const offs = [store.subscribe(later), store.settings.subscribe(later)];
    return () => {
        offs.forEach((off) => off());
        if (timer !== undefined) timers.clearTimeout(timer);
    };
}

/** The desktop shell's command for it. */
export const tauriNoticeShell: NoticeShell = {
    async context(json) {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke('notify_context', { json });
    },
};

/** Whether this desktop app runs on a Mac, where the shell posts notices of its own. */
export function macDesktop(ua: string = globalThis.navigator?.userAgent ?? ''): boolean {
    return /Mac OS X|Macintosh/.test(ua);
}
