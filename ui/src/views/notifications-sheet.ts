import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { Push, SERVER_MUTE_LISTS, lastPushWords, pushRoute, serverMuteLists, type PushState, type PushStatus } from '../state/push.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, childRow, choiceRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { icon } from './icon.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { t, tc, tn } from '../i18n/index.js';
import { NOTIFY_SOUND, NOTIFY_SOUND_NAME, NOTIFY_THROTTLE, NOTIFY_THROTTLE_CHOICES, preferences } from '../state/preferences.js';
import { NOTICE_SOUNDS, noticeSound, noticeSoundLabel, noticeSoundName, noticeSoundOffered, noticeSoundUrl } from '../state/notifications.js';
import { androidShell } from '../state/android-shell.js';
import { nativeCalls } from '../state/native-calls.js';
import { trayOf } from '../state/tray.js';
import { deliveryOf, desktopUnifiedPush, noPushApp } from '../state/delivery.js';
import { androidPermissionRows, androidPushRows, androidStaySwitchRows, autostartRows, distributorLink, pushSwitchRow, deliveryLine, stayConnectedRow, vendorPushRow, type DeliveryCtx } from './delivery-sheet.js';
import { desktopOs } from '../state/desktop-key.js';
import { pushError, pushErrorKind } from '../state/push-errors.js';
import { pushErrorStyles, pushErrorView } from './push-error.js';

/**
 * Notifications, per device: whether this browser (or the desktop, or the
 * phone) may show notices, on Settings' Calls and notifications page; and whether one
 * account's messages reach it while no tab is open, on that account's page
 * from the account menu (`aim-account-push`, account-page.ts). Settings
 * holds the notification settings, not the push state.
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

/**
 * An account's push row on its page (`aim-account-push`): the address and
 * what push does for it, the state and Retry at the right while they fit
 * beside a text of at least 60 % of the row, else on their own line under
 * it; a failure always below, with its words and Details.
 */
const accountPushStyles = css`
    :host {
        display: block;
    }

    .settings {
        max-width: none;
    }

    .row.account {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 12px;
    }

    .row.account .text {
        flex: 1 1 60%;
        min-width: 60%;
    }

    .row.account.failed .text {
        flex-basis: 100%;
    }

    .row.account .acc {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .row.account .detail {
        display: block;
        overflow-wrap: break-word;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .row.account .side {
        flex: 0 1 auto;
        max-width: 100%;
        margin-inline-start: auto;
        display: flex;
        align-items: center;
        gap: 12px;
    }

    .row.account.failed .side {
        flex: 1 1 100%;
        margin-inline-start: 0;
        justify-content: space-between;
    }

    .status {
        min-width: 0;
        text-align: end;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .row.account.failed .status {
        text-align: start;
    }

    .status--on {
        color: var(--positive);
    }

    .status--error,
    .status--denied {
        color: var(--negative);
    }
`;

/**
 * The Notifications page's rows, its sound list among them: each
 * sound a choice on the left, its play button on the right. In the
 * Preferences' own styles, since `aim-notification-settings` draws into
 * their tree.
 */
export const notificationStyles = css`
    aim-notification-settings {
        display: contents;
    }

    /* Android's delivery section (deliverySection): the warning's triangle, the distributors' link. */
    .delivery-status .glyph {
        flex: none;
        display: grid;
        place-items: center;
    }

    .delivery--warn .glyph {
        color: var(--warning);
    }

    .delivery-section .row.link a {
        color: var(--accent);
        text-decoration: none;
    }

    .delivery-section .row.link a:hover {
        text-decoration: underline;
    }

    .row.block.sound-list {
        gap: 0;
        padding-top: 0;
        padding-bottom: 6px;
    }

    .sound-choice {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .sound-choice .pick {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 40px;
        padding: 0 8px;
        border: 0;
        border-radius: var(--radius-control);
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
    }

    .sound-choice .pick:hover {
        background: var(--menu-hover);
    }

    .sound-choice .mark {
        width: 20px;
        display: grid;
        place-items: center;
        color: var(--accent);
    }
`;

