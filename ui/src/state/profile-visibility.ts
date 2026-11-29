import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { covers } from './covers.js';
import { vcardProfiles } from './vcard-profiles.js';
import { t } from '../i18n/index.js';

/**
 * Who sees our profile, modern XMPP's three-way choice (libtacky's
 * `vcard visibility` and `vcard set_visibility`, XEP-0222 access models):
 * `contacts` (everything for contacts only), `basic` (the picture and the
 * nickname public, the rest for contacts) or `public` (everything public).
 */
export type Visibility = 'contacts' | 'basic' | 'public';

export const VISIBILITIES: readonly Visibility[] = ['contacts', 'basic', 'public'];

function isVisibility(v: unknown): v is Visibility {
    return typeof v === 'string' && (VISIBILITIES as readonly string[]).includes(v);
}

/**
 * One account's profile visibility, the one choice of who sees the profile
 * (the profile editor's former Contacts/Everyone is this choice's vCard
 * half: libtacky publishes the vCard at public for `public` and at contacts
 * otherwise). `read` asks libtacky (on the profile page's open and on each
 * connect); `set` sends a choice at once and shows it while it goes, back
 * to what it was with the server's reason when refused. Our own card is read
 * again after a change, so what it says of its access follows, and our
 * cover is moved to the audience the choice gives it.
 */
export class ProfileVisibility extends Observable {
    #store: Store;
    #acc: string;
    #level: Visibility | '' = '';
    #busy = false;
    #error = '';
    /** Bumped by each read and set, so a late read never undoes a newer answer. */
    #gen = 0;

    constructor(store: Store, acc: string) {
        super();
        this.#store = store;
        this.#acc = acc;
    }

    /** The current choice; '' until libtacky has answered. */
    get level(): Visibility | '' {
        return this.#level;
    }

    get busy(): boolean {
        return this.#busy;
    }

    get error(): string {
        return this.#error;
    }

    /** Ask libtacky what the choice is. A failure leaves what is shown. */
    async read(): Promise<void> {
        if (this.#busy) return;
        const gen = ++this.#gen;
        try {
            const v = await this.#store.api.wire.vcard.visibility<string>({ acc: this.#acc });
            if (gen !== this.#gen || !isVisibility(v) || v === this.#level) return;
            this.#level = v;
            this.changed();
        } catch {
            // Offline or not answered: the control keeps what it showed.
        }
    }

    /** Send a choice. True once libtacky took it; false with `error` set when refused. */
    async set(level: Visibility): Promise<boolean> {
        if (this.#busy || level === this.#level) return false;
        const before = this.#level;
        const gen = ++this.#gen;
        this.#busy = true;
        this.#error = '';
        this.#level = level;
        this.changed();
        try {
            await this.#store.api.wire.vcard.set_visibility({ acc: this.#acc, level });
            vcardProfiles(this.#store).ensure(this.#acc, this.#acc, true);
            // The cover follows the picture's audience (state/covers.ts).
            void covers(this.#store).reaudience(this.#acc, level);
            return true;
        } catch (err) {
            if (gen === this.#gen) this.#level = before;
            this.#error = errorText(err);
            return false;
        } finally {
            this.#busy = false;
            this.changed();
        }
    }
}

/** One account's controller, made once per store. */
export function profileVisibility(store: Store, acc: string): ProfileVisibility {
    return store.feature(`profile-visibility:${acc}`, (s) => new ProfileVisibility(s, acc));
}

/** The three choices as the control shows them. */
export function visibilityOptions(): ReadonlyArray<{ label: string; value: Visibility }> {
    return [
        { label: t('Contacts only'), value: 'contacts' },
        { label: t('Picture and nickname public'), value: 'basic' },
        { label: t('Everyone'), value: 'public' },
    ];
}

/** What a choice means, in a line under the control; '' while unknown. */
export function visibilityNote(level: Visibility | ''): string {
    switch (level) {
        case 'contacts':
            return t('Only your contacts see your picture, nickname and profile.');
        case 'basic':
            return t('Anyone with your address sees your picture and nickname; only contacts see the rest.');
        case 'public':
            return t('Anyone who knows your address sees your picture, nickname and profile.');
        default:
            return '';
    }
}
