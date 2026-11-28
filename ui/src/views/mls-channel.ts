import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { ChatEntry, Message } from '../protocol/model.js';
import { roomOf } from '../protocol/model.js';
import type { MlsChannelDevice, MlsNoticeKind } from '../protocol/mls-channel.js';
import { joinErrorText, mlsChannels, needsAppText, type MlsView } from '../state/mls-channels.js';
import { MLS1_NS, safetyCode } from '../protocol/mls-channel.js';
import { chatIsMegolm } from '../protocol/mux-megolm.js';
import { mlsRooms } from '../state/mls-rooms.js';
import { isPm } from '../state/muc-pm.js';
import { mux } from '../state/mux.js';
import { omemoDevices } from '../state/omemo.js';
import { registerDialog } from './sheets/registry.js';
import { registerComposerGate } from './composer-gates.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon, type IconName } from './icon.js';
import { shieldFor, trustControl, trustControlStyles, trustWord } from './trust-list.js';
import './sheet.js';
import './fingerprint.js';

/*
 * MLS channels (https://ns.another.im/mls/1; the MUX design §9 and
 * docs/mls-addendum.md) in the page: the padlock in the header and its
 * sheet -- where the channel stands, the history rule, every member's
 * devices with their OMEMO trust (an MLS member is vouched for by its
 * OMEMO identity), Verify, the owner's switches -- the composer's gate
 * while joining, refused, removed or holding an unvouched device, the
 * details row, the notice rows' words and the channel glyph.
 */

/** The header's and the details row's line for each state. */
export function mlsLine(v: MlsView): string {
    switch (v) {
        case 'ready':
            return t('End-to-end encrypted (MLS)');
        case 'compromised':
            return t('Unverified device in this channel');
        case 'refused':
            return t("The channel's server broke the rules. Sending stopped.");
        case 'untrusted':
            return t("Sending paused: a device you don't trust is here.");
        case 'locked':
            return t('Encryption changed. Sending stopped.');
        case 'joining':
            return t('Joining…');
        case 'verifying':
            return t('Checking devices…');
        case 'none':
            return t('Not joined');
        case 'unsupported':
            return needsAppText([MLS1_NS]);
        case 'removed':
            return t('You were removed from this channel.');
        case 'left':
            return t('You left this channel.');
        case 'failed':
            return t("Couldn't join the encrypted channel.");
        default:
            return '';
    }
}

function mlsGlyph(v: MlsView): IconName {
    if (v === 'compromised' || v === 'refused') return 'shieldCross';
    if (v === 'untrusted') return 'shieldQuestion';
    if (v === 'ready' || v === 'joining' || v === 'verifying') return 'lock';
    return 'lockOpen';
}

/**
 * The channel's glyph in the list and on the room's page: a padlock for an
 * MLS channel, else the channel's tag. `chat` is the list's row, or
 * (the room's page) whether the room's list says the channel is MLS; there
 * `jid` names the channel, so each one shows its own state.
 * A channel on its way in (joining, its devices checked) wears its padlock
 * dimmed, its line as the title: one per channel, never one for the room
 * (a room of many MLS channels joins them one after another).
 */
export function channelGlyph(store: Store | null | undefined, acc: string, chat: ChatEntry | boolean, size = 14, jid = ''): TemplateResult {
    if (typeof chat !== 'boolean' && chatIsMegolm(chat)) return megolmGlyph(size);
    const m = store ? mlsChannels(store) : null;
    if (!m || !(typeof chat === 'boolean' ? chat : m.isMls(acc, chat))) return icon('tag', size);
    const v = typeof chat !== 'boolean' ? m.view(acc, chat) : jid ? m.channelView(acc, jid) : 'ready';
    const alert = v === 'compromised' || v === 'refused';
    const title = mlsOnTheWay(v) ? mlsLine(v) : t('Encrypted channel');
    return html`<span class="mls-glyph ${alert ? 'mls-glyph--alert' : ''}" data-mls=${v} role="img" aria-label=${title} title=${title}
        >${icon(alert ? 'shieldCross' : 'lock', size)}</span
    >`;
}

