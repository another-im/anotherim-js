import { setMissing, setOff } from '../protocol/missing.js';
import { roomOf, sameChat, type Message } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { localJson, localSetJson } from './local.js';
import { PLAIN_CHATS_KEY } from './local-keys.js';
import { Observable } from './observable.js';
import { wireBool } from '../protocol/coerce.js';
import { accChatKey, dropAccount, onAccountRemoved } from './per-account.js';
import { OLM_ENABLED, matrixE2eEnabled } from './preferences.js';
import { notHere, refusedAs } from './reason.js';
import { isMtprotoJid } from './secret-chat.js';
import { MTPROTO_ENABLED, OTR_ENABLED, mtprotoEnabled, otrEnabled } from './preferences.js';
import { onStoreOpen, type Store } from './store.js';

/*
 * What this build of libtacky carries: its optional protocols
 * (`library version`'s `protocols`), asked once as the store opens, before
 * the accounts are, so nothing is drawn without the answer. The schema is the
 * same in every build and is no answer.
 *
 * What is offered asks `has`, false until the library has said; what is there
 * already, a chat or a row, asks `lacks`, true only once it has said so.
 * Three of them have a switch in Settings: `offers` and `shut` are the two
 * questions with the switch counted.
 */

export type BuildProtocol = 'omemo' | 'olm' | 'otr' | 'mtproto' | 'livekit' | 'matrixrtc' | 'openpgp' | 'chatmail';

const ALL: readonly BuildProtocol[] = ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc', 'openpgp', 'chatmail'];

/** The protocols a stored chat may be sealed with, as its composer's line names them. */
/** Those with a switch of their own in Settings, and what it says. */
const SWITCHES: Partial<Record<BuildProtocol, (settings: { get(key: string, dflt?: string): string }) => boolean>> = {
    otr: otrEnabled,
    mtproto: mtprotoEnabled,
    olm: matrixE2eEnabled,
};

const NAMES: Partial<Record<BuildProtocol, string>> = { omemo: 'OMEMO', olm: 'Megolm', otr: 'OTR', mtproto: 'MTProto' };

/** A Matrix user or room at a gateway: `bob%matrix.org@gateway`, `#room%matrix.org@gateway`. */
const MATRIX_ADDRESS = /^[^@%]+%[^@%]+@[^@]+$/;

/** What seals a row, as far as this module names it: its `encryption`, or the notice for one this build cannot read. */
function sealOf(m: Pick<Message, 'encryption'> | null | undefined): BuildProtocol | '' {
    const e = m?.encryption ?? '';
    if (e === 'matrix' || /^unreadable:.*(megolm|matrix-e2e)/i.test(e)) return 'olm';
    return e === 'omemo' || /^unreadable:.*(omemo|axolotl)/i.test(e) ? 'omemo' : '';
}

