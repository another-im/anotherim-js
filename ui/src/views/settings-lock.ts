import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { GATE_SHEET, settingsGate, type SettingsGate } from '../state/settings-gate.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import type { Store } from '../state/store.js';
import { gateCardStyles } from './gate-card-styles.js';
import { icon } from './icon.js';
import { PinWait } from './pin-wait.js';
import { sharedStyles } from './shared-styles.js';
import { registerDialog, type SheetContext, type SheetRenderer } from './sheets/registry.js';
import './pin-pad.js';
import './sheet.js';

/**
 * Settings' gate as it asks (state/settings-gate.ts): the keypad, the
 * fingerprint's prompt over it once by itself where that is on, "Forgot
 * PIN?" as in Change PIN. Drawn in a sheet's body or a settings page; what
 * is behind the gate is drawn by whoever stands on it, once it is passed.
 */
@customElement('aim-settings-lock')
export class AimSettingsLock extends LitElement {
    static override styles = [
        sharedStyles,
        gateCardStyles,
        css`
            :host {
                display: grid;
                gap: 12px;
                justify-items: center;
                padding: 12px 0;
            }

            h3 {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 0;
                font-size: var(--font-size-large);
            }

            .more button {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                min-height: 36px;
            }

            .more .bio {
                text-decoration: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #control!: StorageControl;
    #gate!: SettingsGate;
    #off: (() => void)[] = [];
    #wait = new PinWait(this);
    /** The fingerprint's prompt was put up by itself since this came into sight. */
    #prompted = false;

    #look = () => {
        if (document.visibilityState === 'hidden') this.#prompted = false;
        else this.#prompt();
    };

    override connectedCallback() {
        super.connectedCallback();
        this.#control = storageControl(this.store);
        this.#gate = settingsGate(this.store);
        this.#control.clearPinError();
        this.#off = [this.#control.subscribe(() => this.rev++), this.#gate.hold()];
        document.addEventListener('visibilitychange', this.#look);
        this.#prompt();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        document.removeEventListener('visibilitychange', this.#look);
        this.#prompted = false;
    }

    #prompt() {
        if (this.#prompted || !this.isConnected || document.visibilityState === 'hidden' || !this.#control.pinState.biometrics) return;
        this.#prompted = true;
        void this.#check('');
    }

    async #check(pin: string) {
        // Gone meanwhile, or the app left: an answer that comes late opens nothing.
        if ((await this.#control.checkOwner(pin)) && this.isConnected && document.visibilityState !== 'hidden') this.#gate.pass();
    }

    override render() {
        void this.rev;
        const c = this.#control;
        const pin = c.pinState;
        const wait = this.#wait.line(c);
        return html`<h3>${icon('lock', 20)}${t('Enter your PIN')}</h3>
            <aim-pin-pad
                .min=${pin.min}
                .max=${pin.max}
                ?disabled=${!!wait || c.pinTrying}
                .error=${c.pinError}
                .hint=${wait || (c.pinTrying ? t('Checking…') : '')}
                @pin-typing=${() => c.clearPinError()}
                @pin-entered=${(e: CustomEvent<{ pin: string }>) => void this.#check(e.detail.pin)}
            ></aim-pin-pad>
            ${pin.biometrics
                ? html`<div class="more">
                      <button type="button" class="bio" ?disabled=${c.bioTrying || c.pinTrying} @click=${() => void this.#check('')}>
                          ${icon('fingerprint', 20)}${t('Use fingerprint')}
                      </button>
                      <button type="button" class="forgot" @click=${() => this.store.ui.open('app-pin', { mode: 'forgot' })}>${t('Forgot PIN?')}</button>
                  </div>`
                : nothing}`;
    }
}

/** The gate as a sheet of its own, for an act or a card (`SettingsGate.ask`). */
registerDialog(
    GATE_SHEET,
    { surfaces: ['modal'], width: '380px' },
    (_props, { store }) => html`<aim-sheet data-sheet=${GATE_SHEET} heading=${t("Confirm it's you")}><aim-settings-lock .store=${store}></aim-settings-lock></aim-sheet>`,
);

/** What stands behind the gate, or the gate in its place. In the light DOM: a dialog drawn through it is styled and found as before. */
@customElement('aim-behind-gate')
export class AimBehindGate extends LitElement {
    @property({ attribute: false }) store!: Store;
    @property({ type: String }) heading = '';
    @property({ type: Boolean }) inline = false;
    @property({ attribute: false }) content: () => TemplateResult = () => html``;

    /** Puts the dialog away while the gate stands in its place. */
    @property({ attribute: false }) close: () => void = () => undefined;

    @state() private rev = 0;

    #off: (() => void)[] = [];

    protected override createRenderRoot() {
        return this;
    }

    override connectedCallback() {
        super.connectedCallback();
        this.style.display = 'contents';
        const gate = settingsGate(this.store);
        this.#off = [gate.subscribe(() => this.rev++), gate.hold()];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override render() {
        void this.rev;
        if (!settingsGate(this.store).locked) return this.content();
        return html`<aim-sheet
            data-sheet=${GATE_SHEET}
            heading=${this.heading}
            ?inline=${this.inline}
            @close=${(e: Event) => {
                e.stopPropagation();
                this.close();
            }}
        >
            <aim-settings-lock .store=${this.store}></aim-settings-lock>
        </aim-sheet>`;
    }
}

/**
 * A dialog's renderer behind the gate: `registerDialog(kind, meta,
 * behindGate(render, heading))` is all a dialog needs, whoever opens it.
 * `when` says which of its openings are (all, by default). Where no PIN can
 * be set (a browser, the desktop) it is the renderer as it was.
 */
export function behindGate(
    render: SheetRenderer,
    heading: () => string,
    when: (props: Record<string, unknown>, store: Store) => boolean = () => true,
): SheetRenderer {
    return (props: Record<string, unknown>, ctx: SheetContext) =>
        storageControl(ctx.store).pinShell && when(props, ctx.store)
            ? html`<aim-behind-gate .store=${ctx.store} .heading=${heading()} ?inline=${ctx.mode === 'attached'} .content=${() => render(props, ctx)} .close=${ctx.close}></aim-behind-gate>`
            : render(props, ctx);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-settings-lock': AimSettingsLock;
        'aim-behind-gate': AimBehindGate;
    }
}
