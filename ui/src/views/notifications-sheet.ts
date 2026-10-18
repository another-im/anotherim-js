import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { Push, type PushState, type PushStatus } from '../state/push.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, choiceRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { t, tn } from '../i18n/index.js';
import { NOTIFY_SOUND, NOTIFY_THROTTLE, NOTIFY_THROTTLE_CHOICES, preferences } from '../state/preferences.js';
import { noticeSoundOffered } from '../state/notifications.js';
import { androidShell } from '../state/android-shell.js';
import { nativeCalls } from '../state/native-calls.js';

/**
 * Notifications, per device: whether this browser (or the desktop, or the
 * phone) may show notices, on Settings' Notifications page; and whether one
 * account's messages reach it while no tab is open, on that account's page
 * under Settings, Accounts (`aim-account-push`). The user, 2026-10-12: "in
 * the Settings menu, as for Notifications, we may configure here
 * notification settings itself, not the push state - pushes go into
 * accounts and connection info".
 *
 * Asking for permission is a button, not something done at start: browsers
 * refuse a prompt that no click caused, and a prompt before the reader knows
 * what it is for is one they learn to dismiss.
 *
 * Drawn as the Preferences are (settings-rows.ts), inside their page.
 */

/** The page's one Push controller. */
export function pushOf(store: Store): Push {
    return store.feature('push', (s) => new Push(s));
}

const STATUS: Record<PushStatus, string> = {
    unsupported: t('Not available in this browser'),
    denied: t('Blocked in the browser'),
    off: t('Off'),
    'no-service': t('Not offered by this server'),
    working: t('Setting up…'),
    on: t('On'),
    error: t('Failed'),
};

@customElement('aim-notification-settings')
export class AimNotificationSettings extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }

            .settings {
                max-width: none;
            }

            /* An account's row: the address and what push does for it, the
               state at the right, Retry beside it when there is something
               to retry. */
            .row.account {
                display: flex;
                align-items: center;
                gap: 12px;
            }

            .row.account .text {
                flex: 1;
                min-width: 0;
            }

            .row.account .acc {
                display: block;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .row.account .detail {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .status {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .status--on {
                color: var(--positive);
            }

            .status--error,
            .status--denied {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** In the desktop preferences dialog: its pane's section look (`.settings.paned`). */
    @property({ type: Boolean }) paned = false;

    @state() private push!: PushState;

    #off: (() => void) | undefined;
    #offSettings: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const push = pushOf(this.store);
        this.push = push.state;
        this.#off = push.subscribe((s) => (this.push = s));
        this.#offSettings = this.store.settings.subscribe((key) => {
            if (key === NOTIFY_SOUND || key === NOTIFY_THROTTLE) this.requestUpdate();
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#offSettings?.();
    }

    override render() {
        const desktop = TauriTransport.available();
        return html`<div class="settings ${this.paned ? 'paned' : ''}">
            ${desktop ? this.#desktop() : nothing}
            ${!desktop || this.push.permission !== 'unsupported' ? this.#browser() : this.#noDistributor()}
            ${this.#alerts(noticeSoundOffered())}
        </div>`;
    }

    #desktop() {
        // The Android app's notices are the shell's own (AndroidNotifier),
        // not a desktop's, and the sentence says so there.
        return card({ title: t('This device'), cls: 'desktop' }, [
            noteRow(
                androidShell()
                    ? t(
                          'New messages are announced by the app while it is open, one notice per conversation, and withdrawn once you have read them here or on another device.',
                      )
                    : t(
                          'New messages are announced by your desktop while another.im is running, one notice per conversation, and withdrawn once you have read them here or on another device.',
                      ),
            ),
            ...this.#lockScreenCalls(),
        ]);
    }

    /**
     * How the notices come (state/notifications.ts; the user, 2026-10-12:
     * "Notifications - they should contain also Sound (i.e. for Linux macOS
     * etc) ... also Notification throttling ... By default throttling is
     * off."): the app's soft sound with each one, on the desktop (Android's
     * sound is its notification channel's, a browser's the system's), and
     * the throttle's window, after which one summary says what it held back.
     */
    #alerts(sound: boolean) {
        const p = preferences(this.store);
        const throttle = Number(p.get(NOTIFY_THROTTLE)) || 0;
        const label = (s: number) =>
            s === 0 ? t('Off') : s < 60 ? tn('{n} second', '{n} seconds', s) : tn('{n} minute', '{n} minutes', s / 60);
        return card({ title: t('Alerts'), cls: 'notices' }, [
            sound
                ? toggleRow({
                      title: t('Sound'),
                      subtitle: t('A soft sound with each notification.'),
                      checked: p.get(NOTIFY_SOUND) !== '0',
                      cls: 'notify-sound',
                      onChange: (on) => p.set(NOTIFY_SOUND, on ? '1' : '0'),
                  })
                : nothing,
            choiceRow({
                title: t('Notification throttling'),
                subtitle: t('After a notification, the messages that come within this time raise none, and one notification then says how many came.'),
                name: 'notify-throttle',
                control: 'select',
                options: NOTIFY_THROTTLE_CHOICES.map((s) => ({ label: label(s), value: s })),
                value: NOTIFY_THROTTLE_CHOICES.includes(throttle) ? throttle : 0,
                onPick: (s) => p.set(NOTIFY_THROTTLE, String(s)),
            }),
        ]);
    }

    /**
     * Android 14 lets an app draw a ringing call over the lock screen only
     * once the person has allowed its full-screen notifications
     * (docs/android-calls.md). Where the system withholds it the call still
     * rings as a notification with Answer and Decline, and this row opens
     * the setting. Nothing where the question does not arise.
     */
    #lockScreenCalls() {
        const native = nativeCalls(this.store);
        if (native.fullScreenAllowed() !== false) return [];
        return [
            noteRow(t('A ringing call can show over the lock screen once another.im may use full-screen notifications. Until then it rings as a notification.')),
            actionRow({
                title: t('Allow calls over the lock screen'),
                cls: 'full-screen-calls',
                trailing: 'none',
                onClick: () => void native.requestFullScreen(),
            }),
        ];
    }

    /** The desktop without a UnifiedPush distributor: nothing wakes a closed app. */
    #noDistributor() {
        return card({ title: t('While another.im is closed'), cls: 'closed' }, [
            noteRow(
                t(
                    'To hear about messages while the app is closed, install a UnifiedPush distributor — KUnifiedPush on KDE, or ntfy — and open this again.',
                ),
            ),
        ]);
    }

    #browser() {
        const p = this.push;
        const accounts = this.store.state.accounts;
        const here = TauriTransport.available() ? t('This device') : t('This browser');
        if (p.permission === 'unsupported') {
            return card({ title: here, cls: 'browser' }, [
                noteRow(
                    window.isSecureContext
                        ? t('This browser cannot show notifications for another.im.')
                        : t('This browser cannot show notifications for another.im on a page that is not served over https.'),
                ),
            ]);
        }
        const on = p.enabled && p.permission === 'granted';
        const browser = card({ title: here, cls: 'browser' }, [
            p.permission === 'denied'
                ? noteRow(
                      t("Notifications are blocked for this site. Allow them in the browser's site settings, then come back here."),
                  )
                : on
                  ? noteRow(
                        t(
                            "New messages are announced while this page is open, and — where the server offers it — while it is closed. Summaries are sealed to this browser: neither the push service nor the browser's vendor can read them.",
                        ),
                    )
                  : noteRow(t('Be told about new messages, including while this page is closed.')),
            p.permission === 'denied'
                ? nothing
                : on
                  ? actionRow({
                        title: t('Turn off'),
                        cls: 'turn-off',
                        trailing: 'none',
                        onClick: () => void pushOf(this.store).disable(),
                    })
                  : actionRow({
                        title: t('Turn on notifications'),
                        cls: 'turn-on',
                        trailing: 'none',
                        onClick: () => void pushOf(this.store).enable(accounts),
                    }),
        ]);
        return browser;
    }
}

