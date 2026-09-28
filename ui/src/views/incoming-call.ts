import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { AppState, Store } from '../state/store.js';
import type { Call } from '../state/calls.js';
import { callDevices } from '../state/call-devices.js';
import { t, tn } from '../i18n/index.js';
import { groupCalls, voiceOf, type GroupCall } from '../state/group-calls.js';
import { muc3Channels } from '../state/muc3-channel.js';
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
    /** Bumped by the group-call and channel controllers: the voice rings are read from them. */
    @state() private rev = 0;

    #unsubscribe: Array<() => void> = [];
    #shown = new Set<string>();

    override connectedCallback() {
        super.connectedCallback();
        usePlayback(callDevices(this.store));
        this.snapshot = this.store.state;
        this.#unsubscribe = [
            this.store.subscribe((s) => (this.snapshot = s)),
            groupCalls(this.store).subscribe(() => this.rev++),
            muc3Channels(this.store).subscribe(() => this.rev++),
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
        const voice = ringingVoice(this.store);
        if (!ringing.length && !voice.length) return nothing;
        const several = this.snapshot.accounts.length > 1;
        return html`<div class="scrim">
            ${repeat(
                ringing,
                (c) => c.sid,
                (c) => this.#dialog(c, several),
            )}
            ${repeat(
                voice,
                (c) => `voice ${c.acc} ${c.jid}`,
                (c) => this.#voiceDialog(c, several),
            )}
        </div>`;
    }

    /**
     * Voice started in a small text channel (GROUPCALLS.md §2.4): the same
     * dialog with Join and Ignore. Ignore only takes the dialog down -- the
     * banner in the chat stays -- since nobody is declined by it; Esc is
     * Ignore here, not a decline.
     */
    #voiceDialog(c: GroupCall, several: boolean) {
        const gc = groupCalls(this.store);
        const chat = this.snapshot.chats.find((x) => x.jid.replace(/\?join$/, '') === c.jid);
        const name = chat?.name || shortJid(c.jid);
        const who = c.by ? shortJid(c.by.replace(/\/.*$/, '')) : '';
        const lead = who ? t('{who} started voice in', { who }) : t('Voice started in');
        return html`<div
            class="dialog dialog--voice"
            role="alertdialog"
            aria-modal="true"
            aria-label=${`${lead} ${name}`}
            tabindex="-1"
            data-room=${c.jid}
            @click=${(e: Event) => e.stopPropagation()}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                e.preventDefault();
                gc.ignore(c.acc, c.jid);
            }}
        >
            <aim-avatar style="--size:56px" .acc=${c.acc} .jid=${c.jid} .name=${name} room></aim-avatar>
            <span class="lead">${lead}</span>
            <span class="peer" title=${c.jid}>${name}</span>
            <span class="to">${tn('{n} in voice', '{n} in voice', c.participants)}${several ? ` · ${c.acc}` : ''}</span>
            <div class="buttons">
                <button class="cbtn answer" @click=${() => void gc.join(c.acc, c.jid)}>
                    <span class="disc">${icon('call', 24)}</span><span>${t('Join')}</span>
                </button>
                <button class="cbtn decline" @click=${() => gc.ignore(c.acc, c.jid)}>
                    <span class="disc">${icon('callEnd', 24)}</span><span>${t('Ignore')}</span>
                </button>
            </div>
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

/**
 * The voice sessions that ring (`ringsForVoice`): `available`, not ignored,
 * in a text channel of at most five members. The count is the channel's
 * `muc3 info`; a XEP-0045 room's size is not known here, so it never rings.
 */
export function ringingVoice(store: Store): GroupCall[] {
    const channels = muc3Channels(store);
    const entry = (acc: string, jid: string) =>
        acc === store.state.activeAccount ? store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === jid) : undefined;
    // Only a channel is asked about (`muc3 info`); a room's size stays unknown.
    const info = (acc: string, jid: string) => {
        const e = entry(acc, jid);
        return e && e.kind !== 'muc3' ? undefined : channels.infoFor(acc, jid);
    };
    return groupCalls(store).ringing(
        (acc, jid) => info(acc, jid)?.members ?? 0,
        (acc, jid) => {
            const e = entry(acc, jid);
            return e ? voiceOf(e).kind : info(acc, jid)?.voice ?? 'text';
        },
    );
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-host': AimCallHost;
    }
}
