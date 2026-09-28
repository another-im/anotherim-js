import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import { t, tn } from '../i18n/index.js';
import { callDevices, type DevicesState } from '../state/call-devices.js';
import { groupCalls, inSession, tileLayout, type GroupCall, type GroupParticipant } from '../state/group-calls.js';
import { duration, shortJid } from './format.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import type { IconName } from './icons.js';
import './audio-level-row.js';
import './avatar.js';
import './sheet.js';

/**
 * A group call (GROUPCALLS.md §3.1): the room's participants as tiles, our
 * own tile, and the controls -- mute, camera, leave -- as a sheet over the
 * panes, the way `call-view.ts` draws a 1:1 call.
 *
 * The layout is `tileLayout` over everyone including ourselves: two large
 * tiles, a grid for three or four, and from five a list with no video (the
 * module drops its own sender there too, `<VideoCapped>`). A participant's
 * tile is their avatar, nick and how their pair stands: the lock says
 * whether the DTLS fingerprints crossed sealed with OMEMO or in the clear,
 * a chip says `connecting` or `failed` until they are up, and a camera
 * badge says they send video. Their video is drawn when the engine hands
 * this page their stream (the remote backend, `Calls.onGroupMedia`); on the
 * native engine the badge is what stands for it, since the shell draws no
 * frame stream. The own tile shows "You" with the mute and camera state,
 * and our camera as a mirrored self-view where the page holds it.
 *
 * The device rows are the 1:1 view's (`aim-audio-level-row` over
 * `callDevices`), not a copy: with the native engine they are the backend's
 * process-wide devices, with the remote one the browser's.
 *
 * Closing the sheet leaves the session running, as closing the 1:1 view
 * does; Leave is a button. The sheet goes by itself when the session ends.
 */