/**
 * Settings, Notifications: one card, no headings, of what is worth
 * choosing --
 *
 * - in a browser tab, whether this browser may notify at all (the
 *   permission is asked from that switch's click, never at start);
 * - on Android, "Allow calls over the lock screen" while the system
 *   withholds it;
 * - Sound, where the app plays its own: a picker with Off first, the
 *   sounds each with a play button; Off silences the quieter sound in the
 *   open chat too, which follows the same switch;
 * - Combine notifications, the throttle's window;
 * - on the desktop, "Stay connected when closed", the one delivery control
 *   there, with the UnifiedPush hint as its line only while it is off and
 *   no distributor answers;
 * - on Linux and Windows, "Start with the system" where the shell can set
 *   it, the delivery sheet's switch;
 * - while messages may not arrive with the app closed, the warning with
 *   its Fix… (the delivery sheet), on the desktop and in a browser;
 * - on Android, a second card, "While another.im is closed": the delivery
 *   sheet's controls, always drawn, the warning its first line
 *   (`#deliverySection`).
 *
 * Since the redesign of 2026-11-29 the rows are drawn in three places,
 * told apart by `kind`: `main` is the Notifications card of "Notifications
 * and calls" (the permission, Sound, the page's own rows in `extra`,
 * Delivery); `advanced` is Filter notifications on the server and Combine
 * notifications, as bare rows inside that page's folded Advanced card;
 * `system` is the System page's card -- the page's own rows in `lead` (the
 * language), then the tray icon, Stay connected when closed, Start with
 * the system.
 *
 * Drawn into the Preferences' own tree (no shadow root), so Settings'
 * search finds its rows as any other; `notificationStyles` is in theirs.
 */
@customElement('aim-notification-settings')
export class AimNotificationSettings extends LitElement {
    @property({ attribute: false }) store!: Store;
    /** Which of its rows it draws: the page's card, the folded ones, or the System page's. */
    @property({ type: String }) kind: 'main' | 'advanced' | 'system' = 'main';
    /** Rows of the page's own, drawn before these (System's language). */
    @property({ attribute: false }) lead: unknown[] = [];
    /** Rows of the page's own, drawn after the sound. */
    @property({ attribute: false }) extra: unknown[] = [];
    @state() private push!: PushState;
    /** The sound list is open under its row. */
    @state() private soundsOpen = false;
    @state() private rev = 0;
    /** An action of the delivery section is under way: its buttons greyed meanwhile. */
    @state() private busy = false;

    /** Android: the list of push apps opened in "While another.im is closed" (delivery-sheet's distributorRows). */
    @state() private picker = false;
    /** The picker's preview: the notice's own player, on the sound asked for. */
    #previewName = NOTICE_SOUNDS[0]!.name;
    #preview = noticeSound(() => noticeSoundUrl(this.#previewName));
    #off: Array<() => void> = [];

    protected override createRenderRoot() {
        return this;
    }

