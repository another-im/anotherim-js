import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { registerDialogMeta } from '../state/dialogs.js';
import type { Store } from '../state/store.js';
import { workspaceSync } from '../state/workspace-sync.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';

// Drawn by the shell, as the new-device question is (new-device-prompt.ts).
registerDialogMeta('workspace-sync', { surfaces: ['modal'] });

/**
 * "Sync workspaces with this account?", of an account added while there are
 * workspaces here (state/workspace-sync.ts). It comes once nothing else is
 * open, what a sign-in opens included, and what opens later goes over it.
 * Closed without an answer, it is asked again at the next start.
 */
@customElement('aim-workspace-sync-prompt')
export class AimWorkspaceSyncPrompt extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** The shell has a sign-in up. */
    @property({ type: Boolean }) hold = false;

    @state() private rev = 0;

    /** The account whose question is up: it stays while others come over it. */
    #shown = '';
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.rev++;
        this.#off.push(
            workspaceSync(this.store).subscribe(bump),
            this.store.ui.subscribe(() => {
                if (workspaceSync(this.store).asking && !this.#shown) bump();
            }),
        );
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    override render() {
        void this.rev;
        const share = workspaceSync(this.store);
        const acc = share.asking;
        const { sheets, dialog, menu } = this.store.ui.state;
        if (acc !== this.#shown) this.#shown = acc && !this.hold && !sheets.length && !dialog && !menu ? acc : '';
        if (!acc || !this.#shown) return nothing;
        return html`<aim-sheet data-sheet="workspace-sync" unasked=${acc} heading=${t('Sync workspaces with this account?')} @close=${() => share.later(acc)}>
            <p>${t('Your workspaces will be on every device of {jid}, and its workspaces here.', { jid: acc })}</p>
            <button slot="actions" type="button" class="btn btn--quiet dont-sync" @click=${() => share.set(acc, false)}>${t("Don't sync")}</button>
            <button slot="actions" type="button" class="btn sync" @click=${() => share.set(acc, true)}>${t('Sync')}</button>
        </aim-sheet>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-workspace-sync-prompt': AimWorkspaceSyncPrompt;
    }
}
