import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { deltaChat, type ClassicMail } from '../state/deltachat.js';
import { reason } from '../state/reason.js';
import { sharedStyles } from './shared-styles.js';
import { actionRow, card, choiceRow, infoRow, noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import { fingerprintGroups } from './fingerprint.js';
import './deltachat-sheets.js';

/**
 * An account's Delta Chat, on its page (account-page.ts, slotted into the
 * account's fields beside its push): shown only while the account's server
 * has a Delta Chat gateway (`chatmail status`). The address, the key (Make
 * key while there is none; its backup code; Restore from another device),
 * Invite and Join, and the gateway's three settings (`chatmail prefs`):
 * classic email, contact requests from strangers, read receipts.
 */
@customElement('aim-deltachat-card')
export class AimDeltachatCard extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: block;
            }

            :host([hidden]) {
                display: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';

    @state() private rev = 0;
    @state() private making = false;
    @state() private error = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const dc = deltaChat(this.store);
        this.#off = dc.subscribe(() => this.rev++);
        dc.ensure(this.acc);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const dc = deltaChat(this.store);
        const acc = this.acc;
        const s = dc.status(acc);
        const on = !!s && dc.available(acc);
        this.hidden = !on;
        if (!s || !on) return nothing;
        const p = dc.prefs(acc);
        const here = s.key === 'ready' || s.key === 'unpublished';
        const open = (kind: string, props: Record<string, unknown> = {}) => this.store.ui.open(kind, { acc, ...props });
        return card({ title: 'Delta Chat', cls: 'deltachat' }, [
            infoRow({ label: t('Address'), value: acc, subtitle: t('Reachable from Delta Chat at this address.'), cls: 'dc-address' }),
            here
                ? infoRow({ label: t('Key'), value: fingerprintGroups(s.fpr).join(' '), mono: true, cls: 'dc-key' })
                : s.key === 'elsewhere'
                  ? noteRow(t('Your key is on another device.'), { cls: 'dc-elsewhere' })
                  : actionRow({
                        title: this.making ? t('Making a key…') : t('Make key'),
                        cls: 'dc-make-key',
                        disabled: this.making,
                        trailing: 'none',
                        onClick: () => void this.#makeKey(),
                    }),
            this.error ? noteRow(this.error, { error: true }) : nothing,
            here ? actionRow({ title: t('Key backup code'), subtitle: t('Shown only once.'), cls: 'dc-backup', onClick: () => open('deltachat-key', { mode: 'backup' }) }) : nothing,
            here ? nothing : actionRow({ title: t('Restore from another device'), cls: 'dc-restore', onClick: () => open('deltachat-key', { mode: 'restore' }) }),
            actionRow({ title: t('Invite to Delta Chat'), cls: 'dc-invite', disabled: s.key === 'elsewhere', onClick: () => open('deltachat-invite') }),
            actionRow({ title: t('Join a Delta Chat invite'), cls: 'dc-join', disabled: s.key === 'elsewhere', onClick: () => open('deltachat-join') }),
            p
                ? html`${choiceRow<ClassicMail>({
                      title: t('Classic email'),
                      name: 'dc-classic',
                      options: [
                          { label: t('None'), value: 'none' },
                          { label: t('From contacts'), value: 'contacts' },
                          { label: t('All'), value: 'all' },
                      ],
                      value: p.classic,
                      onPick: (classic) => void dc.setPrefs(acc, { classic }),
                  })}
                  ${toggleRow({
                      title: t('Contact requests from strangers'),
                      checked: p.strangers,
                      cls: 'dc-strangers',
                      onChange: (strangers) => void dc.setPrefs(acc, { strangers }),
                  })}
                  ${toggleRow({
                      title: t('Read receipts'),
                      subtitle: t('For messages that are not encrypted.'),
                      checked: p.mdn,
                      cls: 'dc-mdn',
                      onChange: (mdn) => void dc.setPrefs(acc, { mdn }),
                  })}`
                : nothing,
        ]);
    }

    async #makeKey() {
        this.making = true;
        this.error = '';
        try {
            await deltaChat(this.store).makeKey(this.acc);
        } catch (err) {
            this.error = reason(err);
        }
        this.making = false;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-deltachat-card': AimDeltachatCard;
    }
}
