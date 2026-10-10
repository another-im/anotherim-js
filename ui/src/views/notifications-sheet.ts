import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { Push, type PushState, type PushStatus } from '../state/push.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, noteRow, settingsStyles } from './settings-rows.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { t } from '../i18n/index.js';
import { androidShell } from '../state/android-shell.js';
import { nativeCalls } from '../state/native-calls.js';

/**
 * Notifications and push, per browser: whether this browser may show
 * notices, and whether each account's messages reach it while no tab is open.
 *
 * Asking for permission is a button, not something done at start: browsers
 * refuse a prompt that no click caused, and a prompt before the reader knows
 * what it is for is one they learn to dismiss.
 *
 * Drawn as the Preferences are (settings-rows.ts): a card per question, a
 * row per account, so the page it opens from and this one read alike.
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

@customElement('aim-notifications-sheet')
export class AimNotificationsSheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            /* The box is the <aim-sheet> inside, which is fixed to the window. */
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 560px;
                --sheet-body: var(--background);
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
        const desktop = TauriTransport.available();
        return html`<aim-sheet heading=${t('Notifications')}>
            <div class="settings">
                ${desktop ? this.#desktop() : nothing}
                ${!desktop || this.push.permission !== 'unsupported' ? this.#browser() : this.#noDistributor()}
            </div>
        </aim-sheet>`;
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
        if (!p.enabled || !accounts.length) return browser;
        return html`${browser}
        ${card(
            { title: t('While this page is closed'), cls: 'closed' },
            accounts.map((acc) => {
                const a = p.accounts[acc] ?? { status: 'off' as const, detail: '', service: '' };
                const through = a.service ? t('Push through {service}', { service: a.service }) : '';
                const retry = a.status === 'error' || a.status === 'no-service' || a.status === 'off';
                return html`<div class="row account" data-acc=${acc}>
                    <span class="text">
                        <span class="acc">${acc}</span>
                        ${through ? html`<span class="detail through">${through}</span>` : nothing}
                        ${a.detail ? html`<span class="detail">${a.detail}</span>` : nothing}
                    </span>
                    <span class="status status--${a.status}">${STATUS[a.status]}</span>
                    ${retry
                        ? html`<button class="btn btn--quiet retry" @click=${() => void pushOf(this.store).register(acc)}>
                              ${t('Retry')}
                          </button>`
                        : nothing}
                </div>`;
            }),
        )}`;
    }
}

registerSheet('notifications', (_props, { store }) => html`<aim-notifications-sheet .store=${store}></aim-notifications-sheet>`);

// Notifications and Preferences close the account menu (the user,
// 2026-10-10: "preferneces and notifications go from burger to account
// menu"), Install app only after them.
contribute('settings', 800, (_ctx, store) => [
    { label: t('Notifications…'), icon: 'volumeUp', run: () => store.ui.open('notifications') },
]);

declare global {
    interface HTMLElementTagNameMap {
        'aim-notifications-sheet': AimNotificationsSheet;
    }
}
