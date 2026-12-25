import { TauriTransport } from '../protocol/tauri-transport.js';
import { androidShell } from './android-shell.js';

/**
 * `acc` is not here any more, '' for every account (Start over): the shell
 * forgets what its push side kept of it and takes its notices down, so
 * nothing its server still sends shows (Leaving.kt; unifiedpush.rs
 * `push_forget`). Nothing in a browser.
 */
export async function shellForgets(acc: string): Promise<void> {
    const android = androidShell();
    if (android) {
        if (acc) android.accountGone?.(acc);
        else android.storeGone?.();
        return;
    }
    if (!TauriTransport.available()) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('push_forget', { acc }).catch((err: unknown) => console.warn('anotherim: the shell did not forget what its pushes kept', err));
}
