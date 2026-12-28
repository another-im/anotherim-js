import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { tamperedWords } from '../state/sign-in-protocol.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { connectivity, type Connectivity, type Trouble } from '../state/connectivity.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './relink-sheet.js';

/**
 * A refused sign-in, as a slim bar under the chat list's header
 * (chat-list.ts): "Sign-in failed" for a refused password, what the server
 * lacks for the sign-in protocol's refusal (state/sign-in-protocol.ts), that
 * another session took over, or -- for an account linked by a code whose
 * token the server refused (`relink`) -- that the device must be linked
 * again. `ConnectionNotice.qml` in the Qt client. It takes its own row of
 * the list's column, so nothing it says covers a button: it was a red band
 * across the top of the window, over the list's ☰, title, search and
 * compose and the chat's header (0.9.6, desu), and then a bubble in the
 * corner over the composer's Send.
 *
 * Each says what fixes it: Account settings (the switch, or the password),
 * Link this device again, Reconnect. The x puts it away until the account's
 * refusal changes or it connects (state/connectivity.ts `dismiss`); a
 * reconnect that is refused the same way does not bring it back. Put away,
 * the warning mark in the list's header (`aim-connection-mark`) shows it
 * again. Nothing at all while every enabled account is connected,
 * reconnecting or without a network -- the rail's dots carry the quiet
 * state. A disconnected account (the account menu's Disconnect) says
 * nothing here either; that menu's Reconnect ends it.
 */
