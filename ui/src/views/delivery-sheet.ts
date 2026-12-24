import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { DISTRIBUTORS_URL, deliveryOf, desktopUnifiedPush, wayOf, type Assessment, type Delivery, type DesktopBackground } from '../state/delivery.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, infoRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { t, tc } from '../i18n/index.js';
import { trayOf } from '../state/tray.js';
import { desktopOs } from '../state/desktop-key.js';
import { pushError, pushErrorKind } from '../state/push-errors.js';
import { pushErrorStyles, pushErrorView } from './push-error.js';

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
 * Notifications).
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
                ? t('Without push, messages only while open')
                : where === 'background'
                  ? // No tray here (GNOME without the AppIndicator extension):
                    // the Flatpak asks the desktop's Background portal, and
                    // the desktop lists the app among its background apps.
                    t('Runs in the background; Ctrl+Q quits')
                  : t('Hides in the tray; Ctrl+Q quits')
            : supported
              ? t('Turn on “Tray icon” first.')
              : t('No tray here: closing quits'),
        checked: available && checked,
        disabled: !available,
        cls: 'stay-connected',
        onChange,
    });
}

/**
 * "Start with the system" and, when the entry there starts a program that
 * is gone, the line that says so; where the shell cannot set it, the line
 * that says that. Shared by the delivery sheet and Settings, Notifications
 * (after the first run the sheet is seldom seen).
 */
export function autostartRows(bg: DesktopBackground | null | undefined, onChange: (on: boolean) => void) {
    return [
        bg?.autostartAvailable
            ? toggleRow({
                  title: t('Start with the system'),
                  subtitle: t('Opens when you log in'),
                  checked: bg.autostart,
                  cls: 'autostart',
                  onChange,
              })
            : noteRow(t('Not available on this platform yet; add another.im to autostart by hand.'), { cls: 'no-autostart' }),
        // background.rs: the entry starts a program that is gone (an
        // AppImage moved or deleted); writing it again points it here.
        bg?.autostartAvailable && bg.autostart && bg.autostartStale
            ? noteRow(t('The copy set to start at login was moved. Turn this off and on again.'), { cls: 'autostart-stale' })
            : nothing,
    ];
}

/**
 * A browser's "Push through …", its vendor's service: the third party
 * named in the title, what it sees under it. Shared by the delivery sheet
 * and Settings, Notifications.
 */
export function vendorPushRow(vendor: string, checked: boolean, onChange: (on: boolean) => void, disabled = false) {
    return toggleRow({
        title: vendor ? t('Push through {service}', { service: vendor }) : t("Push through the browser's service"),
        subtitle: vendor
            ? t('{vendor} sees timing, not content', { vendor })
            : t('It sees timing, not content'),
        checked,
        disabled,
        cls: 'vendor-push',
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
                ? t('Messages arrive by push while another.im is closed.')
                : t('Push is on, but notifications are not allowed.');
        case 'background':
            if (a.platform === 'android') {
                return a.android?.exempt
                    ? t('another.im stays connected in the background.')
                    : t('Connected in the background, but the system may stop it to save battery.');
            }
            return t('another.im keeps running when its window is closed.');
        case 'none':
            return t('Messages arrive only while another.im is open.');
    }
}

/**
 * What the shared rows below act through: the page's Delivery, whether an
 * action is under way (its buttons greyed meanwhile), and the runner that
 * holds `busy` while one is. The delivery sheet's, and Settings,
 * Notifications' on Android (the user, 2026-12-05: the controls are there,
 * always, not only behind a warning).
 */
export interface DeliveryCtx {
    d: Delivery;
    busy: boolean;
    run: (fn: () => Promise<unknown>) => Promise<void>;
    /** The list of ways opened (Change); the owner keeps it. */
    picker?: boolean;
    setPicker?: (open: boolean) => void;
}

/** The way pushes come, by name, for its row and its options. */
function wayName(a: Assessment, id: string): string {
    return id === 'google' ? tc('way of push', 'Google push') : (a.distributors?.list.find((p) => p.id === id)?.label ?? id);
}

/** The ways there are: Google push where the phone has it, and each distributor installed (state/delivery.ts `pushThrough`). */
function ways(a: Assessment): string[] {
    return [...(a.google ? ['google'] : []), ...(a.distributors?.list.map((p) => p.id) ?? [])];
}

/** The ways of push, one row each, to pick the one pushes come through; the one in use marked and not pickable again. */
export function pushWayRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const using = wayOf(a);
    return ways(a).map((id) =>
        actionRow({
            title: wayName(a, id),
            subtitle: id === using ? t('In use') : id === 'google' ? t('{vendor} sees timing, not content', { vendor: 'Google' }) : undefined,
            cls: `push-way${id === using ? ' current' : ''}`,
            value: id,
            trailing: 'none',
            disabled: x.busy || id === using,
            onClick: () =>
                void x.run(async () => {
                    await x.d.pushThrough(id);
                    x.setPicker?.(false);
                }),
        }),
    );
}