/**
 * A Megolm channel's mark (https://ns.another.im/mux-megolm/0): the
 * padlock with a small Matrix "M" at its foot, its words "Matrix
 * encryption". Its state is the Matrix chat's (the encryption sheet's).
 */
export function megolmGlyph(size = 14): TemplateResult {
    const title = t('Encrypted channel (Matrix)');
    return html`<span class="mls-glyph megolm-glyph" data-megolm="1" role="img" aria-label=${title} title=${title} style="position:relative;display:inline-flex"
        >${icon('lock', size)}<span
            aria-hidden="true"
            style="position:absolute;right:-3px;bottom:-3px;font-size:${Math.max(7, Math.round(size * 0.5))}px;font-weight:700;line-height:1;background:var(--bg, Canvas);border-radius:2px;padding:0 1px"
            >M</span
        ></span
    >`;
}

/** Whether a channel is on its way in: joining, or in with its devices still checked. */
export function mlsOnTheWay(v: MlsView): boolean {
    return v === 'joining' || v === 'verifying';
}

/**
 * Above an MLS channel's composer while its devices are checked
 * (`verifying`, which can last minutes while a key fetch is retried), and
 * above a room's while MLS is on for it but this device is not in its
 * group yet (being made, joined by a welcome or repaired: `on` and not
 * `ready`, interop #39 s7): a quiet line, never an error. The composer
 * stays: what is sent meanwhile waits in libtacky (mls.tcl `outgoing`
 * holds it) and goes sealed by itself once the group is there.
 */
export function mlsComposerNote(store: Store, acc: string, chat: ChatEntry): TemplateResult | typeof nothing {
    const channels = mlsChannels(store);
    if (channels.view(acc, chat) === 'verifying') return html`<p class="mls-checking" role="status">${t('Checking devices…')}</p>`;
    if (!chat.groupchat || isPm(chat) || chat.mux_room || channels.isMls(acc, chat)) return nothing;
    const st = mlsRooms(store).status(acc, roomOf(chat.jid));
    if (!st?.on || st.ready) return nothing;
    return html`<p class="mls-checking" role="status">${t('Setting up encryption…')}</p>`;
}

/** The header's padlock for an MLS channel, opening its sheet; nothing for any other chat. */
export function mlsLockButton(store: Store, acc: string, chat: ChatEntry): TemplateResult | typeof nothing {
    const m = mlsChannels(store);
    const v = m.view(acc, chat);
    if (v === 'off') return nothing;
    return html`<button
        class="tool lock mls-lock ${v === 'compromised' || v === 'refused' ? 'mls-lock--alert' : v === 'untrusted' || v === 'locked' ? 'lock--off' : v === 'ready' || v === 'joining' || v === 'verifying' ? '' : 'lock--off'}"
        data-mls=${v}
        title=${mlsLine(v)}
        aria-haspopup="dialog"
        @click=${() => store.ui.open('mls-channel', { acc, jid: roomOf(chat.jid) })}
    >
        ${icon(mlsGlyph(v), 18)}<span class="sr-only">${mlsLine(v)}</span>
    </button>`;
}

/** The details page's encryption row for an MLS channel; null for any other chat. */
export function mlsDetailsRow(store: Store, acc: string, jid: string): TemplateResult | null {
    const m = mlsChannels(store);
    const v = m.view(acc, jid);
    if (v === 'off') return null;
    return html`<button type="button" class="row-button encryption-info mls ${v === 'ready' ? '' : 'off'}" @click=${() => store.ui.open('mls-channel', { acc, jid: roomOf(jid) })}>
        <span class="lock">${icon(mlsGlyph(v), 20)}</span>
        <span class="text">
            <strong>${t('Encryption information')}</strong>
            <span class="encryption-state">${mlsLine(v)}</span>
        </span>
        ${icon('chevronRight', 18)}
    </button>`;
}

