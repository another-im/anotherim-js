import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { saveCancelled } from '../protocol/transport.js';
import type { Store } from '../state/store.js';
import { mailChats } from '../state/chatmail.js';
import { sealedKeys } from '../state/key-list.js';
import { backedUp, keyRefusal, notConnected, openPgp, type KeyedModule } from '../state/openpgp.js';
import { holdSecure } from '../state/screen-protect.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { noteRow, settingsStyles, toggleRow } from './settings-rows.js';
import './trust-list.js';

/**
 * What our own keys window (encryption-info.ts) has beside OMEMO's: the
 * account's switches for OpenPGP and Delta Chat, under "Blind trust new
 * devices", drawn where the library carries them, and with either on the
 * account's OpenPGP key in the same list as OMEMO's (trust-list.ts), another
 * key found on the account beside it.
 *
 * OpenPGP has one key for all of the user's devices, which OMEMO has not, so
 * one thing more: its backup code. Turning a switch on makes the key once and
 * shows its code, once; where another device has the key, its code is asked
 * for in the app's own prompt. The code lives in this element while it shows
 * and nowhere else: no log, no notice, no toast carries it, and screenshots
 * are off meanwhile where the platform can (state/screen-protect.ts).
 */
@customElement('aim-openpgp-own')
export class AimOpenpgpOwn extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        settingsStyles,
        css`
            :host {
                display: grid;
                gap: 12px;
            }

            :host([hidden]) {
                display: none;
            }

            .row.toggle,
            .row.note {
                padding-inline: 0;
            }

            .what {
                margin: 0;
            }

            .code {
                margin: 0;
                padding: 12px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-family: var(--font-mono);
                line-height: 1.6;
                text-align: center;
                user-select: text;
                -webkit-user-select: text;
            }

            .code span {
                display: inline-block;
                margin: 0 0.3em;
            }

            .buttons {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                justify-content: flex-end;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Opened because one of the two was just turned on elsewhere: the key is seen to at once. */
    @property({ type: Boolean }) setup = false;

    @state() private code = '';
    @state() private error = '';
    @state() private busy = false;
    /** libtacky refused to make a key since another device has one: `ox status` may still say none (the server lists no key here yet). */
    @state() private away = false;

    @state() private rev = 0;

    #off: (() => void) | undefined;
    /** The window protected from screenshots while the code is on it. */
    #secure: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // Tells of OpenPGP's changes too.
        this.#off = mailChats(this.store).subscribe(() => this.rev++);
        mailChats(this.store).retry(this.acc);
        if (this.setup) void this.#begin();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#forgetCode();
    }

    override render() {
        void this.rev;
        const { store, acc } = this;
        const pgp = openPgp(store);
        const has = { openpgp: pgp.built('openpgp'), chatmail: pgp.built('chatmail') };
        this.hidden = !acc || (!has.openpgp && !has.chatmail) || !pgp.switchesKnown(acc);
        if (this.hidden) return nothing;
        const mail = mailChats(store);
        return html`${has.openpgp
                ? toggleRow({
                      title: t('OpenPGP'),
                      subtitle: t('For contacts whose app has it'),
                      cls: 'openpgp-enabled',
                      checked: pgp.on(acc, 'openpgp'),
                      onChange: (v) => this.#set('openpgp', v),
                  })
                : nothing}
            ${has.chatmail
                ? toggleRow({
                      title: t('Delta Chat (experimental)'),
                      subtitle: t('Write to people who use Delta Chat'),
                      cls: 'chatmail-enabled',
                      checked: mail.on(acc),
                      onChange: (v) => this.#set('chatmail', v),
                  })
                : nothing}
            ${mail.unreachable(acc) ? noteRow(t("Your server can't reach Delta Chat."), { cls: 'no-gateway', error: true }) : nothing}
            ${mail.on(acc) ? noteRow(t('An older app of yours may still write to them unencrypted.'), { cls: 'older-apps' }) : nothing}
            ${pgp.keyed(acc) ? this.#key() : nothing}`;
    }

    #key() {
        const { store, acc } = this;
        const s = openPgp(store).status(acc);
        if (this.code) return this.#code();
        const here = s?.state === 'ready' || s?.state === 'unpublished';
        const elsewhere = !here && (s?.state === 'elsewhere' || this.away);
        return html`${s
                ? here
                    ? html`<aim-trust-list class="pgp" .store=${store} .acc=${acc} .jid=${acc} .list=${sealedKeys(store, acc, acc)} own headed .ownControls=${false}></aim-trust-list>`
                    : html`<p class="what no-key">${elsewhere ? t('Your OpenPGP key is on another device.') : t('No OpenPGP key yet.')}</p>`
                : nothing}
            ${this.error ? noteRow(this.error, { cls: 'pgp-error', error: true }) : nothing}
            <div class="buttons">
                ${here
                    ? html`<button type="button" class="btn btn--quiet backup" ?disabled=${this.busy} @click=${() => void this.#askNewCode()}>${t('Backup code…')}</button>`
                    : elsewhere
                      ? html`<button type="button" class="btn btn--quiet fresh" ?disabled=${this.busy} @click=${() => void this.#fresh()}>${t('Make a new key…')}</button>
                            <button type="button" class="btn enter-code" ?disabled=${this.busy} @click=${() => void this.#restore()}>${t('Enter the backup code…')}</button>`
                      : s && !this.busy
                        ? html`<button type="button" class="btn make-key" @click=${() => void this.#begin()}>${t('Make a key')}</button>`
                        : nothing}
            </div>`;
    }

    #code() {
        return html`<p class="what">${t('This code brings your OpenPGP key to a new device and opens messages encrypted to it. Keep it safe.')}</p>
            <p class="code" aria-label=${t('Backup code')}>${this.code.split('-').map((g) => html`<span>${g}</span> `)}</p>
            <div class="buttons">
                <button type="button" class="btn btn--quiet copy" @click=${() => void this.store.ui.copySecret(this.code)}>${t('Copy')}</button>
                <button type="button" class="btn btn--quiet save" @click=${() => void this.#save()}>${t('Save')}</button>
                <button type="button" class="btn saved" @click=${() => this.#forgetCode()}>${t('I have saved it')}</button>
            </div>`;
    }

    #set(module: KeyedModule, on: boolean): void {
        const pgp = openPgp(this.store);
        pgp.setOn(this.acc, module, on);
        this.error = '';
        if (on) void this.#begin();
        else if (!pgp.keyed(this.acc)) this.#forgetCode();
    }

    /** The key made and its code shown, or found on another device; one that is here already stays as it is. */
    async #begin(fresh = false): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        let elsewhere = false;
        let had = false;
        try {
            const s = await this.store.api.wire.ox.status({ acc: this.acc });
            had = s.state === 'ready' || s.state === 'unpublished';
            elsewhere = s.state === 'elsewhere' && !fresh;
            // A key this device had already may have its code in the user's drawer, made on
            // another device: a new one would end it, so that is only ever asked for.
            if (!elsewhere && s.state !== 'ready') await openPgp(this.store).ensure(this.acc, fresh);
            if (!elsewhere && (!had || fresh)) await this.#newCode();
        } catch (err) {
            // Another device has the key, or may have one: libtacky says so for both.
            if (/another device/i.test(err instanceof Error ? err.message : '')) elsewhere = true;
            // Offline with the key here: libtacky publishes it once connected.
            else if (!had || fresh || !notConnected(err)) this.error = keyRefusal(err);
        } finally {
            this.busy = false;
        }
        this.away = elsewhere;
        if (elsewhere && this.isConnected) void this.#restore();
    }

    async #newCode(): Promise<void> {
        const code = await openPgp(this.store).backup(this.acc);
        if (!openPgp(this.store).keyed(this.acc)) return;
        if (!this.isConnected) {
            // The window closed meanwhile: the server's backup opens with a code nobody saw.
            this.store.ui.toast(t('Your new backup code was not shown. Make another in My keys.'), 8000);
            return;
        }
        this.#secure ??= holdSecure();
        this.code = code;
    }

    #forgetCode(): void {
        if (!this.code) return;
        this.code = '';
        this.#secure?.();
        this.#secure = undefined;
    }

    async #askNewCode(): Promise<void> {
        const ok = await this.store.ui.confirm({ title: t('Make a new backup code?'), text: t('An older code stops working.'), confirm: t('Make a code') });
        if (!ok) return;
        this.busy = true;
        this.error = '';
        try {
            await this.#newCode();
        } catch (err) {
            this.error = keyRefusal(err);
        } finally {
            this.busy = false;
        }
    }

    async #save(): Promise<void> {
        try {
            const where = await this.store.saveBytes('another-im-openpgp-code.txt', new TextEncoder().encode(`${this.acc}\n${this.code}\n`), 'text/plain');
            if (where) this.store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
        } catch (err) {
            // Said, or "I have saved it" loses the code for good; a save dialog put away is no failure.
            if (!saveCancelled(err)) this.store.ui.toast(t('Could not save the file.'), 5000);
        }
    }

    /** The key taken over with its code; a wrong one is said, and asked again when the user wants. */
    async #restore(): Promise<void> {
        const code = await this.store.ui.prompt({
            title: t('Enter the backup code'),
            text: t('Your OpenPGP key is on another device. Its code brings it here.'),
            label: t('Backup code'),
            placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX',
            confirm: t('Use this key'),
            required: true,
        });
        if (!code?.trim()) return;
        this.busy = true;
        this.error = '';
        try {
            await openPgp(this.store).restore(this.acc, code.trim());
        } catch (err) {
            this.error = keyRefusal(err);
        } finally {
            this.busy = false;
        }
    }

    /** The code is lost: another key, once the user knows what that costs. */
    async #fresh(): Promise<void> {
        // The new key's backup takes the place of the one there (`#begin`).
        this.busy = true;
        const ends = await backedUp(this.store, this.acc);
        this.busy = false;
        if (!this.isConnected) return;
        const ok = await this.store.ui.confirm({
            title: t('Make a new key?'),
            text: ends ? t('Older OpenPGP messages stay unreadable here, and the earlier backup code stops working.') : t('Older OpenPGP messages stay unreadable on this device.'),
            confirm: t('Make a new key'),
            danger: true,
            safeFocus: true,
        });
        if (ok) void this.#begin(true);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-openpgp-own': AimOpenpgpOwn;
    }
}