@customElement('aim-connection-notice')
export class AimConnectionNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                flex: none;
            }

            :host([hidden]) {
                display: none;
            }

            .bubble {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 6px 6px var(--list-gutter, 12px);
                background: color-mix(in srgb, var(--warning) 12%, var(--surface));
                border-bottom: var(--hairline-width) solid var(--hairline);
                border-inline-start: 3px solid var(--warning);
                font-size: var(--font-size-small);
                color: var(--text-primary);
            }

            .bubble.refused {
                background: color-mix(in srgb, var(--negative) 10%, var(--surface));
                border-inline-start-color: var(--negative);
            }

            .glyph {
                display: inline-flex;
                flex: none;
                color: var(--warning);
            }

            .refused .glyph {
                color: var(--negative);
            }

            /* The words and the button: side by side, or the button under them where it leaves them no room. */
            .main {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px 8px;
                flex: 1 1 auto;
                min-width: 0;
            }

            .words {
                display: flex;
                flex-direction: column;
                flex: 1 1 14em;
                min-width: 0;
            }

            .line {
                font-weight: 600;
            }

            .why,
            .account {
                color: var(--text-dim);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .why {
                white-space: normal;
            }

            button.retry,
            button.action {
                flex: none;
                padding: 4px 10px;
                border-radius: var(--radius-card);
                border: 1px solid var(--accent);
                color: var(--accent);
                background: transparent;
                font-size: 12px;
                cursor: pointer;
            }

            button.retry:hover,
            button.action:hover {
                background: var(--menu-hover);
            }

            button.dismiss {
                display: grid;
                place-items: center;
                flex: none;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            button.dismiss:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #conn: Connectivity | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#conn = connectivity(this.store);
        this.#off = this.#conn.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        this.hidden = !this.#conn?.trouble;
    }

    /** The notice's main line, as the Qt notice words it. */
    static text(trouble: Trouble): string {
        switch (trouble.kind) {
            case 'auth-error':
                if (trouble.code === 'DOWNGRADE_REFUSED') return t('Sign-in stopped');
                if (trouble.relink) return t('This device needs to be linked again');
                if (trouble.replaced) return t('Another session took over');
                if (trouble.code === 'SASL2_REQUIRED') return t('The server has no modern sign-in');
                if (trouble.code === 'SASL2_ONLY') return t('The server needs modern sign-in');
                if (trouble.code === 'CERT_PINNED_ONLY') return t('Weaker sign-in refused');
                if (trouble.code === 'TOKEN_UNUSABLE') return t('Password needed');
                return t('Sign-in failed');
            case 'token-waits':
                return t('Password needed');
        }
    }

    /**
     * The second line, always shown (not a tooltip): what the sign-in
     * protocol's refusal means or what to do about it; nothing for the
     * others. A sign-in stopped over the connection may be an attack: it is
     * said so, nothing is offered to lower, and the way on is another try.
     */
    static why(trouble: Trouble): string {
        if (trouble.kind === 'token-waits') return t('This network does not let a linked device sign in. Still trying.');
        if (trouble.code === 'DOWNGRADE_REFUSED') return tamperedWords();
        if (trouble.code === 'SASL2_REQUIRED') return t('Nothing was sent.');
        if (trouble.code === 'TOKEN_UNUSABLE') return t('This server does not accept a sign-in by link here. Use your password.');
        if (trouble.code === 'SASL2_ONLY') return t('Turn on "Modern sign-in protocol".');
        if (trouble.code === 'CERT_PINNED_ONLY') return t('Only you trust this server’s certificate. Ask its admin, or turn off "Modern sign-in protocol".');
        return '';
    }

    /** The account's settings: at the switch when turning it on or off fixes the refusal, else at the password. */
    #settings(trouble: Trouble) {
        const atSwitch = trouble.code === 'SASL2_ONLY' || trouble.code === 'CERT_PINNED_ONLY';
        this.store.ui.open('account', { acc: trouble.acc, card: atSwitch ? 'sasl2' : 'account' });
    }

    override render() {
        const trouble = this.#conn?.trouble ?? null;
        if (!trouble) return nothing;
        const refused = trouble.kind === 'auth-error';
        // Past one account the notice says which; with one, the reader knows.
        const named = (this.#conn?.accountsSeen ?? 0) > 1 || trouble.count > 1;
        const more = trouble.count - 1;
        const why = AimConnectionNotice.why(trouble);
        const stopped = trouble.code === 'DOWNGRADE_REFUSED';
        return html`<div
            class="bubble ${refused ? 'refused' : ''}"
            role="status"
            aria-live="polite"
            title=${trouble.error}
        >
            <span class="glyph" aria-hidden="true">${icon('triangleAlert', 18)}</span>
            <div class="main">
            <span class="words">
                <span class="line">${AimConnectionNotice.text(trouble)}</span>
                ${why ? html`<span class="why">${why}</span>` : nothing}
                ${named
                    ? html`<span class="account"
                          >${more > 0
                              ? tn('{account} and {n} more', '{account} and {n} more', more, {
                                    account: shortJid(trouble.acc),
                                })
                              : shortJid(trouble.acc)}</span
                      >`
                    : nothing}
            </span>
            ${trouble.relink && !stopped
                ? html`<button
                      type="button"
                      class="retry relink"
                      @click=${() => this.store.ui.open('relink-device', { acc: trouble.acc })}
                  >
                      ${t('Link this device again')}
                  </button>`
                : nothing}
            ${stopped || (trouble.replaced && !trouble.relink)
                ? html`<button type="button" class="retry reconnect" @click=${() => this.#conn?.reconnect(trouble.acc)}>
                      ${stopped ? t('Try again') : t('Reconnect')}
                  </button>`
                : nothing}
            ${!stopped && !trouble.relink && !trouble.replaced
                ? html`<button type="button" class="action settings" @click=${() => this.#settings(trouble)}>${t('Account settings')}</button>`
                : nothing}
            </div>
            <button type="button" class="dismiss" title=${t('Dismiss')} @click=${() => this.#conn?.dismiss(trouble.acc)}>
                ${icon('close', 16)}<span class="sr-only">${t('Dismiss')}</span>
            </button>
        </div>`;
    }
}

/**
 * The list header's warning mark while a refused sign-in's notice is put
 * away (its x): pressed, the notice is back under the header. Nothing while
 * there is none, or while the notice is out.
 */
@customElement('aim-connection-mark')
export class AimConnectionMark extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            button {
                display: grid;
                place-items: center;
                width: var(--icon-button);
                height: var(--icon-button);
                border-radius: 50%;
                color: var(--negative);
                flex: 0 0 auto;
            }

            button:hover {
                background: var(--menu-hover);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #conn: Connectivity | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#conn = connectivity(this.store);
        this.#off = this.#conn.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const put = this.#conn && !this.#conn.trouble ? this.#conn.dismissedTrouble : null;
        if (!put) return nothing;
        const words = AimConnectionNotice.text(put);
        return html`<button type="button" class="mark" title=${words} @click=${() => this.#conn?.show(put.acc)}>
            ${icon('triangleAlert', 18)}<span class="sr-only">${words}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-connection-notice': AimConnectionNotice;
        'aim-connection-mark': AimConnectionMark;
    }
}
