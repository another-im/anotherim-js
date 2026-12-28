import { TauriTransport } from '../protocol/tauri-transport.js';
import { androidShell } from './android-shell.js';
import { localGet, localSet } from './local.js';
import { XDC_ON_KEY } from './local-keys.js';
import { Observable } from './observable.js';

/** A page in a browser tab rather than in the desktop or Android app. */
export function browserTab(): boolean {
    return !TauriTransport.available() && !androidShell();
}

/**
 * "Apps in chats (webxdc)" (Settings, Advanced settings, Experimental
 * features), a browser tab's alone: whether apps run in it, off while unset.
 * This browser's, in the page's localStorage as "Use custom CSS" beside it is,
 * so a card can read it as it is drawn; Start over drops it (local-keys.ts
 * forgetLocal). `WebxdcHost.open` holds to it.
 */
class XdcSwitch extends Observable {
    get on(): boolean {
        return localGet(XDC_ON_KEY) === '1';
    }

    set(on: boolean): void {
        localSet(XDC_ON_KEY, on ? '1' : null);
        this.changed();
    }
}

export const xdcSwitch = new XdcSwitch();

/** Whether apps are switched off here, for what is drawn: in a browser tab, while the switch is. */
export function appsOff(): boolean {
    return browserTab() && !xdcSwitch.on;
}
