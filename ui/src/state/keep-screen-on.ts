import { androidShell } from './android-shell.js';

/**
 * The screen kept on while something the person is not touching runs: a
 * voice or video note being recorded (state/voice-recorder.ts). Without it
 * Android's screen timeout turns the screen off forty seconds into a note
 * and the phone's lock ends the recording there (state/phone-lock.ts);
 * Telegram keeps the screen on for as long as it records. On Android it is
 * FLAG_KEEP_SCREEN_ON on the window (MainActivity.kt `keepScreenOn`);
 * elsewhere nothing (desktops do not lock under a recording, iOS later).
 *
 * Holds are counted, so two holders never turn it off under each other, and
 * a page that goes away holding one (a reload into the lock gate) lets the
 * flag go on `pagehide`, as no teardown runs then.
 */
let holds = 0;

function tell(on: boolean): void {
    try {
        androidShell()?.keepScreenOn?.(on);
    } catch {
        // An older or gone shell: the screen times out as it did.
    }
}

const onPageHide = (): void => {
    if (!holds) return;
    holds = 0;
    tell(false);
};

/** Keep the screen on until the returned release is called (once; later calls do nothing). */
export function holdScreenOn(): () => void {
    if (holds++ === 0) {
        tell(true);
        globalThis.addEventListener?.('pagehide', onPageHide);
    }
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        if (holds === 0) return; // already let go by pagehide
        if (--holds === 0) {
            tell(false);
            globalThis.removeEventListener?.('pagehide', onPageHide);
        }
    };
}