/** A notice row's words (content `mls_channel`); `who` names `by`. */
export function mlsNoticeText(m: Message, who: string, own: boolean): string {
    const kind = (m.content?.kind ?? '') as MlsNoticeKind;
    switch (kind) {
        case 'joined':
            return t('History since you joined');
        case 'enabled':
            return own ? t('You turned on encryption') : who ? t('{name} turned on encryption', { name: who }) : t('Encryption turned on');
        case 'disabled':
            return own ? t('You turned off encryption') : who ? t('{name} turned off encryption', { name: who }) : t('Encryption turned off');
        case 'removed':
            return t('You were removed from this channel.');
        case 'left':
            return t('You left this channel.');
        case 'unvouched':
            return t('An unverified device was found and reported');
        case 'locked': {
            const why = (m.content?.reason ?? '').trim();
            return why === 'off' ? t('The owner turned encryption off') : t("This channel's encryption was reset");
        }
        case 'refused': {
            // The service's fault, in its words where it gave some.
            const why = (m.content?.reason ?? '').trim();
            return why ? t('Sending stopped: {reason}', { reason: why }) : t("The channel's server broke the rules. Sending stopped.");
        }
        default:
            return m.content?.body ?? '';
    }
}

export function mlsNoticeIcon(m: Message): IconName {
    switch (m.content?.kind) {
        case 'joined':
            return 'history';
        case 'disabled':
        case 'removed':
        case 'left':
            return 'lockOpen';
        case 'unvouched':
        case 'refused':
            return 'shieldCross';
        case 'locked':
            return 'lockOpen';
        default:
            return 'lock';
    }
}

/**
 * A row a verified member's device filled in: its mark's words. libtacky
 * names the holder's device (its OMEMO id) there; a bare JID, where one
 * is given, is named as the roster names it.
 */
export function filledFromLine(store: Store | undefined, from: string): string {
    if (!from.includes('@')) return t('Filled in from a member');
    const bare = from.split('/')[0] ?? '';
    const name = (bare && store?.state.roster.find((r) => r.jid === bare)?.name) || bare;
    return name ? t('Filled in from {name}', { name }) : t('Filled in from a member');
}

/** The devices grouped by person, ours first, then by name. */
export function byPerson(list: readonly MlsChannelDevice[], acc: string): Array<[string, MlsChannelDevice[]]> {
    const out = new Map<string, MlsChannelDevice[]>();
    for (const d of list) (out.get(d.jid) ?? out.set(d.jid, []).get(d.jid)!).push(d);
    return [...out.entries()].sort(([a], [b]) => (a === acc ? -1 : b === acc ? 1 : a.localeCompare(b)));
}