/**
 * One account's push, on its page under Settings, Accounts: whether its
 * messages reach this device while no page is open -- through which
 * service, the state, and Retry when there is something to retry; or, with
 * notifications off on this device, where they are turned on.
 */
@customElement('aim-account-push')
export class AimAccountPush extends LitElement {
    static override styles = AimNotificationSettings.styles;

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: Boolean }) paned = false;

    @state() private push!: PushState;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const push = pushOf(this.store);
        this.push = push.state;
        this.#off = push.subscribe((s) => (this.push = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const p = this.push;
        const acc = this.acc;
        const title = TauriTransport.available() ? t('While another.im is closed') : t('While this page is closed');
        if (!p.enabled || p.permission !== 'granted') {
            return html`<div class="settings ${this.paned ? 'paned' : ''}">
                ${card({ title, cls: 'closed push-off' }, [noteRow(t('Turn on notifications in Settings, Notifications, to be told while it is closed.'))])}
            </div>`;
        }
        const a = p.accounts[acc] ?? { status: 'off' as const, detail: '', service: '' };
        const through = a.service ? t('Push through {service}', { service: a.service }) : '';
        const retry = a.status === 'error' || a.status === 'no-service' || a.status === 'off';
        return html`<div class="settings ${this.paned ? 'paned' : ''}">
            ${card({ title, cls: 'closed' }, [
                html`<div class="row account" data-acc=${acc}>
                    <span class="text">
                        <span class="acc">${t('Push')}</span>
                        ${through ? html`<span class="detail through">${through}</span>` : nothing}
                        ${a.detail ? html`<span class="detail">${a.detail}</span>` : nothing}
                    </span>
                    <span class="status status--${a.status}">${STATUS[a.status]}</span>
                    ${retry
                        ? html`<button class="btn btn--quiet retry" @click=${() => void pushOf(this.store).register(acc)}>${t('Retry')}</button>`
                        : nothing}
                </div>`,
            ])}
        </div>`;
    }
}

/**
 * The account's push in one line, for Connection info's Notifications tab.
 * In the desktop or Android shell `unsupported` means no distributor (macOS
 * never has one), not a browser: the shell's own notices still come while
 * the app runs, and the Delivery row above says what is missing.
 */
export function pushLine(p: PushState, acc: string): string {
    if (p.permission === 'unsupported') return TauriTransport.available() ? t('Not available') : STATUS.unsupported;
    if (!p.enabled || p.permission !== 'granted') return STATUS[p.permission === 'denied' ? 'denied' : 'off'];
    const a = p.accounts[acc];
    if (!a) return STATUS.off;
    const word = STATUS[a.status];
    return a.service ? `${word} · ${t('Push through {service}', { service: a.service })}` : word;
}


declare global {
    interface HTMLElementTagNameMap {
        'aim-notification-settings': AimNotificationSettings;
        'aim-account-push': AimAccountPush;
    }
}
