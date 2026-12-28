import { LitElement, css, html, nothing } from 'lit';
import { clips } from './clips.js';
import { customElement, property, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import { shellBottom } from '../state/theme.js';
import { sharedStyles } from './shared-styles.js';
import { noticeFor } from '../state/calls.js';
import { backupControl, type BackupControl } from '../state/backup.js';
import { InviteCode } from '../state/invite.js';
import { accountInvites, signUpHere } from '../state/account-invite.js';
import { watchLinkVerified } from '../state/device-link.js';
import { omemoDevices } from '../state/omemo.js';
import { ownDevicesToReview } from '../state/own-review.js';
import './own-review.js';
import { chatActions, joinErrorText } from '../state/chat-actions.js';
import { roomRow } from '../state/bookmarks.js';
import { inviteOnce } from '../state/muc-room.js';
import { chatNameOf, personNameOf } from '../state/person-name.js';
import { drafts } from '../state/drafts.js';
import { withSelfRow } from '../state/self-chat.js';
import { subscriptionRequests, withRequestRows, type SubscriptionRequest } from '../state/requests.js';
import { withPmRow } from '../state/muc-pm.js';
import { withGatewayRow } from '../state/gateway-contacts.js';
import { withCardRow } from '../state/content.js';
import { withOpenRow } from '../state/open-row.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';
import { mailChats } from '../state/chatmail.js';
import { openPgp } from '../state/openpgp.js';
import { classify, takeDeepLink, type DeepLink } from '../state/deep-link.js';
import { telegramLinks } from '../state/telegram-open.js';
import { registerXmppHandler } from '../state/xmpp-handler.js';
import { reason } from '../state/reason.js';
import { accountInvitationFromUri, deviceLoginUri, foreignLoginHost, invitationFromUri, jidDomain, type AccountInvitation, type DeviceLoginUri } from '../protocol/xmpp-uri.js';
import { spelledJid } from '../protocol/jid.js';
import type { SignInStage } from './signin-card.js';
import { welcomePhase } from './welcome.js';
import './add-account.js';
import './backend-notice.js';
import './captcha-notice.js';
import './certificate-prompt.js';
import './new-device-prompt.js';
import './workspace-sync-prompt.js';
import './matrix-sas.js';
import './device-verify.js';
import { connectivity } from '../state/connectivity.js';
import './pane-divider.js';
import { AttachedColumns, attachedColumnsStyles } from './attached-columns.js';
import { chatSide } from './chat-side.js';
import './xml-console-chip.js';
import './sheets/xml-console.js';
import './storage-gate.js';
import './sticker-pack-sheet.js';
import './call-dock.js';
import './voice-place.js';
import { voicePlace } from '../state/voice-place.js';
import { firstPaint } from '../state/first-paint.js';
import './chat-list.js';
import './chat-view.js';
import './contact-info.js';
import './muc-details.js';
import './overlays.js';
import './welcome.js';
import { openMenu } from './menus.js';
import { rowAddress } from './common-actions.js';
import { openOrSave } from './chat-actions.js';
import { type PlayFrom, viewAttachment } from './media-viewer.js';
import { t, tn } from '../i18n/index.js';
import { dispatchShortcut } from './shortcuts.js';
import { backMayChange, onDismissLayer } from '../state/shell.js';
import { windowFrame } from '../state/window-frame.js';
import { addContactNamed } from '../state/contact-name.js';
import { goOnWith, identifyShown, isRoom } from '../state/identify.js';
import { mux } from '../state/mux.js';
import { guest } from '../state/guest.js';
import { muxVoice } from '../state/mux-voice.js';
import { guestServer, guestsHere, isGuestAccount } from '../state/guest-link.js';
import './guest.js';
import { siteLogin } from '../state/site.js';
import { workspaces } from '../state/workspaces.js';
import './workspace-rail.js';
import './scrollbars.js';
import './route-sheet.js';
import type { Route } from '../state/route.js';
import { openEncryptionInfo } from './encryption-info.js';

/**
 * The window, laid out as Telegram for macOS: the
 * conversation list of the account in front, the open chat, and -- when the
 * preference says so -- the conversation's details as a panel on the right
 * (`state/details.ts`) rather than a sheet over the chat. Below 720px a
 * phone has room for one pane: the list, or the chat once one is open; the
 * details panel is never drawn there (the sheet is).
 *
 * The XML console docks at the right edge, as a column of its own beside
 * the details column (state/xml-console-dock.ts), its width dragged by its
 * left edge. Both up and the window too narrow for both, the details column
 * steps aside first, as it does for a narrow window anyway; with no room
 * even for the console alone (and on a phone, and in the Android app) the
 * console is drawn over the whole window instead. Hidden while it records,
 * a chip in the corner says so and brings it back. The columns, the room
 * they have and the console over the window are the attached dialogs'
 * (views/attached-columns.ts).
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
        // The columns beside the chat: the details, the docked console.
        attachedColumnsStyles,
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

            /* The workspaces' rail on a desk, their bar under the list on a phone (workspace-rail.ts). */
            .ws-bar {
                display: none;
            }

            /* The bar while a pull at the list's end draws it (list-pull.ts), from nothing to its height. */
            .ws-bar.pulling {
                overflow: hidden;
            }

            /* One pane at phone width: the list, or the chat
               once one is open; the details always as a sheet there. */
            @media (max-width: 720px) {
                .ws-rail {
                    display: none;
                }

                .ws-bar {
                    display: flex;
                }

                .ws-bar.stowed:not(.pulling) {
                    display: none;
                }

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

                /* The list in front, nothing over it (under a layer
                   modal-layer.ts makes the divider inert; the panes themselves it
                   leaves, for the window's buttons in them): it has the notices as
                   rows of its own (issue #248). */
                :host(:not([data-pane='chat'])) .panes.in-front:not(:has(> aim-pane-divider[inert])) ~ aim-backend-notice,
                :host(:not([data-pane='chat'])) .panes.in-front:not(:has(> aim-pane-divider[inert])) ~ aim-captcha-notice {
                    display: none;
                }

                :host([data-pane='chat']) .list-column,
                :host([data-pane='chat']) aim-chat-list,
                :host(:not([data-pane='chat'])) aim-chat-view:not([raised]),
                aim-pane-divider {
                    display: none;
                }

                /* A companion over the window from the right column's place
                   is the chat view's child (attached-columns.ts): with the
                   list in front, the view shows that alone. */
                :host(:not([data-pane='chat'])) aim-chat-view[raised] {
                    position: fixed;
                    inset: 0;
                    visibility: hidden;
                }

                :host(:not([data-pane='chat'])) aim-chat-view[raised] > .attached-over {
                    visibility: visible;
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
    /**
     * A sign-in the card reported refused. Its account is on its way out, but
     * the list may still name it, or name it only now: on a near server the
     * refusal overtakes the list's answer. So it is no account to the count,
     * which would take the screen down with the card's error, until the next
     * sign-in, or until it connects by another way in.
     */
    @state() private refusedSignIn = '';
    @state() private rev = 0;

    #unsubscribe: (() => void) | undefined;
    #offWs: (() => void) | undefined;
    #offPlace: (() => void) | undefined;
    /** The first picture's hold ending (state/first-paint.ts). */
    #offFirstPaint: (() => void) | undefined;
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
    /**
     * The account an `xmpp:` link was clicked on inside the app (`followUri`
     * with `on`): the link acts there, not on whichever account has a chat
     * with its address. '' for a link from outside the app.
     */
    #deepLinkOn = '';
    /**
     * A conference link the guest page handed back (Sign in, Create an
     * account): the welcome opens on that way in, and the link waits for
     * the account and opens the room's card then, without asking again.
     */
    #guestHandedBack = false;
    @state() private welcomeStage: { stage: SignInStage; server: string } | null = null;
    #offGuest: (() => void) | undefined;
    #onPageHide = () => guest(this.store).pageHide();

    /** A pull at the list's end draws the stowed bar (chat-list.ts, list-pull.ts): `progress` of its height, 0 when let go. */
    #onBarPull = (e: CustomEvent<{ progress: number }>) => {
        const bar = this.renderRoot.querySelector<HTMLElement>('aim-workspace-rail.ws-bar');
        if (!bar) return;
        const p = e.detail.progress;
        if (p > 0) {
            bar.classList.add('pulling');
            bar.style.height = `${Math.round(p * 64)}px`;
            bar.style.opacity = p.toFixed(2);
        } else {
            bar.classList.remove('pulling');
            bar.style.height = '';
            bar.style.opacity = '';
        }
    };

    /** A press anywhere but on the pulled bar puts it away. */
    #pressBesideBar = (e: PointerEvent) => {
        const ws = workspaces(this.store);
        if (!ws.pulled) return;
        const bar = this.renderRoot.querySelector('aim-workspace-rail.ws-bar');
        if (bar && e.composedPath().includes(bar)) return;
        ws.reveal(false);
    };

    #onKey = (e: KeyboardEvent) => {
        if (!e.defaultPrevented) dispatchShortcut(e, this.store);
    };

    /**
     * The shell is the window and never scrolls: whatever hangs under its
     * edge, a script scrolling a box into view (or a field taking the
     * focus) could still take it up, the headers off the top and an empty
     * strip under the composer. It goes back at once.
     */
    #stayPut = () => {
        if (this.scrollTop) this.scrollTop = 0;
        if (this.scrollLeft) this.scrollLeft = 0;
    };

    #offLayer: (() => void) | undefined;
    /**
     * The details column and the docked console (views/attached-columns.ts).
     * Made with the shell, so its step back is registered before the
     * shell's own and taken after it: the add-account sheet first.
     */
    #columns = new AttachedColumns(this, () => this.store);
    #offRequests: (() => void) | undefined;
    #offLinkVerified: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        window.addEventListener('keydown', this.#onKey);
        this.addEventListener('scroll', this.#stayPut);
        // Esc closes the add-account sheet before it takes the columns
        // down (views/attached-columns.ts, a layer below this one).
        this.#offLayer = onDismissLayer(
            () => {
                if (this.sheet !== 'none') {
                    // A way in's screen goes back to the menu first.
                    if (!this.renderRoot.querySelector('aim-add-account')?.back()) this.#closeSheet();
                    return true;
                }
                // The welcome screen's way in goes back to its first screen.
                return !!this.renderRoot.querySelector('aim-welcome')?.back();
            },
            // The welcome screen is taken as open: whether its way in is on a
            // later screen is its own, and asking the page there costs nothing.
            () => this.sheet !== 'none' || !!this.renderRoot.querySelector('aim-welcome'),
        );
        this.#offRequests = subscriptionRequests(this.store).subscribe(() => this.requestUpdate());
        // A guest's page and shell (state/guest.ts) stand in for the whole window while up.
        this.#offGuest = guest(this.store).subscribe(() => this.requestUpdate());
        window.addEventListener('pagehide', this.#onPageHide);
        // The workspaces' rail comes and goes with the switch, the phone's bar with a pull too.
        const railKey = () => {
            const ws = workspaces(this.store);
            return `${ws.railShown} ${ws.barShown} ${ws.pullable}`;
        };
        let rail = railKey();
        this.#offWs = workspaces(this.store).subscribe(() => {
            // Only the rail's coming or going is the shell's; the rail and the list draw the rest.
            const now = railKey();
            if (now === rail) return;
            rail = now;
            this.requestUpdate();
        });
        // A voice channel's call drawn in place of its chat (state/voice-place.ts), not in a sheet.
        let place = '';
        this.#offPlace = voicePlace(this.store).subscribe(() => {
            const p = voicePlace(this.store);
            const now = `${p.key} ${p.view}`;
            if (now === place) return;
            place = now;
            this.requestUpdate();
        });
        // The panes come out from under the start screen whole (state/first-paint.ts).
        const paint = firstPaint(this.store);
        if (paint.held) this.#offFirstPaint = paint.subscribe(() => this.requestUpdate());
        this.addEventListener('workspaces-pull', this.#onBarPull as EventListener);
        this.addEventListener('pointerdown', this.#pressBesideBar, true);
        this.snapshot = this.store.state;
        this.#unsubscribe = this.store.subscribe((s) => {
            // An account may have come up before the accounts were known:
            // its `connected` is not heard again, so it is named here.
            if (s.accountsKnown && !this.#inviteResumed) this.#resumeInvite();
            if (this.#deepLink && s.accountsKnown && !s.storageBlocked) {
                this.#followDeepLink(s.connState[s.activeAccount] === 'connected' ? s.activeAccount : null);
            }
            // Another chat, or the list: every GIF the user started stops (clips.ts).
            if (s.openChat !== this.snapshot?.openChat) clips().reset();
            this.snapshot = s;
            this.dataset.pane = s.openChat ? 'chat' : 'list';
            shellBottom(s.openChat ? '--surface' : '--background');
        });
        this.#backup = backupControl(this.store);
        this.#offBackup = this.#backup.subscribe(() => this.rev++);
        this.#offConnected = this.store.onConnected((acc) => {
            if (acc === this.refusedSignIn) this.refusedSignIn = '';
            this.#acceptPendingInvite(acc);
            this.#followDeepLink(acc);
        });
        this.#deepLink = takeDeepLink();
        if (this.#deepLink) accountInvites(this.store).ask(this.#deepLink.uri);
        // A browser tab opens xmpp: links itself, invite links among them (state/xmpp-handler.ts).
        registerXmppHandler();
        // A new account in front, and one made by a sign-up that never met
        // the question about encrypting the store (a registration link's
        // sheet) asked about it now.
        this.addEventListener('signed-in', this.#onSignedIn);
        // Both sides of a QR link: the showing device and the scanning one.
        this.#offLinkVerified = watchLinkVerified(this.store.backend, (verified, args) => {
            this.store.ui.toast(
                verified
                    ? t('Your devices verified each other through the QR code.')
                    : t('Your devices could not verify each other. Compare their keys in the encryption settings.'),
                5000,
            );
            if (verified) void this.#reviewOwnDevices(String(args.acc ?? '') || this.store.state.activeAccount);
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        window.removeEventListener('keydown', this.#onKey);
        this.removeEventListener('scroll', this.#stayPut);
        this.#offLayer?.();
        this.#offRequests?.();
        this.#offGuest?.();
        window.removeEventListener('pagehide', this.#onPageHide);
        this.#offWs?.();
        this.#offPlace?.();
        this.#offFirstPaint?.();
        this.removeEventListener('workspaces-pull', this.#onBarPull as EventListener);
        this.removeEventListener('pointerdown', this.#pressBesideBar, true);
        this.#unsubscribe?.();
        this.#offBackup?.();
        this.#offConnected?.();
        this.#offLinkVerified?.();
        this.removeEventListener('signed-in', this.#onSignedIn);
    }

    /**
     * Right after a QR link verified this device: blind trust no longer
     * covers the account's other devices, so any left undecided stops
     * receiving encrypted messages. Said once, with Verify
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
     * front, whichever way
     * in it took -- the password, the provider's own page, a sign-up. The
     * first account is in front already; one added from the sheet would
     * otherwise stay behind the one the reader was on. A refused or
     * abandoned sign-in never says `signed-in`, so it leaves the front alone.
     */
    #onSignedIn = (e: Event) => {
        const detail = (e as CustomEvent<{ acc: string; signedUp?: boolean }>).detail;
        if (detail?.acc) this.store.selectAccount(detail.acc);
    };

    /**
     * `withRequestRows` for the last lists it was given, the same array
     * again while none of them moved: with a contact request waiting it
     * makes a new list on every call, and a new list redrew the chat list,
     * every row of it, at every change of the store -- each row of the open
     * chat arriving during a catch-up. The lists are never edited in place
     * (the store's and the requests' alike), so their identities say it all.
     */
    #requestRows: { args: unknown[]; out: ChatEntry[] } | null = null;
    #withRequests(chats: ChatEntry[], acc: string, asking: SubscriptionRequest[], accepted: SubscriptionRequest[]): ChatEntry[] {
        const args = [chats, acc, asking, accepted];
        const was = this.#requestRows;
        // An empty list of either is a fresh [] on every ask, and as good as the last one.
        const same = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b) && !a.length && !b.length);
        if (was && was.args.every((a, i) => same(a, args[i]))) return was.out;
        const out = withRequestRows(chats, acc, asking, accepted);
        this.#requestRows = { args, out };
        return out;
    }

    /**
     * `withOpenRow` (a person's chat opened before its first message)
     * with the same memo as `#withRequests`: the same array again while the
     * list and the open chat stay, so the chat list is not redrawn for it.
     */
    #openRow: { args: unknown[]; out: ChatEntry[] } | null = null;
    #withOpen(chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
        const args = [chats, acc, openChat];
        const was = this.#openRow;
        if (was && was.args.every((a, i) => a === args[i])) return was.out;
        const out = withOpenRow(chats, acc, openChat);
        this.#openRow = { args, out };
        return out;
    }

    override render() {
        const s = this.snapshot;
        if (s.fatal) return html`<div class="gate"><p title=${s.fatal}>${t('another.im has stopped working. Restart it.')}</p></div>`;
        // The web StorageGate, for the same reason StorageGate.qml exists in
        // the Qt client: while the store is locked or a migration is pending,
        // `storage` is the only module tacky installs, so anything else the UI
        // asked for would go unanswered.
        if (s.storageBlocked || s.storageUpgrading) {
            // In `call` the accounts are
            // open and a call rings, connects and is drawn -- its sheet and
            // the dock's strip -- over the gate, which keeps the chats shut.
            // Likewise an `unlocked` store the gate still holds: an unsplit store held for its split
            // -- a start hidden in the tray, a cancelled split prompt, a
            // call answered over the phone's lock screen -- is connected and
            // rings, and a call nobody can see could not be answered.
            if (s.storageStatus === 'call' || s.storageStatus === 'unlocked') {
                return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus} .upgrading=${s.storageUpgrading}></aim-storage-gate>
                    <aim-call-dock .store=${this.store}></aim-call-dock>
                    <aim-overlays .store=${this.store}></aim-overlays>`;
            }
            // A first start's plaintext store asks one question over the gate ("Don't use database encryption").
            return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus} .upgrading=${s.storageUpgrading}></aim-storage-gate>
                ${s.storageStatus === 'plaintext' ? html`<aim-overlays .store=${this.store}></aim-overlays>` : nothing}`;
        }

        // A conference link opened with no account (state/guest.ts): the
        // join page, then the guest's own shell; the call's media and the
        // dialogs as everywhere.
        if (guest(this.store).active) {
            return html`<aim-guest
                    .store=${this.store}
                    @guest-sign-in=${() => this.#guestAway('menu')}
                    @guest-register=${() => this.#guestAway('register')}
                ></aim-guest>
                <aim-call-dock .store=${this.store}></aim-call-dock>
                <aim-overlays .store=${this.store}></aim-overlays>`;
        }
        // The self chat, or a room's private message, before its first
        // message: a row the backend has not made yet (state/self-chat.ts,
        // state/muc-pm.ts).
        // A contact request is a row too, the asker's chat (state/requests.ts).
        const requests = subscriptionRequests(this.store);
        const chats = this.#withOpen(
            this.#withRequests(
                // A gateway's listed chat opened before its first message: drawn by the gateway's name (state/gateway-contacts.ts).
                withCardRow(
                    this.store,
                    withGatewayRow(this.store, withPmRow(withSelfRow(s.chats, s.activeAccount, s.openChat), s.activeAccount, s.openChat), s.activeAccount, s.openChat),
                    s.activeAccount,
                    s.openChat,
                ),
                s.activeAccount,
                requests.rows(s.activeAccount),
                requests.accepted(s.activeAccount),
            ),
            s.activeAccount,
            s.openChat,
        );
        // The open chat is always the account in front's (`Store.openChat`).
        const chat = chats.find((c) => sameChat(c, s.activeAccount, s.openChat)) ?? null;
        // The call with the open chat's contact, for the header's buttons:
        // the call itself is drawn by its sheet, or by the dock's strip.
        const here = Object.values(s.calls).find((c) => c.acc === s.activeAccount && c.peer === s.openChat) ?? null;
        // A voice channel's call in place of its chat: the grid, or a strip over the timeline.
        const place = voicePlace(this.store);
        const placeView = chat && place.shows(place.key) ? place.view : '';
        const ws = workspaces(this.store);
        const railShown = ws.railShown;
        // The phone's bar: out when pulled up; stowed (there for a pull to draw) while one may be.
        const bar = ws.barShown || ws.pullable;
        const welcome = this.#welcome(s);
        return html`
            <aim-call-dock .store=${this.store}></aim-call-dock>
            <div class="panes ${welcome === nothing && this.sheet === 'none' ? 'in-front' : ''}">
                ${railShown
                    ? html`<!-- Its empty space drags the window, as the headers' does (window-drag.ts); its buttons are buttons. -->
                          <aim-workspace-rail class="ws-rail" data-window-drag .store=${this.store} layout="rail"></aim-workspace-rail>`
                    : nothing}
                <div class="list-column" part="sidebar">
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
                    ${bar ? html`<aim-workspace-rail class="ws-bar ${ws.barShown ? '' : 'stowed'}" .store=${this.store} layout="bar"></aim-workspace-rail>` : nothing}
                </div>
                <aim-pane-divider></aim-pane-divider>
                <aim-chat-view
                    .store=${this.store}
                    .acc=${s.activeAccount}
                    .chat=${chat}
                    .messages=${s.messages}
                    .transfers=${this.snapshot.transfers}
                    .uploads=${this.snapshot.uploads}
                    .staged=${this.snapshot.staged}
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
                    @open-attachment=${(e: CustomEvent<{ url: string; mime: string; kind?: string; from?: PlayFrom }>) =>
                        this.#openAttachment(e.detail.url, e.detail.mime, e.detail.kind, e.detail.from)}
                    @open-sticker=${(e: CustomEvent<Record<string, string>>) =>
                        this.store.ui.open('sticker-pack', { acc: s.activeAccount, ...e.detail })}
                    ?raised=${this.#columns.companionOver()}
                    ?in-call=${placeView === 'call'}
                    >${placeView ? html`<aim-voice-place slot="top" .store=${this.store} .key=${place.key} .view=${placeView}></aim-voice-place>` : nothing}${this.#columns.beside(chat)}</aim-chat-view
                >
                ${this.#columns.edge()}
            </div>
            ${this.#columns.over()}
            <aim-xml-console-chip .store=${this.store}></aim-xml-console-chip>
            ${welcome}
            ${this.sheet === 'account'
                ? html`<aim-add-account
                      .store=${this.store}
                      .stage=${this.sheetStage}
                      .server=${this.sheetServer}
                      @cancel-form=${() => this.#closeSheet()}
                  ></aim-add-account>`
                : nothing}
            <aim-overlays .store=${this.store} @add-account=${(e: CustomEvent<{ invite?: string } | null>) => (e.detail?.invite ? this.#signUpWith(e.detail.invite) : this.#openSheet())}></aim-overlays>
            <aim-backend-notice .store=${this.store}></aim-backend-notice>
            <aim-captcha-notice .store=${this.store}></aim-captcha-notice>
            <aim-certificate-prompt .store=${this.store}></aim-certificate-prompt>
            <aim-new-device-prompt .store=${this.store}></aim-new-device-prompt>
            <aim-workspace-sync-prompt .store=${this.store} ?hold=${welcome !== nothing || this.sheet !== 'none'}></aim-workspace-sync-prompt>
            <aim-matrix-sas .store=${this.store}></aim-matrix-sas>
            <aim-device-verify .store=${this.store}></aim-device-verify>
        `;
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
        const address = rowAddress(chat);
        openMenu(this.store, 'chat-row', { acc: on, chat }, { x, y }, { title: chat.name || chatNameOf(this.store, on, jid), ...(address ? { address } : {}) });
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
        // A guest's anonymous session is no account of the user's (state/guest.ts).
        const own = s.accounts.some(isGuestAccount) ? s.accounts.filter((acc) => !isGuestAccount(acc)) : s.accounts;
        const phase = welcomePhase(own === s.accounts ? s : { ...s, accounts: own });
        const held = this.pendingSignIn || own.every((acc) => acc === this.refusedSignIn);
        if (phase === 'done' && held && s.accountsKnown && !s.storageBlocked && !s.fatal) return 'signin';
        // The chats still coming in from the store: the start screen stays
        // over them until their first picture is whole (state/first-paint.ts).
        if (phase === 'done' && !s.storageBlocked && !s.fatal && own.length && firstPaint(this.store).held) return 'boot';
        return phase;
    }

    override updated() {
        // The sheet or the welcome screen may have come or gone: the back gesture's owner with them.
        backMayChange(this.store);
        // No header bar on screen: the window buttons float over its corner (window-controls.ts).
        const s = this.snapshot;
        if (s) windowFrame()?.setBare('shell', !!s.fatal || s.storageBlocked || s.storageUpgrading || this.#welcomePhase(s) !== 'done');
    }

    #welcome(s: AppState) {
        const phase = this.#welcomePhase(s);
        if (phase === 'done') return nothing;
        const backup = this.#backup;
        return html`<aim-welcome
            .store=${this.store}
            .phase=${phase}
            .startStage=${this.welcomeStage?.stage ?? null}
            .startServer=${this.welcomeStage?.server ?? ''}
            ?busy=${backup?.busy ?? false}
            .restoreError=${backup?.error ?? ''}
            @sign-in-pending=${(e: CustomEvent<{ acc: string }>) => {
                this.refusedSignIn = '';
                this.pendingSignIn = e.detail.acc;
            }}
            @signed-in=${() => (this.pendingSignIn = '')}
            @sign-in-failed=${(e: CustomEvent<{ acc: string }>) => {
                this.refusedSignIn = e.detail.acc;
                this.pendingSignIn = '';
            }}
            @invite=${(e: CustomEvent<{ uri: string }>) => this.#keepInvite(e.detail.uri)}
            @restore-backup=${(e: CustomEvent<{ file: File; passphrase: string }>) =>
                void this.#restore(e.detail.file, e.detail.passphrase)}
            @qr-login=${(e: CustomEvent<DeviceLoginUri & { uri?: string; route?: Route }>) => void this.#signInFromCode(e.detail)}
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
    async #signInFromCode(login: DeviceLoginUri & { uri?: string; route?: Route }) {
        const uri = login.uri || deviceLoginUri(login);
        try {
            await this.store.signInFromUri(uri, login.route);
        } catch (err) {
            this.store.ui.toast(t('Could not sign in with the code: {reason}', { reason: reason(err) }), 5000);
        }
    }

    /**
     * The guest page's Sign in or Create an account: its session dropped,
     * its link kept for the account to come (joined from the room's card
     * once it connects), the welcome on that way in -- a sign-up on this
     * web app's own server (guestServer), where the guest was hosted.
     */
    #guestAway(stage: SignInStage) {
        const g = guest(this.store);
        const server = g.link ? guestServer() : '';
        const uri = g.handBack();
        if (uri) {
            this.#deepLink = classify(uri);
            this.#deepLinkOn = '';
            this.#guestHandedBack = true;
        }
        this.welcomeStage = { stage, server: stage === 'register' ? server : '' };
    }

    #inviteResumed = false;

    /** A link not answered before a reload, or the app closed, is asked about again; else the sign-up it cut short is there again. */
    #resumeInvite() {
        this.#inviteResumed = true;
        const invites = accountInvites(this.store);
        if (this.#deepLink) return;
        if (invites.asked) this.#deepLink = classify(invites.asked);
        else this.#resumeSignUp();
    }

    /** The sign-up agreed to before, when it is not on screen: given up where an account came to be here without it. */
    #resumeSignUp() {
        const invites = accountInvites(this.store);
        const kept = invites.current;
        if (!kept || kept.made || this.sheet !== 'none') return;
        if (!kept.token || (kept.first && this.store.state.accounts.some((acc) => !isGuestAccount(acc)))) invites.shut();
        else this.#openSheet('register', kept.host);
    }

    /** The sign-up with a link's invitation: asked about already, or the person's own act (pasted). */
    #signUpWith(uri: string) {
        const kept = accountInvites(this.store).take(uri);
        if (!kept) return;
        const card = this.renderRoot.querySelector('aim-add-account')?.renderRoot.querySelector('aim-signin-card');
        if (card) card.useInvite(kept);
        else this.#openSheet('register', kept.host);
    }

    #keepInvite(uri: string) {
        this.#pendingInvite = uri;
        // The account it will be accepted with does not exist yet.
        this.#openSheet('menu');
        this.store.ui.toast(t('Sign in first; the invitation is accepted once you are connected.'), 4000);
    }

    /**
     * An `xmpp:` link, the deep link's path: a chat opens, a room or an
     * invitation is asked about first, and one that needs a session waits
     * for an account to connect. `on` is the account whose chat holds a
     * link clicked in the app (a message's, `state/links.ts`): the link acts
     * on it alone. Without it -- a link the system opened the app
     * with -- a chat opens where `Store.openChat` finds one, else on the
     * account in front.
     */
    followUri(uri: string, on = '') {
        this.#deepLink = classify(uri);
        this.#deepLinkOn = on;
        accountInvites(this.store).ask(uri);
        const s = this.store.state;
        const acc = on || s.activeAccount;
        this.#followDeepLink(s.connState[acc] === 'connected' ? acc : null);
    }

    /** A Delta Chat invite followed: on the chat's own account when it was tapped in one, else on the one in front, or another that has Delta Chat on. */
    async #mailInvite(uri: string, here: string): Promise<void> {
        const { activeAccount } = this.store.state;
        const pgp = openPgp(this.store);
        await pgp.whenKnown(here || activeAccount);
        // Nothing to turn on in a build without it: the link is one it cannot open.
        if (!pgp.built('chatmail')) return this.store.ui.toast(t('The link is not one this app can open: {uri}', { uri }), 5000);
        const mail = mailChats(this.store);
        const on = here ? (mail.on(here) ? here : '') : mail.account();
        if (on) this.store.ui.open('invite', { acc: on, uri });
        else this.store.ui.toast(t('Turn on Delta Chat in My keys first.'), 5000);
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
        // Not over the gate, behind which the accounts may be known (a PIN being made).
        if (!s.accountsKnown || s.storageBlocked) return;
        const here = this.#deepLinkOn;
        if (link.kind === 'no-room') {
            this.#deepLink = null;
            this.store.ui.toast(t('This link has no room in it. Ask for the whole link.'), 6000);
            return;
        }
        if (link.kind === 'unknown') {
            this.#deepLink = null;
            this.store.ui.toast(t('The link is not one this app can open: {uri}', { uri: link.uri }), 5000);
            return;
        }
        // A Delta Chat invite: its sheet asks. A chat's own link acts on that chat's account alone.
        if (link.kind === 'mail-invite') {
            this.#deepLink = null;
            void this.#mailInvite(link.uri, here);
            return;
        }
        // A Telegram link: which account it goes to, and whether that is up, is telegram-open.ts's.
        if (link.kind === 'telegram') {
            this.#deepLink = null;
            void telegramLinks(this.store).follow(link.uri, here);
            return;
        }
        // A sign-up needs no account: the form opens on the link's server.
        // Asked first: opening it asks that server for its form, which so
        // learns where the person connects from. The one question there is:
        // an invitation, and whose, is in its words. A contact's invitation
        // that makes an account (`ibr=y`) is one for who has none here.
        const accounts = s.accounts.some((acc) => !isGuestAccount(acc));
        const signUp = link.kind === 'register' || (link.kind === 'invite' && !accounts && signUpHere()) ? accountInvitationFromUri(link.uri) : null;
        if (link.kind === 'register' || signUp) {
            this.#deepLink = null;
            void this.#askSignUp(link.kind === 'register' ? link.host : signUp!.host, signUp).then((yes) => {
                accountInvites(this.store).answered(link.uri);
                // A no is to this link: the sign-up in hand stays.
                if (!yes) this.#resumeSignUp();
                else if (signUp) this.#signUpWith(link.uri);
                else if (link.kind === 'register') this.#openSheet('register', link.host);
            });
            return;
        }
        if (!accounts) {
            // A conference link in a browser tab: the guest's join page
            // (state/guest.ts), unless it handed the link back for a sign-in.
            if (link.kind === 'join' && link.password && guestsHere() && !this.#guestHandedBack) {
                this.#deepLink = null;
                guest(this.store).open({ room: link.jid, token: link.password, ...(link.voice ? { voice: link.voice } : {}) });
                return;
            }
            if (link.kind === 'login') {
                // A link from a page or a message signs in only on yes: a
                // code scanned or pasted on the sign-in card is the user's own act.
                this.#deepLink = null;
                void this.#askDeepLink(link).then((yes) => {
                    if (yes) void this.#signInFromCode(siteLogin(link.login, link.uri));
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
            // With an account connected the address is asked about
            // (state/identify.ts): a room's link without ?join is the join
            // asked about, never a 1:1 chat with the room; one that leads
            // nowhere says why. The ask goes from the account to the
            // address's server, which so learns who followed the link: an
            // address the app does not have yet is asked of the user first
            // (AUD-J B-1). Before an account is connected, a chat the app
            // already has opens from the store; any other address waits for
            // the connection.
            const jid = link.jid.toLowerCase();
            const known = s.chats.some((c) => c.jid.toLowerCase() === jid) || s.roster.some((r) => r.jid.toLowerCase() === jid);
            if (!(acc && !(here && acc !== here)) && !known) return;
            this.#deepLink = null;
            if (acc && !(here && acc !== here)) {
                void (known ? Promise.resolve(true) : this.#askChatLink(link.jid)).then((yes) => {
                    if (!yes) return;
                    void identifyShown(this.store, acc, link.jid).then(async (id) => {
                        if (isRoom(id)) return this.#actOnLink({ kind: 'join', uri: link.uri, jid: id.jid || link.jid }, acc);
                        // Refused with why, or asked first where the server does not answer.
                        if (await goOnWith(this.store, id, t('Open anyway'))) this.#openChatLink(link, here);
                    });
                });
                return;
            }
            this.#openChatLink(link, here);
            return;
        }
        if (link.kind === 'verify') {
            this.#deepLink = null;
            const on = this.store.state.activeAccount;
            void this.#askDeepLink(link).then((yes) => {
                if (!yes || !on) return;
                // Our own devices are verified in the verify window: the account's devices, each with Verify.
                if (link.jid.split('/')[0]!.toLowerCase() === on.toLowerCase()) openEncryptionInfo(this.store, on, on);
                else this.store.ui.open('verify-keys', { acc: on, jid: link.jid, code: link.uri });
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
        // A link clicked in a chat waits for that chat's account.
        if (!acc || (here && acc !== here)) return;
        this.#deepLink = null;
        // With an account it is a contact's invitation alone.
        accountInvites(this.store).answered(link.uri);
        // A join link with a token of a room on one of the server's MUX
        // services (XEP-0488's shape): once asked, Join room with the room's
        // card, joined from there. Nothing goes to the room before the answer, and
        // a plain room's password never goes to it as a token.
        if (link.kind === 'join' && link.password) {
            void mux(this.store)
                .knownRoom(acc, link.jid)
                .then((yes) => {
                    // From the guest page's Sign in or Create an account: asked there already.
                    const asked = this.#guestHandedBack;
                    this.#guestHandedBack = false;
                    if (!yes) this.#actOnLink(link, acc);
                    else if (asked) this.store.ui.open('join-room', { acc, link: link.uri });
                    else void this.#askDeepLink(link).then((ok) => ok && this.store.ui.open('join-room', { acc, link: link.uri }));
                });
            return;
        }
        this.#actOnLink(link, acc);
    }

    /** A chat link's chat, opened; the words it suggests put in an empty field, never sent. */
    #openChatLink(link: Extract<DeepLink, { kind: 'chat' }>, here: string) {
        void this.store.openChat(link.jid, here || undefined).then(() => {
            // The words the link suggests go in the field, never out:
            // sending them is the user's. A draft already there stays.
            const on = this.store.state.activeAccount;
            if (!link.body || !on) return;
            const d = drafts(this.store);
            if (!d.get(on, link.jid).text.trim()) d.setText(on, link.jid, link.body);
        });
    }

    /** A chat link to an address the app does not have, asked before anything is sent about it (AUD-J B-1). */
    #askChatLink(jid: string): Promise<boolean> {
        return this.store.ui.confirm({
            title: t('Open a chat with {jid}?', { jid: spelledJid(jid) }),
            text: t('{server} will see your address.', { server: jidDomain(jid) }),
            confirm: t('Open chat'),
        });
    }

    /** A deep link asked about (`#askDeepLink`) and, on yes, done. */
    #actOnLink(link: DeepLink, acc: string): void {
        // A contact link is asked first, then the address is asked about
        // (state/identify.ts), which tells its server who followed the
        // link (AUD-J B-1): a room's is its join asked about instead, one
        // that leads nowhere says why, a server that does not answer asks
        // Add anyway.
        if (link.kind === 'contact') {
            void this.#askDeepLink(link).then((yes) => {
                if (!yes) return;
                void identifyShown(this.store, acc, link.jid).then(async (id) => {
                    if (isRoom(id)) return this.#actOnLink({ kind: 'join', uri: link.uri, jid: id.jid || link.jid }, acc);
                    if (await goOnWith(this.store, id)) this.#act(link, acc);
                });
            });
            return;
        }
        void this.#askDeepLink(link).then((yes) => {
            if (yes) this.#act(link, acc);
        });
    }

    /** A deep link done, once asked about. */
    #act(link: DeepLink, acc: string): void {
        if (link.kind === 'join' && link.password) {
            // A link's token (XEP-0488) joins by the link, never kept as the bookmark's password,
            // as the Join room sheet does with a pasted one.
            chatActions(this.store)
                .joinByLink(acc, link.jid, link.uri)
                // A link into a voice channel ("Invite to voice"): its call joined once in the room.
                .then(async () => {
                    if (link.voice) await muxVoice(this.store).join(acc, link.voice, link.jid);
                })
                .catch((err: unknown) => this.store.ui.toast(t('Could not join {room}: {why}', { room: link.jid, why: joinErrorText(err) }), 5000));
            void this.store.openChat(roomRow(this.store, acc, link.jid)?.jid ?? `${link.jid}?join`, acc);
        } else if (link.kind === 'join') {
            chatActions(this.store).joinRoom(acc, link.jid);
            // The room's own row (room?join), never the bare address: that
            // would open a 1:1 chat with the room.
            void this.store.openChat(roomRow(this.store, acc, link.jid)?.jid ?? `${link.jid}?join`, acc);
        } else if (link.kind === 'contact') {
            // A name the link carries is its author's choice: offered in
            // the name dialog, never copied unasked (state/contact-name.ts).
            // Asked about already, the link's warning with it (#actOnLink),
            // so not again.
            void addContactNamed(this.store, { acc, jid: link.jid, name: link.name ?? '', vetted: true }).then((added) => {
                if (added) void this.store.openChat(link.jid, acc);
            });
        } else if (link.kind === 'room-invite') {
            // One invitation, by the room page's rule (MucRoom.inviteAll
            // through inviteOnce): direct to anyone the room already
            // counts as a member, an owner's or admin's grant first, and
            // through the room only for someone it must still admit.
            const { jid, to } = link;
            void inviteOnce(this.store, acc, jid, [to]).catch(() => undefined);
            // The person as the chat names them, the address only for one with no name (issue #250).
            this.store.ui.toast(t('Invitation sent to {jid}.', { jid: personNameOf(this.store, acc, to) || to }));
        } else {
            this.#pendingInvite = link.uri;
            this.#acceptPendingInvite(acc);
        }
    }

    /**
     * The question before a link acts for the user: which room or contact,
     * and what would be sent. False on cancel or Esc, and for a link that
     * turns out to name nothing.
     */
    #askDeepLink(link: DeepLink): Promise<boolean> {
        if (link.kind === 'join') {
            return this.store.ui.confirm({
                title: t('Join {jid}?', { jid: spelledJid(link.jid) }),
                text: t(
                    'Joining shows your address to the room and everyone in it. Join only if you know who runs it.',
                    { jid: link.jid },
                ),
                confirm: t('Join room'),
            });
        }
        if (link.kind === 'contact') {
            // Asked before the address is (AUD-J B-1), one with a name too;
            // the name is offered in the name dialog after.
            return this.store.ui.confirm({
                title: t('Add {jid} as a contact?', { jid: spelledJid(link.jid) }),
                text: contactLinkText(),
                confirm: t('Add contact'),
            });
        }
        if (link.kind === 'room-invite') {
            return this.store.ui.confirm({
                title: t('Invite {jid}?', { jid: spelledJid(link.to) }),
                text: t('{who} gets an invitation to {room}, with your address.', {
                    who: link.to,
                    room: spelledJid(link.jid),
                }),
                confirm: t('Invite'),
            });
        }
        if (link.kind === 'verify') {
            return this.store.ui.confirm({
                title: t('Verify the keys of {jid}?', { jid: spelledJid(link.jid) }),
                text: tn(
                    'The link carries {n} key of {jid}; a match is marked verified. Use it only if it came from them.',
                    'The link carries {n} keys of {jid}; matches are marked verified. Use it only if it came from them.',
                    link.keys,
                    { jid: link.jid },
                ),
                confirm: t('Verify'),
            });
        }
        if (link.kind === 'login') {
            const jid = link.login.jid.split('/')[0]!;
            // The link's own endpoint, when it is not the account's server's:
            // named, Cancel first.
            const host = foreignLoginHost(link.login);
            if (host) {
                return this.store.ui.confirm({
                    title: t('Sign in as {jid}?', { jid: spelledJid(jid) }),
                    text: t(
                        "{jid} would connect through {host}, not {domain}'s own server. Continue only if you expect that.",
                        { jid, host, domain: jidDomain(jid) },
                    ),
                    confirm: t('Sign in'),
                    safeFocus: true,
                });
            }
            return this.store.ui.confirm({
                title: t('Sign in as {jid}?', { jid: spelledJid(jid) }),
                text: t(
                    'Everything {jid} receives would come to this device. Continue only if this is your own account.',
                    { jid },
                ),
                confirm: t('Sign in'),
            });
        }
        if (link.kind === 'invite') {
            const who = invitationFromUri(link.uri)?.jid;
            if (!who) return Promise.resolve(false);
            return this.store.ui.confirm({
                title: t('Add {jid} as a contact?', { jid: spelledJid(who) }),
                text: contactLinkText(),
                confirm: t('Add contact'),
            });
        }
        return Promise.resolve(true);
    }

    /** The question before a link's sign-up. */
    #askSignUp(server: string, invite: AccountInvitation | null): Promise<boolean> {
        const form = t('The app connects to {server} for its form.', { server });
        return this.store.ui.confirm({
            title: t('Create an account on {server}?', { server: spelledJid(server) }),
            text: invite?.inviter ? `${t('{jid} invites you and will be your contact.', { jid: spelledJid(invite.inviter) })} ${form}` : invite ? `${t('You are invited.')} ${form}` : form,
            confirm: t('Continue'),
        });
    }

    #acceptPendingInvite(acc: string) {
        const uri = this.#pendingInvite || accountInvites(this.store).contactFor(acc);
        if (!uri) return;
        this.#pendingInvite = '';
        const code = new InviteCode(this.store.backend, acc);
        const off = code.subscribe((st) => {
            if (st.busy) return;
            off();
            if (st.accepted) {
                this.store.ui.toast(t('Contact request sent to {jid}.', { jid: st.accepted }));
                // The list shows no contact before the first message, so their chat opens, as a contact link's does.
                void this.store.openChat(st.accepted, acc);
            }
            if (st.error) this.store.ui.toast(t('The invitation could not be accepted: {error}', { error: st.error }), 5000);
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
        // Not in store.ui's sheets, so the chat behind is told it is covered.
        this.store.ui.shellModal = true;
        this.sheetStage = stage;
        this.sheetServer = server;
    }

    #closeSheet() {
        accountInvites(this.store).shut();
        this.sheet = 'none';
        this.store.ui.shellModal = false;
    }

    /**
     * A tap on a picture, or a video's or a sound's viewer button: the media
     * viewer, among the chat's media (`media-viewer.ts`). Anything it does
     * not show goes where the bubble menu's Open sends it (`chat-actions.ts`).
     */
    #openAttachment(url: string, mime: string, kind = '', from?: PlayFrom) {
        if (!viewAttachment(this.store, url, mime, kind, from)) void openOrSave(this.store, { url, mime });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-shell': AimAppShell;
    }
}

/** What an xmpp: link that adds a contact is warned with. */
function contactLinkText(): string {
    return t('They get your address and, once accepted, see when you are online. Continue only if you know them.');
}
