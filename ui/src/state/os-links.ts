import { androidCallbacks, type AndroidShell } from './android-shell.js';
import { isTg, parseTelegramLink } from './telegram-link.js';

/**
 * An `xmpp:` or a `tg:` link the system opened the app with: one clicked in
 * a browser or another program, which the desktop entry
 * (`x-scheme-handler/xmpp`, `/tg`) or the Android manifest's VIEW filters
 * send here; on Android a t.me address too, where the user allowed it. The shell keeps it until
 * the page takes it -- the page may not be up when it comes -- and says
 * when one is waiting: the desktop shell's `deep-link` event
 * (src-tauri/src/deep_link.rs), the Android app's `__anotherDeepLink`
 * (MainActivity.kt). Taken once at start and once per announcement, so a
 * link is followed exactly once whichever came first.
 *
 * What it means is `deep-link.ts`'s, through the shell's `followUri`: the
 * same path as such a link in a message, asking before anything acts
 * for the user.
 */

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
type Listen = (event: string, fn: () => void) => Promise<unknown>;

export interface OsLinkEnv {
    tauri: { invoke: () => Promise<Invoke>; listen: () => Promise<Listen> } | null;
    android: Pick<AndroidShell, 'takeDeepLink'> | null;
}

/** The shell's own way in for a link, for this host. */
export function installOsLinks(env: OsLinkEnv, follow: (uri: string) => void): void {
    const take = (uri: string | null | undefined) => {
        if (typeof uri === 'string' && (/^xmpp:/i.test(uri) || isTg(uri) || parseTelegramLink(uri))) follow(uri);
    };
    const android = env.android;
    if (android) {
        const fromShell = () => take(android.takeDeepLink());
        androidCallbacks().__anotherDeepLink = fromShell;
        fromShell();
        return;
    }
    const tauri = env.tauri;
    if (!tauri) return;
    const fromShell = async () => {
        try {
            take((await (await tauri.invoke())('deep_link_take')) as string | null);
        } catch {
            // The shell could not answer: nothing to take.
        }
    };
    void tauri
        .listen()
        .then((listen) => listen('deep-link', () => void fromShell()))
        .catch(() => undefined);
    void fromShell();
}

/** The real Tauri halves, imported on first use so a browser build never loads them. */
export const tauriOsLinks: NonNullable<OsLinkEnv['tauri']> = {
    invoke: async () => (await import('@tauri-apps/api/core')).invoke as Invoke,
    listen: async () => (await import('@tauri-apps/api/event')).listen as unknown as Listen,
};
