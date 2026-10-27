import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import type { AppState, Store } from '../state/store.js';
import { shellBottom } from '../state/theme.js';
import { sharedStyles } from './shared-styles.js';
import { chatSide } from './chat-side.js';
import { noticeFor } from '../state/calls.js';
import { backupControl, type BackupControl } from '../state/backup.js';
import { InviteCode } from '../state/invite.js';
import { watchLinkVerified } from '../state/device-link.js';
import { omemoDevices } from '../state/omemo.js';
import { ownDevicesToReview } from '../state/own-review.js';
import './own-review.js';
import { chatActions } from '../state/chat-actions.js';
import { drafts } from '../state/drafts.js';
import { withSelfRow } from '../state/self-chat.js';
import { subscriptionRequests, withRequestRows } from '../state/requests.js';
import { withPmRow } from '../state/muc-pm.js';
import { withGatewayRow } from '../state/gateway-contacts.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';
import { MIN_CHAT_BESIDE_COLUMN, details } from '../state/details.js';
import { classify, takeDeepLink, type DeepLink } from '../state/deep-link.js';
import { reason } from '../state/reason.js';
import { deviceLoginUri, foreignLoginHost, invitationFromUri, jidDomain, type DeviceLoginUri } from '../protocol/xmpp-uri.js';
import type { SignInStage } from './signin-card.js';
import { welcomePhase } from './welcome.js';
import './add-account.js';
import './backend-notice.js';
import './certificate-prompt.js';
import './new-device-prompt.js';
import './connection-notice.js';
import { connectivity } from '../state/connectivity.js';
import './pane-divider.js';
import './column-divider.js';
import './xml-console-chip.js';
import './sheets/xml-console.js';
import { CONSOLE_MIN_WIDTH, consoleFullScreen, xmlConsoleDock } from '../state/xml-console-dock.js';
import './storage-gate.js';
import './sticker-pack-sheet.js';
import './call-dock.js';
import './chat-list.js';
import './chat-view.js';
import './contact-info.js';
import './muc-details.js';
import './overlays.js';
import './welcome.js';
import { openMenu } from './menus.js';
import { openOrSave } from './chat-actions.js';
import { viewAttachment } from './media-viewer.js';
import { t, tn } from '../i18n/index.js';
import { dispatchShortcut } from './shortcuts.js';
import { onDismissLayer } from '../state/shell.js';
import { windowFrame } from '../state/window-frame.js';
import { addContactNamed } from '../state/contact-name.js';

/**
 * The window, laid out as Telegram for macOS (the user, 2026-10-05): the
 * conversation list of the account in front, the open chat, and -- when the
 * preference says so -- the conversation's details as a panel on the right
 * (`state/details.ts`) rather than a sheet over the chat. The account rail
 * went on 2026-09-28, its accounts into the list header's menu and its "…"
 * into the burger beside the pencil. Below 720px a phone has room for one
 * pane: the list, or the chat once one is open; the details panel is
 * never drawn there (the sheet is). The tag rail of 738e087 waits on the
 * branch feat/chat-tags (the user, 2026-10-05: "revert the sidebar tabs
 * and move it to separate branch. For later").
 *
 * The XML console docks at the right edge, as a column of its own beside
 * the details column (state/xml-console-dock.ts), its width dragged by its
 * left edge. Both up and the window too narrow for both, the details column
 * steps aside first, as it does for a narrow window anyway; with no room
 * even for the console alone (and on a phone, and in the Android app) the
 * console is drawn over the whole window instead. Hidden while it records,
 * a chip in the corner says so and brings it back.
 *
 * Everything the user does leaves here as a call on the store; nothing below
 * this element knows a backend exists.
 */
