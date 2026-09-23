import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { AppState, Store } from '../state/store.js';
import { sharedStyles } from './shared-styles.js';
import { noticeFor, type Call } from '../state/calls.js';
import './account-rail.js';
import './add-account.js';
import './app-lock.js';
import './backend-notice.js';
import './pane-divider.js';
import './storage-gate.js';
import './call-card.js';
import './chat-list.js';
import './chat-view.js';
import './overlays.js';
import './incoming-call.js';
import { openMenu } from './menus.js';
import { dispatchShortcut } from './shortcuts.js';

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
    @state() private sheetError = '';

    #unsubscribe: (() => void) | undefined;

    #onKey = (e: KeyboardEvent) => {
        if (!e.defaultPrevented) dispatchShortcut(e, this.store);
    };

    override connectedCallback() {
        super.connectedCallback();
        window.addEventListener('keydown', this.#onKey);
        this.snapshot = this.store.state;
        this.#unsubscribe = this.store.subscribe((s) => {
            this.snapshot = s;
            this.dataset.pane = s.openChat ? 'chat' : 'list';
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        window.removeEventListener('keydown', this.#onKey);
        this.#unsubscribe?.();
    }

    override render() {
        const s = this.snapshot;
        if (s.fatal) return html`<div class="gate"><p>${s.fatal}</p></div>`;
        // The web StorageGate, for the same reason StorageGate.qml exists in
        // the Qt client: while the store is locked or a migration is pending,
        // `storage` is the only module tacky installs, so anything else the UI
        // asked for would go unanswered.
        if (s.storageBlocked) {
            return html`<aim-storage-gate .store=${this.store} .status=${s.storageStatus}></aim-storage-gate>`;
        }

        const error = s.connError[s.activeAccount];
        const chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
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
                    .chats=${s.chats}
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
                ></aim-chat-view>
            </div>
            ${this.sheet === 'account'
                ? html`<aim-add-account
                      .store=${this.store}
                      .error=${this.sheetError}
                      @sign-in=${(e: CustomEvent<{ acc: string; password: string; websocketUrl: string }>) =>
                          this.#signIn(e.detail)}
                      @cancel-form=${() => this.#closeSheet()}
                  ></aim-add-account>`
                : nothing}
            <aim-overlays .store=${this.store}></aim-overlays>
            <aim-call-host .store=${this.store}></aim-call-host>
            <aim-backend-notice .store=${this.store}></aim-backend-notice>
            <aim-app-lock .store=${this.store}></aim-app-lock>
        `;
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
            @call-action=${(e: CustomEvent<{ action: string }>) => this.store.callAction(c.sid, e.detail.action)}
            @dismiss-call=${() => this.store.callAction(c.sid, 'dismiss')}
        ></aim-call-card>`;
    }

    #openSheet() {
        this.sheet = 'account';
        this.sheetError = '';
    }

    #closeSheet() {
        this.sheet = 'none';
    }

    #signIn({ acc, password, websocketUrl }: { acc: string; password: string; websocketUrl: string }) {
        this.store.signIn(acc, password, websocketUrl);
        // Both writes are notifies, so there is nothing to await: the outcome
        // shows up as a connection state on the rail or an error in the banner.
        this.#closeSheet();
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