/**
 * Push on: which way it goes through -- the pick where none is settled on,
 * else the one in use, with Change and the list where there are several --
 * and, under a registration that failed with a push app the only way, where
 * to get another. A desktop with one distributor has nothing to say.
 */
export function pushThroughRows(a: Assessment, x: DeliveryCtx): unknown[] {
    if (a.pushProblem === 'choose') return [noteRow(t('Choose the app that brings push.'), { cls: 'choose-distributor' }), ...pushWayRows(a, x)];
    const using = wayOf(a);
    const rows: unknown[] = [];
    if (!using) return rows;
    const many = ways(a).length > 1;
    if (many) {
        rows.push(
            actionRow({
                title: t('Push through'),
                subtitle: wayName(a, using),
                cls: 'push-through',
                trailing: { button: t('Change') },
                expanded: !!x.picker,
                disabled: x.busy,
                onClick: () => x.setPicker?.(!x.picker),
            }),
            ...(x.picker ? pushWayRows(a, x) : []),
        );
    } else if (a.platform === 'android') {
        rows.push(infoRow({ label: t('Push through'), value: wayName(a, using), cls: 'push-through' }));
    }
    if (!many && using !== 'google' && a.pushProblem === 'error' && pushErrorKind(a.detail) !== 'key') rows.push(distributorLink(t('Install another push app')));
    return rows;
}

/** The push card's note for a problem the distributor or the browser is not: the server, the registration, the switch. */
export function pushNoteRow(a: Assessment): TemplateResult | typeof nothing {
    switch (a.pushProblem) {
        case 'no-service':
            return noteRow(
                a.failing.length > 1
                    ? t('The servers of {accounts} offer no push service.', {
                          accounts: a.failing.join(', '),
                      })
                    : t('The server of {account} offers no push service.', {
                          account: a.failing[0] ?? '',
                      }),
                { cls: 'no-service' },
            );
        case 'error':
            // The reader's words with what to do; the raw ones under Details (push-errors.ts).
            return html`<div class="row note push-error">
                ${pushErrorView(pushError(a.detail, a.distributor))}
            </div>`;
        default:
            return nothing;
    }
}

/** Retry, where a registration failed; a server without push gains nothing from one, the next connect looks again. */
export function retryRow(a: Assessment, x: DeliveryCtx) {
    if (a.pushProblem !== 'error') return nothing;
    return actionRow({
        title: t('Retry'),
        cls: 'retry',
        trailing: 'none',
        disabled: x.busy,
        onClick: () => void x.run(() => x.d.retryPush()),
    });
}

/** The list of distributors, in a new tab: an anchor, which every host opens outside (the welcome footer's way). */
export function distributorLink(label: string) {
    return html`<div class="row link">
        <a class="get-distributor" href=${DISTRIBUTORS_URL} target="_blank" rel="noopener noreferrer">${label}</a>
    </div>`;
}

/** The push rows' last part with push on: what is wrong with the server, or, in the sheet, that it works. */
function pushRows(a: Assessment, x: DeliveryCtx, ok = true): unknown[] {
    const rows: unknown[] = [];
    const note = pushNoteRow(a);
    if (note !== nothing) rows.push(note, retryRow(a, x));
    if (ok && a.path === 'push') rows.push(noteRow(t('Push is on for every account.'), { cls: 'push-on' }));
    return rows;
}

