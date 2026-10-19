import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import { appLock, type AppLock } from '../state/app-lock.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { windowFrame } from '../state/window-frame.js';
import { androidCallbacks, androidShell } from '../state/android-shell.js';
import { inDesktopApp } from '../state/desktop-key.js';

// The lock's settings are stored rather than announced, so they are
// read each time the store opens -- after the storage gate, since `setting`
// is not there to answer before it.
onStoreOpen((store) => void appLock(store).refresh());

/**
 * The lock screen: over everything -- sheets, menus and dialogs included --
 * while the lock is down, and a blank cover while the lock's settings have
 * not answered yet, so the chats are never on screen for a moment before a
 * stored lock comes to light. It puts the system's prompt up by itself once
 * each time the gate comes down; Unlock puts it up again after a cancel.
 *
 * It also reports the page's visibility to the lock, which is what starts
 * and stops the relock clock: a hidden tab or a minimised window is this
 * page's nearest thing to the app going to the background.
 */
/** What counts as someone at the window, for the idle relock. */
const ACTIVITY = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchstart'] as const;

@customElement('aim-app-lock')
export class AimAppLock extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* Above the call's sheet and strip too: answering a call is not
               a way past the lock. */
            :host {
                position: fixed;
                inset: 0;
                z-index: var(--z-lock);
                display: grid;
                place-items: center;
                padding: var(--gutter);
                background: var(--background);
                color: var(--text-primary);
            }

            :host([hidden]) {
                display: none;
            }

            .column {
                display: grid;
                justify-items: center;
                gap: 14px;
                width: min(360px, 100%);
                text-align: center;
            }

            .glyph {
                color: var(--accent);
            }

            h2 {
                margin: 0;
                font-size: 17px;
                font-weight: 500;
            }

            .error {
                margin: 0;
                min-height: 1.4em;
                color: var(--negative);
                font-size: 13px;
            }

            .unlock {
                min-width: 160px;
                min-height: 44px;
                border-radius: var(--radius-control);
                font-weight: 700;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #lock: AppLock | null = null;
    #off: (() => void) | undefined;

    #onVisibility = () => {
        if (!this.#lock) return;
        if (document.visibilityState === 'hidden') this.#lock.suspended();
        else {
            this.#lock.resumed();
            this.#prompt();
        }
    };

    override connectedCallback() {
        super.connectedCallback();
        const lock = appLock(this.store);
        this.#lock = lock;
        this.#off = lock.subscribe(() => {
            this.rev++;
            this.#android();
        });
        document.addEventListener('visibilitychange', this.#onVisibility);
        for (const ev of ACTIVITY) document.addEventListener(ev, this.#onActivity, { capture: true, passive: true });
        this.#tick = setInterval(() => lock.idle(), 15_000);
        // A call answered over the phone's lock screen (MainActivity.kt):
        // the gate at once, now or once the lock is read.
        androidCallbacks().__anotherOverLockScreen = () => {
            if (lock.known) lock.lockOverLockScreen();
            else this.#overLockScreen = true;
        };
        this.#android();
    }

    #tick: ReturnType<typeof setInterval> | undefined;

    #onActivity = () => this.#lock?.activity();

    /** A call answered over the lock screen before the lock was read. */
    #overLockScreen = false;

    /** The last FLAG_SECURE the shell was told, so it is told only on a change. */
    #secure: boolean | null = null;

    /**
     * The Android shell's side of the lock: FLAG_SECURE while the lock is on
     * (no recents card of the chats, no screenshots), and the gate for a call
     * answered over the lock screen, asked for once the lock is read.
     */
    #android() {
        const shell = androidShell();
        const lock = this.#lock;
        if (!shell || !lock?.known) return;
        if (this.#overLockScreen || shell.takeOverLockScreen?.()) {
            this.#overLockScreen = false;
            lock.lockOverLockScreen();
        }
        const secure = lock.on && lock.available !== false;
        if (secure !== this.#secure) {
            this.#secure = secure;
            shell.setSecure?.(secure);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        delete androidCallbacks().__anotherOverLockScreen;
        for (const ev of ACTIVITY) document.removeEventListener(ev, this.#onActivity, { capture: true });
        clearInterval(this.#tick);
        this.#off?.();
        document.removeEventListener('visibilitychange', this.#onVisibility);
    }

    override willUpdate() {
        const lock = this.#lock;
        this.hidden = !!lock && lock.known && !lock.locked;
    }

    /** Whether the gate was down at the last update, to close the console windows once as it goes down. */
    #wasLocked = false;

    override updated() {
        const locked = !!this.#lock?.locked;
        // The desktop's XML console windows are windows of their own, not
        // under the cover: they close as the app locks.
        if (locked && !this.#wasLocked && inDesktopApp()) {
            void import('@tauri-apps/api/core').then((m) => m.invoke('xml_console_close_all')).catch(() => undefined);
        }
        this.#wasLocked = locked;
        // Over the header bars: the window buttons float over its corner (window-controls.ts).
        windowFrame()?.setBare('lock', locked);
        this.#prompt();
    }

    /** The prompt by itself, once a lock, and only while the page is seen: a hidden page's prompt would come up nowhere. */
    #prompt() {
        if (document.visibilityState !== 'hidden') this.#lock?.promptOnce();
    }

    override render() {
        const lock = this.#lock;
        if (!lock || !lock.known || !lock.locked) return nothing;
        return html`<div class="column" role="dialog" aria-modal="true" aria-label=${t('another.im is locked')}>
            <span class="glyph">${icon(lock.kind === 'android' || lock.kind === 'macos' ? 'fingerprint' : 'lock', 48)}</span>
            <h2>${t('another.im is locked')}</h2>
            <p class="error" role="alert">${lock.error}</p>
            <button type="button" class="btn unlock" ?disabled=${lock.asking} @click=${() => void lock.unlock()}>${t('Unlock')}</button>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-lock': AimAppLock;
    }
}
