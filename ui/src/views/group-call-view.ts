import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import type { Store } from '../state/store.js';
import { callDevices, nextCamera, selfMirror, type DevicesState } from '../state/call-devices.js';
import { SELF_ID, SELF_SCREEN_ID, downWords, gridLayout, groupCallGrid, legDown, participantName, screenTileId, shownNick, unverifiedDevice, type CallKeys, type GridCall, type GridLayout, type GridParticipant } from '../state/group-call-grid.js';
import { t } from '../i18n/index.js';
import { duration } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { callButtonStyles, discsAlone } from './call-buttons.js';
import { icon, type IconName } from './icon.js';
import { muxVoice } from '../state/mux-voice.js';
import { gridCallDown, gridCallElapsed, gridCallTitle } from '../state/ongoing-calls.js';
import { mayModerate, openVoiceMenu } from './mux-voice.js';
import { mux } from '../state/mux.js';
import { placeOf } from '../state/voice-place.js';
import './call-tile.js';
import { onSecond, tickNow } from '../state/second-tick.js';
import { selfName } from '../state/self-chat.js';

/**
 * A group call we are in: XEP-0272 Muji and MatrixRTC alike (design 1.3
 * §5), one tile per participant and one for us (call-tile.ts), the
 * one-to-one call's band and round buttons (call-view.ts,
 * call-buttons.ts): the camera on a call joined with video, the
 * microphone, Switch camera while the camera is on and there is another
 * one, and Leave.
 *
 * The tiles are a grid of equal tiles sized to the screen, or one big tile
 * over a strip of the rest: on a narrow screen (a phone) once there are two,
 * and anywhere once a tile is tapped (tapped again, the grid comes back).
 *
 * A MUX voice channel's call (kind muxvoice) has Deafen beside Mute,
 * Share screen where the channel allows it, Raise hand on a stage, the
 * occupancy's marks on each tile, a moderator's menu on the others' tiles
 * (views/mux-voice.ts), and says under its title whether it is end-to-end
 * encrypted: not (the channel's e2ee `none`), waiting for keys, or
 * encrypted, with the call's seven-emoji code for a pairwise channel
 * (everyone in the call sees the same seven). A screen shared there is watched
 * only when asked, as Discord's streams: a line per sharer, "N is sharing
 * their screen" with Watch; watched, the screen is a tile of its own,
 * focused when it comes (one big tile, the cameras in the strip beside
 * it), and Stop watching takes it away, the grid back.
 *
 * A voice channel with a chat (mux-voice-0 §12) has Chat: the call's
 * sheet put aside (the call goes on in the strip) and the channel's chat
 * opened in its place.
 *
 * Drawn in the sheet every call has (views/calls.ts `groupcall`); closing
 * it leaves the call running, and the chat's call card brings it back.
 */
