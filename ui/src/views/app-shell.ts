import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Attachment } from '../protocol/model.js';
import type { AppState, Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { noticeFor, type Call } from '../state/calls.js';
import { backupControl, type BackupControl } from '../state/backup.js';
import { InviteCode } from '../state/invite.js';
import { chatActions } from '../state/chat-actions.js';
import { withSelfRow } from '../state/self-chat.js';
import { takeDeepLink, type DeepLink } from '../state/deep-link.js';
import { reason } from '../state/reason.js';
import { threads } from '../state/threads.js';
import { webxdcApps } from '../state/webxdc.js';
import { deviceLoginUri, invitationFromUri, type DeviceLoginUri } from '../protocol/xmpp-uri.js';
import './account-rail.js';
import type { SignInStage } from './signin-card.js';
import { welcomePhase } from './welcome.js';
import './add-account.js';
import './app-lock.js';
import './backend-notice.js';
import './connection-notice.js';
import './pane-divider.js';
import './storage-gate.js';
import './call-card.js';
import './chat-list.js';
import './chat-view.js';
import './overlays.js';
import './incoming-call.js';
import './welcome.js';
import { openMenu } from './menus.js';
import { t, tn } from '../i18n/index.js';
import { dispatchShortcut } from './shortcuts.js';
import { shellLayers } from './shell-layers.js';

/**
 * The window: rail, conversation list, conversation. The layout is the Qt
 * client's `AppShell.qml` -- one rail, one list, one open chat -- narrowed to
 * a single pane below 720px, where a phone has room for exactly one of the
 * three.
 *
 * Everything the user does leaves here as a call on the store; nothing below
 * this element knows a backend exists.
 */
@customElement('aim-app-shell')
export class AimAppShell extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                height: 100dvh;
                width: 100%;
                overflow: hidden;
                background: var(--background);
            }

            .panes {
                display: flex;
                flex: 1;
                min-width: 0;
            }

            .banner {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                padding: 6px var(--gutter);
                background: var(--negative);
                color: #fff;
                font-size: var(--font-size-small);
                text-align: center;
                z-index: 5;
            }

            /*
             * A call with someone whose chat is not open, so it is still seen
             * -- an incoming one above all, since ringing is the one state a
             * reader cannot wait out. Over the panes, under the error banner.
             */
            .elsewhere {
                position: absolute;
                top: 0;
                left: 0;
                right: 0;
                z-index: 4;
                display: grid;
                gap: 1px;
                box-shadow: var(--shadow-sheet);
            }

            .gate {
                display: grid;
                place-items: center;
                width: 100%;
                color: var(--text-dim);
                padding: var(--gutter);
                text-align: center;
            }

            /* One pane at phone width: the list, or the chat once one is open. */
            @media (max-width: 720px) {
                aim-chat-list {
                    width: 100%;
                }

                :host([data-pane='chat']) aim-chat-list,
                :host(:not([data-pane='chat'])) aim-chat-view,
                aim-pane-divider {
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
    /**
     * A sign-in the welcome screen's card sent and is watching: the account
     * exists already, so the screen would go by the account count alone;
     * it stays until the card reports the outcome (`signed-in`,
     * `sign-in-failed`), so the person sees it where they typed.
     */
    @state() private pendingSignIn = '';
    @state() private rev = 0;

    #unsubscribe: (() => void) | undefined;
    #offConnected: (() => void) | undefined;
    #offBackup: (() => void) | undefined;
    #backup: BackupControl | undefined;
    /**
     * An invitation scanned before there was an account to accept it with
     * (`xmpp:...?roster;preauth=`). Kept until the first session connects,
     * then sent as `roster acceptInvite`, as the invite sheet would.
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

    override connectedCallback() {
        super.connectedCallback();
        window.addEventListener('keydown', this.#onKey);
        this.snapshot = this.store.state;
        this.#unsubscribe = this.store.subscribe((s) => {
            if (this.#deepLink && s.accountsKnown) this.#followDeepLink(null);
            this.snapshot = s;
            this.dataset.pane = s.openChat ? 'chat' : 'list';
        });
        this.#backup = backupControl(this.store);
        this.#offBackup = this.#backup.subscribe(() => this.rev++);
        this.#offConnected = this.store.onConnected((acc) => {
            this.#acceptPendingInvite(acc);
            this.#followDeepLink(acc);
        });
        this.#deepLink = takeDeepLink();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        window.removeEventListener('keydown', this.#onKey);
        this.#unsubscribe?.();
        this.#offBackup?.();
        this.#offConnected?.();
    }

    override render() {
        const s = this.snapshot;
        if (s.fatal) return html`<div class="gate"><p>${s.fatal}</p></div>`;
        // The web StorageGate, for the same reason StorageGate.qml exists in
        // the Qt client: while the store is locked or a migration is pending,
        // `storage` is the only module tacky installs, so anything else the UI
        // asked for would go unanswered.
        if (s.storageBlocked) {
            return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus}></aim-storage-gate>
                ${this.#layers(s)}`;
        }

        const error = s.connError[s.activeAccount];
        // Saved messages before its first message: a row the backend has not
        // made yet (state/self-chat.ts).
        const chats = withSelfRow(s.chats, s.activeAccount, s.openChat);
        const chat = chats.find((c) => c.jid === s.openChat) ?? null;
        const calls = Object.values(s.calls).filter((c) => c.acc === s.activeAccount);
        const here = calls.find((c) => c.peer === s.openChat) ?? null;
        const elsewhere = calls.filter((c) => c !== here);
        return html`
            ${error ? html`<div class="banner" role="status">${s.activeAccount}: ${error}</div>` : nothing}
            ${elsewhere.length
                ? html`<div class="elsewhere">${elsewhere.map((c) => this.#elsewhereCard(c))}</div>`
                : nothing}
            <aim-account-rail
                .store=${this.store}
                .accounts=${s.accounts}
                .active=${s.activeAccount}
                .connState=${s.connState}
                @select-account=${(e: CustomEvent<{ acc: string }>) => this.store.selectAccount(e.detail.acc)}
                @add-account=${() => this.#openSheet()}
                @open-settings=${(e: CustomEvent<{ x: number; y: number }>) =>
                    openMenu(this.store, 'app', {}, e.detail)}
                @account-menu=${(e: CustomEvent<{ acc: string; label?: string; x: number; y: number }>) =>
                    openMenu(this.store, 'account', { acc: e.detail.acc }, e.detail, {
                        title: e.detail.acc,
                        subtitle: e.detail.label,
                    })}
            ></aim-account-rail>
            <div class="panes">
                <aim-chat-list
                    .store=${this.store}
                    .acc=${s.activeAccount}
                    .chats=${chats}
                    .selected=${s.openChat}
                    @open-chat=${(e: CustomEvent<{ jid: string }>) => void this.store.openChat(e.detail.jid)}
                    @row-menu=${(e: CustomEvent<{ jid: string; x: number; y: number }>) => this.#rowMenu(e.detail)}
                ></aim-chat-list>
                <aim-pane-divider></aim-pane-divider>
                <aim-chat-view
                    .store=${this.store}
                    .acc=${s.activeAccount}
                    .chat=${chat}
                    .messages=${s.messages}
                    .transfers=${this.snapshot.transfers}
                    .uploads=${this.snapshot.uploads}
                    .direct=${this.snapshot.direct}
                    .call=${here}
                    .callNotice=${noticeFor(s.callNotices, s.activeAccount, s.openChat)}
                    ?videoCalls=${s.mediaEngine === 'remote'}
                    @dismiss-call-notice=${(e: CustomEvent<{ acc: string; jid: string }>) =>
                        this.store.dismissCallNotice(e.detail.acc, e.detail.jid)}
                    @show-details=${(e: CustomEvent<{ x: number; y: number }>) =>
                        chat && openMenu(this.store, 'chat-header', { acc: s.activeAccount, chat }, e.detail)}
                    @start-call=${(e: CustomEvent<{ jid: string; video: boolean }>) =>
                        this.store.startCall(e.detail.jid, e.detail.video)}
                    @call-action=${(e: CustomEvent<{ sid: string; action: string }>) =>
                        this.store.callAction(e.detail.sid, e.detail.action)}
                    @send-message=${(e: CustomEvent<{ body: string }>) => this.store.send(e.detail.body)}
                    @send-file=${(e: CustomEvent<{ files: File[] }>) => this.store.sendFile(e.detail.files)}
                    @load-attachment=${(e: CustomEvent<{ url: string; mime: string }>) =>
                        this.store.loadAttachment(e.detail.url, e.detail.mime)}
                    @cancel-upload=${(e: CustomEvent<{ id: string }>) => this.store.cancelUpload(e.detail.id)}
                    @open-attachment=${(e: CustomEvent<{ url: string; mime: string }>) =>
                        this.#openAttachment(e.detail.url, e.detail.mime)}
                    @start-webxdc=${(e: CustomEvent<{ attachment: Attachment | null }>) => this.#startWebxdc(e)}
                ></aim-chat-view>
            </div>
            ${this.#welcome(s)}
            ${this.sheet === 'account'
                ? html`<aim-add-account
                      .store=${this.store}
                      .stage=${this.sheetStage}
                      @cancel-form=${() => this.#closeSheet()}
                  ></aim-add-account>`
                : nothing}
            ${this.#layers(s)}
            <aim-overlays .store=${this.store}></aim-overlays>
            <aim-call-host .store=${this.store}></aim-call-host>
            <aim-backend-notice .store=${this.store}></aim-backend-notice>
            <aim-connection-notice .store=${this.store}></aim-connection-notice>
            <aim-app-lock .store=${this.store}></aim-app-lock>
        `;
    }

    /** What features lay over the window (`shell-layers.ts`); nothing in the plain edition. */
    #layers(s: AppState) {
        return shellLayers({ store: this.store, state: s, openAddAccount: () => this.#openSheet() });
    }

    #rowMenu({ jid, x, y }: { jid: string; x: number; y: number }) {
        const s = this.snapshot;
        const chat = s.chats.find((c) => c.jid === jid);
        if (!chat) return;
        openMenu(this.store, 'chat-row', { acc: s.activeAccount, chat }, { x, y }, { title: chat.name || jid });
    }

    /** A call's card outside its chat; the same card, routed the same way. */
    #elsewhereCard(c: Call) {
        return html`<aim-call-card
            .acc=${c.acc}
            .peer=${c.peer}
            ?callable=${this.store.peerCallable(c.acc, c.peer)}
            .callState=${c.state}
            .direction=${c.direction}
            ?muted=${c.muted}
            ?video=${c.video}
            ?cameraOff=${c.cameraOff}
            .remoteStream=${c.remoteStream}
            .localStream=${c.localStream}
            .startedAt=${c.startedAt}
            .endedReason=${c.endedReason}
            .warning=${c.warning}
            .encryption=${c.encryption}
            .trust=${c.trust}
            .sas=${c.sas}
            @call-action=${(e: CustomEvent<{ action: string }>) => this.store.callAction(c.sid, e.detail.action)}
            @dismiss-call=${() => this.store.callAction(c.sid, 'dismiss')}
        ></aim-call-card>`;
    }

    /**
     * The first run: an install the backend lists no account for, once it
     * has said so (`accountsKnown`, so nothing flashes before the list lands).
     * The gate has already had its say above -- a locked store shows the gate,
     * not this. Every way in is an event; the shell does the signing in.
     */
    #welcome(s: AppState) {
        // The same screen for both products (`views/welcome.ts`): the brand
        // while the backend boots, the sign-in card while there is no
        // account, and kept up while a sign-in the card sent is watched.
        let phase = welcomePhase(s);
        if (phase === 'done' && this.pendingSignIn && s.accountsKnown && !s.storageBlocked && !s.fatal) phase = 'signin';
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
        this.#openSheet('jabber');
        this.store.ui.toast(t('Sign in first; the invitation is accepted once you are connected.'), 4000);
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
        if (!s.accounts.length) {
            if (link.kind === 'login') {
                this.#deepLink = null;
                void this.#signInFromCode({ ...link.login, uri: link.uri });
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
            void this.store.openChat(link.jid);
            return;
        }
        if (link.kind === 'login') {
            this.#deepLink = null;
            this.store.ui.toast(t('This device is already signed in; sign-in codes are for a fresh install.'), 5000);
            return;
        }
        if (!acc) return;
        this.#deepLink = null;
        void this.#askDeepLink(link).then((yes) => {
            if (!yes) return;
            if (link.kind === 'join') {
                chatActions(this.store).joinRoom(acc, link.jid);
                void this.store.openChat(link.jid);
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

    #openSheet(stage: SignInStage = 'menu') {
        this.sheet = 'account';
        this.sheetStage = stage;
    }

    #closeSheet() {
        this.sheet = 'none';
    }

    /**
     * Show an attachment at full size.
     *
     * The tab is opened *now*, empty, and navigated once the image is ready.
     * That order is not a style choice: a `window.open` made after an `await`
     * is no longer inside the click that caused it, and every browser blocks
     * it as a popup. The image is usually a decode away -- its bytes are
     * already cached -- but "usually" is not "synchronously".
     *
     * What the tab is navigated to is a blob of this page's origin, so its
     * type is never the sender's word: `safeBlobType` in state/attachments.ts
     * keeps raster images and plain media and turns the rest -- an SVG, an
     * HTML file called a picture -- into a download rather than a document
     * that could run script as this origin.
     */
    /** Start a WebXDC app (XEP-0491): the row the card sits in is found by its attachment. */
    #startWebxdc(e: CustomEvent<{ attachment: Attachment | null }>) {
        const a = e.detail.attachment;
        if (!a) return;
        const rows = [...this.store.state.messages, ...(threads(this.store).pane ? threads(this.store).history.state.messages : [])];
        const m = rows.find((r) => r.content?.attachments?.some((x) => x.url === a.url && x.webxdc === a.webxdc));
        if (m) void webxdcApps(this.store).start(m, a);
    }

    #openAttachment(url: string, mime: string) {
        const tab = window.open('', '_blank');
        // Otherwise the page we navigate to keeps a handle on this one.
        if (tab) tab.opener = null;
        this.store
            .openAttachment(url, mime)
            .then((src) => {
                if (tab) tab.location.href = src;
            })
            .catch((err: unknown) => {
                tab?.close();
                console.error('anotherim: could not open the attachment', err);
            });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-shell': AimAppShell;
    }
}