    override connectedCallback() {
        super.connectedCallback();
        const push = pushOf(this.store);
        this.push = push.state;
        const bump = () => this.rev++;
        this.#off.push(
            push.subscribe((s) => (this.push = s)),
            this.store.settings.subscribe((key) => {
                if (key === NOTIFY_SOUND || key === NOTIFY_SOUND_NAME || key === NOTIFY_THROTTLE || key === SERVER_MUTE_LISTS) bump();
            }),
            trayOf(this.store)?.subscribe(bump) ?? (() => undefined),
            deliveryOf(this.store).subscribe(bump),
        );
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override render() {
        const shell = TauriTransport.available();
        const android = !!androidShell();
        const sound = noticeSoundOffered();
        if (this.kind === 'system') {
            return card({ title: tc('settings', 'System'), cls: 'system', bare: true }, [
                ...this.lead,
                android ? nothing : this.#trayIconRow(),
                android ? nothing : childRow(this.#stayRow()),
                ...(android ? [] : this.#autostartRows()),
            ]);
        }
        if (this.kind === 'advanced') {
            // The server filter acts on push alone, and a push reaches a desktop app only on Linux (delivery.ts
            // `desktopUnifiedPush`): on Windows and macOS the switch would only keep its own position.
            const pushReaches = !shell || android || desktopUnifiedPush();
            return html`${pushReaches ? this.#serverMutesRow() : nothing}${this.#combineRow()}`;
        }
        // On Android how messages arrive while the app is closed is a section of its own, always drawn
        // (the user, 2026-12-05): Google's switch and the warning are in it, not in this card.
        const delivery = deliveryOf(this.store).platform === 'android';
        return html`${card({ title: t('Notifications'), cls: 'notices' }, [
            ...(shell ? this.#shellPushRow() : this.#browserRows()),
            ...(delivery ? [] : this.#googleRow()),
            ...this.#lockScreenCalls(),
            ...(sound ? this.#soundRows() : []),
            ...this.extra,
            delivery ? nothing : this.#deliveryRow(),
        ])}${delivery ? this.#deliverySection() : nothing}`;
    }

    /**
     * Android: "While another.im is closed", the delivery sheet's controls
     * here for good (the user, 2026-12-05: found only behind a warning, and
     * not by the search) -- what is the case now at the top, in words, a
     * warning while something wants fixing; the way of push (Google's, a
     * UnifiedPush app, or staying connected); the permission while it is
     * missing; staying connected in the background and the battery
     * exemption. The same rows as the sheet's (delivery-sheet.ts), which
     * the first run still opens. Found by the search under the words its
     * rows name only in some states.
     */
    #deliverySection() {
        const d = deliveryOf(this.store);
        const a = d.assessment;
        const x: DeliveryCtx = { d, busy: this.busy, run: (fn) => this.#run(fn), picker: this.picker, setPicker: (open) => (this.picker = open) };
        // Staying connected has its own switch below: not offered again among the ways of push.
        const { rows } = androidPushRows(a, x, false);
        // The build without Google and no push app: a push app the option (the pick, or where to get one).
        const stay = a.free && noPushApp(a);
        const push = a.pushOff ? [] : stay ? (a.pushProblem === 'choose' ? rows : [distributorLink(t('Install a push app'))]) : rows;
        const keywords = [
            t('Push'),
            t('Stay connected (no push)'),
            t('Stay connected in the background'),
            t('In the background'),
            t('push background battery delivery'),
            t('Push app'),
            'push UnifiedPush ntfy Sunup Google',
        ].join(' ');
        return card({ title: t('While another.im is closed'), cls: 'delivery-section', keywords }, [
            this.#deliveryStatus(),
            // Push and staying connected, two switches apart (the owner, 2026-12-07):
            // both on, either, or neither; the way of push only while push is on.
            pushSwitchRow(a, x),
            ...push,
            ...androidPermissionRows(a, x),
            ...androidStaySwitchRows(a, x),
        ]);
    }

    /** The section's first line: how messages arrive now; while that wants fixing, the warning over it. */
    #deliveryStatus() {
        const a = deliveryOf(this.store).assessment;
        const line = deliveryLine(a);
        return html`<div class="row delivery-status ${a.warn ? 'delivery--warn' : ''}" role=${a.warn ? 'status' : nothing}>
            ${a.warn ? html`<span class="glyph">${icon('triangleAlert', 20)}</span>` : nothing}
            <span class="text">
                ${a.warn
                    ? html`<span class="title">${t('Messages may not arrive while another.im is closed.')}</span><span class="sub">${line}</span>`
                    : html`<span class="title">${line}</span>`}
            </span>
        </div>`;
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

    /** A browser tab: whether it may notify, the permission asked from the switch's click. */
    #browserRows() {
        const p = this.push;
        if (p.permission === 'unsupported') {
            return [
                noteRow(
                    window.isSecureContext
                        ? t('This browser cannot show notifications for another.im.')
                        : t('This browser cannot show notifications: the page is not https.'),
                    { cls: 'browser-unsupported' },
                ),
            ];
        }
        if (p.permission === 'denied') {
            return [noteRow(t("Blocked for this site. Allow them in the browser's site settings."), { cls: 'browser-denied' })];
        }
        // The permission and the push apart: allowing notices subscribes nothing; push is the
        // browser vendor's service, named, and on only from its own switch.
        const granted = p.permission === 'granted';
        return [
            toggleRow({
                title: t('Notifications'),
                subtitle: granted ? t("To turn them off, use the browser's site settings.") : '',
                checked: granted,
                disabled: granted,
                cls: 'notify-permission',
                onChange: (yes) => void (yes ? pushOf(this.store).allowNotifications() : undefined),
            }),
            vendorPushRow(p.vendor ?? '', p.enabled && granted, (yes) =>
                void (yes ? pushOf(this.store).enable(this.store.state.accounts) : pushOf(this.store).disable()),
            ),
        ];
    }

    /**
     * Android's gms build with no distributor: whether pushes come
     * through Google, as picked in the delivery step, changed here later.
     */
    #googleRow() {
        const google = deliveryOf(this.store).assessment.google;
        if (!google) return [];
        return [vendorPushRow('Google', google.chosen, (on) => void deliveryOf(this.store).useGoogle(on))];
    }

