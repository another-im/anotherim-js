import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { GatewayResolution } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { startResolved } from '../state/gateways.js';
import { PeopleFinder, type PeopleState, type PersonHit } from '../state/people.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './avatar.js';
import './sheet.js';
import { askContactName } from '../state/contact-name.js';

/**
 * "Find people", from the Contacts window and the pencil's menu: the server's
 * people directory, searched. The user, 2026-10-21, on the sheet that also
 * held every transport: "i have no idea what is it, what people we looking
 * for", and "imagine this is Estonian state messenger. I am Toomas Akkerman
 * and my friend is Riho Moisaar. I am queuing his name or his number or his
 * isikukood and the server returns a contact." So it is one thing again:
 *
 *   one line saying what it searches -- the people on the server who chose
 *   to be listed, by name, phone number or personal code;
 *   one field and Search: the text goes into the directory's form by its
 *   shape (state/people.ts `directoryAnswers`);
 *   whom it answered, a row each (picture, name, address) with Open chat
 *   and Add;
 *   with no directory on the server, a short paragraph saying what one is,
 *   that this server has none and that anyone can still be added by their
 *   address, with Add contact… (#45).
 *
 * Adding someone through a transport is Add contact's (add-contact-sheet.ts);
 * linking one is Service discovery's (sheets/disco-browser.ts). docs/discovery.md.
 */
@customElement('aim-find-people-sheet')
export class AimFindPeopleSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .intro {
                margin: 0 0 10px;
            }

            form.find {
                margin-bottom: 6px;
            }

            .caption,
            .error {
                margin: 8px 0 0;
            }

            .none-actions {
                margin-top: 12px;
            }

            .hit {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 0;
            }

            .hit .btn {
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private people!: PeopleState;

    @state() private text = '';

    #finder: PeopleFinder | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#finder = new PeopleFinder(this.store, this.acc);
        this.people = this.#finder.state;
        this.#finder.subscribe((s) => (this.people = s));
        this.#finder.refreshServices();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#finder?.dispose();
    }

    override render() {
        return html`<aim-sheet heading=${t('Find people')}>${this.#body()}</aim-sheet>`;
    }

    #body() {
        const p = this.people;
        const dirs = this.#finder!.directories;
        if (!dirs.length) {
            return p.servicesKnown ? this.#none() : html`<p class="caption busy">${t('Looking for the people directory…')}</p>`;
        }
        return html`<p class="caption intro">
                ${t('People on {domain} who chose to be listed: search by name, phone number or personal code.', { domain: domainOf(this.acc) })}
            </p>
            <form class="find row-inline" @submit=${this.#submit}>
                <input
                    id="find-text"
                    type="search"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${t('Name, phone number or personal code')}
                    aria-label=${t('Name, phone number or personal code')}
                    .value=${this.text}
                    @input=${(e: Event) => (this.text = (e.target as HTMLInputElement).value)}
                />
                <button class="btn search" type="submit" ?disabled=${!this.text.trim()}>${t('Search')}</button>
            </form>
            ${this.#found(p)}`;
    }

    /**
     * No directory on the server: what one is, that this server has none,
     * and the way that is left -- an address, through Add contact (#45, bmt:
     * "There is no search field, no explanation of what Find people or the
     * people directory is, and no hint where else to look for someone").
     */
    #none() {
        return html`<p class="caption none">
                ${t(
                    'The people directory is a list on your server of the people who chose to be found by name, phone number or personal code. {domain} has none, but you can still add anyone by their address.',
                    { domain: domainOf(this.acc) },
                )}
            </p>
            <div class="none-actions">
                <button type="button" class="btn add-contact" @click=${() => this.#addContact()}>${t('Add contact…')}</button>
            </div>`;
    }

    /** Add contact for this account, in this sheet's place. */
    #addContact() {
        this.#close();
        this.store.ui.open('add-contact', { acc: this.acc });
    }

    /** Whom the directory answered with, or why not; nothing before a search. */
    #found(p: PeopleState) {
        if (!p.query) return nothing;
        if (p.busy) return html`<p class="caption busy">${t('Searching…')}</p>`;
        if (p.hits.length) return html`<ul class="rows hits">${p.hits.map((h) => this.#hit(h))}</ul>`;
        if (p.error) return html`<p class="error">${p.error}</p>`;
        return html`<p class="caption nobody">${t('Nobody found.')}</p>`;
    }

    /** Someone found: picture, name over address, Open chat and Add. */
    #hit(h: PersonHit) {
        const title = h.name || h.jid;
        return html`<li class="hit" data-jid=${h.jid}>
            <aim-avatar .acc=${this.acc} .jid=${h.jid} .name=${title}></aim-avatar>
            <span class="two">
                <span class="l1">${title}</span>
                ${title !== h.jid ? html`<span class="l2">${h.jid}</span>` : nothing}
            </span>
            <button class="btn btn--quiet open-chat" @click=${() => void this.#start(h, false)}>${t('Open chat')}</button>
            <button class="btn add" @click=${() => void this.#start(h, true)}>${t('Add')}</button>
        </li>`;
    }

    #submit = (e: Event) => {
        e.preventDefault();
        this.#finder?.search(this.text);
    };

    /** A chat to open; with `add`, a contact first, named as the directory names them. */
    async #start(h: PersonHit, add: boolean) {
        const r: GatewayResolution = { kind: 'xmpp', jid: h.jid, gateway: '', label: h.name || h.jid, ok: true, error: '' };
        // The directory's name is the one they listed themselves under:
        // offered, never copied unasked (state/contact-name.ts); a cancel
        // leaves the sheet as it was.
        const name = add && h.name.trim() ? await askContactName(this.store, { acc: this.acc, jid: h.jid, name: h.name }) : '';
        if (name === null) return;
        void startResolved(this.store, this.acc, r, { name, add }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.#close();
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** The account's own server, for the line on top. */
function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

registerDialog('find-people', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-find-people-sheet .store=${store} .acc=${acc}></aim-find-people-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-find-people-sheet': AimFindPeopleSheet;
    }
}
