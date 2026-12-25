import { t } from '../i18n/index.js';
import type { ToChrome } from '../apphost/protocol.js';
import { layerOver, onLayers } from '../views/modal-layer.js';
import { APP_ELSEWHERE, ATTACHED_UNSUPPORTED, type AppHostLink, type AppHostSpec } from './apphost-link.js';
import { dropPaneModel, panePlace, paneUp, setPaneModel, type PaneModel, type PaneRect } from './apphost-pane.js';
import { errorText } from './observable.js';
import { rawReason } from './reason.js';
import type { Store } from './store.js';
import type { UiState } from './ui.js';

/*
 * Where a running app is, for the chat apps (state/webxdc.ts) and the mini
 * apps (state/webapps.ts) alike (docs/webxdc.md "Where it opens"): over the
 * side pane, moved to a window of its own and back, hidden while anything of
 * ours is drawn over it, and closed with its pane.
 */

/** What a host keeps of an app's place; the rest of its session is its own. */
export interface Docked {
    instance: string;
    label: string;
    /** Where its chrome is: over the side pane, a window of its own, the Android activity. */
    mode: 'pane' | 'window' | 'activity';
    /** How its pane was seen up, once it was: beside the chat, or over the window. Its going is a close then. */
    shown?: 'column' | 'over';
    /** Its column was wanted for something else while it was still opening: to a window as soon as it is there. */
    leaving?: boolean;
    /** On its way to its window or back over the pane: the shell has not said it is there. */
    moving?: boolean;
    /** The shell can lay its chrome over the pane: asked as it opens. */
    docks?: boolean;
    /** The pane's rectangle, as last told; null while it is off the page. */
    rect: PaneRect | null;
    /** Who waits for the pane's first rectangle. */
    waiting: Array<(r: PaneRect | null) => void>;
    off: Array<() => void>;
}

/** An app asked for that has no session yet; `off`: its chat or account went meanwhile, it is not to come up. */
export interface Coming {
    acc: string;
    chat: string;
    off?: boolean;
}

export function undocked(instance: string): Docked {
    return { instance, label: '', mode: 'window', rect: null, waiting: [], off: [] };
}

/** What a host answers of its sessions. */
export interface DockHost<S extends Docked> {
    sessions(): Iterable<S>;
    /** Whether the session is still the host's: not closed meanwhile. */
    alive(s: S): boolean;
    /** What the pane's header draws. */
    head(s: S): Pick<PaneModel, 'title' | 'from' | 'icon' | 'source' | 'openSource'>;
    fromChrome(s: S, message: string): void;
    /** The app is gone: the session forgotten. */
    ended(s: S): void;
}

export class AppDock<S extends Docked> {
    #store: Store;
    #link: AppHostLink;
    #host: DockHost<S>;

