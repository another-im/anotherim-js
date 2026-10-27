import { t } from '../i18n/index.js';

/**
 * The page a failed boot leaves (main.ts): what went wrong, a Retry button
 * that reloads, and -- once per launch -- a reload of its own after a few
 * seconds, since most failures at boot are passing ones (the phone's
 * network or Keystore not back yet after an unlock). The once is kept in
 * sessionStorage, which a reload keeps and a new launch does not; a store
 * another tab holds is not passing, so it is never retried by itself.
 * No view import here: main.ts loads this before any view module.
 */

/** How long the page waits before its one retry. */
export const BOOT_RETRY_MS = 3000;
/** The sessionStorage key that says this launch has had its retry. */
export const BOOT_RETRY_KEY = 'anotherim.bootRetried';

export interface BootFailureEnv {
    doc: Document;
    reload: () => void;
    storage: () => Pick<Storage, 'getItem' | 'setItem'> | null;
    setTimeout: (fn: () => void, ms: number) => unknown;
}

const defaultEnv = (): BootFailureEnv => ({
    doc: document,
    reload: () => location.reload(),
    storage: () => globalThis.sessionStorage ?? null,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
});

/** Whether this launch may still retry by itself; marks it as used when it may. */
function takeRetry(env: BootFailureEnv): boolean {
    try {
        const s = env.storage();
        if (!s || s.getItem(BOOT_RETRY_KEY)) return false;
        s.setItem(BOOT_RETRY_KEY, '1');
        return true;
    } catch {
        // No storage (a private window, blocked site data): no retry by
        // itself, since nothing would stop it looping.
        return false;
    }
}

/** Put the failure in the page, with its Retry button. */
export function showBootFailure(err: unknown, env: BootFailureEnv = defaultEnv()): void {
    const busy = (err as { code?: string } | null)?.code === 'store-busy';
    const text = busy
        ? t('another.im is already open in another tab. Use that tab, or close it and reload this one.')
        : t('another.im failed to start: {error}', {
              error: err instanceof Error ? err.message : String(err),
          });
    const { doc } = env;
    const body = doc.body;
    body.textContent = '';
    const box = doc.createElement('div');
    box.className = 'boot-failure';
    const p = doc.createElement('p');
    p.textContent = text;
    const retry = doc.createElement('button');
    retry.type = 'button';
    retry.textContent = t('Retry');
    retry.addEventListener('click', () => env.reload());
    box.append(p, retry);
    if (!busy && takeRetry(env)) {
        const note = doc.createElement('p');
        note.textContent = t('Trying again in a few seconds…');
        box.append(note);
        env.setTimeout(() => env.reload(), BOOT_RETRY_MS);
    }
    body.append(box);
}
