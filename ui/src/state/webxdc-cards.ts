/*
 * What the app cards in the chat show (views/rows/webxdc-card.ts), kept
 * apart from the store so a row can read it: the app's name and icon from
 * `webxdc describe`, its document and summary, the last update's info line,
 * and whether it is being opened. Filled by the controller (state/webxdc.ts)
 * when a card asks; keyed by account, chat, app id and the message
 * (`cardKey`): libtacky answers a message's describe only when that message
 * is the widget its instance serves (`no app` for a later .xdc of the
 * thread, or a clear one in an encrypted chat), so one row's preview never
 * sits on another's card.
 */

export interface AppCardInfo {
    /**
     * `none`: libtacky says the message is no app of its instance -- not
     * openable. `away`: looked for on this device and not found (Download).
     */
    state: 'reading' | 'ready' | 'failed' | 'none' | 'away';
    name: string;
    /** A data: URL, '' for none. */
    icon: string;
    source: string;
    document: string;
    summary: string;
    /** The newest update's info line, '' for none. */
    info: string;
    /** Being read out and handed to its window. */
    opening: boolean;
    /** Why it could not be read or opened, '' when nothing went wrong. */
    error: string;
}

/** The instance's part of a card's key: account, chat (a room without `?join`), app id. */
export function instanceKey(acc: string, chat: string, appId: string): string {
    return `${acc}|${chat.replace(/\?join$/, '')}|${appId}`;
}

/** A card's key: its instance and its message (`keyOf`). */
export function cardKey(acc: string, chat: string, appId: string, msg: string): string {
    return `${instanceKey(acc, chat, appId)}|${msg}`;
}

class AppCards {
    #infos = new Map<string, AppCardInfo>();
    #listeners = new Set<(key: string) => void>();

    get(key: string): AppCardInfo | undefined {
        return this.#infos.get(key);
    }

    set(key: string, info: AppCardInfo): void {
        this.#infos.set(key, info);
        for (const fn of [...this.#listeners]) fn(key);
    }

    patch(key: string, part: Partial<AppCardInfo>): void {
        const old = this.#infos.get(key) ?? { state: 'reading', name: '', icon: '', source: '', document: '', summary: '', info: '', opening: false, error: '' };
        this.set(key, { ...old, ...part });
    }

    /** Hear every change; the remover. */
    subscribe(fn: (key: string) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The keys of every card of an instance (`instanceKey`). */
    keysOf(instance: string): string[] {
        return [...this.#infos.keys()].filter((k) => k.startsWith(`${instance}|`));
    }

    /**
     * Forget cards, each told: a card drawn again asks to be described anew.
     * `prefix` is an instance's key, or an account and chat (`acc|chat`).
     */
    drop(prefix: string): void {
        const gone = [...this.#infos.keys()].filter((k) => k.startsWith(`${prefix}|`));
        for (const k of gone) this.#infos.delete(k);
        for (const k of gone) for (const fn of [...this.#listeners]) fn(k);
    }

    /** Forget every card `state` holds for, each told: asked about again where it is drawn. */
    dropWhere(state: AppCardInfo['state']): void {
        const gone = [...this.#infos].filter(([, i]) => i.state === state).map(([k]) => k);
        for (const k of gone) this.#infos.delete(k);
        for (const k of gone) for (const fn of [...this.#listeners]) fn(k);
    }

    /** Forget the cards of one message (`msg`, its key) in an account's chat (`acc|chat`), each told. */
    dropMessage(chat: string, msg: string): void {
        const gone = [...this.#infos.keys()].filter((k) => k.startsWith(`${chat}|`) && k.endsWith(`|${msg}`));
        for (const k of gone) this.#infos.delete(k);
        for (const k of gone) for (const fn of [...this.#listeners]) fn(k);
    }

    clear(): void {
        this.#infos.clear();
    }
}

/** The one card cache of this page. */
export const appCards = new AppCards();

/** An app's name as one of its cards has it, '' where none was read yet. */
export function appName(acc: string, chat: string, appId: string): string {
    for (const k of appCards.keysOf(instanceKey(acc, chat, appId))) {
        const name = appCards.get(k)?.name;
        if (name) return name;
    }
    return '';
}
