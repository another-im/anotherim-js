import { XDC_RELAY_PAGE } from '../protocol/xdc-origin.js';

/*
 * The page's end of an app's own origin (docs/webxdc.md "An origin of its
 * own"): the origin's boot page (ui/public/xdc-app/boot.js) in a hidden
 * frame, asked for one thing.
 */

/** One file for the origin's cache. */
export interface OriginFile {
    name: string;
    mime: string;
    bytes: Uint8Array;
}

export type BootAsk =
    /** Whether its service worker runs in this browser. */
    | { xdcBoot: 'check' }
    /** The app's files in place of whatever is there; `storage` into a localStorage still empty. */
    | { xdcBoot: 'install'; files: OriginFile[]; storage?: Record<string, string> }
    /** Everything the app kept, and the app, gone. */
    | { xdcBoot: 'forget' };

/** How long the boot page may take to come up. */
export const BOOT_WAIT_MS = 5000;
/** And, once up, to do what it was asked. */
export const BOOT_WORK_MS = 30_000;

/** Ask an app's origin; whether an install's `storage` went over. Rejects where it does not answer or could not. */
export function askOrigin(origin: string, ask: BootAsk, base: string = document.baseURI): Promise<boolean> {
    return new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        frame.style.display = 'none';
        frame.setAttribute('aria-hidden', 'true');
        const end = (error?: string, moved = false) => {
            clearTimeout(timer);
            window.removeEventListener('message', hear);
            frame.remove();
            if (error === undefined) resolve(moved);
            else reject(new Error(error));
        };
        let timer = setTimeout(() => end('no answer from the apps’ host'), BOOT_WAIT_MS);
        const hear = (ev: MessageEvent) => {
            if (!frame.contentWindow || ev.source !== frame.contentWindow || ev.origin !== location.origin) return;
            const m = ev.data as { xdcRelay?: unknown; data?: { xdcBoot?: unknown; error?: unknown; moved?: unknown } | null } | null;
            if (m?.xdcRelay === 'ready') {
                frame.contentWindow.postMessage({ xdcRelay: 'open', origin, boot: true }, location.origin);
                return;
            }
            if (m?.xdcRelay !== 'from') return;
            switch (m.data?.xdcBoot) {
                case 'ready':
                    clearTimeout(timer);
                    timer = setTimeout(() => end('the apps’ host did not finish'), BOOT_WORK_MS);
                    frame.contentWindow.postMessage({ xdcRelay: 'to', data: ask }, location.origin);
                    return;
                case 'done':
                    end(undefined, m.data.moved === true);
                    return;
                case 'failed':
                    end(String(m.data.error ?? 'failed'));
            }
        };
        window.addEventListener('message', hear);
        frame.src = new URL(XDC_RELAY_PAGE, base).toString();
        document.body.appendChild(frame);
    });
}
