import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { callDevices } from '../state/call-devices.js';
import { t } from '../i18n/index.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { usePlayback } from './call-card.js';
import './avatar.js';

/**
 * A ringing call, before it is a call: `IncomingCallDialog.qml`, one per call,
 * on top of everything.
 *
 * As in the Qt client, and in tacky's Tk GUI before it, there is no way to
 * put a ringing call aside without answering it either way: Esc declines, as
 * the window's close button does there. A click on the scrim does nothing:
 * declining someone because the pointer missed the card is the one mistake
 * this dialog could make that cannot be taken back. Each dialog goes by
 * itself however the ringing ends -- answered here, answered on another
 * device, retracted -- because it is drawn from the calls in the store and
 * nothing else.
 *
 * Answering opens the call view (`call` sheet), as the Qt dialog hands over
 * to a `CallWindow` once there is a call to show in it.
 *
 * Mounted once by the shell, it also points every call card at the device
 * controller (`usePlayback`), so the speaker volume and output reach whatever
 * element is playing the peer.
 */
@customElement('aim-call-host')
export class AimCallHost extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .scrim {
                position: fixed;
                inset: 0;
                z-index: var(--z-call);
                display: grid;
                place-items: center;
                align-content: center;
                gap: 16px;
                padding: 24px;
                background: var(--scrim);
            }

            .dialog {
                display: grid;
                justify-items: center;
                gap: 4px;
                width: 100%;
                max-width: 340px;
                padding: 22px var(--gutter) 18px;
                background: var(--surface);
                border-radius: var(--radius-sheet);
                box-shadow: var(--shadow-sheet);
                text-align: center;
                outline: none;
            }

            .dialog aim-avatar {
                margin-bottom: 8px;
            }

            .lead {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .peer {
                display: block;
                max-width: 100%;
                font-size: var(--font-size-large);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .to {
                display: block;
                max-width: 100%;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .buttons {
                display: flex;
                justify-content: center;
                gap: 28px;
                margin-top: 14px;
            }

            .cbtn {
                display: grid;
                justify-items: center;
                gap: 6px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .disc {
                display: grid;
                place-items: center;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                color: #fff;
            }

            .cbtn:hover .disc {
                filter: brightness(0.92);
            }

            .answer .disc {
                background: var(--positive);
            }

            .decline .disc {
                background: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private snapshot!: AppState;

    #unsubscribe: Array<() => void> = [];
    #shown = new Set<string>();

    override connectedCallback() {
        super.connectedCallback();
        usePlayback(callDevices(this.store));
        this.snapshot = this.store.state;
        this.#unsubscribe = [
            this.store.subscribe((s) => (this.snapshot = s)),
        ];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        usePlayback(null);
    }

    override render() {
        const ringing = ringingCalls(this.snapshot);
        if (!ringing.length) return nothing;
        const several = this.snapshot.accounts.length > 1;
        return html`<div class="scrim">
            ${repeat(
                ringing,
                (c) => c.sid,
                (c) => this.#dialog(c, several),
            )}
        </div>`;
    }

    override updated() {
        // Focus a dialog as it appears, so Esc and Tab land on it rather than
        // in the composer the reader was typing in.
        const ringing = ringingCalls(this.snapshot);
        for (const sid of [...this.#shown]) if (!ringing.some((c) => c.sid === sid)) this.#shown.delete(sid);
        const fresh = ringing.filter((c) => !this.#shown.has(c.sid)).at(-1);
        for (const c of ringing) this.#shown.add(c.sid);
        if (!fresh) return;
        const dialogs = this.renderRoot.querySelectorAll<HTMLElement>('.dialog');
        [...dialogs].find((d) => d.dataset.sid === fresh.sid)?.focus();
    }

    #dialog(c: Call, several: boolean) {
        const lead = c.video ? t('Incoming video call from') : t('Incoming call from');
        const label = c.video
            ? t('Incoming video call from {peer}', { peer: c.peer })
            : t('Incoming call from {peer}', { peer: c.peer });
        return html`<div
            class="dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label=${label}
            tabindex="-1"
            data-sid=${c.sid}
            @click=${(e: Event) => e.stopPropagation()}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                e.preventDefault();
                this.#reject(c);
            }}
        >
            <aim-avatar style="--size:56px" .acc=${c.acc} .jid=${c.peer} .name=${shortJid(c.peer)}></aim-avatar>
            <span class="lead">${lead}</span>
            <span class="peer" title=${c.peer}>${c.peer}</span>
            ${several ? html`<span class="to">${t('to {account}', { account: c.acc })}</span>` : nothing}
            <div class="buttons">
                <button class="cbtn answer" @click=${() => this.#answer(c)}>
                    <span class="disc">${icon('call', 24)}</span><span>${t('Answer')}</span>
                </button>
                <button class="cbtn decline" @click=${() => this.#reject(c)}>
                    <span class="disc">${icon('callEnd', 24)}</span><span>${t('Decline')}</span>
                </button>
            </div>
        </div>`;
    }

    #answer(c: Call) {
        this.store.callAction(c.sid, 'accept');
        this.store.ui.open('call', { sid: c.sid });
    }

    #reject(c: Call) {
        this.store.callAction(c.sid, 'reject');
    }
}

/** The calls ringing at us, oldest first: one dialog each. */
export function ringingCalls(s: Pick<AppState, 'calls'>): Call[] {
    return Object.values(s.calls).filter((c) => c.direction === 'incoming' && c.state === 'ringing');
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-host': AimCallHost;
    }
}