/**
 * Android's push: "Use push", and while it is on the way it goes through and
 * what is wrong with it. Off is the reader's choice for this device, every
 * account's registration withdrawn and nothing turning it on again by itself
 * (Delivery.setPush). With no way of push the switch is dead and says so,
 * with where to get a push app; with Google push only offered it is off, and
 * turning it on takes the offer.
 */
export function androidPushRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const offered = !a.way && !!a.google;
    const none = !a.way && !offered;
    const on = a.way && !a.pushOff;
    return [
        toggleRow({
            title: t('Use push'),
            subtitle: none ? t('No push service on this phone') : offered ? t('{vendor} sees timing, not content', { vendor: 'Google' }) : undefined,
            checked: on,
            disabled: x.busy || none,
            cls: 'push-switch',
            onChange: (yes) => void x.run(() => x.d.setPush(yes)),
        }),
        ...(none ? [distributorLink(t('Install a push app'))] : []),
        ...(on ? [...pushThroughRows(a, x), pushMovedRow(a), ...pushRows(a, x, false)] : []),
    ];
}

/** Google push taken without the reader's pick: one line that says so (PushMigration.kt, issue #267). */
function pushMovedRow(a: Assessment) {
    if (!a.fallback) return nothing;
    return noteRow(a.fallback === 'gone' ? t('The push app was removed; Google push now.') : t('The chosen app could not deliver push; Google push now.'), { cls: 'push-moved' });
}

/** Android, notices not allowed: why it matters and the system's prompt, push registering after it; none while they are. */
export function androidPermissionRows(a: Assessment, x: DeliveryCtx): unknown[] {
    if (a.notifications) return [];
    return [
        noteRow(t('Without this permission no message can be shown.'), { cls: 'no-permission' }),
        actionRow({
            title: t('Allow notifications'),
            cls: 'allow-notifications',
            trailing: 'none',
            disabled: x.busy,
            onClick: () => void x.run(() => (a.way && !a.pushOff ? x.d.enablePush() : x.d.allowNotifications())),
        }),
    ];
}

/**
 * Settings' "Stay connected in the background", Android: a switch always,
 * whatever push does (both on, either, or neither). On: the service, and
 * the system's battery dialog where the app is not exempt; off: the
 * service stopped, the reader's answer kept as no.
 */
export function androidStaySwitchRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const bg = a.android ?? { exempt: false, service: false };
    return [
        toggleRow({
            title: t('Stay connected in the background'),
            subtitle: !bg.service
                ? t('Uses more battery.')
                : bg.exempt
                  ? t('On. Exempt from battery optimisation.')
                  : t('On; the system may still stop it'),
            checked: bg.service,
            disabled: x.busy,
            cls: 'background-switch',
            onChange: (on) => void (on ? x.run(() => x.d.allowBackground()) : x.d.stopBackground()),
        }),
        bg.service && !bg.exempt
            ? actionRow({
                  title: t('Ask the system again'),
                  cls: 'request-exemption',
                  trailing: 'none',
                  onClick: () => void x.d.allowBackground(),
              })
            : nothing,
        ...autostartVendorRows(a, x),
    ];
}

/**
 * A vendor whose battery manager closes background apps past Android's own
 * exemption (VendorAutostart.kt, issue #277): one line with its switch, and
 * that vendor's page on dontkillmyapp.com. Only while messages rest on the
 * connection, and until its button was pressed, since no app can read
 * whether autostart is allowed.
 */
function autostartVendorRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const vendor = a.android?.autostart;
    if (!vendor || !a.android?.service || (a.way && !a.pushOff)) return [];
    return [
        actionRow({
            title: t('Allow autostart, or the phone closes the connection'),
            cls: 'vendor-autostart',
            trailing: { button: t('Open settings') },
            onClick: () => x.d.openAutostart(),
        }),
        html`<div class="row link">
            <a class="vendor-help" href=${`https://dontkillmyapp.com/${vendor}`} target="_blank" rel="noopener noreferrer">${t('Help for this phone')}</a>
        </div>`,
    ];
}

@customElement('aim-delivery-sheet')
export class AimDeliverySheet extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        pushErrorStyles,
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
    /** The list of ways opened (pushThroughRows). */
    @state() private picker = false;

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

    /** What the shared rows act through. */
    get #ctx(): DeliveryCtx {
        return { d: this.#delivery!, busy: this.busy, run: (fn) => this.#run(fn), picker: this.picker, setPicker: (open) => (this.picker = open) };
    }

    #android(a: Assessment) {
        const x = this.#ctx;
        const push = card({ title: t('Push'), cls: 'push' }, androidPushRows(a, x));
        // Notifications alone, where push is fine but nothing may be shown.
        const permission = a.notifications ? nothing : card({ title: t('Notifications'), cls: 'permission' }, androidPermissionRows(a, x));
        if (a.path === 'push') return html`${push}${permission}`;
        return html`${push}${permission}${card({ title: t('In the background'), cls: 'background' }, androidStaySwitchRows(a, x))}`;
    }

    #desktop(a: Assessment) {
        const d = this.#delivery!;
        const bg = a.desktop;
        const rows: unknown[] = [];
        // A distributor only on Linux: on macOS and Windows none can carry
        // a push, and the Push card stays out.
        const none = a.pushProblem === 'no-distributor' && !desktopUnifiedPush();
        if (a.pushProblem === 'no-distributor') {
            if (!none) {
                rows.push(
                    noteRow(
                        t(
                            'Push needs a UnifiedPush distributor, such as KUnifiedPush or ntfy.',
                        ),
                        { cls: 'no-distributor' },
                    ),
                    distributorLink(t('Get a UnifiedPush distributor')),
                );
            }
        } else if (a.pushProblem === 'choose') {
            // Several distributors on the session bus and none picked: the
            // reader picks (never the first by name, B2-L1).
            rows.push(...pushThroughRows(a, this.#ctx));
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
            rows.push(...pushRows(a, this.#ctx), ...pushThroughRows(a, this.#ctx));
        }
        const push = none ? nothing : card({ title: t('Push'), cls: 'push' }, rows);
        if (a.path === 'push') return push;
        const where = bg?.hideOnCloseWhere ?? 'tray';
        const background = card({ title: t('In the background'), cls: 'background' }, [
            // Windows says the app's notifications are off: nothing shows,
            // in the tray or not.
            a.notifications ? nothing : noteRow(t('Notifications for another.im are off in Windows settings.'), { cls: 'notifications-off', error: true }),
            // Windows has no push for the app: the tray is what keeps it
            // connected, not an alternative to one.
            noteRow(
                none && desktopOs() === 'windows'
                    ? t('another.im stays connected in the tray when closed.')
                    : t('Or keep another.im running in the background when its window is closed.'),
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
            ...autostartRows(bg, (on) => void d.setDesktop({ autostart: on })),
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
                            ? t('Push needs an https page. Messages arrive only while this tab is open.')
                            : t('This browser has no push. Messages arrive only while this tab is open.'),
                        { cls: 'unsupported' },
                    ),
                );
                break;
            case 'denied':
                rows.push(noteRow(t("Blocked for this site. Allow them in the browser's site settings."), { cls: 'denied' }));
                break;
            case 'off':
                // Off until switched on (the browser's vendor carries it):
                // the permission is asked from the switch, if it is not given yet.
                rows.push(
                    noteRow(t('Messages arrive only while this tab is open.'), { cls: 'tab-only' }),
                    vendorPushRow(a.vendor, false, (on) => void (on ? this.#run(() => d.enablePush()) : undefined), this.busy),
                );
                break;
            default: {
                const note = pushNoteRow(a);
                if (note !== nothing) rows.push(note, retryRow(a, this.#ctx));
                rows.push(vendorPushRow(a.vendor, true, (on) => void (on ? undefined : this.#run(() => d.disablePush())), this.busy));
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
