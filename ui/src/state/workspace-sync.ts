import { isGuestAccount } from './guest-link.js';
import { Observable } from './observable.js';
import { onAccountRemoved } from './per-account.js';
import type { Store } from './store.js';
import { syncStore } from './sync.js';
import { normJid } from './tag-filter.js';
import { isMainWindow } from './windows.js';
import { MIRROR } from './workspace-pins.js';

/*
 * Which accounts the list of workspaces syncs with (issue #328). The list is
 * one, and state/tags.ts writes it to the store of every account that has a
 * yes here and reads it from those alone.
 *
 * The answers are this device's, one installation setting:
 *
 *   {"<account>": true | false}
 *
 * An account that is not in it has not been answered for, and counts as a
 * no: so whichever way one is added, and wherever the app was stopped
 * meanwhile, nothing goes to it or comes from it first. Once its store is in
 * step it is answered for (`settle`): by the user where there are workspaces
 * here, else with a yes. A question put away is asked again at the next
 * start. The accounts that are there when the setting is first made, at the
 * update, get a yes. An answer goes with its account.
 */

/** The installation setting. */
export const WORKSPACE_SYNC = 'workspace_sync';

type Answers = Record<string, boolean>;

function parse(raw: string): Answers {
    try {
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        return Object.fromEntries(Object.entries(v).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
    } catch {
        return {};
    }
}

export class WorkspaceSync extends Observable {
    #store: Store;
    /** Null until read. */
    #answers: Answers | null = null;
    #raw = '';
    #asking = '';
    /** Put away without an answer, until the next start. */
    #later = new Set<string>();
    /** A backup was restored, and its answers are not read yet. */
    #restored = false;
    /** Counts the reads: an older one's answer is not taken. */
    #round = 0;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings.subscribe((key, value) => {
            if (key !== WORKSPACE_SYNC || !this.#answers || value === this.#raw) return;
            this.#take(parse(value), value);
        });
        store.backend.on('storage', 'Destroyed', () => {
            this.#round++;
            this.#take({}, '');
        });
        store.backend.on('storage', 'Imported', () => {
            this.#restored = true;
            // Read with the records (Tags.refresh).
            this.#answers = null;
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#later.delete(normJid(acc));
            if (!this.#answers || !(normJid(acc) in this.#answers)) return;
            const { [normJid(acc)]: _gone, ...rest } = this.#answers;
            this.#write(rest);
        });
    }

    /** Read the answers (as the store opens); tried again where they cannot be. */
    async read(): Promise<void> {
        const round = ++this.#round;
        const { backend, settings } = this.#store;
        try {
            const [raw, here] = await Promise.all([settings.read(WORKSPACE_SYNC), this.#listed()]);
            if (round !== this.#round) return;
            const accounts = here.map(normJid);
            let answers = parse(raw);
            // One that went while the app was being closed.
            answers = Object.fromEntries(Object.entries(answers).filter(([acc]) => accounts.includes(acc)));
            if (this.#restored) {
                // From a version without the setting: its first account is this installation's first, the others are added to it.
                if (!Object.keys(answers).length && accounts[0]) answers = { [accounts[0]]: true };
            } else if (!raw) answers = Object.fromEntries(accounts.map((acc) => [acc, true]));
            this.#restored = false;
            if (isMainWindow() && JSON.stringify(answers) !== raw) this.#write(answers);
            else this.#take(answers, raw);
        } catch {
            if (round === this.#round && !backend.stopped) setTimeout(() => backend.stopped || round !== this.#round || void this.read(), MIRROR.retry);
        }
    }

    /** The accounts here: the store's own list, once it was read; a restored backup's are asked for. */
    #listed(): Promise<readonly string[]> {
        const store = this.#store;
        if (this.#restored) return store.api.accountList();
        if (store.state.accountsKnown) return Promise.resolve(store.state.accounts);
        return new Promise((done) => {
            const off = store.subscribe((s) => {
                if (!s.accountsKnown) return;
                off();
                done(s.accounts);
            });
        });
    }

    #take(answers: Answers, raw: string): void {
        this.#answers = answers;
        this.#raw = raw;
        if (this.#asking && normJid(this.#asking) in answers) this.#asking = '';
        this.changed();
    }

    #write(answers: Answers): void {
        const raw = JSON.stringify(answers);
        this.#raw = raw;
        this.#store.settings.set(WORKSPACE_SYNC, raw);
        this.#take(answers, raw);
    }

    /** Whether the answers were read. */
    get known(): boolean {
        return !!this.#answers;
    }

    /** Whether the workspaces sync with `acc`. */
    on(acc: string): boolean {
        return this.#answers?.[normJid(acc)] === true;
    }

    /** Whether the switch says anything on `acc`'s page: another account is here, or this one is left out. */
    offered(acc: string): boolean {
        return this.#own().length > 1 || (this.known && !this.on(acc));
    }

    /** The user's answer: the question's, or the switch's. */
    set(acc: string, on: boolean): void {
        if (!this.#answers || this.#answers[normJid(acc)] === on) return;
        this.#write({ ...this.#answers, [normJid(acc)]: on });
    }

    /** The account the main window asks about now, '' for none. */
    get asking(): string {
        return this.#asking;
    }

    /** The question closed without an answer. */
    later(acc: string): void {
        this.#later.add(normJid(acc));
        this.#asking = '';
        this.changed();
    }

    /** The accounts but a guest's (state/guest.ts). */
    #own(): string[] {
        return this.#store.state.accounts.filter((a) => !isGuestAccount(a));
    }

    /**
     * Answer for the accounts not answered for yet; `made`: there are
     * workspaces of the user's here. Without any an account gets its yes, once
     * the others' lists have been read, which may hold some.
     */
    settle(made: boolean): void {
        if (!this.#answers || !isMainWindow()) return;
        const sync = syncStore(this.#store);
        const own = this.#own();
        const open = own.filter((a) => !(normJid(a) in this.#answers!) && sync.synced(a));
        const ask = made ? (open.find((a) => !this.#later.has(normJid(a))) ?? '') : '';
        if (ask !== this.#asking) {
            this.#asking = ask;
            this.changed();
            return;
        }
        if (made || !open[0]) return;
        // One at a time: what its list brings is looked at before the next.
        if (own.every((a) => !this.on(a) || sync.synced(a))) this.set(open[0], true);
    }
}

export function workspaceSync(store: Store): WorkspaceSync {
    return store.feature('workspace-sync', (s) => new WorkspaceSync(s));
}
