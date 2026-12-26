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

/** The address as it was before the start took a link out of it; null once the start is through. */
let taken: string | null = null;

/** The start is about to take a link out of the address (deep-link.ts, boot.ts `takeNoticeChat`). */
export function linkTaken(loc: Pick<Location, 'pathname' | 'search' | 'hash'>): void {
    taken ??= loc.pathname + loc.search + loc.hash;
}

/** A start that failed did nothing with its link: back in the address, for whichever reload comes. */
function putLinkBack(): void {
    if (taken === null) return;
    history.replaceState(history.state, '', taken);
    taken = null;
}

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

/**
 * Whether `err` is libtacky refusing a store a newer libtacky wrote (its
 * storage error NEWER): this build was installed over a
 * newer one and the data is that one's. Nothing was changed in
 * it; only the newer build reads it.
 */
export function isNewerStore(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    return msg.includes('written by a newer libtacky');
}

/** What the page says when the data is a newer build's. */
export const newerStoreText = (): string => t('This data is from a newer version of another.im. Install the newer version again.');

/**
 * The page a store from a newer build leaves: what to do, and no Retry, since
 * nothing here can open it. Never an empty chat list in its place.
 */
export function showNewerStore(env: Pick<BootFailureEnv, 'doc'> = defaultEnv()): void {
    const { doc } = env;
    const body = doc.body;
    if (body.querySelector('.boot-failure.newer-store')) return;
    body.textContent = '';
    const box = doc.createElement('div');
    box.className = 'boot-failure newer-store';
    const p = doc.createElement('p');
    p.textContent = newerStoreText();
    box.append(p);
    body.append(box);
}

/** Put the failure in the page, with its Retry button. */
export function showBootFailure(err: unknown, env: BootFailureEnv = defaultEnv()): void {
    putLinkBack();
    if (isNewerStore(err)) {
        showNewerStore(env);
        return;
    }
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

/** What the page says when its start stalls (boot-watch.ts). */
export const bootStallText = (): string => t('another.im is taking too long to start.');

/**
 * A start that stalled (boot-watch.ts, `BOOT_STALL_MS` in sight short of
 * `ready`): said over whatever the page has drawn, with Retry and -- once
 * per launch, as a failure -- a reload of its own a few seconds on. Over the
 * page rather than in place of it, and outside the body, which the start
 * empties as it puts the shell in: a start that gets there after all takes
 * the box away (`hideBootStall`) and is not reloaded under the person.
 * [phase] is where it stopped, in small print.
 */
export function showBootStall(phase: string, env: BootFailureEnv = defaultEnv(), done: () => boolean = () => false): void {
    const { doc } = env;
    if (doc.getElementById('boot-stall')) return;
    // Not before the reload: a start that gets there after all follows the link itself.
    const reload = () => {
        putLinkBack();
        env.reload();
    };
    const box = doc.createElement('div');
    box.id = 'boot-stall';
    box.className = 'boot-failure boot-stall';
    box.setAttribute('role', 'alert');
    const p = doc.createElement('p');
    p.textContent = bootStallText();
    const where = doc.createElement('p');
    where.className = 'boot-stall-phase';
    where.textContent = phase;
    const retry = doc.createElement('button');
    retry.type = 'button';
    retry.textContent = t('Retry');
    retry.addEventListener('click', reload);
    box.append(p, retry);
    if (takeRetry(env)) {
        const note = doc.createElement('p');
        note.textContent = t('Trying again in a few seconds…');
        box.append(note);
        env.setTimeout(() => {
            if (!done()) reload();
        }, BOOT_RETRY_MS);
    }
    box.append(where);
    doc.documentElement.append(box);
}

/** The start got there: a stall's box goes, and the link it took is the app's to follow. */
export function hideBootStall(doc: Document = document): void {
    taken = null;
    doc.getElementById('boot-stall')?.remove();
}
