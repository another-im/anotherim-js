/*
 * One voice at a time, and the next unplayed voice note after one that ends
 * (issue #181), as Conversations and Telegram play them.
 *
 * Every player that makes a sound -- a voice note, a round video note
 * played with its sound, a video in its bubble, the media viewer's video or
 * sound -- says here when it starts (`started`); whatever
 * was sounding before is hushed, in any chat and column of this page, and
 * through a BroadcastChannel in any other window or tab of the app.
 *
 * A voice note in a chat's feed (`chained`) that plays to its end hands on
 * to the next voice note below it in that feed: that one starts, fetched
 * first if it is not here yet, when it has not been played; a played one,
 * or the end of the feed, ends the run. Our own notes are passed over:
 * they say where we answered, not where we stopped listening. A pause by
 * hand is no end, so it stops the run.
 *
 * Played is this device's memory: libtacky keeps no played or listened
 * state on a message and the wire carries none (Telegram's "listened" has
 * no XMPP counterpart), so a note is played here once it has started here.
 * It is kept in localStorage as hashes salted with a random value kept in
 * the encrypted store (the installation setting `voice_played_salt`, made
 * at the first open): the account's, the chat's and the note's address's
 * (an encrypted share's address holds its key, which is not to be written
 * down), the most recent KEEP of them. Without the store's salt the list
 * confirms nothing about a guessed address. A chat's go when its history
 * is cleared, an account's with the account, all of them with Start over
 * (local-keys.ts). Until the store is open the marks live in memory only.
 */
import { localJson, localSet, localSetJson } from './local.js';
import { onStoreOpen, type Store } from './store.js';
import { onAccountRemoved } from './per-account.js';

/** A player that can be hushed when another one starts. */
export interface Sounding {
    /** Stop making a sound: pause where it is. */
    hush(): void;
}

/** The player another one hushes for a plain media element (the media viewer's sound or video, a video in a bubble): the same one each time. */
const elementPlayers = new WeakMap<HTMLMediaElement, Sounding>();
function soundingOf(el: HTMLMediaElement): Sounding {
    let p = elementPlayers.get(el);
    if (!p) {
        p = { hush: () => el.pause() };
        elementPlayers.set(el, p);
    }
    return p;
}

/** A voice note that plays on into the next one. */
export interface VoiceNotePlayer extends Sounding, Node {
    /** It sits in a chat's feed, where one note hands on to the next. */
    readonly chained: boolean;
    /** What makes it the same note wherever it is drawn: its address. */
    readonly playKey: string;
    /** Our own note: passed over by the run. */
    readonly own: boolean;
    /** The account and chat it is in, '' when drawn outside one: its played mark goes with the chat. */
    readonly playAcc?: string;
    readonly playChat?: string;
    /** Play from the start, fetching the note first if it is not here. */
    begin(): void;
}

/** The salted list; `anotherim.voicePlayed`, the unsalted one before it, is dropped. */
export const VOICE_PLAYED_KEY = 'anotherim.voicePlayed.2';
const OLD_KEY = 'anotherim.voicePlayed';
/** The installation setting holding the salt. */
export const VOICE_SALT_SETTING = 'voice_played_salt';
const KEEP = 2000;
const CHANNEL = 'anotherim.voice';