@customElement('aim-group-call-view')
export class AimGroupCallView extends LitElement {
    static override styles = [
        sharedStyles,
        callButtonStyles,
        css`
            :host {
                position: relative;
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-height: 0;
                height: 100%;
                overflow: hidden;
                /* Its height decides what fits (the low screen's rules, at the end). */
                container-type: size;
                color: var(--text-primary);
                background: var(--background);
                --call-ink: var(--text-primary);
                --call-ink-dim: var(--text-dim);
                --call-disc: color-mix(in srgb, var(--text-primary) 12%, transparent);
                --call-disc-hover: color-mix(in srgb, var(--text-primary) 20%, transparent);
                --call-ground: var(--background);
            }

            /* The tiles alone give way: the row of buttons is always whole. */
            .band,
            .shares,
            .controls {
                flex: 0 0 auto;
            }

            .band {
                display: grid;
                justify-items: center;
                gap: 2px;
                padding: 16px 64px 8px;
                text-align: center;
            }

            .title {
                max-width: 100%;
                font-size: 18px;
                font-weight: 600;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .e2ee {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /* An encrypted voice channel with every frame key here: the lock in the verified colour. */
            .e2ee--on {
                color: var(--positive);
            }

            /* A pairwise call's code: seven emoji to compare aloud. */
            .code {
                font-size: var(--font-size-small);
                letter-spacing: 2px;
                white-space: nowrap;
            }

            .status {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .area {
                position: relative;
                flex: 1 1 auto;
                min-height: 0;
                padding: 8px;
            }

            .grid {
                display: grid;
                gap: 8px;
                width: 100%;
                height: 100%;
            }

            .focus {
                display: flex;
                flex-direction: column;
                gap: 8px;
                width: 100%;
                height: 100%;
            }

            .focus .main {
                flex: 1 1 auto;
                min-height: 0;
            }

            .strip {
                display: flex;
                flex: 0 0 auto;
                gap: 8px;
                overflow-x: auto;
                overscroll-behavior-x: contain;
            }

            .strip aim-call-tile {
                flex: 0 0 auto;
                width: 128px;
                height: 96px;
            }

            .shares {
                display: grid;
                gap: 4px;
                padding: 0 16px;
            }

            .share {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .share .who {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .share .btn {
                flex: none;
            }

            .controls {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                align-items: flex-start;
                gap: 16px;
                padding: 12px 16px 20px;
            }

            @media (max-width: 600px) {
                .band {
                    padding: 14px 56px 6px;
                }

                .controls {
                    gap: 12px;
                    padding-bottom: max(16px, env(safe-area-inset-bottom));
                }

                .controls .cbtn {
                    width: 68px;
                }

                .strip aim-call-tile {
                    width: 96px;
                    height: 128px;
                }
            }

            /* A low screen, a phone on its side or a small window (issue
               #341): one line under the title, smaller discs without their
               words, the strip beside the big tile. */
            @container (max-height: 480px) {
                ${discsAlone}

                /* In place of a chat (voice-place.ts), whose header has the name. */
                :host([placed]) .title {
                    display: none;
                }

                .band {
                    display: flex;
                    flex-wrap: wrap;
                    justify-content: center;
                    gap: 0 10px;
                    padding: 8px 64px 4px;
                }

                /* No Minimize in the corner there. */
                :host([placed]) .band {
                    padding-inline: 8px;
                }

                .title {
                    flex: 1 0 100%;
                    font-size: 16px;
                }

                .shares {
                    max-height: 40px;
                    overflow-y: auto;
                }

                .area {
                    padding: 4px 8px;
                }

                .focus {
                    flex-direction: row;
                }

                .focus .main {
                    min-width: 0;
                }

                .strip {
                    flex-direction: column;
                    overflow: hidden auto;
                }

                .strip aim-call-tile {
                    width: 112px;
                    height: 72px;
                }

                .controls {
                    gap: 8px;
                    padding: 6px 8px 8px;
                }

                .controls .cbtn,
                .controls .cbtn .disc {
                    width: 48px;
                }

                .controls .cbtn .disc {
                    height: 48px;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    /** The call's key (state/group-call-grid.ts `gridKey`). */
    @property() key = '';

    @state() private call: GridCall | null = null;
    @state() private spotlight = '';
    @state() private width = 0;
    @state() private height = 0;
    @state() private devices!: DevicesState;
    @state() private tick = 0;
    /** The watched screens' tiles the last render had: a new one is focused as it comes. */
    #screens = new Set<string>();

    @query('.area') private area?: HTMLElement;

    #unsubscribe: Array<() => void> = [];
    #timer: (() => void) | undefined;
    #resize: ResizeObserver | null = null;
    #seen = false;

    override connectedCallback(): void {
        super.connectedCallback();
        const grid = groupCallGrid(this.store);
        const d = callDevices(this.store);
        this.devices = d.state;
        this.call = grid.call(this.key);
        this.#unsubscribe = [
            grid.subscribe(() => {
                this.call = grid.call(this.key);
                // Their picture may have come with the same snapshot: the tiles' streams are read at render.
                this.requestUpdate();
            }),
            d.subscribe((s) => (this.devices = s)),
            this.store.subscribe(() => this.requestUpdate()),
            // A voice channel's #info (its camera, screen and chat buttons) as it comes.
            muxVoice(this.store).subscribe(() => this.requestUpdate()),
        ];
        // The calls' one clock (state/second-tick.ts): the grid and its bar say the same time.
        this.#timer = onSecond(() => this.tick++);
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        for (const u of this.#unsubscribe) u();
        this.#unsubscribe = [];
        this.#timer?.();
        this.#timer = undefined;
        this.#resize?.disconnect();
        this.#resize = null;
    }

    /** The tiles' box measured as it changes, for the layout; watched from the first render that has it. */
    #observe(): void {
        if (this.#resize || !this.area || typeof ResizeObserver === 'undefined') return;
        this.#resize = new ResizeObserver((entries) => {
            const r = entries[0]?.contentRect;
            if (!r) return;
            const w = Math.round(r.width);
            const h = Math.round(r.height);
            if (w !== this.width) this.width = w;
            if (h !== this.height) this.height = h;
        });
        this.#resize.observe(this.area);
    }

    override updated(): void {
        this.#observe();
        // The call is over (or we left): the sheet goes with it.
        if (this.call) this.#seen = true;
        else if (this.#seen) {
            this.#seen = false;
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        }
    }

    override willUpdate(): void {
        // A screen newly watched comes up focused (Discord's stream view); one let go leaves the grid as it was.
        // A MatrixRTC call's screen is its sharer's own tile (issue #253) unless their camera is beside it;
        // a Muji call's screen beside the camera comes unasked.
        const c = this.call;
        const now = new Set(
            !c ? [] : (c.kind === 'muji' ? watchedScreens(c) : c.participants.filter((p) => p.watching)).map((p) => (ownScreenTile(c, p) ? screenTileId(p.occupantId || p.nick) : p.nick)),
        );
        for (const id of now) if (!this.#screens.has(id)) this.spotlight = id;
        this.#screens = now;
    }

    override render() {
        const c = this.call;
        if (!c) return nothing;
        const ids = [...watchedScreens(c).map((p) => screenTileId(p.occupantId || p.nick)), ...c.participants.map((p) => p.nick), ...(c.both && c.screenPreview ? [SELF_SCREEN_ID] : []), SELF_ID];
        const layout = gridLayout(ids, this.width || this.clientWidth, this.height || this.clientHeight, this.spotlight);
        return html`<div class="band">
                <span class="title" data-testid="groupcall-title">${this.#title(c)}</span>
                <span class="status" role="status">${this.#status(c)}</span>
                ${c.kind === 'muji' && c.unencrypted
                    ? html`<span class="e2ee" data-testid="groupcall-e2ee" data-unencrypted="1">${icon('lockOpen', 14)}${t('Unencrypted')}</span>`
                    : c.kind !== 'muxvoice'
                      ? nothing
                      : c.e2ee === 'none' || c.e2ee === ''
                        ? html`<span class="e2ee" data-testid="groupcall-e2ee">${icon('lockOpen', 14)}${t('Not end-to-end encrypted')}</span>`
                        : c.keys
                          ? this.#callKeys(c, c.keys)
                          : html`<span class="e2ee" data-testid="groupcall-e2ee" data-keys="waiting">${icon('lock', 14)}${t('Waiting for keys…')}</span>`}
            </div>
            ${this.#shares(c)}
            <div class="area" data-mode=${layout.mode} data-count=${ids.length}>${this.#tiles(c, ids, layout)}</div>
            <div class="controls">${this.#buttons(c)}</div>`;
    }

    /**
     * An encrypted voice call's keys as its State says them: "End-to-end
     * encrypted" once every participant's key is here, "Waiting for keys…"
     * before; a pairwise call's seven-emoji code beside it, the same on
     * every screen in the call unless a key was swapped on the way. A
     * Megolm call (mode `megolm`, megolm-0 §9) has no code: it says whether
     * every other participant's device is verified.
     */
    #callKeys(c: GridCall, keys: CallKeys) {
        const ready = keys.state === 'ready';
        const named = (id: string) => {
            const p = c.participants.find((x) => x.occupantId === id);
            return p ? this.#name(c, p) : id;
        };
        const missing = keys.missing.map(named);
        // A Megolm call: whose device is not verified, or who has none here (no key goes to them).
        const unverified = keys.devices.filter(unverifiedDevice).map((d) => named(d.occupantId));
        // Every key bound to a trusted OMEMO identity, or (Megolm) every
        // other participant's device verified: nothing to compare aloud.
        const verified = ready && keys.authenticated;
        // A Megolm call's keys come over Olm, authenticated to each device: there is no code (megolm-0 §9).
        const megolm = keys.mode === 'megolm';
        const code = verified || megolm ? '' : keys.emoji.join(' ');
        const words = megolm
            ? verified
                ? t('Every device verified')
                : ready
                  ? t('Encrypted, not every device verified')
                  : t('Waiting for keys…')
            : verified
              ? t('Verified with OMEMO')
              : ready
                ? t('End-to-end encrypted')
                : t('Waiting for keys…');
        return html`<span
                class="e2ee ${ready ? 'e2ee--on' : ''}"
                data-testid="groupcall-e2ee"
                data-keys=${keys.state}
                data-mode=${keys.mode || nothing}
                data-verified=${verified ? '1' : nothing}
                data-unverified=${unverified.length ? unverified.length : nothing}
                title=${missing.length
                    ? t('Waiting for: {names}', { names: missing.join(', ') })
                    : megolm && !verified && unverified.length
                      ? t('Not verified: {names}', { names: unverified.join(', ') })
                      : nothing}
                >${icon('lock', 14)}${words}</span
            >${code
                ? html`<span class="code" data-testid="groupcall-code" role="img" aria-label=${keys.names.join(', ')} title=${t('Compare: different emoji mean something is wrong')}
                      >${code}</span
                  >`
                : nothing}`;
    }

    #title(c: GridCall): string {
        return gridCallTitle(this.store, c);
    }

    #status(c: GridCall): string {
        void this.tick;
        const ms = gridCallElapsed(c, tickNow());
        return ms === null ? gridCallDown(c) : duration(ms);
    }

    /** A voice channel's or a MatrixRTC call's sharers, each "N is sharing their screen" with Watch, or Stop watching while watched. */
    #shares(c: GridCall) {
        if (c.kind === 'muji') return nothing;
        const sharers = c.participants.filter((p) => p.sharing);
        if (!sharers.length) return nothing;
        const grid = groupCallGrid(this.store);
        return html`<div class="shares" role="list">
            ${repeat(
                sharers,
                (p) => p.occupantId || p.nick,
                (p) => html`<div class="share" role="listitem" data-share=${p.nick}>
                    ${icon('screenShare', 16)}<span class="who">${t('{name} is sharing their screen', { name: this.#name(c, p) })}</span>
                    <button
                        type="button"
                        class="btn ${p.watching ? 'btn--quiet' : ''}"
                        data-action=${p.watching ? 'unwatch' : 'watch'}
                        @click=${() => void grid.watchStream(c.key, p.occupantId, !p.watching)}
                    >
                        ${p.watching ? t('Stop watching') : t('Watch')}
                    </button>
                </div>`,
            )}
        </div>`;
    }

    #name(c: GridCall, p: GridParticipant): string {
        return participantName(this.store, c.acc, p);
    }

    #tiles(c: GridCall, ids: string[], layout: GridLayout) {
        const byId = new Map(c.participants.map((p) => [p.nick, p]));
        const screens = new Map(watchedScreens(c).map((p) => [screenTileId(p.occupantId || p.nick), p]));
        const tile = (id: string, compact: boolean) => {
            if (id === SELF_SCREEN_ID) return this.#screenTile(c, id, null, compact, id === layout.main);
            const shared = screens.get(id);
            if (shared) return this.#screenTile(c, id, shared, compact, id === layout.main);
            return this.#tile(c, id, id === SELF_ID ? null : (byId.get(id) ?? null), compact, id === layout.main);
        };
        if (layout.mode === 'focus') {
            const rest = ids.filter((id) => id !== layout.main);
            return html`<div class="focus">
                <div class="main">${tile(layout.main, false)}</div>
                <div class="strip" role="list">${repeat(rest, (id) => id, (id) => tile(id, true))}</div>
            </div>`;
        }
        return html`<div class="grid" style=${`grid-template-columns: repeat(${layout.cols}, minmax(0, 1fr)); grid-template-rows: repeat(${layout.rows}, minmax(0, 1fr))`}>
            ${repeat(ids, (id) => id, (id) => tile(id, false))}
        </div>`;
    }

    /** A shared screen's own tile: a watched one's stream once <StreamWatch> brought it, with the sharer's name, or (`p` null) ours. */
    #screenTile(c: GridCall, id: string, p: GridParticipant | null, compact: boolean, main: boolean) {
        const native = this.store.state.mediaEngine === 'native';
        const stream = p ? p.screen : c.screenPreview;
        const engine = this.store.callEngine;
        // On the page a Muji leg names the screen by its line, an SFU call by its track.
        const media = native || !stream ? null : withVideo(c.kind === 'muji' && p ? engine.legScreen(c.acc, p.sid, stream) : engine.legTrack(stream));
        return html`<aim-call-tile
            data-tile=${id}
            data-screen=${p ? p.nick : 'self'}
            class=${main ? 'main' : ''}
            .acc=${c.acc}
            .jid=${p ? p.jid : c.acc}
            .name=${p ? t("{name}'s screen", { name: this.#name(c, p) }) : t('Your screen')}
            .stream=${native ? stream : ''}
            .media=${media}
            ?video=${!!stream}
            sharing
            ?compact=${compact}
            ?focused=${main && this.spotlight === id}
            role=${compact ? 'listitem' : nothing}
            style=${main ? 'width:100%;height:100%' : ''}
            @click=${() => (this.spotlight = this.spotlight === id ? '' : id)}
        ></aim-call-tile>`;
    }

    #tile(c: GridCall, id: string, p: GridParticipant | null, compact: boolean, main: boolean) {
        const native = this.store.state.mediaEngine === 'native';
        const engine = this.store.callEngine;
        const focused = main && this.spotlight === id;
        const tap = () => (this.spotlight = this.spotlight === id ? '' : id);
        if (!p) {
            const grid = groupCallGrid(this.store);
            const media = native ? null : withVideo(engine.legLocalVideo());
            return html`<aim-call-tile
                data-tile="self"
                class=${main ? 'main' : ''}
                .acc=${c.acc}
                .jid=${c.acc}
                .name=${t('You')}
                .face=${selfName(this.store, c.acc)}
                .stream=${native ? grid.previewOf(c) : ''}
                .media=${media}
                ?video=${c.video && c.camera}
                ?muted=${c.muted}
                ?deaf=${!!c.voice?.self_deaf || !!c.voice?.server_deaf}
                ?hand=${!!c.voice?.hand}
                ?sharing=${c.screen}
                ?speaking=${!c.muted && speaks(c.self)}
                self
                ?mirror=${selfMirror({ localStream: media, screen: c.screen && !c.both }, this.devices.camera)}
                ?compact=${compact}
                ?focused=${focused}
                role=${compact ? 'listitem' : nothing}
                style=${main ? 'width:100%;height:100%' : ''}
                @click=${tap}
            ></aim-call-tile>`;
        }
        let media: MediaStream | null = null;
        if (!native) media = withVideo(c.kind === 'muji' && p.sid ? engine.legStream(c.acc, p.sid) : engine.legTrack(p.stream));
        // A shared screen takes the tile's picture (a MatrixRTC call's), their camera otherwise; one with a tile of its own does not (`ownScreenTile`).
        const screen = !!p.screen && !ownScreenTile(c, p);
        if (!native && screen) media = withVideo(engine.legTrack(p.screen));
        const voice = p.voice;
        const may = c.kind === 'muxvoice' && !!voice ? mayModerate(this.store, c.acc, c.jid) : null;
        // A MatrixRTC call's member: "mute for me" in their tile's menu (set_listen, libtacky 1.3.0-rc11).
        const mx = c.kind === 'matrixrtc' && !!p.occupantId;
        const offForMe = mx && !!c.listenOff?.includes(p.occupantId);
        return html`<aim-call-tile
            data-tile=${p.nick}
            .acc=${c.acc}
            .jid=${p.jid}
            .name=${this.#name(c, p)}
            .stream=${native ? (screen ? p.screen : p.stream) : ''}
            .media=${media}
            ?video=${screen || cameraOn(c, p)}
            ?muted=${p.audioMuted}
            ?deaf=${!!voice?.self_deaf || !!voice?.server_deaf}
            ?hand=${!!voice?.hand}
            ?sharing=${screen || p.sharing}
            ?off-for-me=${offForMe}
            ?menu=${!!may || mx}
            @tile-menu=${(e: CustomEvent<{ x: number; y: number; top: number }>) => {
                if (voice) openVoiceMenu(this.store, c.acc, c.jid, voice, e.detail);
                else if (mx) this.#matrixMenu(c, p, offForMe, e.detail);
            }}
            ?speaking=${!p.audioMuted && speaks(c.levels[p.nick])}
            .down=${downWords(legDown(c, p))}
            ?encrypted=${p.encrypted}
            ?trusted=${p.trusted}
            ?compact=${compact}
            ?focused=${focused}
            role=${compact ? 'listitem' : nothing}
            style=${main ? 'width:100%;height:100%' : ''}
            @click=${tap}
        ></aim-call-tile>`;
    }

