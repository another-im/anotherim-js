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
