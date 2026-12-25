import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { DIRECT, NO_ADDRESS, routeKind, routeProblem, routesByBrowser, type Route, type RouteKind } from '../state/route.js';
import { startFor, type RouteAnswer, type RouteAsk, type RouteWhy } from '../state/route-hold.js';
import type { AimRouteChooser, RouteChangeDetail } from './route-chooser.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './route-chooser.js';
import './sheet.js';

interface Pick {
    route: Route;
    kind: RouteKind | 'choose';
}

/**
 * "How to connect": asked before an account connects on this device for the
 * first time, where it may not go directly (state/route-hold.ts says when):
 * why in one line, the account's own route settings with the kind it uses
 * elsewhere picked, and Connect, which waits for a proxy's address, and for a
 * pick where the way is one this version does not know. Directly is a choice
 * like the others, and the button names it then. A browser tab has no route to
 * choose: the same line, and that this browser connects directly.
 *
 * Dialog kind `account-route` `{why, items, answer}` (state/route-hold.ts
 * askRoutes, which hears of a dialog that goes without a word).
 */
@customElement('aim-route-sheet')
export class AimRouteSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .why {
                margin: 0 0 12px;
                line-height: 1.4;
            }

            .account + .account {
                margin-top: 16px;
            }

            .account b {
                display: block;
                margin-bottom: 4px;
                overflow-wrap: anywhere;
            }

            .actions {
                display: flex;
                justify-content: flex-end;
                width: 100%;
                gap: 8px;
            }
        `,
    ];

    @property({ attribute: false }) why: RouteWhy = 'link';
    @property({ attribute: false }) items: RouteAsk[] = [];
    @property({ attribute: false }) answer: (a: RouteAnswer) => void = () => undefined;
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private picks = new Map<string, Pick>();
    /** Connect pressed over an address that cannot be one: said under it. */
    @state() private told = false;

    override willUpdate() {
        for (const i of this.items) {
            if (this.picks.has(i.acc)) continue;
            const has = routeKind(i.route ?? DIRECT);
            const kind = has === 'direct' ? startFor(i.way) : has;
            const route = { proxy: i.route?.proxy || (kind === 'proxy' ? NO_ADDRESS : ''), tor: kind === 'tor', i2p: kind === 'i2p' };
            this.picks.set(i.acc, { kind, route });
        }
    }

    override render() {
        const tab = routesByBrowser();
        const picks = [...this.picks.values()];
        const ready = tab || picks.every((p) => p.kind !== 'choose' && p.route.proxy !== NO_ADDRESS);
        const direct = tab || (this.why === 'link' && picks.every((p) => p.kind === 'direct'));
        return html`<aim-sheet data-sheet="account-route" heading=${t('How to connect')} @close=${() => this.answer('later')}>
            <p class="why">${this.#reason()}${tab ? html` ${t('This browser connects directly.')}` : nothing}</p>
            ${tab ? nothing : this.items.map((i) => this.#account(i, ready))}
            <div class="actions" slot="actions">
                <button type="button" class="btn btn--quiet later" @click=${() => this.#end('later')}>${this.why === 'link' ? t('Cancel') : t('Not now')}</button>
                <button type="button" class="btn go" ?disabled=${!ready} @click=${() => this.#connect()}>${direct ? t('Connect directly') : t('Connect')}</button>
            </div>
        </aim-sheet>`;
    }

    #account(i: RouteAsk, ready: boolean) {
        return html`<div class="account" data-acc=${i.acc}>
            ${this.why === 'link' ? nothing : html`<b>${i.acc}</b>`}
            <aim-route-chooser
                .start=${startFor(i.way)}
                ?told=${this.told}
                .proxy=${i.route?.proxy ?? ''}
                .tor=${i.route?.tor ?? false}
                .i2p=${i.route?.i2p ?? false}
                @route-change=${(e: CustomEvent<RouteChangeDetail>) => {
                    this.picks = new Map(this.picks).set(i.acc, { route: e.detail, kind: (e.target as AimRouteChooser).route });
                    this.told = false;
                }}
                @route-submit=${() => ready && this.#connect()}
            ></aim-route-chooser>
        </div>`;
    }

    #reason(): string {
        const { acc: jid = '', way = '' } = this.items[0] ?? {};
        if (this.why === 'backup') return t('The backup does not say whether an account goes through Tor or a proxy.');
        if (this.why === 'off') return t('Restored, but not connected yet.');
        if (this.why === 'password') return t("The proxy's password is not in the backup.");
        switch (way) {
            case 'tor':
                return t('On the other device {jid} goes through Tor.', { jid });
            case 'i2p':
                return t('On the other device {jid} goes through I2P.', { jid });
            case 'proxy':
                return t('On the other device {jid} goes through a proxy.', { jid });
            default:
                return t('On the other device {jid} does not connect directly.', { jid });
        }
    }

    #end(a: RouteAnswer) {
        this.answer(a);
        this.done();
    }

    #connect() {
        const picks = [...this.picks];
        if (!routesByBrowser() && picks.some(([, p]) => routeProblem(p.route, p.kind))) {
            this.told = true;
            return;
        }
        this.#end(new Map(picks.map(([acc, p]) => [acc, p.route])));
    }
}

registerDialog(
    'account-route',
    { surfaces: ['modal'], width: '420px' },
    (props, { close }) =>
        html`<aim-route-sheet
            .why=${(props.why ?? 'link') as RouteWhy}
            .items=${(props.items ?? []) as RouteAsk[]}
            .answer=${(props.answer ?? (() => undefined)) as (a: RouteAnswer) => void}
            .done=${close}
        ></aim-route-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-route-sheet': AimRouteSheet;
    }
}