export class BuildProtocols extends Observable {
    #store: Store;
    #carries: ReadonlySet<string> | null = null;
    #features: ReadonlySet<string> = new Set();
    #asked = false;
    /** Chats a Matrix gateway said are encrypted (`look`, `matrix <State>`): such a chat stays so. */
    #sealed = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        setMissing([]);
        this.#tellOff();
        store.api.refusal = (acc, jid) => {
            const p = this.gone(acc, jid);
            return p && shutWords(store, p);
        };
        // Ahead of the listeners below: they draw what it says.
        store.settings.subscribe(() => this.#tellOff());
        store.settings.subscribe((k) => {
            if (k === OTR_ENABLED || k === MTPROTO_ENABLED) this.changed();
        });
        store.settings.subscribe((k) => {
            if (k !== OLM_ENABLED) return;
            this.changed();
            this.#lookOpen();
        });
        store.onConnected((acc) => {
            if (acc === store.state.activeAccount) this.#lookOpen();
        });
        store.backend.on('matrix', 'State', (a) => {
            if (wireBool(a.encrypted)) this.#seal(String(a.acc ?? '') || store.state.activeAccount, String(a.jid ?? ''));
        });
        onAccountRemoved(store.backend, (acc) => {
            dropAccount(acc, this.#sealed);
            const kept = this.#plain().filter((k) => !k.startsWith(`${acc}\n`));
            if (kept.length !== this.#plain().length) localSetJson(PLAIN_CHATS_KEY, kept);
        });
    }

    ask(): void {
        if (this.#asked) return;
        this.#asked = true;
        // One without the list, or without the question (before 1.3.0), has them all.
        const told = (list: unknown) => {
            this.#carries = new Set(Array.isArray(list) ? list.map(String) : ALL);
            setMissing(ALL.filter((p) => !this.#carries!.has(p)));
            this.#tellOff();
            this.changed();
        };
        this.#store.api.wire.library.version().then(
            (v) => {
                this.#features = new Set(Array.isArray(v?.features) ? v.features.map(String) : []);
                told(v?.protocols);
            },
            (err: unknown) => {
                // No answer, or the messages closed: asked again with the next look.
                if (refusedAs(err, { code: /^TACKY TIER\b/, text: /no reply in \d+ms|main tier|backend stopped/ })) this.#asked = false;
                else told(null);
            },
        );
    }

    /** Whether the library has said what it carries. */
    get told(): boolean {
        return this.#carries !== null;
    }

    /** Whether the build carries it: what is offered. */
    has(p: BuildProtocol): boolean {
        this.ask();
        return this.#carries?.has(p) ?? false;
    }

    /** Whether the build is known not to carry it: what is already there. */
    lacks(p: BuildProtocol): boolean {
        this.ask();
        return this.#carries !== null && !this.#carries.has(p);
    }

    /** Whether the library names an optional API of it (`library version`'s `features`); false until it has said. */
    feature(name: string): boolean {
        this.ask();
        return this.#features.has(name);
    }

    /** Whether its switch in Settings is off; false where the build has none of it to switch on. */
    off(p: BuildProtocol): boolean {
        return !this.lacks(p) && SWITCHES[p]?.(this.#store.settings) === false;
    }

    /** Whether something new of it can be begun here: carried, and not switched off. */
    offers(p: BuildProtocol): boolean {
        return this.has(p) && !this.off(p);
    }

    /** Whether a chat of it that is there can only be read: not in the build, or switched off. */
    shut(p: BuildProtocol): boolean {
        return this.lacks(p) || this.off(p);
    }

    #tellOff(): void {
        setOff(ALL.filter((p) => this.off(p)));
    }

    /**
     * A chat opened with Megolm switched off: libtacky asks the gateway
     * whether it is encrypted (`matrix state`, once a connection; 1.5), so the
     * composer goes before anything is written rather than after.
     */
    look(acc: string, jid: string): void {
        if (!this.shut('olm') || !acc || !this.#maybeMatrix(acc, jid)) return;
        this.#store.api.matrixState(acc, roomOf(jid)).then(
            (st) => {
                if (wireBool(st?.encrypted)) this.#seal(acc, jid);
            },
            () => undefined,
        );
    }

    #lookOpen(): void {
        const { activeAccount, openChat } = this.#store.state;
        if (openChat) this.look(activeAccount, openChat);
    }

    #seal(acc: string, jid: string): void {
        const k = accChatKey(acc, roomOf(jid));
        if (!jid || this.#sealed.has(k)) return;
        this.#sealed.add(k);
        this.changed();
    }

    /** A chat of a Matrix gateway's, by its row or, where that says nothing of it, its address. */
    #maybeMatrix(acc: string, jid: string): boolean {
        return !!this.#store.state.chats.find((c) => sameChat(c, acc, jid))?.matrix || MATRIX_ADDRESS.test(roomOf(jid));
    }

    /**
     * The protocol a chat is sealed with that is `shut` here, '' for none:
     * it can be read, and nothing is sent into it, least of all in the clear.
     * Of a gateway's Matrix chat libtacky says so itself (its row's `matrix`,
     * `look`). Of any other Megolm or OMEMO chat it says no more then, so the
     * messages do: any Megolm one (such a chat stays so), the newest for OMEMO.
     */
    gone(acc: string, jid: string): BuildProtocol | '' {
        const noMegolm = this.shut('olm');
        if (!noMegolm && !this.shut('otr') && !this.shut('mtproto') && !this.lacks('omemo')) return '';
        const s = this.#store.state;
        const row = s.chats.find((c) => sameChat(c, acc, jid));
        const shut = (p: BuildProtocol) => (this.shut(p) ? p : '');
        if (row?.kind === 'secret') return shut('otr');
        if (row?.kind === 'mtproto' || isMtprotoJid(jid)) return shut('mtproto');
        const open = s.openChat === jid && s.activeAccount === acc ? s.messages : [];
        const last = open.findLast((m) => m.from_jid || m.is_outgoing) ?? row?.last_message;
        // An unreadable row is named by whoever sent it: it counts in a Matrix chat alone.
        const matrix = this.#maybeMatrix(acc, jid);
        const megolm = [last, ...open].some((m) => (matrix ? sealOf(m) === 'olm' : m?.encryption === 'matrix'));
        if (noMegolm && (row?.matrix?.encrypted || this.#sealed.has(accChatKey(acc, roomOf(jid))) || megolm)) return 'olm';
        return this.lacks('omemo') && sealOf(last) === 'omemo' && !this.#plain().includes(accChatKey(acc, jid)) ? 'omemo' : '';
    }

    /** `gone` of a room or a contact by the bare address its page has. */
    goneAt(acc: string, jid: string): BuildProtocol | '' {
        const row = this.#store.state.chats.find((c) => roomOf(c.jid) === roomOf(jid) && (!c.acc || c.acc === acc));
        return this.gone(acc, row?.jid ?? jid);
    }

    #plain(): string[] {
        const v = localJson(PLAIN_CHATS_KEY);
        return Array.isArray(v) ? v.map(String) : [];
    }

    /** The user's word that an OMEMO chat of before goes unencrypted from now on. */
    writePlain(acc: string, jid: string): void {
        localSetJson(PLAIN_CHATS_KEY, [...new Set([...this.#plain(), accChatKey(acc, jid)])]);
        this.changed();
    }
}

/** In a chat's composer's place where its protocol is not in the build, or switched off. */
export function goneLine(store: Store, p: BuildProtocol): string {
    if (buildProtocols(store).off(p)) {
        if (p === 'otr') return t('OTR secret chats are off in Advanced settings. You can only read this chat.');
        if (p === 'mtproto') return t('Telegram secret chats are off in Advanced settings. You can only read this chat.');
        return t('Megolm encryption is off in Advanced settings. You can only read this chat.');
    }
    return t('This app has no {protocol}. You can only read this chat.', { protocol: NAMES[p] ?? p });
}

/** The same in a word or two, for a line under a name and a refusal. */
export function shutWords(store: Store, p: BuildProtocol): string {
    return buildProtocols(store).off(p) ? t('Off in Advanced settings') : notHere();
}

/** The store's one `BuildProtocols`. */
export function buildProtocols(store: Store): BuildProtocols {
    return store.feature('build-protocols', (s) => new BuildProtocols(s));
}

onStoreOpen((store) => buildProtocols(store).ask());
