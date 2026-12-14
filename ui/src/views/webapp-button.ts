import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { MtprotoWebAppOffer } from '../protocol/generated/api.js';
import type { Store } from '../state/store.js';
import { WebAppsHost, webapps } from '../state/webapps.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/**
 * A gateway bot's own web app at the composer's start, as Telegram's menu
 * button sits left of the field (state/webapps.ts). The bot's offers are
 * asked once a session (`mtproto webapp_list`) when its chat opens, behind
 * the chat's drawing; until they come, and when the bot offers none,
 * nothing is drawn. The button bears the menu button's label ("Open app"
 * when it has none, or for a main app alone). A tap opens the one app;
 * with both a menu app and a main app it opens a small chooser of the two.
 * The open itself is WebAppsHost's: the one-time question, then the side
 * pane (wide) or the full-height sheet (narrow).
 */

/** What the button is for a bot's offers: its label and the apps behind it; null for none. */
export function appButton(list: readonly MtprotoWebAppOffer[] | null): { label: string; offers: MtprotoWebAppOffer[] } | null {
    if (!list) return null;
    const menu = list.find((o) => o.kind === 'menu');
    const main = list.find((o) => o.kind === 'main');
    const offers = [menu, main].filter((o): o is MtprotoWebAppOffer => !!o);
    if (!offers.length) return null;
    return { label: menu?.label || t('Open app'), offers };
}

/** An offer's line in the chooser: the menu app by its label, the main app "Open app". */
export function offerLabel(o: MtprotoWebAppOffer): string {
    return o.kind === 'main' ? t('Open app') : o.label || t('Open app');
}

@customElement('aim-webapp-button')
export class AimWebappButton extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }
            button {
                flex: 0 1 auto;
                min-width: 40px;
                max-width: min(30vw, 180px);
                height: 40px;
                padding: 0 12px 0 10px;
                border-radius: 20px;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                background: var(--accent-fill);
                color: var(--text-on-accent);
                font: inherit;
                font-weight: 600;
                font-size: 0.93em;
                cursor: pointer;
            }
            button:hover {
                background: var(--accent-deep);
            }
            button:focus-visible {
                outline: 2px solid var(--accent);
                outline-offset: 2px;
            }
            .label {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                min-width: 0;
            }
            svg {
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property({ type: String }) acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;

    /** The chat whose offers were last asked, so a redraw does not ask again. */
    #asked = '';

    protected override willUpdate(changed: PropertyValues<this>): void {
        if (!changed.has('acc') && !changed.has('chat') && !changed.has('store')) return;
        const { store, chat, acc } = this;
        if (!store || !chat || !WebAppsHost.offersApps(chat)) return;
        const key = `${acc}\n${chat.jid}`;
        if (this.#asked === key) return;
        this.#asked = key;
        const host = webapps(store);
        if (host.knownList(acc, chat.jid)) return;
        void host.list(acc, chat.jid).then(() => {
            if (this.#asked === key) this.requestUpdate();
        });
    }

    #offers(): ReturnType<typeof appButton> {
        const { store, chat, acc } = this;
        if (!store || !chat || !WebAppsHost.offersApps(chat)) return null;
        return appButton(webapps(store).knownList(acc, chat.jid));
    }

    #open(kind: string): void {
        const { store, chat, acc } = this;
        if (!store || !chat) return;
        void webapps(store).open({ acc, chat: chat.jid, title: chat.name || chat.jid, kind: kind as 'menu' | 'main' });
    }

    #onClick = (e: MouseEvent) => {
        const b = this.#offers();
        const store = this.store;
        if (!b || !store) return;
        if (b.offers.length === 1) {
            this.#open(b.offers[0]!.kind);
            return;
        }
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        store.ui.menu({
            x: r.left,
            y: r.top,
            up: true,
            keepAbove: true,
            items: b.offers.map((o) => ({ label: offerLabel(o), icon: 'apps' as const, run: () => this.#open(o.kind) })),
        });
    };

    override render() {
        const b = this.#offers();
        if (!b) return nothing;
        const many = b.offers.length > 1;
        return html`<button
            type="button"
            class="webapp-open"
            title=${b.label}
            aria-label=${b.label}
            aria-haspopup=${many ? 'menu' : nothing}
            @mousedown=${(e: Event) => e.preventDefault()}
            @click=${this.#onClick}
        >
            ${icon('apps', 18)}<span class="label" aria-hidden="true">${b.label}</span>
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-webapp-button': AimWebappButton;
    }
}
