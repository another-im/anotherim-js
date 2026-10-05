import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Tag, TagFilter } from '../protocol/generated/api.js';
import { errorText } from '../state/observable.js';
import type { Store } from '../state/store.js';
import { filterSummary, tags } from '../state/tags.js';
import { contribute } from './menus.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { blockRow, card, choiceRow, fieldRow, noteRow, settingsStyles } from './settings-rows.js';
import './sheet.js';

/*
 * The chat list's tags, edited (libtacky's tags.tcl): the list of the
 * user's own tags, and the form one is made or changed with. The built-in
 * tags are fixed and not listed. A tag is its name and a few filters, each
 * optional and all of them required to hold; the form draws one control per
 * filter and sends the filter whole, as `tags set` takes it.
 */

const sheetCss = css`
    /* The box is the <aim-sheet> inside, which is fixed to the window. */
    :host {
        display: contents;
    }

    aim-sheet {
        --sheet-width: 520px;
        --sheet-body: var(--background);
    }

    .row.tag {
        display: flex;
        align-items: center;
        gap: 8px;
    }

    .row.tag .text {
        flex: 1 1 auto;
        min-width: 0;
        display: grid;
        gap: 2px;
    }

    /* Blocks of their own, so the ellipsis applies at all. */
    .row.tag .title,
    .row.tag .sub {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .row.tag .btn {
        flex: 0 0 auto;
        padding: 6px 10px;
    }

    .row.tag .remove {
        color: var(--negative);
    }

    .accounts {
        display: grid;
        gap: 8px;
    }

    .accounts label {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        overflow-wrap: anywhere;
    }

    .accounts input {
        flex: 0 0 auto;
        accent-color: var(--accent);
    }
`;

/** The list of the user's own tags, with a way to each one's form and to a new one. */
@customElement('aim-tags-sheet')
export class AimTagsSheet extends LitElement {
    static override styles = [sharedStyles, settingsStyles, sheetCss];

    @property({ attribute: false }) store!: Store;

    /** The backend's words for a removal it refused. */
    @state() private error = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = tags(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const custom = tags(this.store).list.filter((tag) => !tag.builtin);
        const accounts = this.store.state.accounts;
        return html`<aim-sheet heading=${t('Tags')}>
            <div class="settings">
                ${card(
                    {
                        title: t('Your tags'),
                        desc: t('A tag narrows the chat list to the chats that fit all of its filters, across every account.'),
                        cls: 'custom-tags',
                    },
                    [
                        ...(custom.length ? custom.map((tag) => this.#row(tag, accounts)) : [noteRow(t('No tags of your own yet.'))]),
                        this.error ? noteRow(this.error, { error: true }) : nothing,
                    ],
                )}
            </div>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Close')}</button>
            <button slot="actions" class="btn new-tag" @click=${() => this.store.ui.open('tag-editor', {})}>${t('New tag…')}</button>
        </aim-sheet>`;
    }

    #row(tag: Tag, accounts: readonly string[]) {
        return html`<div class="row tag" data-tag=${tag.id}>
            <span class="text">
                <span class="title">${tag.name}</span>
                <span class="sub">${filterSummary(tag.filter, accounts)}</span>
            </span>
            <button class="btn btn--quiet edit" @click=${() => this.store.ui.open('tag-editor', { id: tag.id })}>${t('Edit')}</button>
            <button class="btn btn--quiet remove" @click=${() => void this.#remove(tag)}>${t('Remove')}</button>
        </div>`;
    }

    async #remove(tag: Tag) {
        const ok = await this.store.ui.confirm({
            title: t('Remove tag'),
            text: t('Remove the tag "{name}"? The chats in it are not touched.', { name: tag.name }),
            confirm: t('Remove'),
            danger: true,
        });
        if (!ok) return;
        this.error = '';
        try {
            await tags(this.store).remove(tag.id);
        } catch (err) {
            this.error = errorText(err);
        }
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

type Either = '' | 'yes' | 'no';

function either(v: boolean | undefined): Either {
    return v === true ? 'yes' : v === false ? 'no' : '';
}

/**
 * The form a tag is made or changed with. Each control is one filter, and
 * "Any" leaves the filter out; a key the backend does not know is not sent,
 * since `tags set` refuses one.
 */
@customElement('aim-tag-editor-sheet')
export class AimTagEditorSheet extends LitElement {
    static override styles = [sharedStyles, settingsStyles, sheetCss];

    @property({ attribute: false }) store!: Store;

    /** The tag to change; "" to make one. */
    @property({ type: String }) tagId = '';

    @state() private name = '';
    @state() private kind: '' | 'chat' | 'muc' = '';
    @state() private unread: Either = '';
    @state() private muted: Either = '';
    @state() private pattern = '';
    @state() private groups = '';
    @state() private accounts: string[] = [];
    @state() private busy = false;
    @state() private error = '';

    override connectedCallback() {
        super.connectedCallback();
        const tag = this.tagId ? tags(this.store).list.find((x) => x.id === this.tagId) : undefined;
        if (!tag) return;
        const f = tag.filter;
        this.name = tag.name;
        this.kind = f.kind === 'chat' || f.kind === 'muc' ? f.kind : '';
        this.unread = either(f.unread);
        this.muted = either(f.muted);
        this.pattern = f.jid ?? '';
        this.groups = (f.groups ?? []).join(', ');
        this.accounts = [...(f.accounts ?? [])];
    }