/** cyrb53: a short, stable, non-cryptographic hash of a string. */
export function playHash(s: string): string {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The node and the shadow hosts above it, innermost first. */
function lift(n: Node): Node[] {
    const out: Node[] = [];
    for (let c: Node | null = n; c; ) {
        out.push(c);
        const r = c.getRootNode();
        c = r instanceof ShadowRoot ? r.host : null;
    }
    return out;
}

/**
 * The feed a note is in: the tree its row is drawn into (the note is in
 * its row's shadow root, the row in the chat's), or its own tree when it
 * is drawn straight into one.
 */
function feedOf(n: Node): Node {
    const up = lift(n);
    return (up[1] ?? up[0]!).getRootNode();
}

/** Whether `b` comes after `a` on the page, shadow trees taken as drawn. */
export function comesAfter(a: Node, b: Node): boolean {
    const la = lift(a);
    const lb = lift(b);
    for (const x of la) {
        const root = x.getRootNode();
        const y = lb.find((n) => n.getRootNode() === root);
        if (!y) continue;
        if (x === y) return false;
        return !!(x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING);
    }
    return false;
}

/** A fresh random salt, hex. */
function freshSalt(): string {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export class VoicePlayback {
    #current: Sounding | null = null;
    #notes = new Set<VoiceNotePlayer>();
    #played: string[] | null = null;
    #playedSet = new Set<string>();
    /** The store's salt; until it is known a salt of this page alone, and nothing written. */
    #salt = freshSalt();
    #persist = false;
    #channel: BroadcastChannel | null | undefined;
    readonly #id = Math.random().toString(36).slice(2);

    /** What is sounding now, if anything. */
    get current(): Sounding | null {
        return this.#current;
    }

    /** A note drawn: it can be handed on to. */
    add(note: VoiceNotePlayer) {
        this.#notes.add(note);
    }

    /** A note gone from the page; were it sounding, nothing is now. */
    remove(note: VoiceNotePlayer) {
        this.#notes.delete(note);
        if (this.#current === note) this.#current = null;
    }

    /**
     * `p` started making a sound, or was asked to (`mark` false: pressed,
     * its bytes still to come): whatever else was, here or elsewhere, stops.
     */
    started(p: Sounding, mark = true) {
        const was = this.#current;
        this.#current = p;
        if (was && was !== p) was.hush();
        const note = p as Partial<VoiceNotePlayer>;
        if (mark && typeof note.playKey === 'string' && note.playKey) this.markPlayed(note.playKey, note.playAcc, note.playChat);
        this.#post();
    }

    /** Whatever sounds stops where it is (the phone locked). */
    hush() {
        const was = this.#current;
        this.#current = null;
        was?.hush();
    }

    /** `p` stopped (paused, failed): it is no longer what sounds. */
    stopped(p: Sounding) {
        if (this.#current === p) this.#current = null;
    }

    /** `note` played to its end: the next unplayed voice note below it in its feed starts. */
    ended(note: VoiceNotePlayer) {
        this.stopped(note);
        if (!note.chained) return;
        this.nextOf(note)?.begin();
    }

    /**
     * The note the run goes on to after `note`: the first voice note below
     * it in its feed that is not our own, when it has not been played;
     * null at a played one or at the end.
     */
    nextOf(note: VoiceNotePlayer): VoiceNotePlayer | null {
        const feed = feedOf(note);
        let next: VoiceNotePlayer | null = null;
        for (const n of this.#notes) {
            if (n === note || !n.chained || n.own || !n.isConnected || feedOf(n) !== feed) continue;
            if (!comesAfter(note, n)) continue;
            if (!next || comesAfter(n, next)) next = n;
        }
        if (!next || this.isPlayed(next.playKey, next.playAcc, next.playChat)) return null;
        return next;
    }

    /** A value's salted hash. */
    #tag(v: string): string {
        return playHash(`${this.#salt}\n${v}`);
    }

    /** The account's part of an entry, then the chat's: what forget() matches. */
    #prefix(acc: string, chat?: string): string {
        const a = `${this.#tag(`a\n${acc}`)}.`;
        return chat === undefined ? a : `${a}${this.#tag(`c\n${acc}\n${chat}`)}.`;
    }

    #entry(key: string, acc: string, chat: string): string {
        return `${this.#prefix(acc, chat)}${this.#tag(`n\n${key}`)}`;
    }

    isPlayed(key: string, acc = '', chat = ''): boolean {
        if (!key) return false;
        this.#load();
        return this.#playedSet.has(this.#entry(key, acc, chat));
    }

    markPlayed(key: string, acc = '', chat = '') {
        if (!key) return;
        const list = this.#load();
        const h = this.#entry(key, acc, chat);
        if (this.#playedSet.has(h)) return;
        list.push(h);
        this.#playedSet.add(h);
        while (list.length > KEEP) this.#playedSet.delete(list.shift()!);
        this.#save();
    }

    /** The marks of a chat, or of every chat of the account with no `chat`, forgotten. */
    forget(acc: string, chat?: string) {
        const list = this.#load();
        const p = this.#prefix(acc, chat);
        const kept = list.filter((h) => !h.startsWith(p));
        if (kept.length === list.length) return;
        this.#played = kept;
        this.#playedSet = new Set(kept);
        this.#save();
    }

    /**
     * The store's salt (`voice_played_salt`): from now on the marks are
     * kept, under it. What was marked before it, in memory, is dropped, as
     * is the unsalted list of earlier versions.
     */
    useSalt(salt: string) {
        this.#salt = salt;
        this.#persist = true;
        this.#played = null;
        localSet(OLD_KEY, null);
    }

    /** Start over: the marks and the salt gone; nothing kept until the next store's salt. */
    reset() {
        this.#salt = freshSalt();
        this.#persist = false;
        this.#played = [];
        this.#playedSet = new Set();
        localSet(VOICE_PLAYED_KEY, null);
        localSet(OLD_KEY, null);
    }

    #save() {
        if (this.#persist) localSetJson(VOICE_PLAYED_KEY, this.#played ?? []);
    }

    #load(): string[] {
        if (this.#played) return this.#played;
        const kept = this.#persist ? localJson(VOICE_PLAYED_KEY) : null;
        this.#played = Array.isArray(kept) ? kept.filter((k): k is string => typeof k === 'string').slice(-KEEP) : [];
        this.#playedSet = new Set(this.#played);
        return this.#played;
    }

    /** Tell the app's other windows a voice started here, so theirs stops. */
    #post() {
        const ch = this.#open();
        try {
            ch?.postMessage({ started: this.#id });
        } catch {
            // A closed or refused channel: this window alone, then.
        }
    }

    #open(): BroadcastChannel | null {
        if (this.#channel !== undefined) return this.#channel;
        this.#channel = null;
        try {
            if (typeof BroadcastChannel !== 'function') return null;
            const ch = new BroadcastChannel(CHANNEL);
            ch.onmessage = (e: MessageEvent) => {
                const from = (e.data as { started?: unknown } | null)?.started;
                if (typeof from !== 'string' || from === this.#id) return;
                const was = this.#current;
                this.#current = null;
                was?.hush();
            };
            // Node's channel (the tests') would otherwise hold the process open.
            (ch as unknown as { unref?: () => void }).unref?.();
            this.#channel = ch;
        } catch {
            this.#channel = null;
        }
        return this.#channel;
    }
}

/** The page's one controller. */
export const voicePlayback = new VoicePlayback();

/**
 * `@play` and `@pause` of a plain media element with sound (the media
 * viewer's, a bubble's video): one starting hushes whatever else sounds, and
 * is hushed by what starts later.
 */
export function soundStarted(e: Event): void {
    voicePlayback.started(soundingOf(e.currentTarget as HTMLMediaElement));
}

export function soundStopped(e: Event): void {
    voicePlayback.stopped(soundingOf(e.currentTarget as HTMLMediaElement));
}

/**
 * The store's salt, made on its first open; a chat's marks go with its
 * history (`message <Cleared>`, jid '' for the whole account), an
 * account's with the account.
 */
export function attachVoicePlayback(store: Store, ctl: VoicePlayback = voicePlayback): void {
    void store.settings.read(VOICE_SALT_SETTING).then(
        (v) => {
            let salt = /^[0-9a-f]{32}$/.test(v) ? v : '';
            if (!salt) {
                salt = freshSalt();
                store.settings.set(VOICE_SALT_SETTING, salt);
            }
            ctl.useSalt(salt);
        },
        () => undefined,
    );
    store.backend.on('message', 'Cleared', (args) => {
        const acc = String(args.acc ?? '');
        const jid = String(args.jid ?? '');
        if (acc) ctl.forget(acc, jid || undefined);
    });
    onAccountRemoved(store.backend, (acc) => ctl.forget(acc));
}

onStoreOpen((store) => attachVoicePlayback(store));