    /**
     * The desktop app pushes by itself once a distributor is on the session
     * bus (Linux): "Push", its switch, to turn it off for this device and on
     * again (Delivery.setPush; off is kept, nothing turns it on by itself).
     * None without a distributor, on Windows and macOS (no push there), and
     * on Android, whose switch is in "While another.im is closed".
     */
    #shellPushRow() {
        const p = this.push;
        if (androidShell() || p.permission !== 'granted') return [];
        return [
            toggleRow({
                title: t('Push'),
                subtitle: t('Also while another.im is closed'),
                checked: p.enabled,
                cls: 'notify-push',
                onChange: (on) => void deliveryOf(this.store).setPush(on),
            }),
        ];
    }

    /**
     * Sound, one row, a picker with the sounds plus Off: the sound in
     * force, or Off, under its title; a click opens the
     * list in place, Off first, each sound picked on a click and played on
     * its play button through the player the notices use. Off is
     * `notify_sound` 0, which also silences the quieter sound of a message
     * in the open chat; a sound turns it back on.
     */
    #soundRows() {
        const store = this.store;
        const p = preferences(store);
        const on = p.get(NOTIFY_SOUND) !== '0';
        const chosen = noticeSoundName(store);
        const pick = (name: string) => {
            if (name) p.set(NOTIFY_SOUND_NAME, name);
            p.set(NOTIFY_SOUND, name ? '1' : '0');
        };
        const choice = (name: string, label: string, checked: boolean) => html`<div class="sound-choice" data-sound=${name || 'off'}>
            <button type="button" class="pick" role="radio" aria-checked=${checked ? 'true' : 'false'} @click=${() => pick(name)}>
                <span class="mark">${checked ? icon('check') : nothing}</span>
                <span>${label}</span>
            </button>
            ${name
                ? html`<button
                      type="button"
                      class="icon-btn play"
                      aria-label=${t('Play {name}', { name: label })}
                      title=${t('Play {name}', { name: label })}
                      @click=${() => {
                          this.#previewName = name;
                          this.#preview();
                      }}
                  >
                      ${icon('playArrow')}
                  </button>`
                : nothing}
        </div>`;
        return [
            actionRow({
                title: t('Notification sound'),
                subtitle: on ? noticeSoundLabel(chosen) : t('Off'),
                cls: 'notify-sound',
                expanded: this.soundsOpen,
                controls: 'notify-sound-list',
                onClick: () => (this.soundsOpen = !this.soundsOpen),
            }),
            this.soundsOpen
                ? html`<div class="row block sound-list" id="notify-sound-list" role="radiogroup" aria-label=${t('Sound')}>
                      ${choice('', t('Off'), !on)} ${NOTICE_SOUNDS.map(({ name }) => choice(name, noticeSoundLabel(name), on && name === chosen))}
                  </div>`
                : nothing,
        ];
    }

    /** Combine notifications: the throttle's window, after which one notification says how many came. */
    #combineRow() {
        const p = preferences(this.store);
        const throttle = Number(p.get(NOTIFY_THROTTLE)) || 0;
        const label = (s: number) =>
            s === 0 ? t('Off') : s < 60 ? tn('{n} second', '{n} seconds', s) : tn('{n} minute', '{n} minutes', s / 60);
        return choiceRow({
            title: t('Combine notifications'),
            subtitle: t('At most one in the chosen time'),
            name: 'notify-throttle',
            control: 'select',
            options: NOTIFY_THROTTLE_CHOICES.map((s) => ({ label: label(s), value: s })),
            value: NOTIFY_THROTTLE_CHOICES.includes(throttle) ? throttle : 0,
            onPick: (s) => p.set(NOTIFY_THROTTLE, String(s)),
        });
    }

    /*
     * Whether push registrations carry the mute lists (`state/push.ts`
     * SERVER_MUTE_LISTS; off by default). Off, the
     * device keeps a muted chat's push quiet; on, the server drops it, and
     * learns whom you muted. A flip registers every account again. A push
     * setting, so on this page; its line says what the server learns.
     */
    #serverMutesRow() {
        return toggleRow({
            title: t('Filter notifications on the server'),
            subtitle: t(
                'Saves battery; the server sees muted chats',
            ),
            checked: serverMuteLists(this.store),
            cls: 'server-mute-lists',
            onChange: (on) => void pushOf(this.store).setServerMuteLists(on),
        });
    }

    /*
     * The desktop shell's tray icon (`state/tray.ts`):
     * "Tray icon", on by default, drawn only where the system
     * can show an icon -- Windows, macOS, and a Linux desktop with a
     * StatusNotifier host (not GNOME without the AppIndicator extension).
     * A flip shows or hides the icon at once. Right above "Stay connected
     * when closed", which needs it.
     */
    #trayIconRow() {
        const tray = trayOf(this.store);
        if (!tray?.supported) return nothing;
        return toggleRow({
            title: t('Tray icon'),
            checked: tray.showIcon,
            cls: 'tray-icon',
            onChange: (on) => void tray.setShowIcon(on).catch(() => this.rev++),
        });
    }

    /**
     * "Stay connected when closed" (`state/tray.ts`), the desktop's one
     * delivery control: on, closing the window hides it in the tray and the
     * app goes on connected; off, closing quits. Only while the tray icon is
     * shown, and says why not otherwise. Off with no UnifiedPush distributor
     * on the session bus (Linux; no other desktop has one), its line is the
     * hint that one would wake it.
     */
    #stayRow() {
        const tray = trayOf(this.store);
        if (!tray?.known) return nothing;
        // Only where a distributor could wake the app: Linux.
        const hint = !tray.staysConnected && this.push.permission === 'unsupported' && desktopUnifiedPush();
        return stayConnectedRow(tray.available, tray.supported, tray.staysConnected, (on) => void tray.setStayConnected(on).catch(() => this.rev++), hint, tray.keptIn);
    }

    /**
     * "Start with the system" (background.rs), the delivery sheet's switch,
     * on Linux and Windows where the tray keeps the app connected; there
     * the sheet is seen at the first run and then only while delivery has
     * a problem. Nothing where the shell cannot set it.
     */
    #autostartRows() {
        const os = desktopOs();
        const delivery = deliveryOf(this.store);
        const bg = delivery.assessment.desktop;
        if ((os !== 'linux' && os !== 'windows') || !bg?.autostartAvailable) return [];
        return autostartRows(bg, (on) => void delivery.setDesktop({ autostart: on }));
    }

    /**
     * While messages may not arrive with another.im closed (`state/delivery.ts`
     * warn: no path, a background the system may still stop, notices not
     * allowed), on every platform: the warning, what is wrong in words, and
     * Fix… (the delivery sheet). Here alone: the chat list has no banner, and
     * the Notifications row in the settings' list wears a triangle
     * meanwhile. Nothing while all is well or still being found.
     */
    #deliveryRow() {
        const a = deliveryOf(this.store).assessment;
        if (!a.warn) return nothing;
        return actionRow({
            title: t('Messages may not arrive while another.im is closed.'),
            subtitle: deliveryLine(a),
            glyph: 'triangleAlert',
            cls: 'delivery delivery--warn',
            trailing: { button: t('Fix') },
            onClick: () => this.store.ui.open('delivery'),
        });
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
            actionRow({
                title: t('Allow calls over the lock screen'),
                subtitle: t('Otherwise a call is a notification'),
                cls: 'full-screen-calls',
                trailing: 'none',
                onClick: () => void native.requestFullScreen(),
            }),
        ];
    }
}

