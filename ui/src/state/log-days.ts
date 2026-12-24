import { TauriTransport } from '../protocol/tauri-transport.js';

/**
 * The log file of the desktop and Android apps, a new one every day
 * (the owner, 2026-12-14): `anotherim-YYYY-MM-DD.log` in the folder the
 * backend writes its log to (libtacky's `log.set_enabled`, the cache
 * directory), switched at local midnight (`log.set_file`), the last
 * LOG_KEEP_DAYS days kept; the shell removes older ones (`log_prune`,
 * src-tauri/src/log_days.rs) and moves the day's file aside in pieces as it
 * grows (`<file>.2`, `.3`, …), LOG_MAX_MB of them in all (forge #283). On
 * Android it keeps the choice (`log_choice`) for the backend a push starts
 * with no page. A log the start named (`--debug-file`) is left as it is.
 */

/** How many days of logs are kept, today's among them. */
export const LOG_KEEP_DAYS = 7;

/** The most all the days' files hold together, in MB (log_days.rs TOTAL_BYTES); the settings say it. */
export const LOG_MAX_MB = 64;

const two = (n: number) => String(n).padStart(2, '0');

/** The day's file name, by the local date. */
export function dailyLogName(d: Date = new Date()): string {
    return `anotherim-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.log`;
}

/** The day's file beside `base` (the backend's own log file), with `base`'s separator. */
export function dailyLogPath(base: string, d: Date = new Date()): string {
    const cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
    return cut < 0 ? dailyLogName(d) : `${base.slice(0, cut + 1)}${dailyLogName(d)}`;
}

/** Whether `path` names a day's log file. */
export function isDailyLog(path: string): boolean {
    return /(^|[/\\])anotherim-\d{4}-\d{2}-\d{2}\.log$/.test(path);
}

/** Milliseconds to the next local midnight, a second past it. */
export function msToMidnight(d: Date = new Date()): number {
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 1);
    return next.getTime() - d.getTime();
}

/** The shell's command on a day's log: older days removed, or the file opened with the system's handler. */
async function shell(cmd: 'log_prune' | 'log_open', path: string): Promise<void> {
    if (!TauriTransport.available() || !isDailyLog(path)) return;
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(cmd, cmd === 'log_prune' ? { path, keep: LOG_KEEP_DAYS } : { path });
}

/** The days past LOG_KEEP_DAYS removed beside today's file. */
export function pruneLogs(path: string): Promise<void> {
    return shell('log_prune', path).catch(() => undefined);
}

/**
 * The choice told to the shell, on at `level` or off: on Android every
 * start of the backend, a push's with no page among them, writes to the
 * day's file at that level from its first line (forge #283).
 */
export async function logChoice(on: boolean, level: string): Promise<void> {
    if (!TauriTransport.available()) return;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('log_choice', { on, level });
    } catch {
        // A shell from before 0.10.4 has no such command.
    }
}

/**
 * The days' log files as text, the newest first (`log_files`,
 * `log_file_read`). The newest is listed again once read: a file moved
 * aside meanwhile is read under its new name, never missed.
 */
export async function* logFiles(path: string): AsyncGenerator<string> {
    if (!TauriTransport.available() || !isDailyLog(path)) throw new Error('no log files');
    const { invoke } = await import('@tauri-apps/api/core');
    const list = () => invoke<string[]>('log_files', { path });
    let names = await list();
    let first = '';
    for (let i = 0; i < 3 && names.length; i++) {
        first = await invoke<string>('log_file_read', { path, name: names[0] });
        const now = await list();
        const same = now.join() === names.join();
        names = now;
        if (same) break;
    }
    if (names.length) yield first;
    for (const name of names.slice(1)) yield await invoke<string>('log_file_read', { path, name }).catch(() => '');
}

/** The day's file opened with the desktop's own handler. */
export function openLog(path: string): Promise<void> {
    return shell('log_open', path);
}
