import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { runCommand } from './adhoc.js';
import { serviceOf } from './gateways.js';
import { directories, isDirectory, phoneNumber } from './people.js';
import { t } from '../i18n/index.js';
import { accountSettings } from './account-settings.js';
import { ownPresence } from './own-presence.js';

/** The another.im directory's namespace: its <listing/> and <unlist/> IQs, and the commands that do the same. */
export const DIRECTORY_NS = 'https://ns.another.im/directory/0';
/** The directory's commands (XEP-0050): publish oneself (name, phone, code), and take it back. */
export const LIST_NODE = 'list';
export const UNLIST_NODE = 'unlist';

/** What My profile keeps of one's listing: what was published, and whether it is. */
export interface Listing {
    phone: string;
    code: string;
    listed: boolean;
}

const BLANK: Listing = { phone: '', code: '', listed: false };

/** The setting one account's listing is kept under, as JSON. */
export function listingKey(acc: string): string {
    return `directory_listing:${acc}`;
}

/**
 * Being listed in the server's people directory, from My profile: a phone
 * number and a personal code (both optional) and a switch, "Listed in the
 * people directory", off until turned on.
 *
 * Turning it on publishes {name, phone, code} to the directory; off takes
 * the listing back. libtacky's wire has no call that sends an IQ of the
 * host's own, so this goes through the directory's ad-hoc commands, which
 * the directory offers beside its IQ (`https://ns.another.im/directory/0`): `list`
 * with a form of `name`, `phone` and `code` (an empty one left empty), and
 * `unlist` (`runCommand`). The switch moves when the directory has answered;
 * a refusal leaves it where it was, with the directory's words under it.
 *
 * The phone number and the code are kept in the listing alone, never in
 * the vCard (anyone may read a vCard), and in the profile's settings here
 * (`directory_listing:<acc>`), so the fields show what was published. A
 * field changed while listed publishes the listing again.
 *
 * The directory is the service the domain lists as one (`isDirectory`),
 * people.<domain> by name when it lists several. A domain that lists none
 * has none: nothing is sent, and the switch says so (#44: a guessed
 * people.<domain> came back as the server's "DNS lookup failed: unknown
 * POSIX error: enoname"). A directory that cannot be reached says the same,
 * never the server's own words for it (`noDirectory`).
 */
export class DirectoryListing extends Observable {
    #store: Store;
    #acc: string;
    #listing: Listing = { ...BLANK };
    #busy = false;
    #error = '';
    #loaded = false;

    constructor(store: Store, acc: string) {
        super();
        this.#store = store;
        this.#acc = acc;
        store.settings.subscribe((key, value) => {
            if (key === listingKey(acc)) this.#take(value);
        });
        void store.settings
            .read(listingKey(acc))
            .then((v) => this.#take(v))
            .catch(() => {
                // Never written: nothing published.
            });
    }

    get listing(): Listing {
        return this.#listing;
    }

    get busy(): boolean {
        return this.#busy;
    }

    get error(): string {
        return this.#error;
    }

    get loaded(): boolean {
        return this.#loaded;
    }

    /** One of the fields, on leaving it: kept, and published again while listed. */
    async setField(field: 'phone' | 'code', value: string): Promise<void> {
        const v = field === 'phone' && value.trim() ? phoneNumber(value) : value.trim();
        if (v === this.#listing[field]) return;
        const next = { ...this.#listing, [field]: v };
        if (!next.listed) {
            this.#save(next);
            return;
        }
        await this.#run(next, true);
    }

    /** The switch: publish the listing, or take it back. */
    async setListed(on: boolean): Promise<void> {
        await this.#run({ ...this.#listing, listed: on }, on);
    }

    async #run(next: Listing, list: boolean): Promise<void> {
        if (this.#busy) return;
        this.#busy = true;
        this.#error = '';
        this.changed();
        try {
            const jid = await this.#directory();
            if (list) {
                const answers: Record<string, string[]> = { name: [this.#name()] };
                if (next.phone) answers.phone = [next.phone];
                if (next.code) answers.code = [next.code];
                await runCommand(this.#store.backend, this.#acc, jid, LIST_NODE, answers);
            } else {
                await runCommand(this.#store.backend, this.#acc, jid, UNLIST_NODE);
            }
            this.#save(next);
        } catch (err) {
            const text = errorText(err);
            this.#error = noDirectory(text) ? t('This server has no people directory.') : text;
        } finally {
            this.#busy = false;
            this.changed();
        }
    }

    /** The name the listing goes by: the one others see, else the address's local part. */
    #name(): string {
        return accountSettings(this.#store, this.#acc).nick || ownPresence(this.#store).name(this.#acc) || this.#acc.split('@')[0] || this.#acc;
    }

    /** The domain's directory: the one it lists, people.<domain> among several; none listed is an error, nothing sent. */
    async #directory(): Promise<string> {
        const domain = this.#acc.slice(this.#acc.indexOf('@') + 1).toLowerCase();
        const services = await this.#store.backend
            .request<JsonValue>('search', 'services', { acc: this.#acc })
            .then((v) => (Array.isArray(v) ? v.map(serviceOf) : []));
        // The entries into Find people and My profile's switch follow the answer.
        directories(this.#store).apply(this.#acc, services);
        const listed = services.filter(isDirectory);
        if (!listed.length) throw new Error(t('This server has no people directory.'));
        return (listed.find((s) => s.jid.toLowerCase() === `people.${domain}`) ?? listed[0]!).jid;
    }

    #save(next: Listing): void {
        this.#listing = next;
        this.#store.settings.set(listingKey(this.#acc), JSON.stringify(next));
        this.changed();
    }

    #take(value: string): void {
        this.#loaded = true;
        try {
            const v = value ? (JSON.parse(value) as Partial<Listing>) : {};
            this.#listing = { phone: String(v.phone ?? ''), code: String(v.code ?? ''), listed: v.listed === true };
        } catch {
            this.#listing = { ...BLANK };
        }
        this.changed();
    }
}

/**
 * Whether a failure means the directory is not there to reach: the server's
 * remote-server-not-found and friends, often in its resolver's words ("DNS
 * lookup failed: unknown POSIX error: enoname", #44), which are not for the
 * reader.
 */
export function noDirectory(text: string): boolean {
    return /remote-server-not-found|remote-server-timeout|DNS lookup failed|enoname|nxdomain/i.test(text);
}

/** One account's listing controller, made once per store. */
export function directoryListing(store: Store, acc: string): DirectoryListing {
    return store.feature(`directory-listing:${acc}`, (s) => new DirectoryListing(s, acc));
}
