import { ownPresence } from '../state/own-presence.js';
import type { Store } from '../state/store.js';
import { shortJid } from './format.js';

/*
 * The accounts as the workspaces write them: the editor's account rule
 * (workspace-editor-sheet.ts). The rail's foot and the phone's stack of
 * account pictures went for the drawer (the user, 2026-11-23; drawer.ts).
 */

/** An account's name as the workspaces write it. */
export function accountName(store: Store, acc: string): string {
    return ownPresence(store).name(acc) || shortJid(acc);
}

/**
 * Each account's name for a row of them: its own name, or its full JID
 * where another account of the row goes by the same one (ann on three
 * servers is otherwise three chips reading "ann"; the user, 2026-11-25).
 */
export function accountNames(store: Store, accs: readonly string[]): Map<string, string> {
    const named = accs.map((acc) => [acc, accountName(store, acc)] as const);
    const seen = new Map<string, number>();
    for (const [, name] of named) seen.set(name, (seen.get(name) ?? 0) + 1);
    return new Map(named.map(([acc, name]) => [acc, (seen.get(name) ?? 0) > 1 ? acc : name]));
}
