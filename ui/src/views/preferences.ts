import { LitElement, css, html, nothing, unsafeCSS, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import themeCss from '../styles/theme.css?inline';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import {
    AUTOFETCH,
    AUTOFETCH_MAX,
    CHAT_AVATARS,
    LOG_LEVEL,
    LOG_NATIVE,
    LOG_TO_FILE,
    MEDIA_BACKEND,
    preferences,
    type Preferences,
} from '../state/preferences.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import { appLock, pinSupported, type AppLock } from '../state/app-lock.js';
import {
    PALETTES,
    choosePalette,
    currentPalette,
    cyclePalette,
    followSystem,
    followsSystem,
    onThemeChange,
    systemPalette,
    type Palette,
} from '../state/theme.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { edition } from '../edition.js';
import { CONTACTS_FIRST, contactsFirst } from '../state/presence-gate.js';
import { shortcut } from './shortcuts.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';

// Stored rather than announced, so asked for each time the store opens; the
// log switches are pushed to the backend from there too.
onStoreOpen((store) => void preferences(store).refresh());

contribute('app', 100, (_ctx, store) => [
    { label: 'Preferences…', icon: 'edit', run: () => store.ui.open('preferences') },
]);

// Every window cycles the palettes, as `AppWindow.qml`'s Shortcut does.
shortcut('Ctrl+T', () => cyclePalette());

const AUTOFETCH_OPTIONS = [
    { label: 'From everyone', value: 'everyone' },
    { label: 'From contacts only', value: 'contacts' },
    { label: 'Never', value: 'never' },
];

const MAX_OPTIONS = [
    { label: '1 MB', value: '1048576' },
    { label: '5 MB', value: '5242880' },
    { label: '25 MB', value: '26214400' },
    { label: 'Unlimited', value: '0' },
];

const TIMEOUT_OPTIONS = [
    { label: 'Leaving the app', value: 0 },
    { label: '1 minute', value: 60 },
    { label: '5 minutes', value: 300 },
    { label: '15 minutes', value: 900 },
    { label: 'Only at start', value: -1 },
];

const MEDIA_OPTIONS = [
    { label: 'Automatic', value: '' },
    { label: 'Built in', value: 'rtc' },
    { label: 'libwebrtc', value: 'webrtc' },
];

/**
 * tacky's levels, less `fatal`: a log holding only what killed the process
 * has nothing to say about how it got there. The Qt and Tk clients offer the
 * same six.
 */
const LEVEL_OPTIONS = [
    { label: 'Verbose', value: 'verbose' },
    { label: 'Debug', value: 'debug' },
    { label: 'Info', value: 'info' },
    { label: 'Warning', value: 'warning' },
    { label: 'Error', value: 'error' },
    { label: 'Off', value: 'none' },
];

function backendLabel(name: string): string {
    if (name === 'rtc') return 'Built in';
    if (name === 'webrtc') return 'libwebrtc';
    return name;
}

/**
 * The preferences that belong to the app rather than to an account:
 * `AppSettingsPage.qml`, as the `preferences` sheet. Each control writes as
 * it is picked, so there is no Save; an option's dot follows the setting
 * rather than the click, so a write that never lands leaves the row where it
 * was.
 *
 * What does not apply in a browser is left out rather than shown dead: the
 * log file only in the desktop shell, the native WebRTC loggers only where
 * the backend has them, the media backend only where the backend does a
 * call's media itself.
 */
@customElement('aim-preferences')
export class AimPreferences extends LitElement {
    static override styles = [
        sharedStyles,
        // The palettes, so each chip can be drawn in its own colours: the
        // document's stylesheet does not reach into a shadow root.
        unsafeCSS(themeCss),
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 520px;
                --pad: 12px var(--gutter) var(--gutter);
            }

            .body {
                display: grid;
                gap: 12px;
            }

            section {
                display: grid;
                gap: 8px;
                padding: 14px;
                border-radius: 12px;
                background: var(--surface);
                border: var(--hairline-width) solid var(--hairline);
            }

            h3 {
                margin: 0;
                font-size: 17px;
            }

            .caption {
                margin: 0;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .rule {
                height: 1px;
                margin: 4px 0;
                background: var(--hairline);
            }

            .options {
                display: grid;
                gap: 0;
            }

            .option {
                display: flex;
                align-items: center;
                gap: 10px;
                min-height: 34px;
                padding: 0 6px;
                border-radius: 8px;
                text-align: left;
            }

            .option:hover {
                background: var(--menu-hover);
            }

            .dot {
                width: 18px;
                height: 18px;
                border-radius: 50%;
                border: 1px solid var(--text-dim);
                flex: 0 0 auto;
            }

            .option[aria-checked='true'] .dot {
                border: 5px solid var(--accent);
            }

            .chips {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }

            .chip {
                display: flex;
                align-items: center;
                gap: 6px;
                height: 36px;
                padding: 0 10px;
                border-radius: 10px;
                background: var(--surface);
                color: var(--text-primary);
                border: 1px solid var(--hairline);
            }

            .chip[aria-checked='true'] {
                border: 2px solid var(--accent);
                padding: 0 9px;
                font-weight: 600;
            }

            .swatch {
                display: block;
                width: 12px;
                height: 12px;
                border-radius: 50%;
                flex: 0 0 auto;
            }

            .swatch.accent {
                background: var(--accent);
            }

            .swatch.bubble {
                background: var(--bubble-out);
                border: 1px solid var(--hairline);
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                cursor: pointer;
            }

            label.check input {
                margin: 3px 0 0;
                flex: 0 0 auto;
            }

            .link {
                justify-self: start;
                padding: 4px 0;
                color: var(--accent-deep);
                font-weight: 600;
            }

            .link:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .links {
                display: flex;
                flex-wrap: wrap;
                gap: 16px;
            }

            .error {
                margin: 0;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .path {
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #prefs: Preferences | null = null;
    #storage: StorageControl | null = null;
    #lock: AppLock | null = null;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#prefs = preferences(this.store);
        this.#storage = storageControl(this.store);
        this.#lock = appLock(this.store);
        this.#off.push(
            this.#prefs.subscribe(bump),
            this.#storage.subscribe(bump),
            this.#lock.subscribe(bump),
            this.store.subscribe(bump),
            this.store.settings.subscribe((key) => key === CONTACTS_FIRST && bump()),
            onThemeChange(bump),
        );
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override render() {
        const p = this.#prefs;
        if (!p) return nothing;
        return html`<aim-sheet heading="Preferences">
            <div class="body">
                ${this.#images(p)} ${this.#appearance(p)} ${edition.eesti ? this.#chats() : nothing} ${this.#localStorage()} ${this.#appLock()} ${this.#calls(p)}
                ${this.#diagnostics(p)}
            </div>
        </aim-sheet>`;
    }

    #options<T extends string | number>(
        name: string,
        options: ReadonlyArray<{ label: string; value: T }>,
        current: T,
        pick: (value: T) => void,
    ): TemplateResult {
        return html`<div class="options" role="radiogroup" data-group=${name}>
            ${options.map(
                (o) => html`<button
                    type="button"
                    class="option"
                    role="radio"
                    data-value=${String(o.value)}
                    aria-checked=${o.value === current ? 'true' : 'false'}
                    @click=${() => pick(o.value)}
                >
                    <span class="dot"></span><span>${o.label}</span>
                </button>`,
            )}
        </div>`;
    }

    #images(p: Preferences) {
        return html`<section class="images">
            <h3>Images</h3>
            <p class="caption">What may be fetched without asking. Shared by every account.</p>
            ${this.#options('autofetch', AUTOFETCH_OPTIONS, p.get(AUTOFETCH), (v) => p.set(AUTOFETCH, v))}
            <div class="rule"></div>
            <p class="caption">Max image size</p>
            ${this.#options('autofetch-max', MAX_OPTIONS, p.get(AUTOFETCH_MAX), (v) => p.set(AUTOFETCH_MAX, v))}
            <p class="caption">A picture over the limit waits for a tap instead.</p>
        </section>`;
    }

    #appearance(p: Preferences) {
        const follow = followsSystem();
        const current = currentPalette();
        const chip = (name: Palette | '') => {
            const system = name === '';
            const drawn = system ? systemPalette() : name;
            const picked = system ? follow : !follow && current === name;
            return html`<button
                type="button"
                class="chip"
                role="radio"
                data-theme=${drawn}
                data-palette=${system ? 'system' : name}
                aria-checked=${picked ? 'true' : 'false'}
                @click=${() => (system ? followSystem() : choosePalette(name))}
            >
                <span class="swatch accent"></span><span class="swatch bubble"></span>
                <span>${system ? 'system' : name}</span>
            </button>`;
        };
        return html`<section class="appearance">
            <h3>Appearance</h3>
            <div class="chips" role="radiogroup" aria-label="Palette">${chip('')} ${PALETTES.map((n) => chip(n))}</div>
            <p class="caption">Kept in this browser. Ctrl+T cycles through them.</p>
            <div class="rule"></div>
            <label class="check">
                <input
                    type="checkbox"
                    class="chat-avatars"
                    .checked=${p.get(CHAT_AVATARS) !== '0'}
                    @change=${(e: Event) => p.set(CHAT_AVATARS, (e.target as HTMLInputElement).checked ? '1' : '0')}
                />
                <span>Show avatars in chats</span>
            </label>
            <p class="caption">One picture per run of messages from the same person.</p>
        </section>`;
    }

    /*
     * Nothing here takes effect now: both actions only request a migration,
     * which tacky runs at the next start before any account connects, and
     * the storage gate collects the passphrase there.
     */
    /**
     * The Estonian edition's contacts-first switch, `AppSettingsPage.qml`'s
     * `contactsFirstBox`: on by default there, and what `presence-gate.ts`
     * reads. The plain edition keeps its composer and shows no switch.
     */
    #chats() {
        return html`<section class="chats">
            <h3>Chats</h3>
            <label class="check">
                <input
                    type="checkbox"
                    class="contacts-first"
                    .checked=${contactsFirst(this.store)}
                    @change=${(e: Event) =>
                        this.store.settings.set(CONTACTS_FIRST, (e.target as HTMLInputElement).checked ? '1' : '0')}
                />
                <span>Ask to be a contact before messaging</span>
            </label>
            <p class="caption">
                A chat with someone who has not accepted you shows a contact request instead of a message box. Servers
                that refuse messages from strangers make this the only way anyway.
            </p>
        </section>`;
    }

    #localStorage() {
        const c = this.#storage!;
        const status = this.store.state.storageStatus;
        const pending = status.startsWith('pending-');
        const summary =
            status === ''
                ? 'Checking…'
                : status === 'plaintext' || status === 'pending-encrypt'
                  ? 'Messages and accounts on this device are not encrypted.'
                  : 'Messages and accounts on this device are encrypted.';
        const detail: Record<string, string> = {
            plaintext:
                'Encrypting sets a passphrase you will be asked for every time another.im starts. There is no way to recover the data if you forget it. Takes effect the next time another.im starts.',
            unlocked:
                'Removing encryption writes everything back out as plaintext. Takes effect the next time another.im starts.',
            'pending-encrypt': 'Encryption is set to be enabled the next time another.im starts.',
            'pending-decrypt': 'Removing encryption is set to happen the next time another.im starts.',
        };
        const action: Record<string, string> = {
            plaintext: 'Encrypt local storage…',
            unlocked: 'Remove encryption…',
            'pending-encrypt': 'Cancel pending encryption',
            'pending-decrypt': 'Cancel pending removal',
        };
        return html`<section class="storage">
            <h3>Local storage</h3>
            <p class="storage-status">${summary}</p>
            ${detail[status] ? html`<p class="caption">${detail[status]}</p>` : nothing}
            ${c.error ? html`<p class="error" role="alert">${c.error}</p>` : nothing}
            ${action[status]
                ? html`<button
                      type="button"
                      class="link storage-action"
                      ?disabled=${c.busy}
                      @click=${() => void this.#storageAction(status, pending)}
                  >
                      ${action[status]}
                  </button>`
                : nothing}
        </section>`;
    }

    async #storageAction(status: string, pending: boolean) {
        const c = this.#storage!;
        if (pending) {
            await c.cancelPending();
            return;
        }
        // Both are worth asking about twice: one costs the data if the
        // passphrase is lost, the other gives up the protection.
        const encrypt = status === 'plaintext';
        const ok = await this.store.ui.confirm({
            title: encrypt ? 'Encrypt local storage' : 'Remove encryption',
            text: encrypt
                ? 'You will be asked to set a passphrase the next time another.im starts. There is no way to recover your data if you forget it. Continue?'
                : 'Local storage will be written back out as plaintext the next time another.im starts. Continue?',
            confirm: 'Continue',
            danger: !encrypt,
        });
        if (!ok) return;
        await (encrypt ? c.requestEncrypt() : c.requestDecrypt());
    }

    #appLock() {
        const lock = this.#lock!;
        if (!pinSupported()) {
            return html`<section class="lock">
                <h3>App lock</h3>
                <p class="caption">
                    A PIN needs this page to be opened over https (or in the desktop app): the browser offers no
                    way to hash it here.
                </p>
            </section>`;
        }
        const set = lock.pinSet;
        return html`<section class="lock">
            <h3>App lock</h3>
            <p class="caption lock-status">
                ${set
                    ? 'A PIN is asked for when another.im starts and after it has been out of sight for a while.'
                    : 'No PIN. Anyone at this browser can open your chats.'}
            </p>
            <div class="links">
                <button
                    type="button"
                    class="link set-pin"
                    @click=${() => this.store.ui.open('pin-setup', { mode: set ? 'change' : 'create' })}
                >
                    ${set ? 'Change PIN…' : 'Set a PIN…'}
                </button>
                ${set
                    ? html`<button
                          type="button"
                          class="link remove-pin"
                          @click=${() => this.store.ui.open('pin-setup', { mode: 'remove' })}
                      >
                          Remove PIN…
                      </button>`
                    : nothing}
            </div>
            ${set
                ? html`<div class="rule"></div>
                      <p class="caption">Lock again after</p>
                      ${this.#options('lock-timeout', TIMEOUT_OPTIONS, lock.timeoutSeconds, (v) =>
                          lock.setTimeoutSeconds(v),
                      )}`
                : nothing}
        </section>`;
    }

    /*
     * Only where the backend does a call's media itself. With the `remote`
     * engine the page holds the peer connection, and neither backend below
     * is involved.
     */
    #calls(p: Preferences) {
        if (this.store.state.mediaEngine !== 'native') return nothing;
        return html`<section class="calls">
            <h3>Calls</h3>
            <p class="caption">Media backend</p>
            ${this.#options('media-backend', MEDIA_OPTIONS, p.get(MEDIA_BACKEND), (v) => p.set(MEDIA_BACKEND, v))}
            <p class="caption">Automatic uses libwebrtc where this build carries it. Takes effect at the next start.</p>
            ${p.activeMediaBackend
                ? html`<p class="caption media-running">Running now: ${backendLabel(p.activeMediaBackend)}.</p>`
                : nothing}
        </section>`;
    }

    #diagnostics(p: Preferences) {
        // A log file is only somewhere to open in the desktop shell; in a
        // browser the backend's filesystem is the page's own memory.
        const fileLog = TauriTransport.available();
        return html`<section class="diagnostics">
            <h3>Diagnostics</h3>
            ${fileLog
                ? html`<label class="check">
                          <input
                              type="checkbox"
                              class="log-to-file"
                              .checked=${p.get(LOG_TO_FILE) !== '0'}
                              @change=${(e: Event) =>
                                  p.set(LOG_TO_FILE, (e.target as HTMLInputElement).checked ? '1' : '0')}
                          />
                          <span>Write a log file</span>
                      </label>
                      <p class="caption">
                          Turn this on, do the thing that goes wrong, then send the log with your report.
                      </p>
                      <div class="rule"></div>`
                : nothing}
            <p class="caption">Log level</p>
            ${this.#options('log-level', LEVEL_OPTIONS, p.get(LOG_LEVEL), (v) => p.set(LOG_LEVEL, v))}
            <p class="caption">
                Debug and Verbose add every stanza the connection carries, message text included${fileLog
                    ? ''
                    : ", written to the browser's console"}.
            </p>
            ${p.nativeLogs
                ? html`<label class="check">
                          <input
                              type="checkbox"
                              class="log-native"
                              .checked=${p.get(LOG_NATIVE) !== '0'}
                              @change=${(e: Event) =>
                                  p.set(LOG_NATIVE, (e.target as HTMLInputElement).checked ? '1' : '0')}
                          />
                          <span>Log WebRTC internals</span>
                      </label>
                      <p class="caption">For calls that will not connect. Very noisy, and it ignores the level above.</p>`
                : nothing}
            <div class="rule"></div>
            <p class="caption">
                The log holds who you talk to, and can hold what you said. Only send it to someone you trust.
            </p>
            ${p.logPath
                ? html`<button
                      type="button"
                      class="link path"
                      title="Copy the path"
                      @click=${() => void this.store.ui.copy(p.logPath, 'Path copied')}
                  >
                      ${p.logPath}
                  </button>`
                : nothing}
        </section>`;
    }
}

registerSheet('preferences', (_props, { store }) => html`<aim-preferences .store=${store}></aim-preferences>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-preferences': AimPreferences;
    }
}
