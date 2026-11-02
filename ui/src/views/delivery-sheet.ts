import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { DISTRIBUTORS_URL, deliveryOf, type Assessment, type Delivery } from '../state/delivery.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { t } from '../i18n/index.js';
import { trayOf } from '../state/tray.js';

/**
 * "Will messages reach you?" -- the first-run step and the Fix behind the
 * banner and the Preferences row (`state/delivery.ts`). One card says what
 * the answer is; the cards under it are this platform's ways to make it
 * better, each the platform's own control -- Android's exemption dialog, the
 * notification permission prompt, the desktop's settings -- and a link to a
 * UnifiedPush distributor where that is the better path. "Later" closes it
 * without changing anything; it never stands in the way of a sign-in, since
 * it opens only once an account has connected.
 */

/**
 * "Stay connected when closed", shared by Preferences and the delivery
 * sheet: on only while the tray icon is shown (`available`), greyed with
 * the reason otherwise -- no tray on this desktop (`supported` false), or
 * the icon turned off. `hint`: it is off and no UnifiedPush distributor
 * answers, so its line says what one would do instead (Settings,
 * Notifications; the user, 2026-10-27).
 */
export function stayConnectedRow(
    available: boolean,
    supported: boolean,
    checked: boolean,
    onChange: (on: boolean) => void,
    hint = false,
    where: 'tray' | 'background' | '' = 'tray',
) {
    return toggleRow({
        title: t('Stay connected when closed'),
        subtitle: available
            ? hint && !checked
                ? t('Off: messages arrive only while the window is open, unless a UnifiedPush distributor such as ntfy is installed.')
                : where === 'background'
                  ? // No tray here (GNOME without the AppIndicator extension):
                    // the Flatpak asks the desktop's Background portal, and
                    // the desktop lists the app among its background apps
                    // (linux-8, the supervisor's ruling R2).
                    t('Closing the window keeps another.im running in the background, where the system lists it among its background apps (on GNOME, in the quick settings menu): it stays connected and announces messages. Quit from there or with Ctrl+Q. Off, closing the window quits.')
                  : t('Closing the window hides it in the tray; another.im stays connected and announces messages. Quit from the tray’s menu or with Ctrl+Q. Off, closing the window quits.')
            : supported
              ? t('Needs the tray icon: turn on “Show icon in the tray” in Settings, Notifications. Until then, closing the window quits.')
              : t('Needs a tray icon, which this desktop cannot show. Closing the window quits.'),
        checked: available && checked,
        disabled: !available,
        cls: 'stay-connected',
        onChange,
    });
}

/** The one line each answer comes down to, for the card, the banner's row in Preferences. */
export function deliveryLine(a: Assessment): string {
    switch (a.path) {
        case 'pending':
            return t('Checking…');
        case 'push':
            return a.notifications
                ? t('Messages reach this device through push while another.im is closed.')
                : t('Push is set up, but notifications are not allowed, so nothing is shown.');
        case 'background':
            if (a.platform === 'android') {
                return a.android?.exempt
                    ? t('another.im stays connected in the background, so messages arrive while it is out of sight.')
                    : t('another.im tries to stay connected in the background, but the system may still stop it to save battery.');
            }
            return t('another.im keeps running when its window is closed, so messages arrive and are announced.');
        case 'none':
            return t('Messages arrive only while another.im is open.');
    }
}