    /** A MatrixRTC call's member: Mute for me, or Unmute for me. */
    #matrixMenu(c: GridCall, p: GridParticipant, off: boolean, at: { x: number; y: number; top: number }) {
        const grid = groupCallGrid(this.store);
        this.store.ui.menu({
            x: at.x,
            y: at.y,
            title: shownNick(p.nick),
            items: [
                off
                    ? { label: t('Unmute for me'), icon: 'volumeUp', run: () => void grid.setMutedForMe(c.key, p.occupantId, false) }
                    : { label: t('Mute for me'), icon: 'volumeOff', run: () => void grid.setMutedForMe(c.key, p.occupantId, true) },
            ],
        });
    }

    #buttons(c: GridCall) {
        const grid = groupCallGrid(this.store);
        const { camera } = this.devices;
        const voice = c.kind === 'muxvoice';
        const info = voice ? muxVoice(this.store).info(c.acc, c.jid) : null;
        // A voice channel's camera and screen as the channel allows them (its #info form); its hand on a stage, until a speaker.
        const cameraOk = voice ? info?.video !== false : c.video || c.kind === 'matrixrtc';
        // The screen where the backend holds the media (the desktop and Android webrtc engine), or where the page does and
        // can capture one (getDisplayMedia, <MediaAddScreen>: a desktop browser; a phone's has none).
        // In a MatrixRTC call where camera and screen go together.
        const screenOk = (voice ? info?.screen !== false : c.kind === 'matrixrtc' && c.both) && (this.store.state.mediaEngine === 'native' || this.store.callEngine.canShareScreen);
        const deaf = voice ? !!c.voice?.self_deaf : !!c.deafened;
        return html`
            ${cameraOk ? this.#button('camera', c.camera ? 'videoCam' : 'videoCamOff', t('Camera'), '', c.camera, () => void grid.toggleCamera(c.key)) : nothing}
            ${this.#button('mute', c.muted ? 'micOff' : 'mic', t('Mute'), '', c.muted, () => grid.toggleMute(c.key))}
            ${voice || c.kind === 'matrixrtc' ? this.#button('deafen', deaf ? 'headphonesOff' : 'headphones', t('Deafen'), '', deaf, () => void grid.toggleDeafen(c.key)) : nothing}
            ${screenOk ? this.#button('screen', 'screenShare', t('Share screen'), '', c.screen, () => void grid.toggleScreen(c.key)) : nothing}
            ${voice && info?.stage && !c.voice?.speaker
                ? this.#button('hand', 'hand', t('Raise hand'), '', !!c.voice?.hand, () => void grid.toggleHand(c.key))
                : nothing}
            ${c.video && c.camera && camera.devices.length > 1
                ? this.#button('flip-camera', 'switchCamera', t('Switch camera'), '', undefined, () =>
                      callDevices(this.store).setDevice('camera', nextCamera(camera.devices, camera.id)),
                  )
                : nothing}
            ${voice && (muxVoice(this.store).hasChat(c.acc, c.jid) || !!placeOf(this.store)?.shows(c.key)) && !grid.isDrawnElsewhere(c.key)
                ? this.#button('chat', 'chatBubble', t('Chat'), '', undefined, () => this.#chat(c))
                : nothing}
            ${this.#button('leave', 'callEnd', t('Leave'), 'negative', undefined, () => void grid.leave(c.key))}
        `;
    }

    /** A voice channel's chat beside its call: the call's sheet put aside (the strip keeps the call), the chat opened. */
    #chat(c: GridCall) {
        // Drawn in place of the chat (state/voice-place.ts): the chat's timeline under a strip of the call.
        if (placeOf(this.store)?.toggleChat(c.key)) return;
        const ui = this.store.ui;
        const sheet = ui.state.sheets.find((x) => x.kind === 'groupcall' && x.props.key === c.key);
        if (sheet) ui.close(sheet.id);
        void mux(this.store).openChannel(c.acc, c.jid);
    }

    #button(action: string, glyph: IconName, label: string, tone: '' | 'negative', pressed: boolean | undefined, act: () => void) {
        return html`<button
            class="cbtn ${tone ? `cbtn--${tone}` : ''}"
            data-action=${action}
            title=${label}
            aria-pressed=${pressed === undefined ? nothing : pressed ? 'true' : 'false'}
            @click=${act}
        >
            <span class="disc">${icon(glyph, 24)}</span><span class="label">${label}</span>
        </button>`;
    }
}

