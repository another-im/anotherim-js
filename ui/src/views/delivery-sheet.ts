import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { DISTRIBUTORS_URL, deliveryOf, desktopUnifiedPush, noPushApp, type Assessment, type Delivery, type DesktopBackground, type PushApp } from '../state/delivery.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { t } from '../i18n/index.js';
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
                ? t('Off, messages arrive only while the window is open, unless push is set up.')
                : where === 'background'
                  ? // No tray here (GNOME without the AppIndicator extension):
                    // the Flatpak asks the desktop's Background portal, and
                    // the desktop lists the app among its background apps.
                    t('Closing the window keeps it running in the background. Quit with Ctrl+Q.')
                  : t('Closing the window hides it in the tray. Quit from there or with Ctrl+Q.')
            : supported
              ? t('Turn on “Tray icon” first.')
              : t('This desktop has no tray, so closing the window quits.'),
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
                  subtitle: t('The app starts by itself when you log in to the system'),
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
 * "Push through Google" (Android's gms build) or through the browser's
 * vendor: the third party named in the title, what it sees under it.
 * Shared by the delivery sheet and Settings, Notifications.
 */
export function vendorPushRow(vendor: string, checked: boolean, onChange: (on: boolean) => void, disabled = false) {
    return toggleRow({
        title: vendor ? t('Push through {service}', { service: vendor }) : t("Push through the browser's service"),
        subtitle: vendor
            ? t('{vendor} sees when messages arrive, not what they say.', { vendor })
            : t('It sees when messages arrive, not what they say.'),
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
    /** Android: the list of push apps opened (Change, Choose another push app); the owner keeps it. */
    picker?: boolean;
    setPicker?: (open: boolean) => void;
}

/**
 * Android: the UnifiedPush distributors installed, one row each, to pick
 * the one pushes come through: dedicated ones first (the suggested one
 * leading), chat apps' own ones (Conversations, Monocles) last and named
 * as such, never picked for the reader; the one in use marked and not
 * pickable again. Its name is the app's as the launcher shows it.
 */
export function distributorPickRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const ds = a.distributors;
    if (!ds) return [];
    const rank = (p: PushApp) => (p.embedded ? 2 : p.id === ds.suggested ? 0 : 1);
    const list = [...ds.list].sort((p, q) => rank(p) - rank(q));
    return list.map((p) => {
        const current = p.id === ds.current;
        return actionRow({
            title: p.label,
            subtitle: current ? t('In use') : p.embedded ? t('Chat app') : p.id === ds.suggested ? t('Recommended') : undefined,
            cls: `distributor-option${current ? ' current' : ''}${p.embedded ? ' embedded' : ''}`,
            value: p.id,
            trailing: 'none',
            disabled: x.busy || current,
            onClick: () =>
                void x.run(async () => {
                    await x.d.chooseDistributor(p.id);
                    x.setPicker?.(false);
                }),
        });
    });
}

/**
 * Android, UnifiedPush the way: which push app it goes through, and the
 * list to pick another from -- "Push app" with Change where several are
 * installed, or "Choose another push app" under a failed registration
 * (another one installed: the list; none: where to get one).
 */
function distributorRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const ds = a.distributors;
    if (!ds || a.google?.chosen) return [];
    const many = ds.list.length > 1;
    const rows: unknown[] = [];
    if (a.pushProblem === 'error' && pushErrorKind(a.detail) !== 'key') {
        rows.push(
            many
                ? actionRow({
                      title: t('Choose another push app'),
                      cls: 'choose-another',
                      trailing: 'none',
                      expanded: !!x.picker,
                      disabled: x.busy,
                      onClick: () => x.setPicker?.(!x.picker),
                  })
                : distributorLink(t('Choose another push app')),
        );
    } else if (many && ds.current && (a.path === 'push' || a.pushProblem === 'error')) {
        const using = ds.list.find((p) => p.id === ds.current);
        rows.push(
            actionRow({
                title: t('Push app'),
                subtitle: using?.label ?? ds.current,
                cls: 'push-app',
                trailing: { button: t('Change') },
                expanded: !!x.picker,
                disabled: x.busy,
                onClick: () => x.setPicker?.(!x.picker),
            }),
        );
    }
    if (many && x.picker) rows.push(...distributorPickRows(a, x));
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

/** The push card's rows with a distributor there and push on: what is wrong with the server, else that it works. */
function pushRows(a: Assessment, x: DeliveryCtx): unknown[] {
    const rows: unknown[] = [];
    const note = pushNoteRow(a);
    if (note !== nothing) rows.push(note, retryRow(a, x));
    if (a.path === 'push') rows.push(noteRow(t('Push is on for every account.'), { cls: 'push-on' }));
    return rows;
}

/**
 * Android's way of push: with Google's push there to pick but not picked
 * (the gms build, no distributor) the three ways, the third parties named,
 * never one picked for the reader (`choose`); else Google's switch once
 * picked, what a UnifiedPush app would do, or what is wrong with push.
 */
export function androidPushRows(a: Assessment, x: DeliveryCtx, stayChoice = true): { rows: unknown[]; choose: boolean } {
    const d = x.d;
    const bg = a.android ?? { exempt: false, service: false };
    const rows: unknown[] = [];
    const choose = a.pushProblem === 'no-distributor' && !!a.google && !a.google.chosen;
    if (choose) {
        rows.push(
            actionRow({
                title: t('Use Google push'),
                subtitle: t('{vendor} sees when messages arrive, not what they say.', { vendor: 'Google' }),
                cls: 'use-google',
                trailing: 'none',
                disabled: x.busy,
                onClick: () => void x.run(() => d.useGoogle(true)),
            }),
            bg.service || !stayChoice
                ? nothing
                : actionRow({
                      title: t('Stay connected (no push)'),
                      subtitle: t('Uses more battery.'),
                      cls: 'stay-connected-choice',
                      trailing: 'none',
                      disabled: x.busy,
                      onClick: () => void x.run(() => d.allowBackground()),
                  }),
            distributorLink(t('Install a push app')),
        );
        return { rows, choose };
    }
    // Several push apps and no default, or only chat apps' ones: the
    // reader picks one (the owner's report, 2026-12-06); Google's push
    // beside them where the gms build offers it.
    if (a.pushProblem === 'choose') {
        const dedicated = !!a.distributors?.list.some((p) => !p.embedded);
        rows.push(
            noteRow(t('Choose the app that brings push.'), { cls: 'choose-distributor' }),
            ...distributorPickRows(a, x),
            dedicated ? nothing : distributorLink(t('Install a push app')),
            a.google && !a.google.chosen
                ? actionRow({
                      title: t('Use Google push'),
                      subtitle: t('{vendor} sees when messages arrive, not what they say.', { vendor: 'Google' }),
                      cls: 'use-google',
                      trailing: 'none',
                      disabled: x.busy,
                      onClick: () => void x.run(() => d.useGoogle(true)),
                  })
                : nothing,
        );
        return { rows, choose };
    }
    // Google's push, picked: turned off here as it was turned on.
    if (a.google?.chosen) rows.push(vendorPushRow('Google', true, (on) => void x.run(() => d.useGoogle(on)), x.busy));
    if (a.pushProblem === 'no-distributor') {
        rows.push(
            noteRow(t('Push needs a UnifiedPush app such as ntfy or Sunup.'), { cls: 'no-distributor' }),
            distributorLink(t('Get a UnifiedPush app')),
        );
    } else if (a.pushProblem === 'off') {
        rows.push(
            a.google ? nothing : noteRow(t('Allow notifications to get push through your UnifiedPush app.'), { cls: 'push-off' }),
            actionRow({
                title: t('Turn on notifications'),
                cls: 'turn-on',
                trailing: 'none',
                disabled: x.busy,
                onClick: () => void x.run(() => d.enablePush()),
            }),
        );
    } else {
        rows.push(...pushRows(a, x), ...distributorRows(a, x));
    }
    return { rows, choose };
}

/** Android, notices not allowed: why it matters and the system's prompt; none while they are. */
export function androidPermissionRows(a: Assessment, x: DeliveryCtx): unknown[] {
    if (a.notifications) return [];
    return [
        noteRow(t('Without this permission no message can be shown.'), { cls: 'no-permission' }),
        actionRow({
            title: t('Allow notifications'),
            cls: 'allow-notifications',
            trailing: 'none',
            disabled: x.busy,
            onClick: () => void x.run(() => x.d.allowNotifications()),
        }),
    ];
}

/**
 * Android's background path: the "connected" service and the battery
 * exemption. `note`: the sentence on what it is for, ahead of them.
 */
export function androidBackgroundRows(a: Assessment, x: DeliveryCtx, note = true): unknown[] {
    const d = x.d;
    // Unknown only where the shell's answer did not parse: as nothing on.
    const bg = a.android ?? { exempt: false, service: false };
    // The build without Google: turned on through the one question (Delivery.confirmStay), asked again from here.
    const off = a.free
        ? actionRow({
              title: t('Stay connected in the background'),
              subtitle: t('Uses more battery.'),
              cls: 'stay-on',
              trailing: 'none',
              disabled: x.busy,
              onClick: () => void x.run(() => d.confirmStay()),
          })
        : null;
    return [
        note && !a.free ? noteRow(t('Without push, another.im can stay connected itself. This uses more battery.'), { cls: 'background-note' }) : nothing,
        bg.service
            ? toggleRow({
                  title: t('Stay connected in the background'),
                  subtitle: bg.exempt
                      ? t('On. Exempt from battery optimisation.')
                      : t('On, but the system may still stop it to save battery.'),
                  checked: true,
                  cls: 'background-switch',
                  onChange: () => d.stopBackground(),
              })
            : (off ?? actionRow({
                  title: t('Allow running in background'),
                  subtitle: t("Opens the system's battery settings."),
                  cls: 'allow-background',
                  trailing: 'none',
                  disabled: x.busy,
                  onClick: () => void x.run(() => d.allowBackground()),
              })),
        bg.service && !bg.exempt
            ? actionRow({
                  title: t('Ask the system again'),
                  cls: 'request-exemption',
                  trailing: 'none',
                  onClick: () => void d.allowBackground(),
              })
            : nothing,
    ];
}

/**
 * Settings' Push switch, Android and a desktop with a distributor: off is
 * the reader's choice for this device, every account's registration
 * withdrawn and nothing turning it on again by itself (Delivery.setPush);
 * the way of push (Google's, a push app) shows only while it is on.
 */
export function pushSwitchRow(a: Assessment, x: DeliveryCtx) {
    return toggleRow({
        title: t('Push'),
        checked: !a.pushOff,
        disabled: x.busy,
        cls: 'push-switch',
        onChange: (on) => void x.run(() => x.d.setPush(on)),
    });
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
                  : t('On, but the system may still stop it to save battery.'),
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
    ];
}

/**
 * Android's build without Google with no push app carrying (`noPushApp`):
 * staying connected is the way (the owner's ruling, 2026-12-07) -- its
 * switch, or the row that asks again where the reader said no -- and a
 * UnifiedPush app the option: the pick where several are there, else where
 * to get one. No warning for the choice; the status line says what is.
 */
export function androidStayRows(a: Assessment, x: DeliveryCtx): unknown[] {
    return [
        ...androidPermissionRows(a, x),
        ...androidBackgroundRows(a, x, false),
        ...(a.pushProblem === 'choose' ? androidPushRows(a, x).rows : [distributorLink(t('Install a push app'))]),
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
    /** The list of push apps opened (delivery-sheet's distributorRows). */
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
        // Push turned off in Settings: its switch, to turn it on again, and staying connected as it is.
        if (a.pushOff) {
            const permission = a.notifications ? nothing : card({ title: t('Notifications'), cls: 'permission' }, androidPermissionRows(a, x));
            return html`${card({ title: t('Push'), cls: 'push' }, [pushSwitchRow(a, x)])}${permission}${card({ title: t('In the background'), cls: 'background' }, androidStaySwitchRows(a, x))}`;
        }
        if (a.free && noPushApp(a)) return card({ title: t('In the background'), cls: 'background' }, androidStayRows(a, x));
        const bg = a.android ?? { exempt: false, service: false };
        const { rows, choose } = androidPushRows(a, x);
        const push = card({ title: t('Push'), cls: 'push' }, rows);
        if (a.path === 'push' && a.notifications) return push;
        // Notifications alone, where push is fine but nothing may be shown.
        const permission = a.notifications ? nothing : card({ title: t('Notifications'), cls: 'permission' }, androidPermissionRows(a, x));
        if (a.path === 'push') return html`${push}${permission}`;
        // Staying connected was offered as one of the three; its switch
        // and the exemption once it is on.
        if (choose && !bg.service) return html`${push}${permission}`;
        // The background path: the service and the exemption.
        const background = card({ title: t('In the background'), cls: 'background' }, androidBackgroundRows(a, x));
        return html`${push}${permission}${background}`;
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
            rows.push(noteRow(t('Choose the app that brings push.'), { cls: 'choose-distributor' }), ...distributorPickRows(a, this.#ctx));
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
            rows.push(...pushRows(a, this.#ctx), ...distributorRows(a, this.#ctx));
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