    constructor(store: Store, link: AppHostLink, host: DockHost<S>) {
        this.#store = store;
        this.#link = link;
        this.#host = host;
        store.ui.subscribe((state) => this.#moved(state));
        // Whatever of ours is drawn over the page, whoever drew it.
        onLayers(() => {
            for (const s of host.sessions()) this.#place(s);
        });
    }

    /**
     * Open the app: the side pane on the desktop (a webview laid over it,
     * `apphost_place`) and in a browser tab (the chrome itself in the
     * pane); the shell's own activity on Android. A desktop that cannot lay
     * a webview over the page opens the app's own window. An app closed
     * while it opens (its pane, the account, the chat) is closed as soon as
     * the shell names it. Whether it is up.
     */
    async start(s: S, spec: AppHostSpec): Promise<boolean> {
        const { kind } = this.#link;
        if (kind !== 'tauri') {
            s.mode = kind === 'android' ? 'activity' : 'pane';
            if (!(await this.#open(s, spec))) return false;
            if (kind === 'direct') this.#showPane(s, 'direct');
            return true;
        }
        s.docks = (await this.#link.docks?.()) === true;
        if (!this.#host.alive(s)) return false;
        if (s.docks) {
            s.mode = 'pane';
            this.#showPane(s, 'place');
            const rect = await this.#firstRect(s);
            if (!this.#host.alive(s)) return false;
            if (rect && !s.leaving) {
                try {
                    if (!(await this.#open(s, { ...spec, attach: rect }))) return false;
                    this.#place(s);
                    if (s.leaving) await this.detach(s);
                    return this.#host.alive(s);
                } catch (err) {
                    if (!rawReason(err).includes(ATTACHED_UNSUPPORTED) || !this.#host.alive(s)) throw err;
                }
            }
            this.hidePane(s);
        }
        s.mode = 'window';
        return this.#open(s, spec);
    }

    /** The shell's chrome for the session, its messages and its end heard; closed at once when the session ended meanwhile. */
    async #open(s: S, spec: AppHostSpec): Promise<boolean> {
        const label = await this.#link.open(spec);
        if (!this.#host.alive(s)) {
            this.#link.close(label);
            return false;
        }
        s.label = label;
        s.off.push(this.#link.onMessage(label, (msg) => this.#host.fromChrome(s, msg)));
        s.off.push(this.#link.onClosed(label, () => this.#host.ended(s)));
        return true;
    }

    /** End an app: its chrome closed, its pane away. */
    close(s: S): void {
        if (s.label) this.#link.close(s.label);
        this.#host.ended(s);
    }

    /** The app is gone: nothing of it heard, its pane away. */
    gone(s: S): void {
        for (const off of s.off.splice(0)) off();
        this.hidePane(s);
    }

    /** Whether its window offers to dock it. */
    attachable(s: S): boolean {
        return s.mode === 'window' && s.docks === true && !!this.#link.reattach;
    }

    send(s: S, m: ToChrome): void {
        this.#link.send(s.label, JSON.stringify(m));
    }

    /** What the page has up changed: a pane that went takes its app along, or lets it go to a window. */
    #moved(state: UiState): void {
        for (const s of [...this.#host.sessions()]) {
            if (s.mode !== 'pane') continue;
            if (paneUp(state, s.instance)) {
                s.shown = state.attached.some((a) => a.kind === 'apphost' && a.props.instance === s.instance) ? 'column' : 'over';
                this.#place(s);
                continue;
            }
            if (!s.shown) continue;
            // Its column taken by another page of ours (a profile, a room's
            // members, another app): it goes on in a window of its own.
            const taken = s.shown === 'column' && state.attached.some((a) => a.slot === 'details');
            if (!taken || !this.#link.detach) this.close(s);
            else if (!s.leaving) {
                s.leaving = true;
                // One on its way to its window gets there, one being docked goes back once it is there (`reattach`).
                if (s.label && !s.moving) void this.detach(s);
                else for (const w of s.waiting.splice(0)) w(null);
            }
        }
    }

    #showPane(s: S, holds: PaneModel['holds']): void {
        delete s.shown;
        delete s.leaving;
        setPaneModel({
            instance: s.instance,
            ...this.#host.head(s),
            holds,
            label: holds === 'direct' ? s.label : '',
            detachable: holds === 'place' && !!this.#link.detach,
            rect: (r) => this.#told(s, r),
            detach: () => void this.detach(s),
        });
        // A chrome of the page's own cannot leave its column (state/dialogs.ts `held`).
        this.#store.ui.show('apphost', { instance: s.instance, ...(holds === 'direct' ? { held: true } : {}) });
    }

    /** The pane's rectangle; null: it is off the page (the lock screen in its place), and its app is out of sight with it. */
    #told(s: S, r: PaneRect | null): void {
        const was = s.rect;
        s.rect = r;
        if (r) {
            for (const w of s.waiting.splice(0)) w(r);
            this.#place(s);
        } else if (was && s.mode === 'pane' && s.label) this.#link.place?.(s.label, was, false);
    }

    /** The pane away (the app gone, or moved to its own window), and its model with it. */
    hidePane(s: S): void {
        delete s.shown;
        const ui = this.#store.ui;
        const col = ui.state.attached.find((x) => x.kind === 'apphost' && x.props.instance === s.instance);
        if (col) ui.detach(col.id);
        const sheet = ui.state.sheets.find((x) => x.kind === 'apphost' && x.props.instance === s.instance);
        if (sheet) ui.close(sheet.id);
        dropPaneModel(s.instance);
        for (const w of s.waiting.splice(0)) w(null);
    }

    /** The pane's first rectangle, once it is laid out; null when none comes. */
    #firstRect(s: S): Promise<PaneRect | null> {
        if (s.rect) return Promise.resolve(s.rect);
        return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(s.rect), 3000);
            s.waiting.push((r) => {
                clearTimeout(timer);
                resolve(r);
            });
        });
    }

    /** An attached webview over the pane's rectangle: hidden while a layer of ours is over it, which a native view would cover whatever its z-index. */
    #place(s: S): void {
        if (s.mode !== 'pane' || !s.label || !s.rect || !this.#link.place) return;
        const el = panePlace(s.instance);
        const shows = s.rect.width >= 1 && s.rect.height >= 1 && paneUp(this.#store.ui.state, s.instance) && !(el && layerOver(el));
        this.#link.place(s.label, s.rect, shows);
    }

    /** "Open in a window", or its column wanted for something else: the app goes on there as it is (a mini app's address would open once), its header the window's. */
    async detach(s: S): Promise<void> {
        if (s.mode !== 'pane' || !this.#link.detach) return;
        s.moving = true;
        try {
            // Its column wanted for something else: the person is busy there, perhaps typing.
            await this.#link.detach(s.label, !s.leaving);
        } catch (err) {
            if (!this.#host.alive(s)) return;
            this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
            // With no pane to go on in, it is not left running out of sight.
            if (s.leaving) this.close(s);
            return;
        } finally {
            delete s.moving;
        }
        if (!this.#host.alive(s)) return;
        s.mode = 'window';
        this.send(s, { t: 'place', windowed: true, attachable: true });
        this.hidePane(s);
    }

    /** "Dock window" in the app's window: back over the pane. */
    async reattach(s: S): Promise<void> {
        if (s.mode !== 'window' || !this.#link.reattach) return;
        s.mode = 'pane';
        s.rect = null;
        this.#showPane(s, 'place');
        s.moving = true;
        try {
            const rect = await this.#firstRect(s);
            if (!this.#host.alive(s)) return;
            if (!rect) throw new Error(ATTACHED_UNSUPPORTED);
            await this.#link.reattach(s.label, rect);
            if (!this.#host.alive(s)) return;
            this.send(s, { t: 'place', windowed: false, attachable: false });
            this.#place(s);
            delete s.moving;
            if (s.leaving) await this.detach(s);
        } catch (err) {
            if (!this.#host.alive(s)) return;
            s.mode = 'window';
            this.hidePane(s);
            if (!s.leaving) this.#store.ui.toast(t('Could not open the app: {why}', { why: errorText(err) }), 5000);
        } finally {
            delete s.moving;
        }
    }
}

/** The app runs from another window of ours, which the shell has brought to the front: nothing to say here. */
export function runsElsewhere(err: unknown): boolean {
    return rawReason(err).includes(APP_ELSEWHERE);
}
