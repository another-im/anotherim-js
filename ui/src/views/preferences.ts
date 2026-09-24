import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import {
    AUTOFETCH,
    AUTOFETCH_MAX,
    CHAT_AVATARS,
    LOG_LEVEL,
    LOG_NATIVE,
    LOG_TO_FILE,
    MESSAGE_STYLING,
    preferences,
    type Preferences,
} from '../state/preferences.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import { appLock, pinSupported, type AppLock } from '../state/app-lock.js';
import { choosePalette, currentPalette, cyclePalette, followSystem, followsSystem, onThemeChange } from '../state/theme.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { shortcut } from './shortcuts.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, blockRow, card, choiceRow, infoRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import './palette-picker.js';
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
    { label: 'Everyone', value: 'everyone' },
    { label: 'Contacts', value: 'contacts' },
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

/**
 * The preferences that belong to the app rather than to an account:
 * `AppSettingsPage.qml`, as the `preferences` sheet. One column of cards
 * (`settings-rows.ts`): Appearance, Chats, Calls, Privacy and security,
 * Storage and backup, Diagnostics, About. Each control writes as it is
 * picked, so there is no Save; a control follows the setting rather than
 * the click, so a write that never lands leaves the row where it was.
 *
 * What does not apply in a browser is left out rather than shown dead: the
 * log file only in the desktop shell, the native WebRTC loggers only where
 * the backend has them, the media engine only where the backend does a
 * call's media itself.
 */
