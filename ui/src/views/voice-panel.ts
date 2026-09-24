import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { groupCalls, inSession, voiceOf, type GroupCall } from '../state/group-calls.js';
import { muc3Channels } from '../state/muc3-channel.js';
import { t, tn } from '../i18n/index.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';

/**
 * A voice channel's panel (GROUPCALLS.md §2.4): at the top of the chat page
 * of a `kind muc3` channel whose `muc3#voice` is `voice`, before the text
 * chat. Who is in voice, and the way in and out: Join (with video where the
 * page owns the media), then Leave, mute and camera once in, and Open for
 * the full view. Opening the channel does not join; the button does, as in
 * Discord.
 *
 * Draws nothing for any other chat (the host reflects `voice` and hides
 * itself), so the chat page can keep it unconditionally as it keeps the
 * call notice.
 */
@customElement('aim-voice-panel')
export class AimVoicePanel extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                padding: 10px var(--gutter);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            :host(:not([voice='voice'])) {
                display: none;
            }

            .head {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 8px;
            }

            .head .title {
                flex: 1;
                min-width: 0;
                font-weight: 600;
            }

            .head svg {
                color: var(--accent);
                flex: 0 0 auto;
            }

            .count {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .people {
                display: flex;
                flex-wrap: wrap;
                gap: 10px;
                margin-bottom: 10px;
            }

            .person {
                display: grid;
                justify-items: center;
                gap: 3px;
                width: 64px;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .person .nick {
                max-width: 100%;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .person .badges {
                display: flex;
                gap: 3px;
                min-height: 12px;
            }

            .badges .omemo {
                color: var(--positive);
            }

            .empty {
                margin: 0 0 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .error {
                margin: 0 0 8px;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .buttons {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }

            .btn--on {
                background: var(--warning);
                color: var(--text-on-accent);
            }

            .btn--danger {
                background: var(--negative);
                color: #fff;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;
    /** Whether Join may offer video: only where the page owns the media. */
    @property({ type: Boolean }) videoCalls = false;
    /** Reflected: `voice` for a voice channel, else the host takes no room. */
    @property({ reflect: true }) voice = '';

    @state() private tick = 0;

    #off: Array<() => void> = [];

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            for (const f of this.#off) f();
            this.#off = this.store
                ? [groupCalls(this.store).subscribe(() => this.tick++), muc3Channels(this.store).subscribe(() => this.tick++)]
                : [];
        }
        this.voice = this.#kind();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const f of this.#off) f();
        this.#off = [];
    }

    /** `voice` when the row or the channel's info says so; the row is what the list draws from. */
    #kind(): string {
        const chat = this.chat;
        if (!chat || chat.kind !== 'muc3') return '';
        if (voiceOf(chat).kind === 'voice') return 'voice';
        const info = this.store ? muc3Channels(this.store).infoFor(this.acc, chat.jid) : undefined;
        return info?.voice === 'voice' ? 'voice' : 'text';
    }

    /** The session as the controller has it, for tests. */
    get session(): GroupCall | undefined {
        return this.store && this.chat ? groupCalls(this.store).get(this.acc, this.chat.jid) : undefined;
    }

    override render() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || this.voice !== 'voice') return nothing;
        const c = this.session;
        const joined = inSession(c);
        const n = c ? c.participants : voiceOf(chat).count;
        return html`<div class="head">
                ${icon('volumeUp', 18)}
                <span class="title">${t('Voice channel')}</span>
                <span class="count">${n === 0 ? t('Nobody in voice') : tn('{n} in voice', '{n} in voice', n)}</span>
            </div>
            ${joined && c ? this.#people(c) : n ? html`<p class="empty">${t('Join to hear who is in.')}</p>` : nothing}
            ${c?.error ? html`<p class="error" role="alert">${c.error}</p>` : nothing}
            <div class="buttons">${joined && c ? this.#inButtons(c) : this.#joinButtons(c)}</div>`;
    }

    #people(c: GroupCall) {
        return html`<div class="people">
            ${c.list.map(
                (p) => html`<span class="person" data-participant=${p.jid || p.id}>
                    <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${p.jid.replace(/\/.*$/, '')} .name=${p.nick || shortJid(p.jid || p.id)}></aim-avatar>
                    <span class="nick" title=${p.jid}>${p.nick || shortJid(p.jid || p.id)}</span>
                    <span class="badges">
                        ${p.security === 'omemo' || p.security === 'dtls'
                            ? html`<span class=${p.security} title=${p.security === 'omemo' ? t('Verified with OMEMO') : 'DTLS'}>${icon('lock', 11)}</span>`
                            : nothing}
                        ${p.video ? html`<span title=${t('Sending video')}>${icon('videoCam', 11)}</span>` : nothing}
                        ${p.state !== 'active' ? html`<span title=${p.state}>${p.state === 'failed' ? '!' : '…'}</span>` : nothing}
                    </span>
                </span>`,
            )}
            <span class="person person--self">
                <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${this.acc} .name=${shortJid(this.acc)}></aim-avatar>
                <span class="nick">${t('You')}</span>
                <span class="badges">
                    ${c.muted ? html`<span title=${t('Muted')}>${icon('micOff', 11)}</span>` : nothing}
                    ${c.video ? html`<span title=${t('Camera on')}>${icon('videoCam', 11)}</span>` : nothing}
                </span>
            </span>
        </div>`;
    }

    #joinButtons(c: GroupCall | undefined) {
        const joining = c?.state === 'joining';
        return html`<button class="btn join" ?disabled=${joining} @click=${() => this.#join(false)}>
                ${icon('call', 16)} ${joining ? t('Joining…') : t('Join')}
            </button>
            ${this.videoCalls
                ? html`<button class="btn btn--quiet join-video" ?disabled=${joining} @click=${() => this.#join(true)}>
                      ${icon('videoCam', 16)} ${t('Join with video')}
                  </button>`
                : nothing}`;
    }

    #inButtons(c: GroupCall) {
        const gc = groupCalls(this.store!);
        return html`<button class="btn btn--quiet mute ${c.muted ? 'btn--on' : ''}" @click=${() => gc.setMuted(c.acc, c.jid, !c.muted)}>
                ${icon(c.muted ? 'micOff' : 'mic', 16)} ${c.muted ? t('Unmute') : t('Mute')}
            </button>
            <button class="btn btn--quiet camera" @click=${() => gc.setVideo(c.acc, c.jid, !c.video)}>
                ${icon(c.video ? 'videoCam' : 'videoCamOff', 16)} ${c.video ? t('Camera off') : t('Camera on')}
            </button>
            <button class="btn btn--quiet open" @click=${() => this.store!.ui.open('group-call', { acc: c.acc, jid: c.jid })}>
                ${icon('openInNew', 16)} ${t('Open')}
            </button>
            <button class="btn btn--danger leave" @click=${() => gc.leave(c.acc, c.jid)}>${icon('callEnd', 16)} ${t('Leave')}</button>`;
    }

    #join(video: boolean) {
        if (!this.store || !this.chat) return;
        void groupCalls(this.store).join(this.acc, this.chat.jid, video);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-panel': AimVoicePanel;
    }
}
