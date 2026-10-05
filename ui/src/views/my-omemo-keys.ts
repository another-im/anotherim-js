import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { card, blockRow, settingsStyles } from './settings-rows.js';
import './trust-list.js';
import './sheet.js';

/**
 * "My OMEMO keys" (the account menu): this device's key and name, the
 * account's other devices with their trust and Remove, and the blind-trust
 * switch -- moved out of every chat's Encryption information window, where
 * they were the same list each time (the user, 2026-10-05: "Remove the
 * 'Your devices' - should be moved to Account info or separate button My
 * OMEMO keys in account menu"). Account details keeps its Encryption card
 * too. Devices no list names any more are not shown; "Clear inactive
 * devices" deletes their keys (trust-list.ts).
 */
@customElement('aim-my-omemo-keys')
export class AimMyOmemoKeys extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    override render() {
        return html`<aim-sheet heading=${t('My OMEMO keys')}>
            ${card(
                { title: this.acc, cls: 'my-keys', desc: t("This device's OMEMO key, the account's other devices, and how far each is trusted.") },
                [blockRow(html`<aim-trust-list .store=${this.store} .acc=${this.acc} .jid=${this.acc} own removable></aim-trust-list>`)],
            )}
        </aim-sheet>`;
    }
}

registerSheet('my-omemo-keys', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-my-omemo-keys .store=${store} .acc=${acc}></aim-my-omemo-keys>`;
});

contribute('account', 90, ({ acc }, store) => [
    {
        label: t('My OMEMO keys'),
        icon: 'fingerprint',
        run: () => store.ui.open('my-omemo-keys', { acc }),
    },
]);

declare global {
    interface HTMLElementTagNameMap {
        'aim-my-omemo-keys': AimMyOmemoKeys;
    }
}