@customElement('aim-preferences')
export class AimPreferences extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 640px;
                --sheet-body: var(--background);
                --pad: var(--gutter);
            }

            kbd {
                font: inherit;
                font-size: var(--font-size-small);
                padding: 0 4px;
                border-radius: 4px;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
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
            <div class="settings">
                ${this.#appearance(p)} ${this.#chats(p)} ${this.#calls()} ${this.#privacy()} ${this.#storageCard()}
                ${this.#diagnostics(p)} ${this.#about()}
            </div>
        </aim-sheet>`;
    }

    /*
     * The switch and the picker share one state: following the system is
     * `chosen === null` in `state/theme.ts`, and picking a swatch is what
     * ends it. Turning the switch off keeps the palette in force by hand,
     * so the pick that follows is the reader's, not the clock's.
     */
    #appearance(p: Preferences) {
        const follow = followsSystem();
        return card(
            {
                title: 'Appearance',
                cls: 'appearance',
                desc: html`Kept in this browser. <kbd>Ctrl+T</kbd> cycles the palettes.`,
            },
            [
                toggleRow({
                    title: 'Follow the system',
                    subtitle: follow
                        ? 'A light palette by day and a dark one by night, as the system asks.'
                        : 'Pick a swatch below to choose by hand; turn this on to follow the system again.',
                    checked: follow,
                    cls: 'follow-system',
                    onChange: (on) => (on ? followSystem() : choosePalette(currentPalette())),
                }),
                blockRow(html`<aim-palette-picker></aim-palette-picker>`, 'palette'),
                toggleRow({
                    title: 'Render message styling',
                    subtitle:
                        'Bold, italic, code and quotes as the sender marked them (XEP-0393); the marks stay, dimmed. Off shows the text as written.',
                    checked: p.get(MESSAGE_STYLING) !== '0',
                    cls: 'message-styling',
                    onChange: (on) => p.set(MESSAGE_STYLING, on ? '1' : '0'),
                }),
            ],
        );
    }

    #chats(p: Preferences) {
        return card({ title: 'Chats', cls: 'chats' }, [
            toggleRow({
                title: 'Show avatars in chats',
                subtitle: 'One picture per run of messages from the same person.',
                checked: p.get(CHAT_AVATARS) !== '0',
                cls: 'chat-avatars',
                onChange: (on) => p.set(CHAT_AVATARS, on ? '1' : '0'),
            }),
            choiceRow({
                title: 'Fetch images from',
                subtitle: 'What may be fetched without asking. Shared by every account.',
                name: 'autofetch',
                options: AUTOFETCH_OPTIONS,
                value: p.get(AUTOFETCH),
                onPick: (v) => p.set(AUTOFETCH, v),
            }),
            choiceRow({
                title: 'Largest image fetched',
                subtitle: 'A picture over the limit waits for a tap instead.',
                name: 'autofetch-max',
                options: MAX_OPTIONS,
                value: p.get(AUTOFETCH_MAX),
                onPick: (v) => p.set(AUTOFETCH_MAX, v),
            }),
            actionRow({
                title: 'Notifications…',
                subtitle: 'What this browser may show, and push while the page is closed.',
                cls: 'notifications',
                onClick: () => this.store.ui.open('notifications'),
            }),
        ]);
    }

    /*
     * Not a choice. The shell is built for libwebrtc and names it on every
     * start (src-tauri/src/app.rs); with the browser's `remote` engine the
     * page holds the peer connection and there is nothing to say.
     */
    #calls() {
        if (this.store.state.mediaEngine !== 'native') return nothing;
        return card({ title: 'Calls', cls: 'calls' }, [
            infoRow({
                label: 'Media engine',
                subtitle: 'Calls run on libwebrtc.',
                value: 'libwebrtc',
                cls: 'media-fixed',
            }),
        ]);
    }

    #privacy() {
        const lock = this.#lock!;
        if (!pinSupported()) {
            return card({ title: 'Privacy and security', cls: 'lock' }, [
                infoRow({ label: 'App lock', value: 'Not available' }),
                noteRow(
                    'A PIN needs this page to be opened over https (or in the desktop app): the browser offers no way to hash it here.',
                ),
            ]);
        }
        const set = lock.pinSet;
        return card(
            {
                title: 'Privacy and security',
                cls: 'lock',
                desc: html`<span class="lock-status"
                    >${set
                        ? 'A PIN is asked for when another.im starts and after it has been out of sight for a while.'
                        : 'No PIN. Anyone at this browser can open your chats.'}</span
                >`,
            },
            [
                actionRow({
                    title: set ? 'Change PIN…' : 'Set a PIN…',
                    subtitle: set ? undefined : 'Asked for before your chats are shown.',
                    cls: 'set-pin',
                    onClick: () => this.store.ui.open('pin-setup', { mode: set ? 'change' : 'create' }),
                }),
                set
                    ? choiceRow({
                          title: 'Lock again after',
                          name: 'lock-timeout',
                          options: TIMEOUT_OPTIONS,
                          value: lock.timeoutSeconds,
                          control: 'select',
                          onPick: (v) => lock.setTimeoutSeconds(v),
                      })
                    : nothing,
                set
                    ? actionRow({
                          title: 'Remove PIN…',
                          cls: 'remove-pin',
                          danger: true,
                          onClick: () => this.store.ui.open('pin-setup', { mode: 'remove' }),
                      })
                    : nothing,
            ],
        );
    }

    /*
     * Nothing here takes effect now: both actions only request a migration,
     * which tacky runs at the next start before any account connects, and
     * the storage gate collects the passphrase there.
     */
    #storageCard() {
        const c = this.#storage!;
        const status = this.store.state.storageStatus;
        const pending = status.startsWith('pending-');
        const value =
            status === ''
                ? 'Checking…'
                : status === 'plaintext' || status === 'pending-encrypt'
                  ? 'Not encrypted'
                  : 'Encrypted';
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
        return card({ title: 'Storage and backup', cls: 'storage' }, [
            infoRow({
                label: 'Messages and accounts on this device',
                value: html`<span class="storage-status">${value}</span>`,
                subtitle: detail[status],
            }),
            c.error ? noteRow(c.error, { cls: 'storage-error', error: true }) : nothing,
            action[status]
                ? actionRow({
                      title: action[status]!,
                      cls: 'storage-action',
                      danger: status === 'unlocked',
                      disabled: c.busy,
                      onClick: () => void this.#storageAction(status, pending),
                  })
                : nothing,
            actionRow({
                title: 'Back up…',
                subtitle: 'Every account and message on this device in one encrypted file, for this device or another.',
                cls: 'backup',
                onClick: () => this.store.ui.open('backup'),
            }),
        ]);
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

    #diagnostics(p: Preferences) {
        // A log file is only somewhere to open in the desktop shell; in a
        // browser the backend's filesystem is the page's own memory.
        const fileLog = TauriTransport.available();
        return card(
            {
                title: 'Diagnostics',
                cls: 'diagnostics',
                desc: 'The log holds who you talk to, and can hold what you said. Only send it to someone you trust.',
            },
            [
                fileLog
                    ? toggleRow({
                          title: 'Write a log file',
                          subtitle: 'Turn this on, do the thing that goes wrong, then send the log with your report.',
                          checked: p.get(LOG_TO_FILE) !== '0',
                          cls: 'log-to-file',
                          onChange: (on) => p.set(LOG_TO_FILE, on ? '1' : '0'),
                      })
                    : nothing,
                choiceRow({
                    title: 'Log level',
                    subtitle: `Debug and Verbose add every stanza the connection carries, message text included${
                        fileLog ? '' : ", written to the browser's console"
                    }.`,
                    name: 'log-level',
                    options: LEVEL_OPTIONS,
                    value: p.get(LOG_LEVEL),
                    control: 'select',
                    onPick: (v) => p.set(LOG_LEVEL, v),
                }),
                p.nativeLogs
                    ? toggleRow({
                          title: 'Log WebRTC internals',
                          subtitle: 'For calls that will not connect. Very noisy, and it ignores the level above.',
                          checked: p.get(LOG_NATIVE) !== '0',
                          cls: 'log-native',
                          onChange: (on) => p.set(LOG_NATIVE, on ? '1' : '0'),
                      })
                    : nothing,
                p.logPath
                    ? infoRow({
                          label: 'Log file',
                          subtitle: 'Tap to copy the path.',
                          value: p.logPath,
                          mono: true,
                          cls: 'path',
                          title: 'Copy the path',
                          onClick: () => void this.store.ui.copy(p.logPath, 'Path copied'),
                      })
                    : nothing,
            ],
        );
    }

    #about() {
        return card({ title: 'About', cls: 'about' }, [
            infoRow({ label: 'Version', value: __APP_VERSION__, cls: 'version', mono: true }),
            infoRow({
                label: 'Runs in',
                value: TauriTransport.available() ? 'The desktop app' : 'This browser',
                cls: 'runs-in',
            }),
        ]);
    }
}

registerSheet('preferences', (_props, { store }) => html`<aim-preferences .store=${store}></aim-preferences>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-preferences': AimPreferences;
    }
}