@customElement('aim-group-call-view')
export class AimGroupCallView extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: grid;
                grid-template-columns: minmax(0, 1fr);
                gap: 14px;
                justify-items: center;
                text-align: center;
            }

            .status {
                color: var(--text-dim);
                font-variant-numeric: tabular-nums;
            }

            .why {
                color: var(--negative);
                font-size: var(--font-size-small);
                max-width: 36em;
            }

            .note {
                color: var(--warning);
                font-size: var(--font-size-small);
                max-width: 36em;
            }

            .tiles {
                display: grid;
                gap: 8px;
                width: 100%;
            }

            .tiles--large {
                grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
            }

            .tiles--grid {
                grid-template-columns: repeat(2, minmax(0, 1fr));
            }

            .tiles--list {
                grid-template-columns: minmax(0, 1fr);
            }

            .tile {
                position: relative;
                display: grid;
                place-items: center;
                align-content: center;
                gap: 6px;
                padding: 12px 8px;
                min-height: 120px;
                border-radius: var(--radius-control);
                background: var(--field);
                overflow: hidden;
            }

            .tiles--large .tile {
                min-height: 180px;
            }

            .tile--video {
                background: #000;
                color: #fff;
            }

            .tile video {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: contain;
            }

            /* The self-view as a mirror, as CallWindow.qml and call-view.ts draw it. */
            .tile video.self {
                transform: scaleX(-1);
                object-fit: cover;
            }

            .tile--video .who {
                position: absolute;
                left: 8px;
                bottom: 6px;
                padding: 1px 6px;
                border-radius: var(--radius-control);
                background: rgb(0 0 0 / 50%);
            }

            /* The list from five on: a row each, no video. */
            .tiles--list .tile {
                grid-template-columns: auto minmax(0, 1fr) auto;
                grid-auto-flow: column;
                justify-items: start;
                min-height: 0;
                padding: 8px 10px;
                text-align: left;
            }

            .who {
                display: flex;
                align-items: center;
                gap: 5px;
                max-width: 100%;
                font-weight: 600;
            }

            .who .nick {
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .lock {
                display: inline-grid;
                place-items: center;
                color: var(--text-dim);
                cursor: help;
            }

            .lock--omemo {
                color: var(--positive);
            }

            .marks {
                display: flex;
                gap: 6px;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            .marks .chip {
                padding: 0 6px;
                border: 1px solid var(--hairline);
                border-radius: var(--radius-control);
                line-height: 1.5;
            }

            .chip--failed {
                color: var(--negative);
                border-color: var(--negative);
            }

            .chip--off {
                color: var(--negative);
            }

            .chip--warning {
                color: var(--warning);
                border-color: var(--warning);
                max-width: 100%;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .devices {
                display: grid;
                gap: 6px;
                width: 100%;
                text-align: left;
            }

            .buttons {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 18px;
                padding-top: 4px;
            }

            /* CallButton.qml, as call-view.ts draws it. */
            .cbtn {
                display: grid;
                justify-items: center;
                gap: 6px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .cbtn .disc {
                display: grid;
                place-items: center;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                color: #fff;
                background: var(--text-dim);
            }

            .cbtn:hover:not(:disabled) .disc {
                filter: brightness(0.92);
            }

            .cbtn:disabled {
                opacity: 0.5;
                cursor: default;
            }

            .cbtn--positive .disc {
                background: var(--positive);
            }

            .cbtn--negative .disc {
                background: var(--negative);
            }

            .cbtn--warning .disc {
                background: var(--warning);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property() acc = '';
    /** The room's JID; `?join` is cut off. */
    @property() jid = '';

    @state() private call: GroupCall | undefined;
    @state() private devices!: DevicesState;
    @state() private tick = 0;

    #unsubscribe: Array<() => void> = [];
    #timer: ReturnType<typeof setInterval> | undefined;
    #seen = false;

    override connectedCallback() {
        super.connectedCallback();
        const gc = groupCalls(this.store);
        const d = callDevices(this.store);
        this.devices = d.state;
        this.#read();
        this.#unsubscribe = [gc.subscribe(() => this.#read()), d.subscribe((s) => (this.devices = s))];
        void d.refresh();
        this.#timer = setInterval(() => this.tick++, 1000);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        clearInterval(this.#timer);
    }

    override updated() {
        // The session went (we left, or it ended): the sheet goes with it.
        if (inSession(this.call)) this.#seen = true;
        else if (this.#seen) {
            this.#seen = false;
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        }
    }

    #read() {
        this.call = groupCalls(this.store).get(this.acc, this.jid);
    }

    /** The room's name as the list has it, else its JID. */
    get roomName(): string {
        const room = this.call?.jid ?? this.jid;
        const chat = this.store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === room);
        return chat?.name || shortJid(room);
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const layout = tileLayout(c.list.length + 1);
        return html`
            <div class="status">${groupCallStatus(c)}</div>
            ${c.error ? html`<div class="why" role="alert">${c.error}</div>` : nothing}
            ${c.capped ? html`<div class="note" data-capped=${c.capped}>${cappedText(c.capped)}</div>` : nothing}
            <div class="tiles tiles--${layout}" data-layout=${layout}>
                ${c.list.map((p) => this.#tile(p, layout))} ${this.#ownTile(c, layout)}
            </div>
            ${this.#devices(c)}
            <div class="buttons">${this.#buttons(c, layout)}</div>
        `;
    }

    #tile(p: GroupParticipant, layout: 'large' | 'grid' | 'list') {
        const name = p.nick || shortJid(p.jid || p.id);
        const withVideo = layout !== 'list' && p.video && !!p.stream;
        const bare = p.jid.replace(/\/.*$/, '');
        return html`<div class="tile ${withVideo ? 'tile--video' : ''}" data-participant=${p.jid || p.id} data-state=${p.state}>
            ${withVideo
                ? html`<video autoplay playsinline .srcObject=${p.stream}></video>`
                : html`<aim-avatar style=${layout === 'list' ? '--size:36px' : '--size:64px'} .acc=${this.acc} .jid=${bare} .name=${name}></aim-avatar>`}
            <span class="who"><span class="nick" title=${p.jid}>${name}</span>${this.#lock(p)}</span>
            <span class="marks">
                ${p.state !== 'active' ? html`<span class="chip chip--${p.state}">${p.state === 'failed' ? t('Failed') : t('Connecting…')}</span>` : nothing}
                ${p.warning ? html`<span class="chip chip--warning" title=${p.warning}>${p.warning}</span>` : nothing}
                ${p.video && !withVideo
                    ? html`<span class="chip chip--video" title=${p.stream ? t('Sending video') : t('Sending video; no preview on this device')}>${icon('videoCam', 12)} ${t('video')}</span>`
                    : nothing}
            </span>
        </div>`;
    }

    /**
     * The badge: green lock when the pair's fingerprints crossed sealed with
     * OMEMO, a plain one for DTLS in the clear (the media is encrypted either
     * way; this says whether the server could have swapped the fingerprint),
     * none until the pair is up.
     */
    #lock(p: GroupParticipant) {
        if (p.security !== 'omemo' && p.security !== 'dtls') return nothing;
        const title = p.security === 'omemo' ? t('Fingerprints verified with OMEMO') : t('Encrypted (DTLS); fingerprints not verified with OMEMO');
        return html`<span class="lock lock--${p.security}" title=${title} role="img" aria-label=${title}>${icon('lock', 13)}</span>`;
    }

    #ownTile(c: GroupCall, layout: 'large' | 'grid' | 'list') {
        const selfView = layout !== 'list' && c.video && !!c.localStream;
        return html`<div class="tile tile--self ${selfView ? 'tile--video' : ''}" data-participant="self">
            ${selfView
                ? html`<video class="self" autoplay playsinline muted .srcObject=${c.localStream}></video>`
                : html`<aim-avatar style=${layout === 'list' ? '--size:36px' : '--size:64px'} .acc=${this.acc} .jid=${this.acc} .name=${shortJid(this.acc)}></aim-avatar>`}
            <span class="who"><span class="nick">${t('You')}</span></span>
            <span class="marks">
                ${c.muted ? html`<span class="chip chip--off">${icon('micOff', 12)} ${t('muted')}</span>` : nothing}
                ${c.video ? html`<span class="chip">${icon('videoCam', 12)} ${t('camera on')}</span>` : nothing}
            </span>
        </div>`;
    }

    /** Mic, speaker and camera, as the 1:1 view offers them; the same controller. */
    #devices(c: GroupCall) {
        const d = callDevices(this.store);
        const { capture, playback, camera } = this.devices;
        const cameraRow = c.video || camera.devices.length > 0;
        return html`<div class="devices">
            <aim-audio-level-row
                label=${t('Microphone')}
                liveIcon="mic"
                mutedIcon="micOff"
                .devices=${capture.devices}
                .deviceId=${capture.id}
                .volume=${capture.volume}
                .muted=${c.muted}
                .adjustable=${capture.adjustable}
                .pickable=${capture.pickable}
                @mute-toggled=${() => groupCalls(this.store).setMuted(c.acc, c.jid, !c.muted)}
                @volume-picked=${(e: CustomEvent<{ volume: number }>) => d.setVolume('capture', e.detail.volume)}
                @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('capture', e.detail.id)}
            ></aim-audio-level-row>
            <aim-audio-level-row
                label=${t('Speaker')}
                .devices=${playback.devices}
                .deviceId=${playback.id}
                .volume=${playback.volume}
                .muted=${playback.volume === 0}
                .adjustable=${playback.adjustable}
                .pickable=${playback.pickable}
                @mute-toggled=${(e: CustomEvent<{ muted: boolean }>) => d.setMuted('playback', e.detail.muted)}
                @volume-picked=${(e: CustomEvent<{ volume: number }>) => d.setVolume('playback', e.detail.volume)}
                @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('playback', e.detail.id)}
            ></aim-audio-level-row>
            ${cameraRow
                ? html`<aim-audio-level-row
                      label=${t('Camera')}
                      liveIcon="videoCam"
                      .devices=${camera.devices}
                      .deviceId=${camera.id}
                      .mutable=${false}
                      .adjustable=${false}
                      .pickable=${camera.pickable}
                      @device-picked=${(e: CustomEvent<{ id: string }>) => d.setDevice('camera', e.detail.id)}
                  ></aim-audio-level-row>`
                : nothing}
        </div>`;
    }

    #buttons(c: GroupCall, layout: 'large' | 'grid' | 'list') {
        const gc = groupCalls(this.store);
        return html`
            ${this.#button('mute', c.muted ? 'micOff' : 'mic', c.muted ? t('Unmute') : t('Mute'), c.muted ? 'warning' : '', () =>
                gc.setMuted(c.acc, c.jid, !c.muted),
            )}
            ${this.#button(
                'camera',
                c.video ? 'videoCam' : 'videoCamOff',
                c.video ? t('Camera off') : t('Camera on'),
                c.video ? 'positive' : '',
                () => gc.setVideo(c.acc, c.jid, !c.video),
                layout === 'list' && !c.video,
            )}
            ${this.#button('leave', 'callEnd', t('Leave'), 'negative', () => gc.leave(c.acc, c.jid))}
        `;
    }

    #button(action: string, glyph: IconName, label: string, tone: '' | 'positive' | 'negative' | 'warning', run: () => void, disabled = false) {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            ?disabled=${disabled}
            title=${disabled ? t('Video is off with five or more in the call') : label}
            @click=${run}
        >
            <span class="disc">${icon(glyph, 24)}</span><span>${label}</span>
        </button>`;
    }
}

/** Why our camera is off, by the module's reason (`<VideoCapped -reason>`). */
export function cappedText(reason: string): string {
    return reason === 'backend'
        ? t('Camera unavailable in group calls on this device: this media backend sends no video in a mesh.')
        : t('Video is off: five or more are in the call.');
}

/** The status line, in the 1:1 view's words where they apply. */
export function groupCallStatus(c: Pick<GroupCall, 'state' | 'startedAt' | 'participants'>, now = Date.now()): string {
    switch (c.state) {
        case 'joining':
            return t('Joining…');
        case 'active': {
            // The separator stays outside the catalogue; the count is its own plural.
            const n = c.participants > 1 ? ` · ${tn('{n} in voice', '{n} in voice', c.participants)}` : '';
            return (c.startedAt ? t('Connected · {time}', { time: duration(now - c.startedAt) }) : t('Connected')) + n;
        }
        case 'available':
            return tn('{n} in voice', '{n} in voice', c.participants);
        default:
            return t('Voice ended');
    }
}

registerSheet('group-call', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '');
    const chat = store.state.chats.find((c) => c.jid.replace(/\?join$/, '') === jid);
    const name = chat?.name || shortJid(jid);
    return html`<aim-sheet heading=${t('Voice — {name}', { name })} style="--sheet-width:560px">
        <aim-group-call-view .store=${store} .acc=${acc} .jid=${jid}></aim-group-call-view>
    </aim-sheet>`;
});

/*
 * The view opens itself when a room's session becomes ours -- from Join
 * here, from a ring answered, or found again by `groupcall list` after a
 * reload -- once per session, so closing the sheet during a call leaves it
 * closed until the header button opens it again. A refusal is a toast as
 * well as the entry's `error`, since the chat that asked may not be open.
 */
onStoreOpen((store) => {
    const gc = groupCalls(store);
    gc.onFailed = (_acc, jid, text) => store.ui.toast(t('Voice in {room}: {text}', { room: shortJid(jid), text }), 5000);
    const shown = new Set<string>();
    gc.subscribe(() => {
        const live = new Set<string>();
        for (const c of gc.all()) {
            if (!inSession(c)) continue;
            const key = `${c.acc}\n${c.jid}`;
            live.add(key);
            if (shown.has(key)) continue;
            shown.add(key);
            store.ui.open('group-call', { acc: c.acc, jid: c.jid });
        }
        for (const key of [...shown]) if (!live.has(key)) shown.delete(key);
    });
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-group-call-view': AimGroupCallView;
    }
}
