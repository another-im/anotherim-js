import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { sameChat, type ChatEntry } from '../protocol/model.js';
import { isPm } from '../state/muc-pm.js';
import { isMtproto, mtproto } from '../state/mtproto.js';
import { refusal, secretChats } from '../state/otr.js';
import { bareJid, isSecret, isVerified, otrGroups, resourceOf, secretName, secretRow } from '../state/secret-chat.js';
import { isSelfChat } from '../state/self-chat.js';
import { gatewayFor } from '../state/gateway-chat.js';
import { foreignMtprotoAllowed, mtprotoEnabled } from '../state/preferences.js';
import { onStoreOpen, type Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { registerComposerGate } from './composer-gates.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { endAndWipe } from './secret-bar.js';
import { secretLock, secretLockStyles } from './secret-lock.js';
import { sharedStyles } from './shared-styles.js';
import { registerSheet } from './sheets/registry.js';
import { otrErrorWords, trustText } from './secret-words.js';
import { experimentalBadge, experimentalBadgeStyles } from './mtproto-direct.js';
import './secret-bar.js';
import './sheet.js';

/*
 * OTR secret chats, the feature module (libtacky module `otr`; the state is
 * state/otr.ts and state/secret-chat.ts), and the one "Start secret chat"
 * every person's row, header and contact page carries: OTR, a
 * Telegram-style chat (mtproto-direct.ts) or a Telegram one (e2e-bar.ts) by
 * the tap rule, any of them from its own menu, never by itself, asking which
 * device when the contact is online on several; a secret chat's own verbs
 * on its row and header; the composer's stand-in while nothing can be sent;
 * the device picker and the verification sheet (SMP first, the
 * fingerprints by hand second); and the module's errors for a chat not on
 * screen.
 */

/**
 * Start a secret chat with a contact: OTR is with one device, so with one
 * online it starts at once, with several the picker asks which, and with
 * none the user is told there is nobody to talk to yet. Nothing is trusted
 * by starting: the chat is unverified until SMP or the user's comparison.
 */
export async function startSecretChat(store: Store, acc: string, jid: string): Promise<void> {
    const ctl = secretChats(store);
    const contact = bareJid(jid);
    let devices: string[];
    try {
        devices = await ctl.devices(acc, contact);
    } catch (err) {
        store.ui.toast(refusal(err), 5000);
        return;
    }
    if (devices.length === 0) {
        store.ui.toast(t('No device of theirs is online. A secret chat needs one.'), 5000);
        return;
    }
    if (devices.length === 1) {
        await ctl.start(acc, devices[0]!);
        return;
    }
    store.ui.open('secret-start', { acc, jid: contact, devices });
}

/** End the session, asked first; the chat and its messages stay, ended. */
export async function endSecretChat(store: Store, acc: string, chat: ChatEntry): Promise<void> {
    const name = secretName(chat, store.state.chats);
    const ok = await store.ui.confirm({
        title: t('End secret chat'),
        text: t('End the secret chat with {name}? Both sides throw the keys away; the messages stay on this device until you delete the chat.', { name }),
        confirm: t('End'),
        danger: true,
    });
    if (ok) secretChats(store).end(acc, chat.jid);
}

/** What a secret chat's row and header menus offer. */
function secretVerbs(acc: string, chat: ChatEntry, store: Store): MenuItem[] {
    const ctl = secretChats(store);
    const s = ctl.session(acc, chat.jid);
    if (s.state === 'pending') {
        return [
            { label: t('Accept secret chat'), icon: 'check', separator: true, run: () => ctl.accept(acc, chat.jid) },
            { label: t('Decline'), icon: 'close', run: () => ctl.decline(acc, chat.jid) },
        ];
    }
    const items: MenuItem[] = [];
    if (s.state === 'encrypted') {
        items.push({ label: t('Verify…'), icon: 'shieldQuestion', separator: true, run: () => store.ui.open('secret-verify', { acc, jid: chat.jid }) });
    }
    if (s.state === 'plaintext' || s.state === 'finished') {
        items.push({ label: t('Start again'), icon: 'lock', separator: true, run: () => void ctl.start(acc, chat.jid) });
    }
    if (s.state === 'encrypted' || s.state === 'awaiting') {
        items.push({ label: t('End secret chat…'), icon: 'close', danger: true, run: () => void endSecretChat(store, acc, chat) });
    }
    items.push({ label: t('Delete secret chat…'), icon: 'trash', danger: true, run: () => void endAndWipe(store, acc, chat.jid) });
    return items;
}

/**
 * The kinds of secret chat this app starts: OTR and the Telegram-style
 * chat (experimental) with an XMPP contact, a Telegram secret chat with a
 * Telegram contact through their gateway (e2e-bar.ts).
 */
export type SecretKind = 'otr' | 'mtproto' | 'telegram';

/** One kind as the start entry's own menu lists it. */
export interface SecretOption {
    kind: SecretKind;
    /** Whether the contact can take it now. */
    available: boolean;
    /** Why not, one line; '' when it is available. */
    reason: string;
}

/**
 * Whether the one "Start secret chat" is drawn on a row: a one-to-one chat
 * with a person -- an XMPP contact or a gateway's user -- and not a room, a
 * room's private message, our own chat or a secret chat already. It is
 * drawn even when no kind is open to them, inactive (the user, 2026-11-02:
 * "legacy XMPP contact (which still has 'start secret chat' button but its
 * inactive)").
 */
export function showsSecretStart(acc: string, chat: ChatEntry | null | undefined): boolean {
    if (!chat || chat.groupchat || isPm(chat) || isSecret(chat) || isMtproto(chat)) return false;
    return !isSelfChat(chat, acc) && chat.jid.includes('@');
}

/**
 * Which kinds a contact can take, and the one a tap starts -- the user's
 * rule, 2026-11-02: "if [OTR is] announced - prefer it. Then, if MTProto
 * PFS is announced (while no OTR) - use it. If both announced - prefer OTR
 * (because of SMP)"; and, the same day, "'Start secret chat' should be the
 * same for both XMPP contacts (OTR/MTProto) or Telegram contacts (MTProto)
 * or legacy XMPP contact (which still has 'start secret chat' button but
 * its inactive)". OTR is announced by the caps of a device of theirs
 * (urn:tacky:otr:0, `otr_capable`) or by OTR's whitespace tag on a message
 * of theirs (`otr_tagged`), and needs a device online; the Telegram-style
 * chat by a device online taking the direct mode (`mtproto_direct_capable`);
 * a Telegram secret chat by a Telegram contact whose gateway relays them
 * (`mtproto_capable`). Nothing announced, nothing is preferred: the entry
 * is inactive. The browser build has no `mtproto` module, so neither
 * MTProto kind is there. The Telegram-style kind is not there either while
 * Expert settings' "Allow foreign E2EE in XMPP" is off
 * (`foreignMtprotoAllowed`, off by default; the user, 2026-11-04): not
 * offered, not preferred, not listed. With Expert settings' "Telegram
 * secret chats" off (`mtprotoEnabled`, on by default; the user,
 * 2026-11-07) neither MTProto kind is listed, and a contact through a
 * gateway, whom OTR does not reach, has no kind at all: no entry.
 */
export function secretOptions(store: Store, acc: string, chat: ChatEntry): { options: SecretOption[]; preferred: SecretKind | null } {
    const row = store.state.chats.find((c) => sameChat(c, acc, chat.jid));
    const relayed = mtproto(store).capable(acc, chat.jid);
    // libtacky's mtproto_capable already says the contact is a gateway's
    // user, the row's word too while MTProto secret chats are switched off.
    const gateway = gatewayFor(store, acc, chat.jid) ?? (relayed || row?.mtproto_capable === true ? { kind: 'telegram' } : null);
    const browser = store.backend.browser;
    const notHere = t('Not available in the browser');
    const throughGateway = t('Not through a gateway');
    const otrAnnounced = row?.otr_capable === true || row?.otr_tagged === true;
    const otr = gateway
        ? throughGateway
        : !otrAnnounced
          ? t('No device of theirs announces it')
          : row?.presence === ''
            ? t('No device of theirs is online')
            : '';
    const direct = browser ? notHere : gateway ? throughGateway : mtproto(store).directCapable(acc, chat.jid) ? '' : t('No device of theirs takes it');
    const telegram = browser
        ? notHere
        : relayed
          ? ''
          : gateway?.kind.toLowerCase() === 'telegram'
            ? t('Their gateway does not relay them')
            : t('Only with Telegram contacts');
    const mtprotoOn = mtprotoEnabled(store.settings);
    if (gateway && !mtprotoOn) return { options: [], preferred: null };
    const options: SecretOption[] = [
        { kind: 'otr', available: !otr, reason: otr },
        ...(foreignMtprotoAllowed(store.settings) ? [{ kind: 'mtproto' as const, available: !direct, reason: direct }] : []),
        ...(mtprotoOn ? [{ kind: 'telegram' as const, available: !telegram, reason: telegram }] : []),
    ];
    return { options, preferred: options.find((o) => o.available)?.kind ?? null };
}

function startKind(store: Store, acc: string, jid: string, kind: SecretKind): void {
    if (kind === 'telegram') void mtproto(store).start(acc, jid);
    else if (kind === 'mtproto') void mtproto(store).startDirect(acc, jid);
    else void startSecretChat(store, acc, jid);
}

/**
 * The padlock's starters (chat-view.ts `#lockMenu`, `#lockSelector`; the
 * user, 2026-11-04: "missing 'Start secret chat…' button. And if someone
 * uses also anotherim-js the buttons 'Start secret chat (OTR)' and 'Start
 * secret chat (MTProto)'"), beside the one "Start secret chat" of the
 * header, the row and the contact page, which stay. Whose client speaks
 * what is judged by what it announces, never by its server's domain:
 *
 * - a Telegram contact through a gateway: "Start secret chat…", a Telegram
 *   secret chat, greyed with the reason when their gateway does not relay
 *   them (or in the browser);
 * - an XMPP contact whose device announces OTR (urn:tacky:otr:0 in its caps,
 *   `otr_capable`, or OTR's whitespace tag, `otr_tagged`): "Start secret
 *   chat (OTR)…", greyed while no device of theirs is online;
 * - an XMPP contact with a device online announcing the direct mode
 *   (urn:tacky:mtproto-direct:0, `mtproto_direct_capable`), and only with
 *   Expert settings' "Allow foreign E2EE in XMPP" on: "Start secret chat (MTProto)…". A Matrix
 *   one would follow here, under a switch of its own.
 *
 * Nothing for a room, a private message, our own chat, a secret chat, or
 * a contact who announces none of them.
 */
export function padlockStarters(store: Store, acc: string, chat: ChatEntry): MenuItem[] {
    if (!showsSecretStart(acc, chat)) return [];
    const { options } = secretOptions(store, acc, chat);
    const option = (kind: SecretKind) => options.find((o) => o.kind === kind);
    const item = (kind: SecretKind, label: string): MenuItem => {
        const o = option(kind)!;
        return {
            label,
            icon: 'lock',
            ...(o.available ? {} : { disabled: true, subtitle: o.reason }),
            run: () => startKind(store, acc, chat.jid, kind),
        };
    };
    const gateway = gatewayFor(store, acc, chat.jid);
    if (gateway || mtproto(store).capable(acc, chat.jid)) {
        const telegram = !gateway || gateway.kind.toLowerCase() === 'telegram';
        // Not with Expert settings' "Telegram secret chats" off.
        return telegram && option('telegram') ? [item('telegram', t('Start secret chat…'))] : [];
    }
    const row = store.state.chats.find((c) => sameChat(c, acc, chat.jid));
    const items: MenuItem[] = [];
    if (row?.otr_capable === true || row?.otr_tagged === true) items.push(item('otr', t('Start secret chat (OTR)…')));
    if (option('mtproto')?.available) items.push(item('mtproto', t('Start secret chat (MTProto)…')));
    return items;
}

function kindLabel(kind: SecretKind): string {
    if (kind === 'otr') return t('OTR secret chat');
    return kind === 'mtproto' ? t('Telegram-style secret chat') : t('Telegram secret chat');
}

/**
 * The one "Start secret chat" (the user, 2026-11-02: "normally we have one
 * 'Start secret chat' button, but right click/long tap to it allows to open
 * any supported type of secret chats, while other types will be
 * inactive"): a tap starts the kind secretOptions prefers; a right click,
 * a long press or the context-menu key opens a menu of every kind, those
 * the contact cannot take disabled with the reason under them, the one a
 * tap starts checked. With no kind open the entry itself is inactive, its
 * own menu still there to say why for each.
 */
function startEntry(store: Store, acc: string, chat: ChatEntry | null): MenuItem | null {
    if (!chat || !showsSecretStart(acc, chat)) return null;
    const { options, preferred } = secretOptions(store, acc, chat);
    // A gateway's contact with MTProto secret chats off: no kind reaches them.
    if (options.length === 0) return null;
    return {
        label: t('Start secret chat'),
        icon: 'lock',
        ...(preferred ? {} : { inactive: true, subtitle: t('Not available') }),
        run: () => {
            if (preferred) startKind(store, acc, chat.jid, preferred);
        },
        context: options.map((o): MenuItem => {
            const line = o.reason || (o.kind === 'mtproto' ? t('Experimental') : '');
            return {
                label: kindLabel(o.kind),
                icon: 'lock',
                disabled: !o.available,
                checked: o.kind === preferred,
                ...(line ? { subtitle: line } : {}),
                run: () => startKind(store, acc, chat.jid, o.kind),
            };
        }),
    };
}

contribute('chat-header', 110, ({ acc, chat }, store) => (isSecret(chat) ? secretVerbs(acc, chat, store) : [startEntry(store, acc, chat)]));
contribute('chat-row', 155, ({ acc, chat }, store) => (isSecret(chat) ? secretVerbs(acc, chat, store) : [startEntry(store, acc, chat)]));
contribute('contact-info', 90, ({ acc, jid, chat, kind }, store) => {
    const row = chat ?? ({ jid, name: '', groupchat: false } as unknown as ChatEntry);
    // A stranger is offered only a Telegram secret chat, as before the one entry.
    if (kind === 'stranger') return [mtproto(store).capable(acc, jid) && startEntry(store, acc, row)];
    return [kind === 'contact' && startEntry(store, acc, row)];
});

/*
 * The composer gives way while nothing can be sent: a request to answer,
 * the key exchange under way, an ended or unstarted session (aim-secret-gate,
 * secret-bar.ts), and a changed key not yet looked at -- libtacky holds every
 * send then, so the field would only fill failed rows.
 */
registerComposerGate(({ store, acc, chat }) => {
    if (!isSecret(chat)) return null;
    const s = secretChats(store).session(acc, chat.jid);
    if (s.state === 'encrypted' && !s.fingerprintChanged) return null;
    return html`<aim-secret-gate .store=${store} .acc=${acc} .chat=${chat}></aim-secret-gate>`;
});

/* The module's errors for a secret chat that is not on screen still get a line (the open one's bar shows its own). */
onStoreOpen((store) => {
    for (const name of ['Error', '<Error>']) {
        store.backend.on('otr', name, (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            const st = store.state;
            if (jid && st.openChat === jid && st.activeAccount === acc) return;
            const row = secretRow(st.chats, acc, jid);
            const who = row ? secretName(row, st.chats) : bareJid(jid) || t('Secret chat');
            // Our words only: the peer's text is theirs to choose, and a
            // toast speaks with the app's voice (the bar quotes it).
            store.ui.toast(t('{who}: {text}', { who, text: otrErrorWords(String(args.text ?? '')).line }), 5000);
        });
    }
});

/**
 * "Start secret chat": the picker for a contact online on several devices.
 * One row per device, its resource first since that is what tells them
 * apart; a pick is `otr start` with that full JID, and the chat opens.
 */
@customElement('aim-secret-start')
export class AimSecretStart extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        experimentalBadgeStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 380px;
            }

            .device strong {
                display: block;
                font-weight: 600;
            }

            .device small {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The contact's bare JID. */
    @property({ type: String }) jid = '';
    /** Their online full JIDs, most available first (`otr resources`, `mtproto devices`). */
    @property({ attribute: false }) devices: string[] = [];
    /**
     * Which secret chat starts: `otr` (OTR, `otr start`) or `mtproto` (a
     * Telegram-style one, experimental: `mtproto start` with the device).
     */
    @property({ type: String }) protocol: 'otr' | 'mtproto' = 'otr';
    /** A line per device under its name (the app and presence); its full JID where there is none. */
    @property({ attribute: false }) notes: Record<string, string> = {};

    override render() {
        // This account's row: another account may know the same JID by another name.
        const row = this.store.state.chats.find((c) => sameChat(c, this.acc, this.jid));
        const name = row?.name || this.jid;
        const tg = this.protocol === 'mtproto';
        return html`<aim-sheet data-sheet="secret-start" heading=${t('Start secret chat')}>
            <p class="caption">
                ${tg
                    ? html`${experimentalBadge()}
                      ${t('A Telegram-style secret chat is with one device of {name}’s, and is kept on this device only. Which device?', { name })}`
                    : t('A secret chat is with one device of {name}’s, and is kept on this device only. Which device?', { name })}
            </p>
            <ul class="rows">
                ${this.devices.map(
                    (full) => html`<li>
                        <button class="pick device" data-jid=${full} @click=${() => this.#pick(full)}>
                            ${icon('lock', 18)}
                            <span>
                                <strong>${resourceOf(full) || full}</strong>
                                <small>${this.notes[full] || full}</small>
                            </span>
                        </button>
                    </li>`,
                )}
            </ul>
            <span slot="actions" class="spacer"></span>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
        </aim-sheet>`;
    }

    #pick(full: string) {
        this.#close();
        if (this.protocol === 'mtproto') void mtproto(this.store).start(this.acc, full, true);
        else void secretChats(this.store).start(this.acc, full);
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('secret-start', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const devices = Array.isArray(props.devices) ? props.devices.map(String) : [];
    const protocol = props.protocol === 'mtproto' ? 'mtproto' : 'otr';
    const notes = props.notes && typeof props.notes === 'object' && !Array.isArray(props.notes) ? (props.notes as Record<string, string>) : {};
    return html`<aim-secret-start
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .devices=${devices}
        .protocol=${protocol}
        .notes=${notes}
    ></aim-secret-start>`;
});

/**
 * Verify a secret chat: is it really them at the other end? Two ways, SMP
 * first as the stronger (the user: "SMP preferred, but manual verification
 * is also possible"):
 *
 * - Question: the Socialist Millionaires' Protocol. Ask a question only
 *   they can answer, or leave it empty and type a secret agreed elsewhere;
 *   neither side learns the other's answer, only whether the two match.
 *   When they asked, their question waits here for our answer.
 * - Fingerprint: both keys in OTR's five groups of eight (and the seven
 *   emoji), to compare over a call or in person, and "Mark as verified".
 *
 * Nothing is trusted by itself: the lock stays yellow until one of these.
 * A changed key is shown here first, its chat held until it is looked at.
 */
@customElement('aim-secret-verify')
export class AimSecretVerify extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        secretLockStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            .seg {
                display: flex;
                padding: 3px;
                margin-bottom: 14px;
                border-radius: var(--radius-control);
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
            }

            .seg button {
                flex: 1 1 0;
                min-width: 0;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .seg button[aria-checked='true'] {
                background: var(--surface);
                color: var(--text-primary);
                font-weight: 600;
                box-shadow: var(--shadow-raised);
            }

            .status {
                display: flex;
                align-items: center;
                gap: 8px;
                margin: 0 0 12px;
            }

            .changed {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: 1px solid var(--warning);
            }

            .question {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-left: 3px solid var(--accent);
                background: var(--field);
                border-radius: var(--radius-control);
                overflow-wrap: anywhere;
            }

            .running {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 12px 0;
                color: var(--text-dim);
            }

            .spin {
                width: 16px;
                height: 16px;
                border: 2px solid var(--hairline);
                border-top-color: var(--accent);
                border-radius: 50%;
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .spin {
                    animation: none;
                }
            }

            .result {
                margin: 0 0 12px;
                padding: 12px;
                border-radius: var(--radius-control);
                font-weight: 600;
            }

            .result--succeeded {
                border: 1px solid var(--positive);
                color: var(--positive);
            }

            .result--failed {
                border: 1px solid var(--negative);
                color: var(--negative);
            }

            .result--aborted {
                border: 1px solid var(--hairline);
                color: var(--text-dim);
            }

            .key h3 {
                font-size: var(--font-size);
            }

            .groups {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 12px;
                margin: 0;
                padding: 0;
                border: 0;
                background: none;
                text-align: left;
                font-family: var(--font-mono);
                color: var(--text-primary);
                cursor: copy;
            }

            .groups span {
                white-space: nowrap;
            }

            .emoji {
                font-size: 22px;
                letter-spacing: 2px;
            }

            .pending {
                margin: 0;
                color: var(--text-dim);
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The secret chat's JID: the peer's full JID. */
    @property({ type: String }) jid = '';
    /** Which way is in front: `smp` (the question) or `manual` (the fingerprints). */
    @property({ type: String }) way: 'smp' | 'manual' = 'smp';

    @state() private question = '';
    @state() private answer = '';
    @state() private ours = '';

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const ctl = secretChats(this.store);
        this.#off = ctl.subscribe(() => this.requestUpdate());
        ctl.ours(this.acc).then(
            (fp) => (this.ours = fp),
            () => undefined,
        );
        // A changed key is the first thing to look at.
        if (ctl.session(this.acc, this.jid).fingerprintChanged) this.way = 'manual';
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const ctl = secretChats(this.store);
        const s = ctl.session(this.acc, this.jid);
        const row = secretRow(this.store.state.chats, this.acc, this.jid);
        const name = row ? secretName(row, this.store.state.chats) : bareJid(this.jid);
        const asked = ctl.smp(this.acc, this.jid).phase === 'asked';
        const way = asked ? 'smp' : this.way;
        return html`<aim-sheet data-sheet="secret-verify" heading=${t('Verify {name}', { name })}>
            <p class="status" data-trust=${s.trust}>${secretLock(s.trust, 16)} <span>${trustText(s.trust)}</span></p>
            <div class="seg" role="radiogroup" aria-label=${t('How to verify')}>
                <button role="radio" class="way-smp" aria-checked=${way === 'smp' ? 'true' : 'false'} @click=${() => (this.way = 'smp')}>
                    ${t('Question')}
                </button>
                <button role="radio" class="way-manual" aria-checked=${way === 'manual' ? 'true' : 'false'} @click=${() => (this.way = 'manual')}>
                    ${t('Fingerprints')}
                </button>
            </div>
            ${way === 'smp' ? this.#smp(name) : this.#fingerprints(name)}
        </aim-sheet>`;
    }

    #smp(name: string) {
        const ctl = secretChats(this.store);
        const s = ctl.session(this.acc, this.jid);
        const run = ctl.smp(this.acc, this.jid);
        const close = html`<span slot="actions" class="spacer"></span>
            <button slot="actions" class="btn btn--quiet close" @click=${this.#close}>${t('Close')}</button>`;
        if (s.state !== 'encrypted') {
            return html`<p class="pending">${t('The secret chat is not encrypted yet: verify once it is.')}</p>
                ${close}`;
        }
        switch (run.phase) {
            case 'asked':
                return html`${run.question
                        ? html`<p class="caption">${t('{name} asks:', { name })}</p>
                              <p class="question">${run.question}</p>`
                        : html`<p class="caption">${t('{name} wants to compare a secret you both know. Type it exactly as you agreed.', { name })}</p>`}
                    <form id="smp" @submit=${this.#respond}>
                        <label class="field">
                            <span>${run.question ? t('Your answer') : t('Shared secret')}</span>
                            <input id="smp-secret" type="text" autocomplete="off" autofocus .value=${this.answer} @input=${this.#onAnswer} />
                        </label>
                    </form>
                    <span slot="actions" class="spacer"></span>
                    <button slot="actions" class="btn btn--quiet abort" @click=${() => ctl.smpAbort(this.acc, this.jid)}>${t('Decline')}</button>
                    <button slot="actions" class="btn go" form="smp" type="submit" ?disabled=${!this.answer.trim()}>${t('Answer')}</button>`;
            case 'progress':
                return html`<div class="running" role="status"><span class="spin"></span><span>${t('Verifying with {name}…', { name })}</span></div>
                    <span slot="actions" class="spacer"></span>
                    <button slot="actions" class="btn btn--quiet abort" @click=${() => ctl.smpAbort(this.acc, this.jid)}>${t('Cancel')}</button>`;
            case 'succeeded':
            case 'failed':
            case 'aborted':
                return html`<p class="result result--${run.phase}" role="status">
                        ${run.phase === 'succeeded'
                            ? t('Verified: {name} gave the same answer.', { name })
                            : run.phase === 'failed'
                              ? t('Not verified: the answers did not match. It may not be {name} at the other end, or the answer was typed differently.', { name })
                              : t('The verification was cancelled.')}
                    </p>
                    <span slot="actions" class="spacer"></span>
                    ${run.phase === 'succeeded'
                        ? nothing
                        : html`<button slot="actions" class="btn btn--quiet again" @click=${() => ctl.smpReset(this.acc, this.jid)}>${t('Try again')}</button>`}
                    <button slot="actions" class="btn done" @click=${this.#done}>${t('Close')}</button>`;
        }
        return html`<p class="caption">
                ${t('Ask something only {name} can answer, or leave the question empty and type a secret you agreed on elsewhere. Neither of you sees the other’s answer: only whether the two match.', { name })}
            </p>
            <form id="smp" @submit=${this.#ask}>
                <label class="field">
                    <span>${t('Question (optional)')}</span>
                    <input id="smp-question" type="text" autocomplete="off" .value=${this.question} @input=${this.#onQuestion} />
                </label>
                <label class="field">
                    <span>${this.question.trim() ? t('Answer') : t('Shared secret')}</span>
                    <input id="smp-secret" type="text" autocomplete="off" .value=${this.answer} @input=${this.#onAnswer} />
                </label>
            </form>
            <span slot="actions" class="spacer"></span>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn go" form="smp" type="submit" ?disabled=${!this.answer.trim()}>${t('Verify')}</button>`;
    }

    #fingerprints(name: string) {
        const ctl = secretChats(this.store);
        const s = ctl.session(this.acc, this.jid);
        const verified = isVerified(s.trust);
        return html`${s.fingerprintChanged
                ? html`<p class="changed" role="alert">
                      ${t('{name}’s key changed. Nothing is sent in this chat until you have looked at the new one: compare it, then mark it verified or keep it unverified.', { name })}
                  </p>`
                : nothing}
            <section class="card key theirs">
                <h3>${name}</h3>
                ${s.fingerprint
                    ? html`${this.#key(s.fingerprint)} ${s.emoji ? html`<div class="emoji" aria-label=${t('The key as emoji')}>${s.emoji}</div>` : nothing}`
                    : html`<p class="pending">${t('Their key arrives once the secret chat is set up.')}</p>`}
            </section>
            <section class="card key ours">
                <h3>${t('This device')}</h3>
                ${this.ours ? this.#key(this.ours) : html`<p class="pending">${t('Working…')}</p>`}
            </section>
            <p class="caption">${t('Compare both with what {name} sees, over a call or in person. Only mark it verified if every group matches.', { name })}</p>
            <span slot="actions" class="spacer"></span>
            ${s.fingerprint && (verified || s.fingerprintChanged)
                ? html`<button slot="actions" class="btn btn--quiet unverify" @click=${() => ctl.verify(this.acc, this.jid, s.fingerprint, false)}>
                      ${s.fingerprintChanged ? t('Keep unverified') : t('Mark as not verified')}
                  </button>`
                : nothing}
            ${s.fingerprint && (!verified || s.fingerprintChanged)
                ? html`<button slot="actions" class="btn mark" @click=${() => ctl.verify(this.acc, this.jid, s.fingerprint, true)}>${t('Mark as verified')}</button>`
                : html`<button slot="actions" class="btn done" @click=${this.#close}>${t('Close')}</button>`}`;
    }

    #key(hex: string) {
        const groups = otrGroups(hex);
        return html`<button class="groups" type="button" title=${t('Copy the fingerprint')} @click=${() => void this.store.ui.copy(groups.join(' '), t('Fingerprint copied'))}>
            ${groups.map((g) => html`<span>${g}</span>`)}
        </button>`;
    }

    #onQuestion = (e: Event) => (this.question = (e.target as HTMLInputElement).value);
    #onAnswer = (e: Event) => (this.answer = (e.target as HTMLInputElement).value);

    #ask = (e: Event) => {
        e.preventDefault();
        const secret = this.answer.trim();
        if (!secret) return;
        secretChats(this.store).smpStart(this.acc, this.jid, secret, this.question.trim());
        this.answer = '';
    };

    #respond = (e: Event) => {
        e.preventDefault();
        const secret = this.answer.trim();
        if (!secret) return;
        secretChats(this.store).smpRespond(this.acc, this.jid, secret);
        this.answer = '';
    };

    /** Close and leave the result behind, so the next Verify starts afresh. */
    #done = () => {
        secretChats(this.store).smpReset(this.acc, this.jid);
        this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('secret-verify', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const way = props.way === 'manual' ? 'manual' : 'smp';
    return html`<aim-secret-verify .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} .way=${way}></aim-secret-verify>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-start': AimSecretStart;
        'aim-secret-verify': AimSecretVerify;
    }
}