@customElement('aim-delivery-sheet')
export class AimDeliverySheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-body: var(--background);
            }

            .verdict {
                display: flex;
                align-items: flex-start;
                gap: 12px;
                padding: 14px 16px;
            }

            .verdict .mark {
                flex: none;
                width: 12px;
                height: 12px;
                margin-top: 5px;
                border-radius: 50%;
                background: var(--positive);
            }

            .verdict[data-path='none'] .mark,
            .verdict[data-warn='true'] .mark {
                background: var(--warning);
            }

            .verdict[data-path='pending'] .mark {
                background: var(--text-dim);
            }

            .verdict p {
                margin: 0;
                line-height: 1.4;
            }

            .verdict .detail {
                margin-top: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .row.link a {
                color: var(--accent);
                text-decoration: none;
            }

            .row.link a:hover {
                text-decoration: underline;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** Opened by the first-run gate: the one button says "Later", not "Done". */
    @property({ type: Boolean }) firstRun = false;

    @state() private rev = 0;
    @state() private busy = false;

    #delivery: Delivery | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#delivery = deliveryOf(this.store);
        this.#off = this.#delivery.subscribe(() => this.rev++);
        void this.#delivery.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const d = this.#delivery;
        if (!d) return nothing;
        const a = d.assessment;
        return html`<aim-sheet data-sheet="delivery" heading=${t('Will messages reach you?')}>
            <div class="settings">
                ${card({ title: t('Right now'), cls: 'verdict-card' }, [
                    html`<div class="verdict" data-path=${a.path} data-warn=${a.warn ? 'true' : 'false'}>
                        <span class="mark" aria-hidden="true"></span>
                        <span>
                            <p class="line">${deliveryLine(a)}</p>
                            ${a.detail ? html`<p class="detail">${a.detail}</p>` : nothing}
                        </span>
                    </div>`,
                ])}
                ${a.platform === 'android' ? this.#android(a) : a.platform === 'desktop' ? this.#desktop(a) : this.#browser(a)}
            </div>
            <button slot="actions" type="button" class="btn done" @click=${() => this.#close()}>
                ${this.firstRun && a.warn ? t('Later') : t('Done')}
            </button>
        </aim-sheet>`;
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }

    /** The push card's rows with a distributor there and push on: what is wrong with the server, else that it works. */
    #pushRows(a: Assessment): unknown[] {
        const rows: unknown[] = [];
        const note = this.#pushNote(a);
        if (note !== nothing) rows.push(note, this.#retryRow(a));
        if (a.path === 'push') rows.push(noteRow(t('Push is on for every account.'), { cls: 'push-on' }));
        return rows;
    }

    /** The push card's note for a problem the distributor or the browser is not: the server, the registration, the switch. */
    #pushNote(a: Assessment): TemplateResult | typeof nothing {
        switch (a.pushProblem) {
            case 'no-service':
                return noteRow(
                    a.failing.length > 1
                        ? t('The servers of {accounts} offer no push service, so nothing wakes another.im for their messages.', {
                              accounts: a.failing.join(', '),
                          })
                        : t('The server of {account} offers no push service, so nothing wakes another.im for its messages.', {
                              account: a.failing[0] ?? '',
                          }),
                    { cls: 'no-service' },
                );
            case 'error':
                return noteRow(t('Registering for push failed: {error}', { error: a.detail || t('Failed') }), { cls: 'push-error', error: true });
            default:
                return nothing;
        }
    }

    /** The list of distributors, in a new tab: an anchor, which every host opens outside (the welcome footer's way). */
    #distributorLink(label: string) {
        return html`<div class="row link">
            <a class="get-distributor" href=${DISTRIBUTORS_URL} target="_blank" rel="noopener noreferrer">${label}</a>
        </div>`;
    }

    #retryRow(a: Assessment) {
        if (a.pushProblem !== 'error' && a.pushProblem !== 'no-service') return nothing;
        return actionRow({
            title: t('Retry'),
            cls: 'retry',
            trailing: 'none',
            disabled: this.busy,
            onClick: () => this.#run(() => this.#delivery!.retryPush()),
        });
    }

    #android(a: Assessment) {
        const d = this.#delivery!;
        // Unknown only where the shell's answer did not parse: as nothing on.
        const bg = a.android ?? { exempt: false, service: false };
        const rows: unknown[] = [];
        // Push: the distributor, the permission, the server.
        if (a.pushProblem === 'no-distributor') {
            rows.push(
                noteRow(
                    t(
                        'No UnifiedPush app is installed. With one — ntfy, Sunup, or the distributor built into Conversations — the server wakes another.im for each message, which uses the least battery.',
                    ),
                    { cls: 'no-distributor' },
                ),
                this.#distributorLink(t('Get a UnifiedPush app')),
            );
        } else if (a.pushProblem === 'off') {
            rows.push(
                noteRow(t('A UnifiedPush app is installed. Allow notifications and another.im registers for push through it.'), { cls: 'push-off' }),
                actionRow({
                    title: t('Turn on notifications'),
                    cls: 'turn-on',
                    trailing: 'none',
                    disabled: this.busy,
                    onClick: () => this.#run(() => d.enablePush()),
                }),
            );
        } else {
            rows.push(...this.#pushRows(a));
        }
        const push = card({ title: t('Push'), cls: 'push' }, rows);

        if (a.path === 'push' && a.notifications) return push;

        // Notifications alone, where push is fine but nothing may be shown.
        const permission =
            a.notifications
                ? nothing
                : card({ title: t('Notifications'), cls: 'permission' }, [
                      noteRow(t('Without the notification permission neither a push nor the running app can show a message.'), {
                          cls: 'no-permission',
                      }),
                      actionRow({
                          title: t('Allow notifications'),
                          cls: 'allow-notifications',
                          trailing: 'none',
                          disabled: this.busy,
                          onClick: () => this.#run(() => d.allowNotifications()),
                      }),
                  ]);

        if (a.path === 'push') return html`${push}${permission}`;

        // The background path: the service and the exemption.
        const background = card({ title: t('In the background'), cls: 'background' }, [
            noteRow(
                t(
                    'Or let another.im stay connected while it is out of sight. It shows a quiet "connected" notice and asks the system not to stop it to save battery; this uses more battery than push.',
                ),
                { cls: 'background-note' },
            ),
            bg.service
                ? toggleRow({
                      title: t('Stay connected in the background'),
                      subtitle: bg.exempt
                          ? t('On. Exempt from battery optimisation.')
                          : t('On, but not exempt from battery optimisation: the system may still stop it.'),
                      checked: true,
                      cls: 'background-switch',
                      onChange: () => d.stopBackground(),
                  })
                : actionRow({
                      title: t('Allow running in background'),
                      subtitle: t('Starts the "connected" notice and opens the system\'s battery dialog.'),
                      cls: 'allow-background',
                      trailing: 'none',
                      disabled: this.busy,
                      onClick: () => this.#run(() => d.allowBackground()),
                  }),
            bg.service && !bg.exempt
                ? actionRow({
                      title: t('Ask the system again'),
                      cls: 'request-exemption',
                      trailing: 'none',
                      onClick: () => void d.allowBackground(),
                  })
                : nothing,
        ]);
        return html`${push}${permission}${background}`;
    }

    #desktop(a: Assessment) {
        const d = this.#delivery!;
        const bg = a.desktop;
        const rows: unknown[] = [];
        if (a.pushProblem === 'no-distributor') {
            rows.push(
                noteRow(
                    t(
                        'No UnifiedPush distributor is running on this desktop. With one — KUnifiedPush on KDE, or ntfy\'s — the server wakes another.im for each message, even after it has quit.',
                    ),
                    { cls: 'no-distributor' },
                ),
                this.#distributorLink(t('Get a UnifiedPush distributor')),
            );
        } else if (a.pushProblem === 'off') {
            rows.push(
                actionRow({
                    title: t('Turn on push'),
                    cls: 'turn-on',
                    trailing: 'none',
                    disabled: this.busy,
                    onClick: () => this.#run(() => d.enablePush()),
                }),
            );
        } else {
            rows.push(...this.#pushRows(a));
        }
        const push = card({ title: t('Push'), cls: 'push' }, rows);
        if (a.path === 'push') return push;
        const where = bg?.hideOnCloseWhere ?? 'tray';
        const background = card({ title: t('In the background'), cls: 'background' }, [
            noteRow(
                where === 'background'
                    ? t('Or keep another.im running: closing the window leaves it running in the background, listed among the system’s background apps; the connection stays up, and a message is announced like any other.')
                    : t('Or keep another.im running: with the tray icon shown, closing the window hides it in the tray, the connection stays up, and a message is announced like any other.'),
                { cls: 'background-note' },
            ),
            // The tray's "Stay connected when closed" (background.rs reads and
            // sets it as hide_on_close): only while the tray icon is shown,
            // or the desktop lists the app among its background apps.
            stayConnectedRow(
                !!bg?.hideOnCloseAvailable,
                trayOf(this.store)?.supported ?? false,
                !!bg?.hideOnClose,
                (on) => void d.setDesktop({ hideOnClose: on }).then(() => trayOf(this.store)?.refresh()),
                false,
                where,
            ),
            bg?.autostartAvailable
                ? toggleRow({
                      title: t('Start with the system'),
                      subtitle: t('Hidden, when you log in.'),
                      checked: bg.autostart,
                      cls: 'autostart',
                      onChange: (on) => void d.setDesktop({ autostart: on }),
                  })
                : noteRow(t('Starting with the system is not available on this platform yet; add another.im to your session\'s autostart by hand.'), { cls: 'no-autostart' }),
            // background.rs: the entry starts a program that is gone (an
            // AppImage moved or deleted); writing it again points it here.
            bg?.autostartAvailable && bg.autostart && bg.autostartStale
                ? noteRow(t('The program this starts at login was moved or removed. Turn it off and on again to start this copy.'), { cls: 'autostart-stale' })
                : nothing,
        ]);
        return html`${push}${background}`;
    }

    #browser(a: Assessment) {
        const d = this.#delivery!;
        const rows: unknown[] = [];
        switch (a.pushProblem) {
            case 'unsupported':
                rows.push(
                    noteRow(
                        a.secure === false
                            ? t('This browser cannot receive push for another.im on a page that is not served over https. Messages arrive only while this tab is open.')
                            : t('This browser cannot receive push for another.im. Messages arrive only while this tab is open; the desktop or Android app can do better.'),
                        { cls: 'unsupported' },
                    ),
                );
                break;
            case 'denied':
                rows.push(noteRow(t("Notifications are blocked for this site. Allow them in the browser's site settings, then come back here."), { cls: 'denied' }));
                break;
            case 'off':
                rows.push(
                    noteRow(t('Allow notifications and messages reach this browser through push while the tab is closed.'), { cls: 'push-off' }),
                    actionRow({
                        title: t('Turn on notifications'),
                        cls: 'turn-on',
                        trailing: 'none',
                        disabled: this.busy,
                        onClick: () => this.#run(() => d.enablePush()),
                    }),
                );
                break;
            default: {
                const note = this.#pushNote(a);
                if (note !== nothing) rows.push(note, this.#retryRow(a));
                if (a.path === 'push') rows.push(noteRow(t('Push is on for every account.'), { cls: 'push-on' }));
                else rows.push(noteRow(t('Messages arrive only while this tab is open.'), { cls: 'tab-only' }));
            }
        }
        return card({ title: t('Push'), cls: 'push' }, rows);
    }

    async #run(fn: () => Promise<unknown>) {
        if (this.busy) return;
        this.busy = true;
        try {
            await fn();
        } finally {
            this.busy = false;
        }
    }
}

registerDialog('delivery', { surfaces: ['modal'], width: '560px' }, (props, { store }) => html`<aim-delivery-sheet .store=${store} ?firstRun=${props.firstRun === true}></aim-delivery-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-delivery-sheet': AimDeliverySheet;
    }
}
