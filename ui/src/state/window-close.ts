import type { Store } from './store.js';
import { dismissTopLayer } from './shell.js';
import { topLayerElement, watchLayers } from '../views/modal-layer.js';
import { ownLabel } from '../protocol/tauri-transport.js';

/*
 * The system's close of a page window (Alt+F4, Cmd+W, the title bar's
 * button) with something open over the page -- Settings, a sheet, a dialog,
 * the media viewer, a menu -- puts away the top one, as Esc does, and the
 * window stays; the next close is for the next one (src-tauri/src/
 * page_window.rs `put_away_first`). The shell is told as they come and go,
 * so with nothing open it closes the window without asking.
 */

/** What the page says of its window's close (page_window.rs `CloseWord`). */
export type CloseWord = 'open' | 'clear' | 'put-away' | 'nothing' | 'window';

export interface CloseShell {
    say(word: CloseWord): void;
    /** This window's page is asked to put away what is on top. */
    onAsked(fn: () => void): void;
}

/** Put away what is on top, as Esc does; false when nothing is, or it is one Esc leaves up. */
export function putAway(store: Store): boolean {
    const top = topLayerElement() as (HTMLElement & { sticky?: boolean; close?: () => void }) | null;
    if (!top || top.sticky) return false;
    // The drawer takes Esc by itself.
    if (top.localName === 'aim-drawer') {
        top.close?.();
        return true;
    }
    return dismissTopLayer(store);
}

export function installWindowClose(store: Store, shell: CloseShell): () => void {
    shell.onAsked(() => shell.say(putAway(store) ? 'put-away' : 'nothing'));
    return watchLayers((up) => shell.say(up ? 'open' : 'clear'));
}

/** Say `word` to the shell; it is refused in no window this is asked in. */
export async function sayClose(word: CloseWord): Promise<void> {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('window_close', { word });
}

export const tauriClose: CloseShell = {
    say: (word) => void sayClose(word).catch((err: unknown) => console.warn('anotherim: the shell did not take the window\'s close', err)),
    onAsked(fn) {
        void import('@tauri-apps/api/event').then(({ listen }) =>
            listen<{ label: string }>('page-window://put-away', (e) => {
                if (e.payload.label === ownLabel()) fn();
            }),
        );
    },
};
