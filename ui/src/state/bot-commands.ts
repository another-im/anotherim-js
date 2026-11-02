import type { JsonValue } from '../protocol/frames.js';
import { listCommands, type AdhocItem } from './adhoc.js';
import { gatewayFor } from './gateway-chat.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * A gateway's contact as the gateway describes it (tackygram 0.3.5, the
 * content spec §8-9): its commands (XEP-0050 on the contact's own JID) and
 * whether it is a bot (a disco identity client/bot). A bot's commands are
 * the nodes `bot:<command>`, named "/command — what it does": the composer
 * offers them on "/" (`slashCommands`), and picking one types "/command "
 * for the words to follow. The others (Block, Unblock, Refresh profile; a
 * bot's Restart and Stop) are the contact page's More, each through the
 * ad-hoc runner. Asked once per contact per session, and only for a contact
 * behind a gateway: anyone else's server has nothing of the kind to say.
 */

/** One bot command for the composer: what is typed, and what it does. */
export interface SlashCommand {
    /** `/start`. */
    command: string;
    description: string;
}

interface Known {
    commands: AdhocItem[];
    bot: boolean;
}

export class BotCommands extends Observable {
    #store: Store;
    #known = new Map<string, Known>();
    #asking = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** What is known of the contact; asked of the gateway the first time. */
    #get(acc: string, jid: string): Known | null {
        if (!acc || !jid || !gatewayFor(this.#store, acc, jid)) return null;
        const k = `${acc}\n${jid}`;
        const known = this.#known.get(k);
        if (!known && !this.#asking.has(k)) this.#ask(k, acc, jid);
        return known ?? null;
    }

    #ask(k: string, acc: string, jid: string): void {
        this.#asking.add(k);
        const backend = this.#store.backend;
        const commands = listCommands(backend, acc, jid).catch(() => [] as AdhocItem[]);
        const bot = backend
            .request<JsonValue>('disco', 'info', { acc, jid })
            .then((info) => isBotInfo(info))
            .catch(() => false);
        void Promise.all([commands, bot]).then(([c, b]) => {
            this.#known.set(k, { commands: c, bot: b });
            this.#asking.delete(k);
            this.changed();
        });
    }

    /** The commands the contact itself offers (XEP-0050 on its JID); [] while unknown. */
    commands(acc: string, jid: string): AdhocItem[] {
        return this.#get(acc, jid)?.commands ?? [];
    }

    /** Whether the contact is a bot (a disco identity client/bot); false while unknown. */
    isBot(acc: string, jid: string): boolean {
        return this.#get(acc, jid)?.bot ?? false;
    }

    /** A bot's commands for the composer's "/". */
    slash(acc: string, jid: string): SlashCommand[] {
        return slashCommands(this.commands(acc, jid));
    }

    /** The contact's other commands, for its page's More. */
    others(acc: string, jid: string): AdhocItem[] {
        return this.commands(acc, jid).filter((c) => !c.node.startsWith('bot:'));
    }
}

/** Whether a disco#info answer names a client/bot identity (XEP-0030's registry). */
export function isBotInfo(info: JsonValue | null | undefined): boolean {
    const m = (info && typeof info === 'object' && !Array.isArray(info) ? info : {}) as Record<string, JsonValue>;
    const ids = Array.isArray(m.identities) ? m.identities : [];
    return ids.some((i) => {
        const d = (i && typeof i === 'object' && !Array.isArray(i) ? i : {}) as Record<string, JsonValue>;
        return String(d.category ?? '') === 'client' && String(d.type ?? '') === 'bot';
    });
}

/**
 * The `bot:<command>` nodes as the composer offers them: "/command", and
 * the words after the dash of the name the gateway gave ("/start — Start
 * the bot"), else none.
 */
export function slashCommands(items: readonly AdhocItem[]): SlashCommand[] {
    return items
        .filter((c) => c.node.startsWith('bot:') && c.node.length > 4)
        .map((c) => {
            const command = `/${c.node.slice(4)}`;
            const m = /^\s*\/?\S+\s*(?:[—–-]+\s*)?(.*)$/u.exec(c.name);
            const description = c.name.trim() === command || c.name === c.node ? '' : (m?.[1] ?? '').trim();
            return { command, description };
        });
}

/** The commands whose word begins with what is typed after "/" (case aside). */
export function matchCommands(all: readonly SlashCommand[], typed: string): SlashCommand[] {
    const q = typed.replace(/^\//, '').toLowerCase();
    return all.filter((c) => c.command.slice(1).toLowerCase().startsWith(q));
}

export function botCommands(store: Store): BotCommands {
    return store.feature('bot-commands', (s) => new BotCommands(s));
}