    /** The filter the controls describe, with only the keys that narrow anything. */
    filter(): TagFilter {
        const f: TagFilter = {};
        if (this.kind) f.kind = this.kind;
        if (this.unread) f.unread = this.unread === 'yes';
        if (this.muted) f.muted = this.muted === 'yes';
        const jid = this.pattern.trim();
        if (jid) f.jid = jid;
        const groups = [...new Set(this.groups.split(',').map((g) => g.trim()).filter(Boolean))];
        if (groups.length) f.groups = groups;
        if (this.accounts.length) f.accounts = [...this.accounts];
        return f;
    }

    override render() {
        const multi = this.store.state.accounts.length > 1;
        const any = t('Any');
        return html`<aim-sheet heading=${this.tagId ? t('Edit tag') : t('New tag')}>
            <form id="tag-editor" class="settings" @submit=${this.#save}>
                ${card({ title: t('Tag'), cls: 'tag-name' }, [
                    fieldRow({
                        label: t('Name'),
                        htmlFor: 'tag-name',
                        control: html`<input
                            id="tag-name"
                            type="text"
                            autofocus
                            autocomplete="off"
                            .value=${this.name}
                            @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                ])}
                ${card({ title: t('Filters'), desc: t('A chat is shown under the tag when it fits every filter set here.'), cls: 'tag-filters' }, [
                    choiceRow({
                        title: t('Kind'),
                        name: 'tag-kind',
                        options: [
                            { label: any, value: '' },
                            { label: t('Private chats'), value: 'chat' },
                            { label: t('Group chats'), value: 'muc' },
                        ],
                        value: this.kind,
                        onPick: (v) => (this.kind = v as '' | 'chat' | 'muc'),
                    }),
                    choiceRow<Either>({
                        title: t('Unread'),
                        name: 'tag-unread',
                        options: [
                            { label: any, value: '' },
                            { label: t('Unread only'), value: 'yes' },
                            { label: t('Read only'), value: 'no' },
                        ],
                        value: this.unread,
                        onPick: (v) => (this.unread = v),
                    }),
                    choiceRow<Either>({
                        title: t('Notifications'),
                        name: 'tag-muted',
                        options: [
                            { label: any, value: '' },
                            { label: t('Muted'), value: 'yes' },
                            { label: t('Not muted'), value: 'no' },
                        ],
                        value: this.muted,
                        onPick: (v) => (this.muted = v),
                    }),
                    fieldRow({
                        label: t('Address pattern'),
                        htmlFor: 'tag-jid',
                        hint: t('Matched against the chat address, ignoring case: * stands for any run of characters, ? for any one.'),
                        control: html`<input
                            id="tag-jid"
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            placeholder="*@example.com"
                            .value=${this.pattern}
                            @input=${(e: Event) => (this.pattern = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                    fieldRow({
                        label: t('Roster groups'),
                        htmlFor: 'tag-groups',
                        hint: t('Separated by commas; a contact in any one of them fits.'),
                        control: html`<input
                            id="tag-groups"
                            type="text"
                            autocomplete="off"
                            .value=${this.groups}
                            @input=${(e: Event) => (this.groups = (e.target as HTMLInputElement).value)}
                        />`,
                    }),
                ])}
                ${multi
                    ? card({ title: t('Accounts'), desc: t('None ticked: chats of every account.'), cls: 'tag-accounts' }, [
                          blockRow(
                              html`<div class="accounts">
                                  ${this.store.state.accounts.map(
                                      (acc) => html`<label>
                                          <input
                                              type="checkbox"
                                              data-acc=${acc}
                                              .checked=${this.accounts.includes(acc)}
                                              @change=${(e: Event) => this.#tick(acc, (e.target as HTMLInputElement).checked)}
                                          />
                                          ${acc}
                                      </label>`,
                                  )}
                              </div>`,
                          ),
                      ])
                    : nothing}
                ${this.error ? html`<p class="row note error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn save" form="tag-editor" type="submit" ?disabled=${this.busy || !this.name.trim()}>
                ${t('Save')}
            </button>
        </aim-sheet>`;
    }

    #tick(acc: string, on: boolean) {
        this.accounts = on ? [...new Set([...this.accounts, acc])] : this.accounts.filter((a) => a !== acc);
    }

    #save = async (e: Event) => {
        e.preventDefault();
        const name = this.name.trim();
        if (!name || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await tags(this.store).save({ ...(this.tagId ? { id: this.tagId } : {}), name, filter: this.filter() });
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('tags', (_props, { store }) => html`<aim-tags-sheet .store=${store}></aim-tags-sheet>`);

registerSheet('tag-editor', (props, { store }) => {
    const id = typeof props.id === 'string' ? props.id : '';
    return html`<aim-tag-editor-sheet .store=${store} .tagId=${id}></aim-tag-editor-sheet>`;
});

// The tags' own page, after Join room... on the list's menu.
contribute('app', 115, (_ctx, store) => [{ label: t('Tags…'), icon: 'tag', run: () => store.ui.open('tags') }]);

declare global {
    interface HTMLElementTagNameMap {
        'aim-tags-sheet': AimTagsSheet;
        'aim-tag-editor-sheet': AimTagEditorSheet;
    }
}
