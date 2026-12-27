import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { answerable, askable, askerKind, askerName, captchas, type CaptchaChallenge } from '../state/captcha.js';
import { displayFormCache, formComplete } from '../state/forms.js';
import type { AimDataForm } from './data-form.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './data-form.js';
import './sheet.js';

/**
 * A XEP-0158 CAPTCHA (state/captcha.ts): a room on our join, our own
 * server holding a stanza of ours ("Verify for <server>", which no Try
 * again re-joins), or someone else, asks us to read a picture. The room's:
 * "Verify to join <room>", its form drawn as any data form (the picture
 * inline, the answer box; libtacky's proof of work, had it failed, left
 * out), Submit and Cancel.
 * Anyone else's says who asks and that it may be a trick, and Cancel has
 * the focus.
 *
 * A refused answer says so; the room's challenge is spent then, and Try
 * again joins again for a new one, which this dialog then shows. So does a
 * form with nothing left to answer once the proof of work is out (libtacky
 * could not complete it): it says so, with Try again and Cancel, rather
 * than an empty form whose Submit the room refuses. Accepted,
 * cancelled, joined anyway or expired: the challenge goes and so does the
 * dialog. Esc and the scrim only put it away: the room's line over the
 * composer (views/room-gate.ts) brings it back while the join waits.
 */
@customElement('aim-captcha-sheet')
export class AimCaptchaSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .note {
                margin: 0 0 10px;
            }

            .caution {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .refused {
                margin: 0 0 10px;
                color: var(--negative);
            }

            .refused small {
                display: block;
                color: var(--text-dim);
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The asker's bare JID (state/captcha.ts `key`). */
    @property({ type: String }) key = '';

    @state() private challenge: CaptchaChallenge | undefined;

    @state() private incomplete = false;

    /** Try again was pressed: the room is joined again and asks anew. */
    @state() private retrying = false;

    #off: (() => void) | undefined;
    /** A challenge came after Try again: its answer box is to get the caret. */
    #anew = false;
    #display = displayFormCache();
    #form: CaptchaChallenge['form'] | undefined;
    #shown: CaptchaChallenge['form'] | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const ctl = captchas(this.store);
        this.challenge = ctl.get(this.acc, this.key);
        this.#off = ctl.subscribe(() => {
            const was = this.challenge;
            this.challenge = ctl.get(this.acc, this.key);
            if (this.challenge?.id !== was?.id) {
                this.#anew = this.retrying;
                this.retrying = false;
            }
            // Answered, cancelled, joined anyway or expired.
            if (!this.challenge) this.#close();
        });
        if (!this.challenge) queueMicrotask(() => this.#close());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override updated() {
        if (!this.#anew) return;
        this.#anew = false;
        const form = this.renderRoot.querySelector<AimDataForm>('aim-data-form');
        const picture = this.#shown?.fields.find((f) => f.media && f.type !== 'fixed');
        if (picture?.var) void form?.updateComplete.then(() => form.reveal(picture.var!, true));
    }

    override render() {
        const c = this.challenge;
        if (!c) return nothing;
        const name = askerName(this.store, c.acc, c.key);
        // The same wire form, the same display form: what was typed survives a redraw.
        if (c.form !== this.#form) {
            this.#form = c.form;
            this.#shown = answerable(c.form);
        }
        const { form, media } = this.#display(this.#shown, c.media);
        const refused = c.phase === 'refused';
        const sending = c.phase === 'sending';
        // Nothing left to answer: libtacky's proof of work did not come through.
        const stuck = !askable(c.form);
        const ended = refused || stuck;
        // A room on our join, our own server holding a stanza of ours, or anyone else.
        const kind = askerKind(c);
        const heading = kind === 'room' ? t('Verify to join {room}', { room: name }) : kind === 'server' ? t('Verify for {server}', { server: c.key }) : t('Verification request');
        return html`<aim-sheet data-sheet="captcha" heading=${heading}>
            ${kind === 'other'
                ? html`<p class="caution unknown">
                      ${t('You are not joining {jid}. This may be a trick to make you solve it for someone else.', { jid: c.from })}
                  </p>`
                : nothing}
            ${stuck
                ? html`<p class="note pow" role="alert">
                      ${kind === 'room'
                          ? t('This room’s check could not be completed.')
                          : t('The check {jid} asks for could not be completed.', { jid: kind === 'server' ? c.key : c.from })}
                  </p>`
                : kind === 'room'
                  ? html`<p class="note caption">${t('{room} asks you to prove you are a person before it lets you in.', { room: name })}</p>`
                  : kind === 'server'
                    ? html`<p class="note caption">${t('{server} asks you to prove you are a person before it passes on what you sent.', { server: c.key })}</p>`
                    : nothing}
            ${c.text ? html`<p class="note caption text">${c.text}</p>` : nothing}
            ${c.wrong
                ? html`<p class="refused" role="alert">${t('The answer was wrong or came too late.')}</p>`
                : c.error
                ? html`<p class="refused" role="alert">
                      ${t('Wrong answer.')}<small>${c.error}</small>
                  </p>`
                : nothing}
            ${form && !ended
                ? html`<aim-data-form
                      bare
                      ?readonly=${sending}
                      .form=${form}
                      .media=${media}
                      @submit-form=${() => this.#submit()}
                      @incomplete=${() => (this.incomplete = true)}
                  ></aim-data-form>`
                : nothing}
            ${this.incomplete && !ended ? html`<p class="error">${t('Fill in the required fields first.')}</p>` : nothing}

            <button slot="actions" class="btn btn--quiet dismiss" ?autofocus=${!c.known} @click=${this.#cancel}>
                ${refused ? t('Close') : t('Cancel')}
            </button>
            <span slot="actions" class="spacer"></span>
            ${ended && this.retrying ? html`<p class="note caption joining">${t('Joining again…')}</p>` : nothing}
            ${ended
                ? kind === 'room'
                    ? html`<button slot="actions" class="btn again" ?disabled=${this.retrying} @click=${this.#again}>${t('Try again')}</button>`
                    : nothing
                : html`<button slot="actions" class="btn submit" ?disabled=${sending} @click=${() => this.#submit()}>
                      ${sending ? t('Checking…') : t('Submit')}
                  </button>`}
        </aim-sheet>`;
    }

    #submit() {
        const c = this.challenge;
        if (!c || c.phase !== 'open') return;
        const answers = this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers ?? {};
        if (!formComplete(this.#shown, answers)) {
            this.incomplete = true;
            return;
        }
        this.incomplete = false;
        captchas(this.store).answer(c.acc, c.key, answers);
    }

    #cancel = () => {
        // Gone with the challenge: `#close` follows from the subscription.
        if (this.challenge) captchas(this.store).cancel(this.acc, this.key);
        else this.#close();
    };

    /**
     * A refused answer spent the room's challenge, and a proof of work that
     * did not come through leaves nothing to answer: join again, which asks
     * a new one.
     */
    #again = () => {
        const c = this.challenge;
        if (!c) return;
        this.retrying = true;
        captchas(this.store).retry(c.acc, c.key);
    };

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerDialog('captcha', { surfaces: ['modal'], width: '420px' }, (props, { store }) => {
    return html`<aim-captcha-sheet .store=${store} .acc=${String(props.acc ?? '')} .key=${String(props.key ?? '')}></aim-captcha-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-captcha-sheet': AimCaptchaSheet;
    }
}
