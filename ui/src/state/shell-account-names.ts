import type { AndroidShell } from './android-shell.js';
import { accountLabel } from './account-color.js';
import { chatStyles } from './chat-style.js';
import { ownPresence } from './own-presence.js';
import type { Store } from './store.js';

/**
 * Each account's name, told to the Android shell (AccountNames.kt) so a
 * push that names no chat -- another server's account through the public
 * App Server, or one whose envelope did not open -- says "New message
 * (Ann)" while no page is up, not the account's JID, which Android took
 * for an e-mail address and offered to mail (issue #282). The name is the
 * one the app shows for the account (the drawer's): the name given it,
 * else its nickname; '' for neither, and the shell keeps the JID. Sent
 * only when one changes; a removed account's is cleared, and what
 * the shell's notices kept of its chats with it (`accountGone`).
 */
export class ShellAccountNameSync {
    #store: Store;
    #tell: (acc: string, name: string) => void;
    #gone: (acc: string) => void;
    /** acc -> the name last sent. */
    #sent = new Map<string, string>();

    constructor(store: Store, tell: (acc: string, name: string) => void, gone: (acc: string) => void = () => {}) {
        this.#store = store;
        this.#tell = tell;
        this.#gone = gone;
        const scan = () => this.#scan();
        store.subscribe(scan);
        ownPresence(store).subscribe(scan);
        chatStyles(store).subscribe(scan);
        this.#scan();
    }

    #scan(): void {
        const { accounts, accountsKnown } = this.#store.state;
        if (accountsKnown) {
            for (const acc of [...this.#sent.keys()]) {
                if (accounts.includes(acc)) continue;
                this.#send(acc, '');
                this.#sent.delete(acc);
                this.#gone(acc);
            }
        }
        const own = ownPresence(this.#store);
        for (const acc of accounts) this.#send(acc, accountLabel(this.#store, acc, own.name(acc)));
    }

    #send(acc: string, name: string): void {
        if (this.#sent.get(acc) === name) return;
        this.#sent.set(acc, name);
        try {
            this.#tell(acc, name);
        } catch (err) {
            this.#sent.delete(acc);
            console.warn("anotherim: the account's name did not reach the shell", err);
        }
    }
}

/** Keep the Android shell told of the accounts' names (nothing without a shell that takes them). */
export function shellAccountNameSync(store: Store, android: AndroidShell | null): ShellAccountNameSync | null {
    const tell = android?.accountName;
    if (!android || typeof tell !== 'function') return null;
    return new ShellAccountNameSync(store, (acc, name) => tell.call(android, acc, name), (acc) => android.accountGone?.(acc));
}
