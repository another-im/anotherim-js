import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { formatLocale, t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { errorText } from '../state/observable.js';
import { appLock } from '../state/app-lock.js';
import { payments } from '../state/payments.js';
import { formatAmount, formatLtc, formatSats, groupThousands, wallet, type WalletController, type WalletTx } from '../state/wallet.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './pin-pad.js';
import './sheet.js';

/*
 * The setting keys (WALLET.md §1), shared with the Qt client through
 * tacky's `setting` table.
 */
export const PUBLISH = 'payment.publish';
export const PUBLISH_ACCESS = 'payment.publish_access';
export const LIGHTNING_ADDRESS = 'payment.lightning_address';
export const ELECTRUM_SERVER = 'wallet.electrum_server';
export const MWEB = 'wallet.mweb';
const KEYS = [PUBLISH, PUBLISH_ACCESS, LIGHTNING_ADDRESS, ELECTRUM_SERVER, MWEB] as const;

/** The word the remove dialog asks for. */
export const REMOVE_WORD = 'REMOVE';

contribute('app', 150, (_ctx, store) => [{ label: t('Wallet'), icon: 'lock', run: () => store.ui.open('wallet') }]);

/** Time on a history row: today's clock, else the date. */
function when(seconds: number): string {
    if (!seconds) return t('Pending');
    const d = new Date(seconds * 1000);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(formatLocale(), { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString(formatLocale(), { day: 'numeric', month: 'short' });
}

type LnBackend = 'lndhub' | 'lnd';

/**
 * The wallet, as a sheet from the app menu: WALLET.md §5 "Wallet",
 * `WalletSheet.qml`'s twin.
 *
 * Three faces by `state`: `none` offers Create (the twelve words, shown once
 * with a "written down" tick before Continue) and Restore; `locked` an Unlock
 * button for the case the auto-unlock did not run; `ready` the balance card
 * with its sync line, Receive and Send, the history, and the settings --
 * publishing, the Lightning Address and backend, MWEB, the Electrum server,
 * the recovery phrase (behind the app lock when one is set) and Remove
 * (a typed word, since it deletes the keys).
 */
@customElement('aim-wallet-sheet')
export class AimWalletSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 520px;
            }

            .balance {
                display: grid;
                gap: 6px;
                padding: 16px;
                margin-bottom: 12px;
                border-radius: var(--radius-control);
                background: var(--accent);
                color: var(--text-on-accent);
            }

            .balance .main {
                font-size: 26px;
                font-weight: 600;
                line-height: 1.2;
            }

            .balance .sub {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 14px;
                font-size: var(--font-size-small);
                opacity: 0.9;
            }

            .sync {
                font-size: var(--font-size-tiny);
                opacity: 0.85;
            }

            .buttons {
                display: flex;
                gap: 8px;
                margin-bottom: 14px;
            }

            .buttons .btn {
                flex: 1;
            }

            .history {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            .tx {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 0;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .tx .glyph {
                display: grid;
                place-items: center;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                background: var(--field);
                color: var(--text-dim);
                flex: 0 0 auto;
            }

            .tx.in .glyph {
                color: var(--positive);
            }

            .tx .amount {
                white-space: nowrap;
                font-weight: 600;
            }

            .tx.in .amount {
                color: var(--positive);
            }

            .tx .when {
                display: block;
                white-space: nowrap;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
                text-align: right;
            }

            .words {
                display: grid;
                grid-template-columns: repeat(3, 1fr);
                gap: 6px 10px;
                margin: 0 0 12px;
                padding: 12px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-family: var(--font-mono, monospace);
                counter-reset: word;
                list-style: none;
            }

            .words li::before {
                counter-increment: word;
                content: counter(word) '. ';
                color: var(--text-dim);
            }

            .card .btn,
            .card .link {
                justify-self: start;
            }

            .link {
                padding: 4px 0;
                color: var(--accent-deep);
                font-weight: 600;
            }

            .link.danger {
                color: var(--negative);
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                cursor: pointer;
            }

            label.check input {
                margin: 3px 0 0;
                flex: 0 0 auto;
            }

            textarea {
                width: 100%;
                min-height: 72px;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                resize: vertical;
            }

            .status {
                margin: 0;
                font-size: var(--font-size-small);
            }

            .status.ok {
                color: var(--positive);
            }

            .status.bad {
                color: var(--negative);
            }

            .center {
                display: grid;
                gap: 10px;
                justify-items: start;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    /** `none`: which half of the empty state is open. */
    @state() private face: 'start' | 'created' | 'restore' | 'phrase' | 'pin' = 'start';

    @state() private writtenDown = false;
    @state() private restoreWords = '';
    @state() private restorePassphrase = '';

    // The Lightning backend form, kept here until Connect.
    @state() private lnKind: LnBackend = 'lndhub';
    @state() private lnUrl = '';
    @state() private lnLogin = '';
    @state() private lnPassword = '';
    @state() private lnMacaroon = '';
    @state() private lnCert = '';
    @state() private lnBusy = false;
    @state() private lnMessage = '';

    @state() private lightningAddress = '';
    @state() private electrum = '';
    @state() private settingsError = '';

    #wallet!: WalletController;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#wallet = wallet(this.store);
        const bump = () => this.rev++;
        this.#off = [
            this.#wallet.subscribe(bump),
            appLock(this.store).subscribe(bump),
            this.store.settings.subscribe((key) => {
                if ((KEYS as readonly string[]).includes(key)) this.#settingsChanged();
            }),
        ];
        void this.store.settings.load(KEYS).then(() => this.#settingsChanged());
        void this.#wallet.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        // The words are for the eyes that asked, and only while the sheet is up.
        this.#wallet.forgetMnemonic();
    }

    #settingsChanged() {
        this.lightningAddress = this.store.settings.get(LIGHTNING_ADDRESS);
        this.electrum = this.store.settings.get(ELECTRUM_SERVER);
        this.rev++;
    }

    override render() {
        const w = this.#wallet;
        if (!w.available) {
            return html`<aim-sheet heading=${t('Wallet')}>
                <p class="caption">${t('This build has no wallet engine.')}</p>
            </aim-sheet>`;
        }
        // A wallet just created is `ready` by the time its words are shown; the words come first.
        if (this.face === 'created' && w.mnemonic) return this.#phrase(t('Your recovery phrase'), true);
        switch (w.state) {
            case '':
                return html`<aim-sheet heading=${t('Wallet')}><p class="caption">${t('Loading…')}</p></aim-sheet>`;
            case 'offline':
                return html`<aim-sheet heading=${t('Wallet')}>
                    <p class="error" role="alert">${t('The wallet engine is not running.')}</p>
                    ${w.error ? html`<p class="error">${w.error}</p>` : nothing}
                </aim-sheet>`;
            case 'none':
                return this.#none();
            case 'locked':
                return html`<aim-sheet heading=${t('Wallet')}>
                    <p class="caption">${t('The wallet is locked.')}</p>
                    ${w.error ? html`<p class="error" role="alert">${w.error}</p>` : nothing}
                    <button class="btn unlock" ?disabled=${w.busy} @click=${() => void w.unlock()}>${t('Unlock')}</button>
                </aim-sheet>`;
            default:
                return this.#ready();
        }
    }

    // -- none ------------------------------------------------------------

    #none() {
        const w = this.#wallet;
        if (this.face === 'restore') {
            return html`<aim-sheet heading=${t('Restore a wallet')}>
                <form @submit=${this.#restore}>
                    <div class="field">
                        <label class="top" for="wallet-words">${t('Recovery phrase')}</label>
                        <textarea
                            id="wallet-words"
                            autocomplete="off"
                            spellcheck="false"
                            placeholder=${t('twelve or twenty-four words')}
                            .value=${this.restoreWords}
                            @input=${(e: Event) => (this.restoreWords = (e.target as HTMLTextAreaElement).value)}
                        ></textarea>
                    </div>
                    <div class="field">
                        <label class="top" for="wallet-passphrase">${t('Passphrase, if the wallet had one')}</label>
                        <input
                            id="wallet-passphrase"
                            type="password"
                            autocomplete="off"
                            .value=${this.restorePassphrase}
                            @input=${(e: Event) => (this.restorePassphrase = (e.target as HTMLInputElement).value)}
                        />
                    </div>
                    <p class="caption">${t('The whole history is scanned after this; balances fill in as the sync runs.')}</p>
                    ${w.error ? html`<p class="error" role="alert">${w.error}</p>` : nothing}
                </form>
                <button slot="actions" class="btn btn--quiet" @click=${() => (this.face = 'start')}>${t('Back')}</button>
                <button slot="actions" class="btn restore" ?disabled=${w.busy || !this.restoreWords.trim()} @click=${this.#restore}>
                    ${t('Restore')}
                </button>
            </aim-sheet>`;
        }
        return html`<aim-sheet heading=${t('Wallet')}>
            <p class="caption">${t('A Litecoin wallet on this device. The keys never leave it; the chain is read from Electrum servers.')}</p>
            ${w.error ? html`<p class="error" role="alert">${w.error}</p>` : nothing}
            <div class="center">
                <button class="btn create" ?disabled=${w.busy} @click=${this.#create}>${t('Create a wallet')}</button>
                <button class="link restore-start" ?disabled=${w.busy} @click=${() => (this.face = 'restore')}>
                    ${t('Restore from a recovery phrase')}
                </button>
            </div>
        </aim-sheet>`;
    }

    #create = async () => {
        this.writtenDown = false;
        if (await this.#wallet.create()) this.face = 'created';
    };

    #restore = async (e?: Event) => {
        e?.preventDefault();
        if (!this.restoreWords.trim()) return;
        if (await this.#wallet.restore(this.restoreWords, this.restorePassphrase)) {
            this.restoreWords = '';
            this.restorePassphrase = '';
            this.face = 'start';
        }
    };

    /** The words, numbered; after a create the tick gates Continue. */
    #phrase(heading: string, firstTime: boolean) {
        const words = this.#wallet.mnemonic.split(/\s+/).filter(Boolean);
        return html`<aim-sheet heading=${heading} ?sticky=${firstTime}>
            <p class="caption">
                ${t('Write these words down and keep them somewhere safe. They are the only way to recover the wallet; nobody else has them.')}
            </p>
            <ol class="words">
                ${words.map((word) => html`<li>${word}</li>`)}
            </ol>
            ${firstTime
                ? html`<label class="check">
                      <input
                          type="checkbox"
                          class="written"
                          .checked=${this.writtenDown}
                          @change=${(e: Event) => (this.writtenDown = (e.target as HTMLInputElement).checked)}
                      />
                      <span>${t('I have written them down')}</span>
                  </label>`
                : nothing}
            <button slot="actions" class="btn continue" ?disabled=${firstTime && !this.writtenDown} @click=${this.#donePhrase}>
                ${firstTime ? t('Continue') : t('Done')}
            </button>
        </aim-sheet>`;
    }

    #donePhrase = () => {
        this.#wallet.forgetMnemonic();
        this.face = 'start';
    };

    // -- ready -----------------------------------------------------------

    #ready() {
        const w = this.#wallet;
        if (this.face === 'phrase' && w.mnemonic) return this.#phrase(t('Recovery phrase'), false);
        if (this.face === 'pin') return this.#pin();
        const b = w.balances;
        const total = b.onchain.confirmed + b.mweb.confirmed;
        const acc = this.store.state.activeAccount;
        return html`<aim-sheet heading=${t('Wallet')}>
            <div class="balance">
                <div class="main">${formatLtc(total)}</div>
                <div class="sub">
                    <span class="onchain">${t('On chain {amount}', { amount: formatLtc(b.onchain.confirmed) })}</span>
                    ${w.mwebOn ? html`<span class="mweb">${t('Private {amount}', { amount: formatLtc(b.mweb.confirmed) })}</span>` : nothing}
                    ${w.lnBackend && b.lightning ? html`<span class="lightning">${t('Lightning {amount}', { amount: formatSats(b.lightning.msat) })}</span>` : nothing}
                    ${b.onchain.unconfirmed || b.mweb.unconfirmed
                        ? html`<span class="unconfirmed">${t('{amount} pending', { amount: formatLtc(b.onchain.unconfirmed + b.mweb.unconfirmed) })}</span>`
                        : nothing}
                </div>
                <div class="sync">
                    ${w.serverError
                        ? html`<span class="server-error">${w.serverError}</span>`
                        : html`${t('height {height}', { height: groupThousands(w.height) })} · ${w.synced ? t('synced') : t('syncing')}`}
                </div>
            </div>
            <div class="buttons">
                <button class="btn receive" @click=${() => this.store.ui.open('wallet-receive')}>${t('Receive')}</button>
                <button class="btn send" @click=${() => this.store.ui.open('wallet-send')}>${t('Send')}</button>
            </div>

            <section class="card">
                <h3>${t('History')}</h3>
                ${w.rows.length
                    ? html`<ul class="history">
                          ${w.rows.map((tx) => this.#tx(tx))}
                      </ul>`
                    : html`<p class="caption">${t('Nothing yet.')}</p>`}
            </section>

            ${this.#publishing(acc)} ${this.#lightning()} ${this.#mweb()} ${this.#electrum()} ${this.#keys()}
        </aim-sheet>`;
    }

    #tx(tx: WalletTx) {
        const inbound = tx.direction === 'in';
        const what = tx.memo || tx.addresses?.[0] || tx.bolt11 || tx.txid;
        const confs = tx.kind === 'lightning' ? '' : tx.confirmations >= 6 ? '' : `${tx.confirmations}/6`;
        return html`<li class="tx ${inbound ? 'in' : 'out'}" title=${tx.txid}>
            <span class="glyph">${icon(inbound ? 'keyboardArrowDown' : 'keyboardArrowUp', 18)}</span>
            <span class="two">
                <span class="l1 amount">${inbound ? '+' : '-'}${formatAmount(tx.kind, tx.amount)}</span>
                <span class="l2">${what}</span>
            </span>
            <span class="when">${when(tx.timestamp)}${confs ? html`<br />${confs}` : nothing}</span>
        </li>`;
    }

    // -- settings --------------------------------------------------------

    #publishing(acc: string) {
        const s = this.store.settings;
        const on = s.get(PUBLISH, '0') === '1';
        const access = s.get(PUBLISH_ACCESS, 'presence');
        // The address is marked up, so the sentence is split around its placeholder.
        const [noteBefore, noteAfter] = t('With "Everyone", your own address {address} works as a Lightning Address too.').split('{address}');
        return html`<section class="card publish">
            <h3>${t('Payment methods')}</h3>
            <label class="check">
                <input
                    type="checkbox"
                    class="publish"
                    .checked=${on}
                    @change=${(e: Event) => this.#setPublish((e.target as HTMLInputElement).checked, acc)}
                />
                <span>${t('Publish my payment methods')}</span>
            </label>
            <p class="caption">${t('Contacts who have this can send you money from your chat. Your address is offered fresh each time.')}</p>
            <div class="field">
                <label class="top" for="wallet-access">${t('Who can see them')}</label>
                <select
                    id="wallet-access"
                    ?disabled=${!on}
                    .value=${access}
                    @change=${(e: Event) => this.#setAccess((e.target as HTMLSelectElement).value as 'presence' | 'open', acc)}
                >
                    <option value="presence" ?selected=${access === 'presence'}>${t('Contacts')}</option>
                    <option value="open" ?selected=${access === 'open'}>${t('Everyone')}</option>
                </select>
            </div>
            <div class="field">
                <label class="top" for="wallet-lnaddress">${t('Lightning Address')}</label>
                <input
                    id="wallet-lnaddress"
                    type="text"
                    placeholder="you@getalby.com"
                    autocomplete="off"
                    spellcheck="false"
                    .value=${this.lightningAddress}
                    @input=${(e: Event) => (this.lightningAddress = (e.target as HTMLInputElement).value)}
                    @change=${() => this.#setLightningAddress(acc)}
                />
            </div>
            <p class="caption">
                ${acc
                    ? html`${noteBefore}<strong>${acc}</strong>${noteAfter}`
                    : t('With "Everyone", your own address here works as a Lightning Address too.')}
            </p>
            ${this.settingsError ? html`<p class="error" role="alert">${this.settingsError}</p>` : nothing}
        </section>`;
    }

    #setPublish(on: boolean, acc: string) {
        this.store.settings.set(PUBLISH, on ? '1' : '0');
        this.#republish(acc, { enable: on });
    }

    #setAccess(access: 'presence' | 'open', acc: string) {
        this.store.settings.set(PUBLISH_ACCESS, access);
        this.#republish(acc, { access });
    }

    #setLightningAddress(acc: string) {
        const value = this.lightningAddress.trim();
        if (value === this.store.settings.get(LIGHTNING_ADDRESS)) return;
        this.store.settings.set(LIGHTNING_ADDRESS, value);
        if (this.store.settings.get(PUBLISH, '0') === '1') this.#republish(acc, {});
    }

    #republish(acc: string, opts: { enable?: boolean; access?: 'presence' | 'open' }) {
        if (!acc) return;
        this.settingsError = '';
        payments(this.store)
            .publish(acc, opts)
            .catch((err: unknown) => (this.settingsError = errorText(err)));
    }

    #lightning() {
        const w = this.#wallet;
        const set = (name: 'lnUrl' | 'lnLogin' | 'lnPassword' | 'lnMacaroon' | 'lnCert') => (e: Event) => {
            this[name] = (e.target as HTMLInputElement | HTMLTextAreaElement).value;
        };
        const status = w.lnBackend
            ? w.lnConnected
                ? html`<p class="status ok ln-status">${t('Connected to {backend}', { backend: w.lnBackend })}${w.lnBalanceMsat ? ` · ${formatSats(w.lnBalanceMsat)}` : ''}</p>`
                : html`<p class="status bad ln-status">${w.lnError || t('Not connected to {backend}', { backend: w.lnBackend })}</p>`
            : html`<p class="caption ln-status">${t('No backend. Lightning pays in bitcoin through a node or account you already have.')}</p>`;
        return html`<section class="card lightning">
            <h3>${t('Lightning backend')}</h3>
            ${status}
            <div class="field">
                <label class="top" for="wallet-lnkind">${t('Kind')}</label>
                <select id="wallet-lnkind" .value=${this.lnKind} @change=${(e: Event) => (this.lnKind = (e.target as HTMLSelectElement).value as LnBackend)}>
                    <option value="lndhub" ?selected=${this.lnKind === 'lndhub'}>LNDhub (LNbits, Alby Hub, BlueWallet)</option>
                    <option value="lnd" ?selected=${this.lnKind === 'lnd'}>LND REST</option>
                </select>
            </div>
            <div class="field">
                <label class="top" for="wallet-lnurl">${t('URL')}</label>
                <input
                    id="wallet-lnurl"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${this.lnKind === 'lndhub' ? t('https://… or lndhub://login:password@https://…') : 'https://node:8080'}
                    .value=${this.lnUrl}
                    @input=${set('lnUrl')}
                />
            </div>
            ${this.lnKind === 'lndhub'
                ? html`<div class="field">
                          <label class="top" for="wallet-lnlogin">${t('Login')}</label>
                          <input id="wallet-lnlogin" type="text" autocomplete="off" spellcheck="false" .value=${this.lnLogin} @input=${set('lnLogin')} />
                      </div>
                      <div class="field">
                          <label class="top" for="wallet-lnpassword">${t('Password')}</label>
                          <input id="wallet-lnpassword" type="password" autocomplete="off" .value=${this.lnPassword} @input=${set('lnPassword')} />
                      </div>`
                : html`<div class="field">
                          <label class="top" for="wallet-lnmacaroon">${t('Macaroon (hex)')}</label>
                          <input id="wallet-lnmacaroon" type="text" autocomplete="off" spellcheck="false" .value=${this.lnMacaroon} @input=${set('lnMacaroon')} />
                      </div>
                      <div class="field">
                          <label class="top" for="wallet-lncert">${t('Certificate (PEM), if not publicly trusted')}</label>
                          <textarea id="wallet-lncert" spellcheck="false" .value=${this.lnCert} @input=${set('lnCert')}></textarea>
                      </div>`}
            ${this.lnMessage ? html`<p class="error" role="alert">${this.lnMessage}</p>` : nothing}
            <div class="row-inline">
                <button class="btn ln-connect" ?disabled=${this.lnBusy || !this.lnUrl.trim()} @click=${this.#lnConnect}>${t('Connect')}</button>
                ${w.lnBackend
                    ? html`<button class="link ln-forget" ?disabled=${this.lnBusy} @click=${this.#lnForget}>${t('Forget')}</button>`
                    : nothing}
            </div>
        </section>`;
    }

    #lnConnect = async () => {
        this.lnBusy = true;
        this.lnMessage = '';
        try {
            await this.#wallet.lnConfigure({
                backend: this.lnKind,
                url: this.lnUrl.trim(),
                login: this.lnLogin.trim(),
                password: this.lnPassword,
                macaroon: this.lnMacaroon.trim(),
                cert: this.lnCert.trim(),
            });
            const s = await this.#wallet.lnStatus();
            if (!s.connected) this.lnMessage = s.error || t('The backend did not answer.');
            else this.lnPassword = '';
        } catch (err) {
            this.lnMessage = errorText(err);
        }
        this.lnBusy = false;
    };

    #lnForget = async () => {
        this.lnBusy = true;
        this.lnMessage = '';
        try {
            await this.#wallet.lnConfigure({ backend: 'none' });
        } catch (err) {
            this.lnMessage = errorText(err);
        }
        this.lnBusy = false;
    };

    #mweb() {
        const w = this.#wallet;
        return html`<section class="card mweb">
            <h3>${t('Private sends (MWEB)')}</h3>
            <label class="check">
                <input type="checkbox" class="mweb" .checked=${w.mwebOn} @change=${this.#toggleMweb} />
                <span>${t("Use Litecoin's MimbleWimble extension")}</span>
            </label>
            <p class="caption">
                ${t('A stealth address you can publish and reuse; amounts and parties of a private send are not on the public chain. Turning it on downloads chain data from Litecoin peers.')}
            </p>
            ${w.mwebOn
                ? html`<p class="status mweb-status">
                      ${w.mwebSynced ? t('Synced') : t('Syncing')} · ${t('height {height}', { height: groupThousands(w.mwebHeight) })} · ${tn('{n} peer', '{n} peers', w.mwebPeers)}
                  </p>`
                : nothing}
        </section>`;
    }

    #toggleMweb = async (e: Event) => {
        const box = e.target as HTMLInputElement;
        const on = box.checked;
        if (on) {
            const ok = await this.store.ui.confirm({
                title: t('Turn on private sends?'),
                text: t('This downloads MimbleWimble chain data from Litecoin peers and keeps a connection to them while the app runs.'),
                confirm: t('Turn on'),
            });
            if (!ok) {
                box.checked = false;
                return;
            }
        }
        try {
            await this.#wallet.mwebEnable(on);
            this.store.settings.set(MWEB, on ? '1' : '0');
        } catch (err) {
            box.checked = !on;
            this.settingsError = errorText(err);
        }
    };

    #electrum() {
        return html`<section class="card electrum">
            <h3>${t('Electrum server')}</h3>
            <div class="field">
                <label class="top" for="wallet-electrum">${t('host:port:s (empty for the built-in list)')}</label>
                <input
                    id="wallet-electrum"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="electrum-ltc.bysh.me:50002:s"
                    .value=${this.electrum}
                    @input=${(e: Event) => (this.electrum = (e.target as HTMLInputElement).value)}
                    @change=${() => this.store.settings.set(ELECTRUM_SERVER, this.electrum.trim())}
                />
            </div>
            <p class="caption">${t('Takes effect the next time the wallet engine starts.')}${this.#wallet.server ? ` ${t('Now on {server}.', { server: this.#wallet.server })}` : ''}</p>
        </section>`;
    }

    #keys() {
        const w = this.#wallet;
        return html`<section class="card keys">
            <h3>${t('Keys')}</h3>
            <button class="link show-phrase" ?disabled=${w.busy} @click=${this.#showPhrase}>${t('Show recovery phrase')}</button>
            <button class="link danger remove" ?disabled=${w.busy} @click=${this.#remove}>${t('Remove wallet…')}</button>
            ${w.error ? html`<p class="error" role="alert">${w.error}</p>` : nothing}
        </section>`;
    }

    /** The words are behind the app lock when one is set: the PIN first, then `mnemonic`. */
    #showPhrase = async () => {
        if (appLock(this.store).pinSet) {
            this.face = 'pin';
            return;
        }
        if (await this.#wallet.showMnemonic()) this.face = 'phrase';
    };

    #pin() {
        const lock = appLock(this.store);
        return html`<aim-sheet heading=${t('Enter your PIN')}>
            <p class="caption">${t('The recovery phrase is shown after your PIN.')}</p>
            ${lock.error ? html`<p class="error" role="alert">${lock.error}</p>` : nothing}
            <aim-pin-pad ?disabled=${lock.checking || lock.retryAfter > 0} @completed=${this.#pinEntered}></aim-pin-pad>
            <button slot="actions" class="btn btn--quiet" @click=${() => (this.face = 'start')}>${t('Cancel')}</button>
        </aim-sheet>`;
    }

    #pinEntered = async (e: CustomEvent<{ pin: string }>) => {
        if (!(await appLock(this.store).verify(e.detail.pin))) {
            (e.target as HTMLElement & { reject?: () => void }).reject?.();
            return;
        }
        this.face = (await this.#wallet.showMnemonic()) ? 'phrase' : 'start';
    };

    #remove = async () => {
        const typed = await this.store.ui.prompt({
            title: t('Remove this wallet?'),
            text: t("The keys and the wallet's history are deleted from this device. Only the recovery phrase can bring the coins back. Type {word} to confirm.", { word: REMOVE_WORD }),
            label: t('Type {word}', { word: REMOVE_WORD }),
            confirm: t('Remove'),
        });
        if (typed === null) return;
        if (typed.trim() !== REMOVE_WORD) {
            this.store.ui.toast(t('Not removed: the word did not match.'));
            return;
        }
        if (await this.#wallet.remove()) this.store.ui.toast(t('Wallet removed'));
    };
}

registerSheet('wallet', (_props, { store }) => html`<aim-wallet-sheet .store=${store}></aim-wallet-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-wallet-sheet': AimWalletSheet;
    }
}
