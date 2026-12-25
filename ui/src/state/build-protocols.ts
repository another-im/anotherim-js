import { setMissing } from '../protocol/missing.js';
import { sameChat, type Message } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { localJson, localSetJson } from './local.js';
import { Observable } from './observable.js';
import { accChatKey, onAccountRemoved } from './per-account.js';
import { MATRIX_E2E_ENABLED, matrixE2eEnabled } from './preferences.js';
import { notHere, refusedAs } from './reason.js';
import { isMtprotoJid } from './secret-chat.js';
import { onStoreOpen, type Store } from './store.js';

/*
 * What this build of libtacky carries: its optional protocols
 * (`library version`'s `protocols`), asked once as the store opens, before
 * the accounts are, so nothing is drawn without the answer. The schema is the
 * same in every build and is no answer.
 *
 * What is offered asks `has`, false until the library has said; what is there
 * already, a chat or a row, asks `lacks`, true only once it has said so.
 */

export type BuildProtocol = 'omemo' | 'olm' | 'otr' | 'mtproto' | 'livekit' | 'matrixrtc' | 'openpgp' | 'chatmail';

const ALL: readonly BuildProtocol[] = ['omemo', 'olm', 'otr', 'mtproto', 'livekit', 'matrixrtc', 'openpgp', 'chatmail'];

/** The protocols a stored chat may be sealed with, as its composer's line names them. */
const NAMES: Partial<Record<BuildProtocol, string>> = { omemo: 'OMEMO', olm: 'Megolm', otr: 'OTR', mtproto: 'MTProto' };

/** The chats without OMEMO here that the user said to write in unencrypted. */
const PLAIN = 'aim.build.plain-chats';

/** What seals a row, as far as this module names it: its `encryption`, or the notice for one this build cannot read. */
function sealOf(m: Pick<Message, 'encryption'> | null | undefined): BuildProtocol | '' {
    const e = m?.encryption ?? '';
    if (e === 'matrix' || /^unreadable:.*megolm/i.test(e)) return 'olm';
    return e === 'omemo' || /^unreadable:.*(omemo|axolotl)/i.test(e) ? 'omemo' : '';
}

export class BuildProtocols extends Observable {
    #store: Store;
    #carries: ReadonlySet<string> | null = null;
    #asked = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        setMissing([]);
        store.api.refusal = (acc, jid) => (this.gone(acc, jid) ? notHere() : '');
        store.settings.subscribe((k) => {
            if (k === MATRIX_E2E_ENABLED) this.changed();
        });
        onAccountRemoved(store.backend, (acc) => {
            const kept = this.#plain().filter((k) => !k.startsWith(`${acc}\n`));
            if (kept.length !== this.#plain().length) localSetJson(PLAIN, kept);
        });
    }

    ask(): void {
        if (this.#asked) return;
        this.#asked = true;
        // One without the list, or without the question (before 1.3.0), has them all.
        const told = (list: unknown) => {
            this.#carries = new Set(Array.isArray(list) ? list.map(String) : ALL);
            setMissing(ALL.filter((p) => !this.#carries!.has(p)));
            this.changed();
        };
        this.#store.api.wire.library.version().then(
            (v) => told(v?.protocols),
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

    /**
     * The protocol a chat is sealed with that this build lacks, or Megolm where
     * its switch in Settings is off, '' for none:
     * it can be read, and nothing is sent into it, least of all in the clear.
     * libtacky says no more of a Matrix or an OMEMO chat then, so its messages
     * do: any Megolm one (such a chat stays so), the newest for OMEMO.
     */
    gone(acc: string, jid: string): BuildProtocol | '' {
        const noMegolm = this.lacks('olm') || !matrixE2eEnabled(this.#store.settings);
        if (!noMegolm && (!this.#carries || ALL.every((p) => this.#carries!.has(p)))) return '';
        const s = this.#store.state;
        const row = s.chats.find((c) => sameChat(c, acc, jid));
        const lacks = (p: BuildProtocol) => (this.lacks(p) ? p : '');
        if (row?.kind === 'secret') return lacks('otr');
        if (row?.kind === 'mtproto' || isMtprotoJid(jid)) return lacks('mtproto');
        const open = s.openChat === jid && s.activeAccount === acc ? s.messages : [];
        const last = open.findLast((m) => m.from_jid || m.is_outgoing) ?? row?.last_message;
        // An unreadable row is named by whoever sent it: it counts in a Matrix chat alone.
        const megolm = [last, ...open].some((m) => (row?.matrix ? sealOf(m) === 'olm' : m?.encryption === 'matrix'));
        if (noMegolm && (row?.matrix?.encrypted || megolm)) return 'olm';
        return this.lacks('omemo') && sealOf(last) === 'omemo' && !this.#plain().includes(accChatKey(acc, jid)) ? 'omemo' : '';
    }

    #plain(): string[] {
        const v = localJson(PLAIN);
        return Array.isArray(v) ? v.map(String) : [];
    }

    /** The user's word that an OMEMO chat of before goes unencrypted from now on. */
    writePlain(acc: string, jid: string): void {
        localSetJson(PLAIN, [...new Set([...this.#plain(), accChatKey(acc, jid)])]);
        this.changed();
    }
}

/** In a chat's composer's place where its protocol is not in the build, or switched off. */
export function goneLine(store: Store, p: BuildProtocol): string {
    if (p === 'olm' && !buildProtocols(store).lacks('olm')) return t('Megolm encryption is off in Settings. You can only read this chat.');
    return t('This app has no {protocol}. You can only read this chat.', { protocol: NAMES[p] ?? p });
}

/** The store's one `BuildProtocols`. */
export function buildProtocols(store: Store): BuildProtocols {
    return store.feature('build-protocols', (s) => new BuildProtocols(s));
}

onStoreOpen((store) => buildProtocols(store).ask());
