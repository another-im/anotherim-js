import { androidShell } from './android-shell.js';

/**
 * Whether the connection is metered now -- mobile data, a metered Wi-Fi --
 * for the auto-download's Wi-Fi rule (`attachments.ts`, "Auto-download on
 * mobile data"). Only the Android app can be: its shell answers from the
 * default network's capabilities (`NetworkWatch.metered`), asked at the
 * moment a picture would come by itself, so the answer is the network of
 * that moment with nothing to keep in step. The desktop app and a browser
 * tab are never metered. A shell from before the method answers false, as
 * before.
 */
export function metered(): boolean {
    const shell = androidShell();
    if (!shell?.metered) return false;
    try {
        return shell.metered() === true;
    } catch {
        return false;
    }
}