export { shownNick };

/** A level (0 to 1, -1 or none unknown) loud enough to light a tile's ring. */
export const SPEAKING_LEVEL = 0.05;

function speaks(level: number | undefined): boolean {
    return level !== undefined && level >= SPEAKING_LEVEL;
}

/** The screens we watch that have a tile of their own, as their sharers; a Muji call's come without being asked for. */
function watchedScreens(c: GridCall): GridParticipant[] {
    return c.participants.filter((p) => (p.watching || c.kind === 'muji') && ownScreenTile(c, p));
}

/**
 * Whether `p` sends their camera. `video` is what they announced as they
 * joined: a member of a MatrixRTC call who came with sound alone and turned
 * the camera on later has only the picture itself (`stream`) to tell it.
 */
function cameraOn(c: GridCall, p: GridParticipant): boolean {
    return (p.video || !!p.voice?.camera || (c.kind === 'matrixrtc' && !!p.stream)) && !p.videoMuted;
}

/**
 * Whether the screen we watch of `p` stands beside their camera's tile: always
 * a voice channel's; a MatrixRTC call's while their camera is on too, where
 * camera and screen go together, else it is their one tile's picture. A Muji
 * call names a screen (`p.screen`, libtacky 1.5.0) only where it has a line
 * of its own beside the camera's.
 */
function ownScreenTile(c: GridCall, p: GridParticipant): boolean {
    if (c.kind === 'muji') return !!p.screen;
    return c.kind === 'muxvoice' || (c.kind === 'matrixrtc' && c.both && !!p.screen && !!p.stream && cameraOn(c, p));
}

/** The stream when it carries a picture, else null: a tile shows its picture only then. */
function withVideo(s: MediaStream | null): MediaStream | null {
    return (s?.getVideoTracks?.().length ?? 0) > 0 ? s : null;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-group-call-view': AimGroupCallView;
    }
}