/** The sheet: where the channel stands, the history rule, the members' devices, the owner's switches. */
@customElement('aim-mls-channel')
export class AimMlsChannel extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        trustControlStyles,
        css`
            :host {
                display: contents;
            }
            .state {
                display: flex;
                align-items: center;
                gap: 10px;
            }
            .state .glyph {
                display: inline-flex;
                color: var(--lock-verified, var(--accent));
            }
            .state[data-mls='compromised'] .glyph,
            .state[data-mls='refused'] .glyph,
            .unvouched {
                color: var(--negative);
            }
            .state[data-mls='untrusted'] .glyph,
            .state[data-mls='locked'] .glyph {
                color: var(--warning);
            }
            .state[data-mls='joining'] .glyph,
            .state[data-mls='left'] .glyph,
            .state[data-mls='removed'] .glyph,
            .state[data-mls='unsupported'] .glyph,
            .state[data-mls='failed'] .glyph {
                color: var(--text-dim);
            }
            .people {
                list-style: none;
                margin: 0;
                padding: 0;
            }
            .person + .person {
                margin-top: 10px;
            }
            .person-head {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }
            .person-head .who {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-weight: 600;
            }
            .devices {
                list-style: none;
                margin: 4px 0 0;
                padding: 0 0 0 4px;
            }
            /* The device's name and key on the left (the key wraps by its groups), its trust and Remove at the end. */
            .device {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto auto;
                align-items: center;
                gap: 8px;
                min-height: 36px;
                padding: 4px 0;
            }
            .device .name {
                display: block;
                min-width: 0;
            }
            .device .fp {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                font-family: var(--font-mono, monospace);
                overflow-wrap: anywhere;
            }
            .history p {
                margin: 4px 0;
            }
            .safety .code {
                margin: 4px 0;
                font-family: var(--font-mono, monospace);
                font-size: 1.1em;
                letter-spacing: 0.05em;
            }
            .actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }
            .actions .btn {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            /* The state's line wraps rather than cut: it is the sheet's point. */
            .state .l1 {
                white-space: normal;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';
    @property({ attribute: false }) close: () => void = () => undefined;
    @state() private busy = false;

    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        const bump = () => this.requestUpdate();
        this.#off = [mlsChannels(this.store).subscribe(bump), mux(this.store).subscribe(bump)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const f of this.#off) f();
        this.#off = [];
    }

    #row(): ChatEntry | undefined {
        const k = this.jid.toLowerCase();
        return this.store.state.chats.find((c) => c.groupchat && roomOf(c.jid).toLowerCase() === k);
    }

    /** May we change the channel: manage-channels there (an owner's or an admin's). */
    #manager(): boolean {
        return mux(this.store).can(this.acc, this.jid, 'manage-channels') === true;
    }

    override render() {
        const m = mlsChannels(this.store);
        const row = this.#row();
        const v = m.view(this.acc, row ?? this.jid);
        const name = row?.name || this.jid;
        return html`<aim-sheet data-sheet="mls-channel" heading=${t('Encryption')}>
            ${v === 'off' ? this.#off_(name) : this.#on(v)}
        </aim-sheet>`;
    }

    /** A plain channel: an owner may turn MLS on. */
    #off_(name: string) {
        return html`<section class="card state" data-mls="off">
                <span class="glyph">${icon('lockOpen', 24)}</span>
                <span class="two"><span class="l1">${t('Not end-to-end encrypted')}</span><span class="l2">${name}</span></span>
            </section>
            ${this.#manager()
                ? html`<div class="actions">
                      <button type="button" class="btn enable" ?disabled=${this.busy || mlsChannels(this.store).available(this.acc) === false} @click=${() => void this.#enable(name)}>
                          ${icon('lock', 18)}${t('Turn on encryption…')}
                      </button>
                  </div>`
                : nothing}`;
    }

    #on(v: MlsView) {
        const m = mlsChannels(this.store);
        const st = m.status(this.acc, this.jid);
        const devices = v === 'ready' || v === 'compromised' || v === 'refused' || v === 'untrusted' ? m.members(this.acc, this.jid) : null;
        const code = v === 'ready' || v === 'untrusted' || v === 'compromised' ? safetyCode(st?.authenticator) : '';
        // Bringing someone in is an invitation they accept themselves (nobody is added without knowing it).
        const invite = (v === 'ready' || v === 'compromised' || v === 'untrusted') && mux(this.store).can(this.acc, this.jid, 'invite') !== false;
        const people = st?.people ?? 0;
        const count = st?.devices ?? 0;
        return html`<section class="card state" data-mls=${v}>
                <span class="glyph">${icon(mlsGlyph(v), 24)}</span>
                <span class="two">
                    <span class="l1 state-line">${mlsLine(v)}</span>
                    ${count ? html`<span class="l2 counts">${tn('{n} person', '{n} people', people)} · ${tn('{n} device', '{n} devices', count)}</span>` : nothing}
                </span>
            </section>
            ${v === 'locked'
                ? html`<p class="caption locked-line">${lockedWords(st?.lock).line}</p>
                      <div class="actions">
                          <button type="button" class="btn unlock" ?disabled=${this.busy} @click=${() => void this.#unlock(st?.lock)}>${lockedWords(st?.lock).button}</button>
                      </div>`
                : nothing}
            ${code
                ? html`<section class="card safety">
                      <h3>${t('Safety code')}</h3>
                      <p class="code" dir="ltr">${code}</p>
                      <p class="caption">${t('Compare with others in the channel. Epoch {n}.', { n: st?.epoch ?? 0 })}</p>
                  </section>`
                : nothing}
            ${v === 'failed' && st?.error ? html`<p class="error" role="alert">${joinErrorText(st.error)}</p>` : nothing}
            ${v === 'ready' || v === 'compromised' || v === 'joining' || v === 'verifying' || v === 'untrusted'
                ? html`<section class="card history">
                      <h3>${t('History')}</h3>
                      <p class="caption since">${t('History since you joined')}</p>
                      ${st?.history_from_members ? html`<p class="caption from-members">${t('Older messages come from verified members.')}</p>` : nothing}
                      ${this.#manager()
                          ? html`<label class="tick"
                                ><input
                                    type="checkbox"
                                    class="history-from-members"
                                    .checked=${!!st?.history_from_members}
                                    ?disabled=${this.busy || !st}
                                    @change=${(e: Event) => void this.#history((e.target as HTMLInputElement).checked)}
                                />${t('Members can fill in history')}</label
                            >`
                          : nothing}
                  </section>`
                : nothing}
            ${devices ? this.#devices(devices, v !== 'refused') : v === 'ready' || v === 'compromised' ? html`<p class="caption">${t('Loading…')}</p>` : nothing}
            ${invite
                ? html`<div class="actions">
                      <button type="button" class="btn btn--quiet invite" ?disabled=${this.busy} @click=${() => void this.#invite()}>${icon('personAdd', 18)}${t('Invite…')}</button>
                  </div>`
                : nothing}
            ${v === 'refused'
                ? html`<div class="actions">
                      <button type="button" class="btn btn--quiet leave" ?disabled=${this.busy} @click=${() => void this.#leave()}>${icon('logout', 18)}${t('Leave')}</button>
                      <button type="button" class="btn rejoin" ?disabled=${this.busy} @click=${() => void this.#join()}>${icon('login', 18)}${t('Join again')}</button>
                  </div>`
                : v === 'left' || v === 'failed' || v === 'none'
                  ? html`<div class="actions">
                        <button type="button" class="btn rejoin" ?disabled=${this.busy} @click=${() => void this.#join()}>${icon('login', 18)}${v === 'none' ? t('Join') : v === 'failed' ? t('Try again') : t('Join again')}</button>
                    </div>`
                  : nothing}`;
    }

    #devices(list: MlsChannelDevice[], removable = true) {
        return html`<section class="card members">
            <h3>${t('Devices')}</h3>
            <ul class="people">
                ${byPerson(list, this.acc).map(([jid, ds]) => {
                    const mine = jid === this.acc;
                    const who = mine ? t('You') : this.store.state.roster.find((r) => r.jid === jid)?.name || jid;
                    const unverified = !mine && ds.some((d) => d.vouched && !(d.trust === 'trusted' && d.verified));
                    return html`<li class="person" data-jid=${jid}>
                        <div class="person-head">
                            <span class="who" title=${jid}>${who}</span>
                            ${unverified
                                ? html`<button type="button" class="btn btn--quiet verify" @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid })}>${t('Verify…')}</button>`
                                : nothing}
                        </div>
                        <ul class="devices">
                            ${ds.map((d) => this.#device(jid, d, removable))}
                        </ul>
                    </li>`;
                })}
            </ul>
        </section>`;
    }

    #device(jid: string, d: MlsChannelDevice, removable = true) {
        const own = d.trust === 'own';
        const label = own ? t('This device') : t('Device {id}', { id: d.device });
        let end: TemplateResult;
        if (!d.vouched) {
            end = html`<span class="trust unvouched">${t('Not vouched')}${icon('shieldCross', 18)}</span>`;
        } else if (own) {
            end = html`<span class="trust plain">${t('This device')}</span>`;
        } else {
            // The member's own OMEMO list holds the key: its trust is set where OMEMO's is.
            const list = omemoDevices(this.store, this.acc, jid);
            const row = list.byFingerprint(d.fingerprint);
            end = row ? trustControl(this.store, list, row) : html`<span class="trust ${d.trust}">${trustWord(d.trust, d.verified)}${icon(shieldFor(d.trust, d.verified), 18)}</span>`;
        }
        return html`<li class="device ${d.vouched ? '' : 'device--unvouched'}" data-device=${d.device}>
            <span class="name">${label}<span class="fp" dir="ltr">${groups(d.fingerprint)}</span></span>
            ${end}
            ${!d.vouched && !own && removable
                ? html`<button type="button" class="head-button remove" title=${t('Remove device')} aria-label=${t('Remove device')} @click=${() => void this.#remove(d)}>
                      ${icon('personRemove', 16)}
                  </button>`
                : nothing}
        </li>`;
    }

    async #enable(name: string) {
        this.busy = true;
        await enableMls(this.store, this.acc, this.jid, name);
        this.busy = false;
    }

    async #invite() {
        const to = await this.store.ui.prompt({ title: t('Invite to the channel'), label: t('Address'), placeholder: 'name@example.org', confirm: t('Invite') });
        if (!to?.trim()) return;
        this.busy = true;
        const why = await mlsChannels(this.store).invite(this.acc, this.jid, to);
        this.busy = false;
        if (!why) this.store.ui.toast(t('Invitation sent'), 3000);
    }

    async #unlock(lock: string | undefined) {
        this.busy = true;
        await unlockMls(this.store, this.acc, this.jid, lock);
        this.busy = false;
    }

    async #leave() {
        this.busy = true;
        await mlsChannels(this.store).leave(this.acc, this.jid);
        this.busy = false;
    }

    async #history(on: boolean) {
        this.busy = true;
        await mlsChannels(this.store).setHistoryFromMembers(this.acc, this.jid, on);
        this.busy = false;
    }

    async #join() {
        this.busy = true;
        const why = await mlsChannels(this.store).join(this.acc, this.jid);
        this.busy = false;
        if (why) this.store.ui.toast(why, 5000);
    }

    async #remove(d: MlsChannelDevice) {
        this.busy = true;
        await mlsChannels(this.store).removeDevice(this.acc, this.jid, d);
        this.busy = false;
    }
}

/** A locked channel's line (`lock` off or regroup) and its one button. */
export function lockedWords(lock: string | undefined): { line: string; button: string } {
    return lock === 'off'
        ? { line: t('The owner turned encryption off. Messages here would no longer be end-to-end encrypted.'), button: t('Use without encryption') }
        : { line: t("This channel's encryption was reset."), button: t('Join the new group') };
}

/**
 * The user's word on a locked channel (`mls channel_unlock`): for encryption
 * turned off, after a question (what follows goes in the clear); for a new
 * group, at once. '' when done or not asked to, else the words.
 */
export async function unlockMls(store: Store, acc: string, jid: string, lock: string | undefined): Promise<string> {
    if (lock === 'off') {
        const ok = await store.ui.confirm({
            title: t('Use without encryption'),
            text: t('Messages here would no longer be end-to-end encrypted.'),
            confirm: t('Use without encryption'),
            danger: true,
        });
        if (!ok) return '';
    }
    return mlsChannels(store).unlock(acc, jid);
}

/**
 * Turn MLS on for a channel, after one short question: apps without MLS
 * are put out and cannot come back (§9). '' when done or not asked to,
 * else the words.
 */
export async function enableMls(store: Store, acc: string, jid: string, name: string): Promise<string> {
    const ok = await store.ui.confirm({
        title: t('Turn on encryption'),
        text: t('Apps without MLS will leave {channel} and can’t join it again.', { channel: name }),
        confirm: t('Turn on'),
    });
    if (!ok) return '';
    return mlsChannels(store).enable(acc, jid);
}

/** A fingerprint in groups of eight, as the OMEMO windows show one. */
function groups(fp: string): string {
    return (fp.match(/.{1,8}/g) ?? []).join(' ');
}

/*
 * The composer of an MLS channel while it cannot send: joining, a build
 * without MLS, refused or left, removed, or an unvouched device in the
 * group (§8: nothing goes to a group holding one).
 */
registerComposerGate(({ store, acc, chat }) => {
    const m = mlsChannels(store);
    // Any channel that requires what this app lacks, MLS or a feature it does not know.
    const lacks = m.missing(acc, chat);
    if (lacks.length)
        return html`<div class="composer-gate needs-gate" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${needsAppText(lacks)}</div>`;
    const v = m.view(acc, chat);
    // Verifying: the composer stays (sends wait in libtacky), a quiet line above it (mlsComposerNote).
    if (v === 'off' || v === 'ready' || v === 'verifying') return null;
    const jid = roomOf(chat.jid);
    const line = v === 'compromised' ? t('Sending paused: an unverified device is here.') : mlsLine(v);
    // A locked channel (encryption off, or its group replaced): what happened, and the user's one way on.
    if (v === 'locked') {
        const lock = m.status(acc, jid)?.lock;
        const w = lockedWords(lock);
        return html`<div
            class="composer-gate mls-gate"
            data-mls=${v}
            data-lock=${lock ?? ''}
            role="status"
            style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:12px 16px;color:var(--text-dim);text-align:center"
        >
            <span>${w.line}</span>
            <button type="button" class="btn btn--quiet unlock" @click=${() => void unlockMls(store, acc, jid, lock)}>${w.button}</button>
        </div>`;
    }
    // The service's own fault: removing a device fixes nothing, only leaving or joining again.
    if (v === 'refused')
        return html`<div
            class="composer-gate mls-gate"
            data-mls=${v}
            role="status"
            style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:12px 16px;color:var(--text-dim);text-align:center"
        >
            <span>${line}</span>
            <button type="button" class="btn btn--quiet leave" @click=${() => void m.leave(acc, jid)}>${t('Leave')}</button>
            <button
                type="button"
                class="btn btn--quiet rejoin"
                @click=${async () => {
                    const why = await m.join(acc, jid);
                    if (why) store.ui.toast(why, 5000);
                }}
            >
                ${t('Join again')}
            </button>
        </div>`;
    const act =
        v === 'compromised' || v === 'untrusted'
            ? html`<button type="button" class="btn btn--quiet review" @click=${() => store.ui.open('mls-channel', { acc, jid })}>${t('Review devices…')}</button>`
            : v === 'left' || v === 'failed' || v === 'none'
              ? html`<button
                    type="button"
                    class="btn btn--quiet rejoin"
                    @click=${async () => {
                        const why = await m.join(acc, jid);
                        if (why) store.ui.toast(why, 5000);
                    }}
                >
                    ${v === 'none' ? t('Join') : v === 'failed' ? t('Try again') : t('Join again')}
                </button>`
              : nothing;
    return html`<div
        class="composer-gate mls-gate"
        data-mls=${v}
        role="status"
        style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px;padding:12px 16px;color:var(--text-dim);text-align:center"
    >
        <span>${line}</span> ${act}
    </div>`;
});

registerDialog('mls-channel', { surfaces: ['modal'], width: '440px' }, (props, { store, close }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-mls-channel .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .close=${close}></aim-mls-channel>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-mls-channel': AimMlsChannel;
    }
}
