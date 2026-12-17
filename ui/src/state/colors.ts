import type { TackyApi } from '../protocol/api.js';
import { Observable } from './observable.js';
import { notePhase } from '../long-tasks.js';

/**
 * XEP-0392 colours, asked of tacky and kept: one colour per identifier, the
 * same in every client, for the initial that stands in for a missing picture
 * and for a room-mate's nick.
 *
 * tacky owns the algorithm (`color batch`; libtacky's modules/color.tcl),
 * so the page never hashes a JID itself. A read is synchronous and answers
 * '' until the colour has arrived; the first read of a key queues it, and
 * every key read in one turn goes out as one request at the end of that
 * turn, so a chat list's forty rows cost one round trip, not forty. Subscribe
 * to hear when a batch lands; the reader draws its fallback until then.
 *
 * A JID's colour is its bare, prepared form's (XEP-0392 §6.2: lowercased,
 * the resource and a bookmark's `?join` dropped), which tacky does; a nick's
 * is the nick's as written. The two are kept apart, since "romeo" the nick
 * and "romeo" the JID are different texts to the XEP.
 */
export class Colors extends Observable {
    #api: TackyApi;
    /** "j\n<jid>" or "n\n<nick>" -> #rrggbb */
    #known = new Map<string, string>();
    /** Keys asked for and not yet answered. */
    #asked = new Set<string>();
    #queuedJids = new Set<string>();
    #queuedNicks = new Set<string>();
    #flushQueued = false;

    constructor(api: TackyApi) {
        super();
        this.#api = api;
    }

    /** The colour of a contact's or a room's JID, '' while unknown. */
    jid(jid: string): string {
        if (!jid) return '';
        return this.#read(`j\n${jid}`, jid, this.#queuedJids);
    }

    /** The colour of a room-mate's nick, '' while unknown. */
    nick(nick: string): string {
        if (!nick) return '';
        return this.#read(`n\n${nick}`, nick, this.#queuedNicks);
    }

    /**
     * The colour held for `j<jid>` or `n<nick>` (views/tint.ts's keys); ''
     * for one tacky answered without a colour, null while it is on its way.
     * Asks nothing.
     */
    peek(key: string): string | null {
        const k = `${key[0]}\n${key.slice(1)}`;
        return this.#known.get(k) ?? (this.#asked.has(k) ? null : '');
    }

    /** How many keys are still on their way; for the tests. */
    get pending(): number {
        return this.#asked.size;
    }

    #read(key: string, text: string, queue: Set<string>): string {
        const got = this.#known.get(key);
        if (got) return got;
        if (!this.#asked.has(key)) {
            this.#asked.add(key);
            queue.add(text);
            this.#schedule();
        }
        return '';
    }

    #schedule() {
        if (this.#flushQueued) return;
        this.#flushQueued = true;
        // A microtask: after the render that asked, before the browser paints.
        queueMicrotask(() => {
            this.#flushQueued = false;
            void this.#flush();
        });
    }

    async #flush(): Promise<void> {
        const jids = [...this.#queuedJids];
        const nicks = [...this.#queuedNicks];
        this.#queuedJids.clear();
        this.#queuedNicks.clear();
        if (!jids.length && !nicks.length) return;
        notePhase(`colours ${jids.length + nicks.length}`);
        try {
            const got = await this.#api.colorBatch(jids, nicks);
            for (const j of jids) this.#settle(`j\n${j}`, got[j]);
            for (const n of nicks) this.#settle(`n\n${n}`, got[n]);
        } catch (err) {
            // The backend went away, or is an older one without the module:
            // forget the asks so a later read tries again, and say nothing
            // more -- the fallback colour is already on screen.
            console.warn('anotherim: color batch failed', err);
            for (const j of jids) this.#asked.delete(`j\n${j}`);
            for (const n of nicks) this.#asked.delete(`n\n${n}`);
            return;
        }
        this.changed();
    }

    #settle(key: string, hex: string | undefined) {
        this.#asked.delete(key);
        if (hex) this.#known.set(key, hex);
    }

}