@customElement('aim-app-shell')
export class AimAppShell extends LitElement {
    static override styles = [
        sharedStyles,
        // The details panel belongs to the open chat: drawn in the chat
        // side's colours, as the conversation is (views/chat-side.ts).
        chatSide('.details'),
        css`
            /*
             * The window, as a fixed box with no inset: 100dvh was a quarter
             * taller than the window at 125% in Chromium, which zooms viewport
             * units with the page, and the composer went under the bottom edge
             * (state/scale.ts).
             */
            :host {
                display: flex;
                flex-direction: column;
                position: fixed;
                inset: 0;
                overflow: hidden;
                background: var(--background);
            }

            /* Under the call dock, which takes its row of the column while a
               call is minimized and none otherwise (call-dock.ts). */
            .panes {
                display: flex;
                flex: 1;
                min-width: 0;
                min-height: 0;
            }

            .banner {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                padding: 6px var(--gutter);
                background: var(--negative);
                color: var(--text-on-negative);
                font-size: var(--font-size-small);
                text-align: center;
                z-index: 5;
            }

            .gate {
                display: grid;
                place-items: center;
                width: 100%;
                color: var(--text-dim);
                padding: var(--gutter);
                text-align: center;
            }

            /* The list's column: the list alone on a desk, a column of its
               own at phone width (below). */
            .list-column {
                display: contents;
            }

            /* The conversation's details beside the chat (details_pane
               sidebar): a fixed column with a hairline between, the sheet
               inside drawn inline rather than over a scrim. */
            aside.details {
                display: flex;
                flex-direction: column;
                flex: 0 0 auto;
                width: var(--details-width, 340px);
                min-height: 0;
                min-width: 0;
                border-left: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            /* A room's members: a narrower list, flush against the chat (the
               user, 2026-10-20, after Fluux's 256px pane). The room the
               shell measures for (#measureRoom) is still the wider page's. */
            aside.details.members {
                width: var(--members-width, 264px);
            }

            /* The XML console docked at the right edge (state/xml-console-dock.ts),
               its width the reader's (--console-width, the shell's measure). */
            aside.console {
                display: flex;
                flex-direction: column;
                flex: 0 0 auto;
                width: var(--console-width, 380px);
                min-height: 0;
                min-width: 0;
                border-left: var(--hairline-width) solid var(--hairline);
                background: var(--surface);
            }

            /* One pane at phone width: the list, or the chat
               once one is open; the details always as a sheet there. */
            @media (max-width: 720px) {
                .list-column {
                    display: flex;
                    flex-direction: column;
                    flex: 1;
                    min-width: 0;
                    min-height: 0;
                }

                aim-chat-list {
                    width: 100%;
                    flex: 1 1 auto;
                    min-height: 0;
                }

                :host([data-pane='chat']) .list-column,
                :host([data-pane='chat']) aim-chat-list,
                :host(:not([data-pane='chat'])) aim-chat-view,
                aim-pane-divider,
                aim-column-divider,
                aside.console,
                aside.details {
                    display: none;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private snapshot!: AppState;
    @state() private sheet: 'none' | 'account' = 'none';
    /** The screen the add-account sheet opens on: the card's menu, or one of the ways in. */
    @state() private sheetStage: SignInStage = 'menu';
    /** The server a sign-up link named (`xmpp:host?register`), for the form to start on; '' for the default. */
    @state() private sheetServer = '';
    /**
     * A sign-in the welcome screen's card sent and is watching: the account
     * exists already, so the screen would go by the account count alone;
     * it stays until the card reports the outcome (`signed-in`,
     * `sign-in-failed`), so the person sees it where they typed.
     */
    @state() private pendingSignIn = '';
    @state() private rev = 0;
    /**
     * What the window leaves a column at the right edge with the chat kept
     * at MIN_CHAT_BESIDE_COLUMN (`#measureRoom`): the console docks while
     * this is at least CONSOLE_MIN_WIDTH.
     */
    @state() private consoleRoom = Infinity;

    #unsubscribe: (() => void) | undefined;
    #offConnected: (() => void) | undefined;
    #offBackup: (() => void) | undefined;
    #backup: BackupControl | undefined;
    /**
     * An invitation scanned before there was an account to accept it with
     * (`xmpp:...?roster;preauth=`). Kept until the first session connects,
     * then sent as `roster accept_invite`, as the invite sheet would.
     */
    #pendingInvite = '';
    /**
     * The page's `#xmpp:` deep link (`state/deep-link.ts`), taken from the
     * location when the shell mounts and acted on once the backend has said
     * what accounts there are: a sign-in code or an invitation goes the
     * welcome screen's way, a chat or a room waits for a connected account.
     *
     * A link is any page's to make: whoever can get this app opened with a
     * fragment chooses it. Opening a chat shows the user something and sends
     * nothing; joining a room or accepting an invitation sends the user's
     * address to a party the link named, so those two are asked about first
     * (`#askDeepLink`) and nothing leaves before the answer.
     */
    #deepLink: DeepLink | null = null;

    #onKey = (e: KeyboardEvent) => {
        if (!e.defaultPrevented) dispatchShortcut(e, this.store);
    };

