import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t, tc } from '../i18n/index.js';
import { buildProtocols, goneLine } from '../state/build-protocols.js';
import { personNameOf } from '../state/person-name.js';
import { missingFeatures, needsAppText } from '../state/requires.js';
import type { Store } from '../state/store.js';
import { gateStyles, registerComposerGate } from './composer-gates.js';
import { sharedStyles } from './shared-styles.js';

// A channel that requires what this app lacks: why, in the composer's place.
registerComposerGate(({ store, acc, chat }) => {
    const lacks = missingFeatures(store, acc, chat);
    return lacks.length
        ? html`<div class="composer-gate needs-gate" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${needsAppText(buildProtocols(store).shut('olm') ? lacks : [])}</div>`
        : null;
});

// A chat sealed with what this build has not (state/build-protocols.ts `gone`): read, not written.
registerComposerGate(({ store, acc, chat }) => (buildProtocols(store).gone(acc, chat.jid) ? html`<aim-gone-gate .store=${store} .acc=${acc} .jid=${chat.jid}></aim-gone-gate>` : null));

/** The line, with the way to Megolm's switch where that is off; for an OMEMO chat the way on, which is the user's alone: unencrypted from now on, asked first. */
@customElement('aim-gone-gate')
export class AimGoneGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            .why {
                flex: 1;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    override render() {
        const p = buildProtocols(this.store).gone(this.acc, this.jid);
        if (!p) return nothing;
        return html`<span class="why" role="status">${goneLine(this.store, p)}</span>${p === 'olm' && buildProtocols(this.store).off(p) ? html`<button type="button" class="btn btn--quiet to-settings" @click=${() => this.store.ui.open('preferences', { section: 'expert' })}>${tc('settings', 'Advanced settings')}</button>` : nothing}${p === 'omemo' ? html`<button type="button" class="btn btn--quiet plain" @click=${this.#plain}>${t('No encryption')}</button>` : nothing}`;
    }

    #plain = async () => {
        const name = personNameOf(this.store, this.acc, this.jid);
        const ok = await this.store.ui.confirm({
            title: t('Disable encryption?'),
            text: t('Messages to {name} will be readable by the servers they pass through.', { name }),
            confirm: t('Disable encryption'),
            danger: true,
            safeFocus: true,
        });
        if (ok) buildProtocols(this.store).writePlain(this.acc, this.jid);
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-gone-gate': AimGoneGate;
    }
}