/**
 * One account's push, on its page from the account menu: whether its
 * messages reach this device while no page is open -- through which
 * service, the state, and Retry when retrying can help; or, with
 * notifications off on this device, where they are turned on.
 */
@customElement('aim-account-push')
export class AimAccountPush extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        accountPushStyles,
        pushErrorStyles,
        css`
            :host([hidden]) {
                display: none;
            }
        `,
    ];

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
        // Nothing to show while notifications are off: the element itself
        // is hidden then, so it takes no place on the page.
        const off = !p.enabled || p.permission !== 'granted';
        this.hidden = off;
        if (off) return nothing;
        const a = p.accounts[acc] ?? { status: 'off' as const, detail: '', service: '' };
        // The build without Google, its push app gone: no error to fix, the
        // app stays connected instead (or says it does not): that line.
        const delivery = deliveryOf(this.store).assessment;
        if (delivery.free && noPushApp(delivery) && (a.status !== 'error' || pushErrorKind(a.detail) === 'no-distributor')) return this.#stayView(title, deliveryLine(delivery));
        // The public App Server is named by its owner, not its JID: one line.
        const through = a.service ? t('Push through {service}', { service: a.public ? 'another.im' : a.service }) : '';
        // Whether pushes do come (H9, M9): the way they come, and when one last came.
        const route = pushRoute(p);
        const health = a.status === 'on' ? [route ? t('Via {route}', { route }) : '', p.lastPush !== undefined ? lastPushWords(p.lastPush) : ''].filter(Boolean).join(' · ') : '';
        // A server without a push service says so in its detail, one line:
        // no state word beside it, and no Retry, which cannot help there; the
        // next connect looks again.
        const word = a.status === 'no-service' && a.detail ? '' : STATUS[a.status];
        const retry = a.status === 'error' || a.status === 'off';
        // A failure in the reader's words, under the text; the raw ones under Details.
        const failure = a.status === 'error' ? pushError(a.detail, p.distributor) : null;
        // Android took Google's push by itself, the push app in use gone (forge #267).
        const fallback = a.status === 'on' && p.fallback === 'gone' ? t('The push app was removed; Google push now.') : '';
        return html`<div class="settings ${this.paned ? 'paned' : ''}">
            ${card({ title, cls: 'closed' }, [
                html`<div class="row account ${a.status === 'error' ? 'failed' : ''}" data-acc=${acc}>
                    <span class="text">
                        <span class="acc">${t('Push')}</span>
                        ${through ? html`<span class="detail through">${through}</span>` : nothing}
                        ${fallback ? html`<span class="detail fallback">${fallback}</span>` : nothing}
                        ${health ? html`<span class="detail health">${health}</span>` : nothing}
                        ${failure ? pushErrorView(failure) : a.detail ? html`<span class="detail">${a.detail}</span>` : nothing}
                    </span>
                    ${word || retry
                        ? html`<span class="side">
                              ${word ? html`<span class="status status--${a.status}">${word}</span>` : nothing}
                              ${retry
                                  ? html`<button class="btn btn--quiet retry" @click=${() => void pushOf(this.store).register(acc)}>${t('Retry')}</button>`
                                  : nothing}
                          </span>`
                        : nothing}
                </div>`,
                // Android: the way of push and staying connected are Settings, Notifications' (its delivery section).
                deliveryOf(this.store).platform === 'android' ? this.#deliveryLink() : nothing,
            ])}
        </div>`;
    }

    /** The build without Google with no push app: how messages arrive instead, and where that is set. */
    #stayView(title: string, line: string) {
        return html`<div class="settings ${this.paned ? 'paned' : ''}">
            ${card({ title, cls: 'closed' }, [noteRow(line, { cls: 'stay-line' }), this.#deliveryLink()])}
        </div>`;
    }

    #deliveryLink() {
        return actionRow({
            title: t('Delivery settings'),
            cls: 'delivery-link',
            onClick: () =>
                this.dispatchEvent(
                    new CustomEvent('settings-jump', {
                        bubbles: true,
                        composed: true,
                        detail: { section: 'notifications', row: '.card.delivery-section' },
                    }),
                ),
        });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-notification-settings': AimNotificationSettings;
        'aim-account-push': AimAccountPush;
    }
}
