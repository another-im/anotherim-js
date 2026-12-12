/*
 * What the app cards in the chat show (views/rows/webxdc-card.ts), kept
 * apart from the store so a row can read it: the app's name and icon from
 * `webxdc describe`, its document and summary, the last update's info line,
 * and whether it is being opened. Filled by the controller (state/webxdc.ts)
 * when a card asks; keyed by account, chat and app id (`cardKey`).
 */

export interface AppCardInfo {
    state: 'reading' | 'ready' | 'failed';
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

export function cardKey(acc: string, chat: string, appId: string): string {
    return `${acc}|${chat.replace(/\?join$/, '')}|${appId}`;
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

    clear(): void {
        this.#infos.clear();
    }
}

/** The one card cache of this page. */
export const appCards = new AppCards();