    #offLayer: (() => void) | undefined;
    #offDetails: (() => void) | undefined;
    #offDock: (() => void) | undefined;
    /** Watches the panes and the list (its divider) for the room the details column needs. */
    #roomWatch: ResizeObserver | undefined;
    /** The panes element the watch is on. */
    #roomWatched: HTMLElement | undefined;
    #offRequests: (() => void) | undefined;
    #offLinkVerified: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        window.addEventListener('keydown', this.#onKey);
        // Esc takes the details panel down before it would close the
        // add-account sheet: the panel is the topmost layer of the window.
        this.#offLayer = onDismissLayer(() => {
            if (this.sheet !== 'none') {
                // A way in's screen goes back to the menu first.
                if (!this.renderRoot.querySelector('aim-add-account')?.back()) this.#closeSheet();
                return true;
            }
            // The welcome screen's way in goes back to its first screen.
            if (this.renderRoot.querySelector('aim-welcome')?.back()) return true;
            // The XML console put away, recording on: the rightmost column,
            // or the whole window over everything.
            const dock = xmlConsoleDock(this.store);
            if (dock.shown) {
                dock.hide();
                return true;
            }
            const d = details(this.store);
            if (!d.visible || !this.#columnDrawn()) return false;
            d.close();
            return true;
        });
        this.#offDetails = details(this.store).subscribe(() => this.requestUpdate());
        this.#offDock = xmlConsoleDock(this.store).subscribe(() => {
            this.requestUpdate();
            // The console's column taken or given back: the details column asks again.
            if (this.#roomWatch) this.#measureRoom();
        });
        this.#offRequests = subscriptionRequests(this.store).subscribe(() => this.requestUpdate());
        this.snapshot = this.store.state;
        this.#unsubscribe = this.store.subscribe((s) => {
            // An account may have come up before the accounts were known:
            // its `connected` is not heard again, so it is named here.
            if (this.#deepLink && s.accountsKnown) {
                this.#followDeepLink(s.connState[s.activeAccount] === 'connected' ? s.activeAccount : null);
            }
            this.snapshot = s;
            this.dataset.pane = s.openChat ? 'chat' : 'list';
            shellBottom(s.openChat ? '--surface' : '--background');
        });
        this.#backup = backupControl(this.store);
        this.#offBackup = this.#backup.subscribe(() => this.rev++);
        this.#offConnected = this.store.onConnected((acc) => {
            this.#acceptPendingInvite(acc);
            this.#followDeepLink(acc);
        });
        this.#deepLink = takeDeepLink();
        // A new account in front, and one made by a sign-up that never met
        // the question about encrypting the store (a registration link's
        // sheet) asked about it now.
        this.addEventListener('signed-in', this.#onSignedIn);
        // Both sides of a QR link: the showing device and the scanning one.
        this.#offLinkVerified = watchLinkVerified(this.store.backend, (verified, args) => {
            this.store.ui.toast(
                verified
                    ? t('Your devices verified each other through the QR code.')
                    : t('Your devices could not verify each other through the QR code. Compare their keys in the account’s encryption settings.'),
                5000,
            );
            if (verified) void this.#reviewOwnDevices(String(args.acc ?? '') || this.store.state.activeAccount);
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        window.removeEventListener('keydown', this.#onKey);
        this.#offLayer?.();
        this.#offDetails?.();
        this.#offDock?.();
        this.#roomWatch?.disconnect();
        this.#roomWatch = undefined;
        this.#roomWatched = undefined;
        this.#offRequests?.();
        this.#unsubscribe?.();
        this.#offBackup?.();
        this.#offConnected?.();
        this.#offLinkVerified?.();
        this.removeEventListener('signed-in', this.#onSignedIn);
    }

    /**
     * Right after a QR link verified this device: blind trust no longer
     * covers the account's other devices, so any left undecided stops
     * receiving encrypted messages. Said once, with Trust and Verify
     * (`own-review`), when the account's list, read again, names one.
     */
    async #reviewOwnDevices(acc: string) {
        if (!acc) return;
        const own = omemoDevices(this.store, acc, acc);
        await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
                off();
                resolve();
            }, 4000);
            const off = own.subscribe(() => {
                if (!own.rows.length) return;
                clearTimeout(timer);
                off();
                resolve();
            });
            own.refresh();
        });
        if (ownDevicesToReview(own).length) this.store.ui.open('own-review', { acc });
    }

    /**
     * A sign-in the card watched has connected: the account is put in
     * front (#22: "adding an account doesn't switch to it"), whichever way
     * in it took -- the password, the provider's own page, a sign-up. The
     * first account is in front already; one added from the sheet would
     * otherwise stay behind the one the reader was on. A refused or
     * abandoned sign-in never says `signed-in`, so it leaves the front alone.
     */
    #onSignedIn = (e: Event) => {
        const detail = (e as CustomEvent<{ acc: string; signedUp?: boolean }>).detail;
        if (detail?.acc) this.store.selectAccount(detail.acc);
    };

    override render() {
        const s = this.snapshot;
        if (s.fatal) return html`<div class="gate"><p>${s.fatal}</p></div>`;
        // The web StorageGate, for the same reason StorageGate.qml exists in
        // the Qt client: while the store is locked or a migration is pending,
        // `storage` is the only module tacky installs, so anything else the UI
        // asked for would go unanswered.
        if (s.storageBlocked) {
            // In `call` (the split-vault design, 2026-10-20) the accounts are
            // open and a call rings, connects and is drawn -- its sheet and
            // the dock's strip -- over the gate, which keeps the chats shut.
            // Likewise an `unlocked` store the gate still holds (the review
            // of 2026-10-20, finding 2): an unsplit store held for its split
            // -- a start hidden in the tray, a cancelled split prompt, a
            // call answered over the phone's lock screen -- is connected and
            // rings, and a call nobody can see could not be answered.
            if (s.storageStatus === 'call' || s.storageStatus === 'unlocked') {
                return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus}></aim-storage-gate>
                    <aim-call-dock .store=${this.store}></aim-call-dock>
                    <aim-overlays .store=${this.store}></aim-overlays>`;
            }
            return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus}></aim-storage-gate>`;
        }

        // A refused sign-in, across the top: the one connection trouble the
        // user has to act on. Everything else is the corner bubble's.
        const error = s.connError[s.activeAccount];
        // The self chat, or a room's private message, before its first
        // message: a row the backend has not made yet (state/self-chat.ts,
        // state/muc-pm.ts).
        // A contact request is a row too, the asker's chat (state/requests.ts).
        const requests = subscriptionRequests(this.store);
        const chats = withRequestRows(
            // A gateway's listed chat opened before its first message: drawn by the gateway's name (state/gateway-contacts.ts).
            withGatewayRow(this.store, withPmRow(withSelfRow(s.chats, s.activeAccount, s.openChat), s.activeAccount, s.openChat), s.activeAccount, s.openChat),
            s.activeAccount,
            requests.rows(s.activeAccount),
            requests.accepted(s.activeAccount),
        );
        // The open chat is always the account in front's (`Store.openChat`).
        const chat = chats.find((c) => sameChat(c, s.activeAccount, s.openChat)) ?? null;
        // The call with the open chat's contact, for the header's buttons:
        // the call itself is drawn by its sheet, or by the dock's strip.
        const here = Object.values(s.calls).find((c) => c.acc === s.activeAccount && c.peer === s.openChat) ?? null;
        return html`
            ${error ? html`<div class="banner" role="status">${s.activeAccount}: ${error}</div>` : nothing}
            <aim-call-dock .store=${this.store}></aim-call-dock>
            <div class="panes">
                <div class="list-column">
                    <aim-chat-list
                        .store=${this.store}
                        .acc=${s.activeAccount}
                        .chats=${chats}
                        .selected=${s.openChat}
                        .selectedAcc=${s.activeAccount}
                        @add-account=${() => this.#openSheet()}
                        @open-chat=${(e: CustomEvent<{ acc: string; jid: string }>) => this.#openFromList(e.detail)}
                        @row-menu=${(e: CustomEvent<{ acc: string; jid: string; x: number; y: number }>) => this.#rowMenu(e.detail)}
                    ></aim-chat-list>
                </div>
                <aim-pane-divider></aim-pane-divider>
                <aim-chat-view
                    .store=${this.store}
                    .acc=${s.activeAccount}
                    .chat=${chat}
                    .messages=${s.messages}
                    .transfers=${this.snapshot.transfers}
                    .uploads=${this.snapshot.uploads}
                    .goneFiles=${this.snapshot.goneFiles}
                    .localShots=${this.snapshot.localShots}
                    .direct=${this.snapshot.direct}
                    .call=${here}
                    .callNotice=${noticeFor(s.callNotices, s.activeAccount, s.openChat)}
                    ?videoCalls=${s.mediaEngine === 'remote' || s.mediaEngine === 'native'}
                    @dismiss-call-notice=${(e: CustomEvent<{ acc: string; jid: string }>) =>
                        this.store.dismissCallNotice(e.detail.acc, e.detail.jid)}
                    @show-details=${(e: CustomEvent<{ x: number; y: number }>) =>
                        chat && openMenu(this.store, 'chat-header', { acc: s.activeAccount, chat }, e.detail)}
                    @start-call=${(e: CustomEvent<{ jid: string; video: boolean }>) =>
                        this.store.startCall(e.detail.jid, e.detail.video)}
                    @load-attachment=${(e: CustomEvent<{ url: string; mime: string; size?: number }>) =>
                        this.store.loadAttachment(e.detail.url, e.detail.mime, e.detail.size)}
                    @cancel-upload=${(e: CustomEvent<{ id: string }>) => this.store.cancelUpload(e.detail.id)}
                    @open-attachment=${(e: CustomEvent<{ url: string; mime: string; kind?: string }>) =>
                        this.#openAttachment(e.detail.url, e.detail.mime, e.detail.kind)}
                    @open-sticker=${(e: CustomEvent<Record<string, string>>) =>
                        this.store.ui.open('sticker-pack', { acc: s.activeAccount, ...e.detail })}
                ></aim-chat-view>
                ${this.#detailsPane(s, chat)} ${this.#consoleDocked()}
            </div>
            ${this.#consoleOver()}
            <aim-xml-console-chip .store=${this.store}></aim-xml-console-chip>
            ${this.#welcome(s)}
            ${this.sheet === 'account'
                ? html`<aim-add-account
                      .store=${this.store}
                      .stage=${this.sheetStage}
                      .server=${this.sheetServer}
                      @cancel-form=${() => this.#closeSheet()}
                  ></aim-add-account>`
                : nothing}
            <aim-overlays .store=${this.store} @add-account=${() => this.#openSheet()}></aim-overlays>
            <aim-backend-notice .store=${this.store}></aim-backend-notice>
            <aim-certificate-prompt .store=${this.store}></aim-certificate-prompt>
            <aim-new-device-prompt .store=${this.store}></aim-new-device-prompt>
            <aim-connection-notice .store=${this.store}></aim-connection-notice>
        `;
    }

    /**
     * The open chat's details beside it, while the panel is up
     * (`details(store).open`, under the `details_pane` preference): the
     * contact's page or the room's, or the room's people, drawn inline.
     * Keyed by the chat and the page, since
     * either page reads its subject once, when it connects; the panel
     * follows the open chat and goes with it.
     */
    /** Whether the column draws a page: a room's people are only drawn beside a room. */
    #columnDrawn(): boolean {
        const s = this.store.state;
        const chat = s.chats.find((c) => sameChat(c, s.activeAccount, s.openChat));
        return details(this.store).panel !== 'people' || !!chat?.groupchat;
    }

    #detailsPane(s: AppState, chat: ChatEntry | null) {
        const d = details(this.store);
        if (!d.visible || !chat) return nothing;
        const acc = s.activeAccount;
        // A room's people: no page for a chat that is not a room.
        const people = d.panel === 'people';
        if (people && !chat.groupchat) return nothing;
        return html`<aside class="details ${people ? 'members' : ''}" @close=${() => d.close()}>
            ${keyed(
                `${acc} ${chat.jid} ${d.panel}`,
                people
                    ? html`<aim-muc-details inline people .store=${this.store} .acc=${acc} .jid=${chat.jid}></aim-muc-details>`
                    : chat.groupchat
                    ? html`<aim-muc-details inline .store=${this.store} .acc=${acc} .jid=${chat.jid}></aim-muc-details>`
                    : html`<aim-contact-info inline .store=${this.store} .acc=${acc} .jid=${chat.jid}></aim-contact-info>`,
            )}
        </aside>`;
    }

    /** Whether the shown console docks: not on a phone or in the Android app, and room for its narrowest. */
    #consoleDocks(): boolean {
        return !consoleFullScreen() && this.consoleRoom >= CONSOLE_MIN_WIDTH;
    }

    /** The docked console's width: the reader's, within the room the window leaves. */
    #consoleWidth(): number {
        return Math.max(CONSOLE_MIN_WIDTH, Math.min(xmlConsoleDock(this.store).width, this.consoleRoom));
    }

    /** The XML console as a column at the right edge, with its edge to drag. */
    #consoleDocked() {
        const dock = xmlConsoleDock(this.store);
        const c = dock.console;
        if (!dock.shown || !c || !this.#consoleDocks()) return nothing;
        const width = this.#consoleWidth();
        return html`<aim-column-divider
                .width=${width}
                .min=${CONSOLE_MIN_WIDTH}
                .max=${Number.isFinite(this.consoleRoom) ? this.consoleRoom : Infinity}
                label=${t('Resize the XML console')}
                @resize-column=${(e: CustomEvent<{ width: number }>) => dock.setWidth(e.detail.width)}
            ></aim-column-divider>
            <aside class="console" style="--console-width: ${width}px">
                ${keyed(c, html`<aim-xml-console docked .store=${this.store} .capture=${c}></aim-xml-console>`)}
            </aside>`;
    }

    /** The XML console over the whole window, where it does not dock. */
    #consoleOver() {
        const dock = xmlConsoleDock(this.store);
        const c = dock.console;
        if (!dock.shown || !c || this.#consoleDocks()) return nothing;
        return keyed(c, html`<aim-xml-console .store=${this.store} .capture=${c}></aim-xml-console>`);
    }

    /** A row picked; the open chat's own row gives the caret back to its field. */
    #openFromList({ acc, jid }: { acc: string; jid: string }) {
        const s = this.snapshot;
        if (jid === s.openChat && acc === s.activeAccount) {
            this.renderRoot.querySelector('aim-chat-view')?.focusComposer();
        }
        void this.store.openChat(jid, acc);
    }

    #rowMenu({ acc, jid, x, y }: { acc: string; jid: string; x: number; y: number }) {
        const s = this.snapshot;
        const on = acc || s.activeAccount;
        const chat = s.chats.find((c) => sameChat(c, on, jid));
        if (!chat) return;
        openMenu(this.store, 'chat-row', { acc: on, chat }, { x, y }, { title: chat.name || jid });
    }

    /**
     * The first run: an install the backend lists no account for, once it
     * has said so (`accountsKnown`, so nothing flashes before the list lands).
     * The gate has already had its say above -- a locked store shows the gate,
     * not this. Every way in is an event; the shell does the signing in.
     */
    #welcomePhase(s: AppState) {
        // The same screen for both products (`views/welcome.ts`): the brand
        // while the backend boots, the sign-in card while there is no
        // account, and kept up while a sign-in the card sent is watched.
        const phase = welcomePhase(s);
        return phase === 'done' && this.pendingSignIn && s.accountsKnown && !s.storageBlocked && !s.fatal ? 'signin' : phase;
    }

    override updated() {
        this.#watchRoom();
        // No header bar on screen: the window buttons float over its corner (window-controls.ts).
        const s = this.snapshot;
        if (s) windowFrame()?.setBare('shell', !!s.fatal || s.storageBlocked || this.#welcomePhase(s) !== 'done');
    }

    /**
     * Whether the details column fits beside the chat: the panes' width
     * less the list's, the divider's and the column's own leaves the chat
     * MIN_CHAT_BESIDE_COLUMN. Read as the window or the list's divider moves,
     * so the column steps out of the way and back (state/details.ts).
     */
    #watchRoom(): void {
        if (typeof ResizeObserver !== 'function') return;
        const panes = this.renderRoot.querySelector<HTMLElement>('.panes');
        const list = this.renderRoot.querySelector<HTMLElement>('aim-chat-list');
        if (!panes || !list) return;
        // The panes drawn anew (the storage gate or the welcome in their
        // place meanwhile) are new elements: the watch moves to them.
        if (this.#roomWatched === panes) return;
        this.#roomWatch?.disconnect();
        this.#roomWatch = new ResizeObserver(() => this.#measureRoom());
        this.#roomWatch.observe(panes);
        this.#roomWatch.observe(list);
        this.#roomWatched = panes;
        this.#measureRoom();
    }

    #measureRoom(): void {
        const panes = this.renderRoot.querySelector<HTMLElement>('.panes');
        const list = this.renderRoot.querySelector<HTMLElement>('aim-chat-list');
        if (!panes || !list) return;
        const divider = this.renderRoot.querySelector<HTMLElement>('aim-pane-divider')?.offsetWidth ?? 0;
        const column = parseFloat(getComputedStyle(this).getPropertyValue('--details-width')) || 340;
        // What a column at the right edge may take with the chat kept at its narrowest.
        const room = panes.clientWidth - list.offsetWidth - divider - MIN_CHAT_BESIDE_COLUMN;
        if (room !== this.consoleRoom) this.consoleRoom = room;
        // The console docked takes its share first: the details column steps aside before it.
        const taken = xmlConsoleDock(this.store).shown && this.#consoleDocks() ? this.#consoleWidth() : 0;
        details(this.store).setRoom(room - taken - column >= 0);
    }

    #welcome(s: AppState) {
        const phase = this.#welcomePhase(s);
        if (phase === 'done') return nothing;
        const backup = this.#backup;
        return html`<aim-welcome
            .store=${this.store}
            .phase=${phase}
            ?busy=${backup?.busy ?? false}
            .restoreError=${backup?.error ?? ''}
            @sign-in-pending=${(e: CustomEvent<{ acc: string }>) => (this.pendingSignIn = e.detail.acc)}
            @signed-in=${() => (this.pendingSignIn = '')}
            @sign-in-failed=${() => (this.pendingSignIn = '')}
            @invite=${(e: CustomEvent<{ uri: string }>) => this.#keepInvite(e.detail.uri)}
            @restore-backup=${(e: CustomEvent<{ file: File; passphrase: string }>) =>
                void this.#restore(e.detail.file, e.detail.passphrase)}
            @qr-login=${(e: CustomEvent<DeviceLoginUri & { uri?: string }>) => void this.#signInFromCode(e.detail)}
        ></aim-welcome>`;
    }

    /**
     * A device-link code, scanned or pasted on the welcome screen. The text
     * goes to the backend as it came when the screen kept it; a detail
     * without one (another emitter's) is put back into the URI shape the
     * backend parses. On success the account arrives as `account <Added>`
     * and the welcome screen goes with it; a refusal is a toast, since the
     * scan panel has folded by now and there is no account to show it on.
     */
    async #signInFromCode(login: DeviceLoginUri & { uri?: string }) {
        const uri = login.uri || deviceLoginUri(login);
        try {
            await this.store.signInFromUri(uri);
        } catch (err) {
            this.store.ui.toast(t('Could not sign in with the code: {reason}', { reason: reason(err) }), 5000);
        }
    }

    #keepInvite(uri: string) {
        this.#pendingInvite = uri;
        // The account it will be accepted with does not exist yet.
        this.#openSheet('menu');
        this.store.ui.toast(t('Sign in first; the invitation is accepted once you are connected.'), 4000);
    }

    /**
     * An `xmpp:` link clicked in the app (a message's, `state/links.ts`):
     * the deep link's path, on the account in front -- a chat opens, a room
     * or an invitation is asked about first, and one that needs a session
     * waits for that account to connect.
     */
    followUri(uri: string) {
        this.#deepLink = classify(uri);
        const s = this.store.state;
        this.#followDeepLink(s.connState[s.activeAccount] === 'connected' ? s.activeAccount : null);
    }

    /**
     * The deep link, once there is something to act on it with. With no
     * account yet, a sign-in code signs in and an invitation is kept for
     * the first session (as the welcome screen's own would be); a chat or a
     * room is kept until an account connects. With accounts, a chat opens
     * and a room is joined on the connected account.
     */
    #followDeepLink(acc: string | null) {
        const link = this.#deepLink;
        if (!link) return;
        const s = this.store.state;
        if (!s.accountsKnown) return;
        if (link.kind === 'unknown') {
            this.#deepLink = null;
            this.store.ui.toast(t('The link is not one this app can open: {uri}', { uri: link.uri }), 5000);
            return;
        }
        // A sign-up needs no account: the form opens on the link's server.
        if (link.kind === 'register') {
            this.#deepLink = null;
            this.#openSheet('register', link.host);
            return;
        }
        if (!s.accounts.length) {
            if (link.kind === 'login') {
                // A link from a page or a message signs in only on yes: a
                // code scanned or pasted on the sign-in card is the user's own act.
                this.#deepLink = null;
                void this.#askDeepLink(link).then((yes) => {
                    if (yes) void this.#signInFromCode({ ...link.login, uri: link.uri });
                });
            } else if (link.kind === 'invite') {
                this.#deepLink = null;
                void this.#askDeepLink(link).then((yes) => {
                    if (yes) this.#keepInvite(link.uri);
                });
            }
            // A chat or a room waits for the account the user is about to add.
            return;
        }
        // A chat opens from the store alone; joining a room or accepting an
        // invitation needs a connected account, which `onConnected` names.
        if (link.kind === 'chat') {
            this.#deepLink = null;
            void this.store.openChat(link.jid).then(() => {
                // The words the link suggests go in the field, never out:
                // sending them is the user's. A draft already there stays.
                const on = this.store.state.activeAccount;
                if (!link.body || !on) return;
                const d = drafts(this.store);
                if (!d.get(on, link.jid).text.trim()) d.setText(on, link.jid, link.body);
            });
            return;
        }
        if (link.kind === 'verify') {
            this.#deepLink = null;
            const on = this.store.state.activeAccount;
            void this.#askDeepLink(link).then((yes) => {
                if (yes && on) this.store.ui.open('verify-keys', { acc: on, jid: link.jid, code: link.uri });
            });
            return;
        }
        if (link.kind === 'login') {
            this.#deepLink = null;
            // A code for an account that can only be linked again goes to
            // that sheet, in its field for the user to send.
            const target = s.accounts.find((a) => a.toLowerCase() === link.login.jid.split('/')[0]!.toLowerCase());
            if (target && connectivity(this.store).needsRelink(target)) {
                this.store.ui.open('relink-device', { acc: target, code: link.uri });
                return;
            }
            this.store.ui.toast(t('This device is already signed in; sign-in codes are for a fresh install.'), 5000);
            return;
        }
        if (!acc) return;
        this.#deepLink = null;
        void this.#askDeepLink(link).then((yes) => {
            if (!yes) return;
            if (link.kind === 'join') {
                chatActions(this.store).joinRoom(acc, link.jid, '', link.password ?? '');
                void this.store.openChat(link.jid, acc);
            } else if (link.kind === 'contact') {
                // A name the link carries is its author's choice: offered in
                // the name dialog, with the link's warning, never copied
                // unasked (state/contact-name.ts); asked there, not twice.
                void addContactNamed(this.store, { acc, jid: link.jid, name: link.name ?? '', text: contactLinkText(link.jid) }).then((added) => {
                    if (added) void this.store.openChat(link.jid, acc);
                });
            } else if (link.kind === 'room-invite') {
                // `muc invite` is a notify (the room page sends it so too):
                // nothing answers it, so a request would only time out.
                this.store.backend.notify('muc', 'invite', { acc, jid: link.jid, to: link.to });
                this.store.ui.toast(t('Invitation sent to {jid}.', { jid: link.to }));
            } else {
                this.#pendingInvite = link.uri;
                this.#acceptPendingInvite(acc);
            }
        });
    }

    /**
     * The question before a link acts for the user: which room or contact,
     * and what would be sent. False on cancel or Esc, and for a link that
     * turns out to name nothing.
     */
    #askDeepLink(link: DeepLink): Promise<boolean> {
        if (link.kind === 'join') {
            return this.store.ui.confirm({
                title: t('Join {jid}?', { jid: link.jid }),
                text: t(
                    'A link asks this app to join the room {jid}. Joining tells the room and everyone in it your address, and shows you what they say. Join only if you know who runs it.',
                    { jid: link.jid },
                ),
                confirm: t('Join room'),
            });
        }
        if (link.kind === 'contact') {
            // One with a name is asked in the name dialog instead.
            if (link.name?.trim()) return Promise.resolve(true);
            return this.store.ui.confirm({
                title: t('Add {jid} as a contact?', { jid: link.jid }),
                text: contactLinkText(link.jid),
                confirm: t('Add contact'),
            });
        }
        if (link.kind === 'room-invite') {
            return this.store.ui.confirm({
                title: t('Invite {jid}?', { jid: link.to }),
                text: t('A link asks this app to invite {who} into the room {room}. They get your invitation with your address.', {
                    who: link.to,
                    room: link.jid,
                }),
                confirm: t('Invite'),
            });
        }
        if (link.kind === 'verify') {
            return this.store.ui.confirm({
                title: t('Verify the keys of {jid}?', { jid: link.jid }),
                text: tn(
                    'The link carries {n} OMEMO key of {jid}. A key of theirs that matches it is marked verified; nothing else changes. Use it only if it came from them over a channel you trust.',
                    'The link carries {n} OMEMO keys of {jid}. Their keys that match are marked verified; nothing else changes. Use it only if it came from them over a channel you trust.',
                    link.keys,
                    { jid: link.jid },
                ),
                confirm: t('Verify'),
            });
        }
        if (link.kind === 'login') {
            const jid = link.login.jid.split('/')[0]!;
            // The link's own endpoint, when it is not the account's server's:
            // named, Cancel first (the audit of 2026-10-27, U2).
            const host = foreignLoginHost(link.login);
            if (host) {
                return this.store.ui.confirm({
                    title: t('Sign in as {jid}?', { jid }),
                    text: t(
                        "A link asks this app to sign in as {jid} through the server {host}, which is not {domain}'s. Everything that account receives and sends would then go through {host}. Continue only if you expect that.",
                        { jid, host, domain: jidDomain(jid) },
                    ),
                    confirm: t('Sign in'),
                    safeFocus: true,
                });
            }
            return this.store.ui.confirm({
                title: t('Sign in as {jid}?', { jid }),
                text: t(
                    'A link asks this app to sign in as {jid}. Everything that account receives would then come to this device, and what you send would go out as it. Continue only if this is your own account.',
                    { jid },
                ),
                confirm: t('Sign in'),
            });
        }
        if (link.kind === 'invite') {
            const who = invitationFromUri(link.uri)?.jid;
            if (!who) return Promise.resolve(false);
            return this.store.ui.confirm({
                title: t('Add {jid} as a contact?', { jid: who }),
                text: t(
                    'A link carries an invitation from {jid}. Accepting sends them a contact request with your address and lets them see when you are online. Continue only if you know who this is.',
                    { jid: who },
                ),
                confirm: t('Add contact'),
            });
        }
        return Promise.resolve(true);
    }

    #acceptPendingInvite(acc: string) {
        const uri = this.#pendingInvite;
        if (!uri) return;
        this.#pendingInvite = '';
        const code = new InviteCode(this.store.backend, acc);
        const off = code.subscribe((st) => {
            if (st.busy) return;
            off();
            if (st.accepted) this.store.ui.toast(t('Contact request sent to {jid}.', { jid: st.accepted }));
            else if (st.error) this.store.ui.toast(t('The invitation could not be accepted: {error}', { error: st.error }), 5000);
        });
        code.accept(uri);
    }

    async #restore(file: File, passphrase: string) {
        const summary = await this.#backup?.restore(file, passphrase);
        // On success the accounts arrive through `storage <Imported>` and the
        // welcome screen goes with them; a refusal shows on it, as `restoreError`.
        if (summary) {
            const n = summary.accounts.length;
            this.store.ui.toast(tn('Restored {n} account from the backup.', 'Restored {n} accounts from the backup.', n));
        }
    }

    #openSheet(stage: SignInStage = 'menu', server = '') {
        this.sheet = 'account';
        // Not in store.ui's sheets, so the chat behind is told it is covered (#36).
        this.store.ui.shellModal = true;
        this.sheetStage = stage;
        this.sheetServer = server;
    }

    #closeSheet() {
        this.sheet = 'none';
        this.store.ui.shellModal = false;
    }

    /**
     * A tap on a picture, or a video's or a sound's viewer button: the media
     * viewer, among the chat's media (`media-viewer.ts`). Anything it does
     * not show goes where the bubble menu's Open sends it (`chat-actions.ts`).
     */
    #openAttachment(url: string, mime: string, kind = '') {
        if (!viewAttachment(this.store, url, mime, kind)) void openOrSave(this.store, { url, mime });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-shell': AimAppShell;
    }
}

/** What an xmpp: link that adds a contact is warned with. */
function contactLinkText(jid: string): string {
    return t(
        'A link asks this app to add {jid} to your contacts. Adding sends them a contact request with your address and lets them see when you are online, once they accept. Continue only if you know who this is.',
        { jid },
    );
}
