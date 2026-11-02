import { TauriTransport } from '../protocol/tauri-transport.js';
import { androidShell } from './android-shell.js';

/*
 * The desktop app's update check (macos-18 on the Mac, windows-9 on Windows
 * and Linux; src-tauri/src/update.rs): once a day the shell asks the forge
 * for the newest final release of the 0.x line; Settings, About asks the
 * shell what it last heard and, when it is newer than this build, says so
 * with a link to the release page and the way this build is updated. A
 * check only: nothing is downloaded or installed.
 */

/** The shell's `update_status`. */
export interface UpdateStatus {
    current: string;
    latest: string;
    newer: boolean;
    url: string;
    /**
     * How this build is updated: 'download' from the release page (dmg,
     * setup.exe, portable zip, AppImage, Flatpak bundle) or 'packages'
     * through the system's package manager (a distribution's or the AUR's
     * build). Absent from a shell older than windows-9: 'download'.
     */
    how?: 'download' | 'packages';
}

/** What About says: the newer version, as people write it, and its page. */
export interface UpdateLine {
    version: string;
    url: string;
    how: 'download' | 'packages';
}

/** The line for a status, or null when there is nothing newer. */
export function updateLine(s: UpdateStatus | null | undefined): UpdateLine | null {
    if (!s?.newer || !s.latest || !/^https:\/\//.test(s.url)) return null;
    return { version: s.latest.replace(/^v/, ''), url: s.url, how: s.how === 'packages' ? 'packages' : 'download' };
}

type Invoke = <T>(cmd: string) => Promise<T>;

async function tauriInvoke<T>(cmd: string): Promise<T> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<T>(cmd);
}

/** The desktop shell's status, null in a browser, on Android, or when the shell has no answer. */
export async function updateStatus(
    env: { tauri: boolean; android: boolean } = { tauri: TauriTransport.available(), android: !!androidShell() },
    invoke: Invoke = tauriInvoke,
): Promise<UpdateStatus | null> {
    if (!env.tauri || env.android) return null;
    try {
        return await invoke<UpdateStatus>('update_status');
    } catch {
        return null;
    }
}
