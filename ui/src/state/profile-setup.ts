import type { Store } from './store.js';
import { fromBase64 } from '../protocol/bytes.js';
import { AVATAR_MAX_BYTES, base64Bytes, encodeAvatar, fitAvatarImage, isPicture } from './account-settings.js';
import { t } from '../i18n/index.js';
import type { SsoProfile } from './sso.js';
import { Observable, errorText } from './observable.js';

/**
 * The screen after a state sign-in: this is you, here is your picture, and
 * do you want to be listed? `backend/ProfileSetup.{h,cpp}`.
 *
 * Nothing is asked that the state already said -- the name comes from
 * GovSSO's claims through the broker, the picture from the broker when the
 * deployment has a source for one -- and nothing is published until Save
 * (anotherim-desktop docs/discovery.md).
 *
 * Listed means FN, N and NICKNAME in the account's vCard, which is what the
 * directory (XEP-0055) searches. Unlisted keeps the vCard's name fields
 * empty; the XEP-0172 nick still goes out over PEP, so contacts see a name.
 * The picture is one XEP-0084 publish either way, and the server mirrors it
 * into the vCard photo the directory shows.
 *
 * Offered once per account: `begin` asks the account setting
 * `profile_answered` and the vCard, and Save records the answer.
 */
/**
 * A PNG of a picture given as base64 bytes and their type, base64 again:
 * the rendition XEP-0084 has every avatar offer, and the one tacky refuses
 * a publish without when the picture is not a PNG already.
 */
export type ToPng = (data: string, type: string) => Promise<string>;

const toPngByCanvas: ToPng = async (data, type) => {
    const bytes = fromBase64(data);
    return (await encodeAvatar(new Blob([bytes], { type }))).data;
};

/**
 * A picture given as base64 bytes and their type, made to fit
 * `AVATAR_MAX_BYTES` (libtacky refuses a larger rendition): the broker's
 * photo can be any size.
 */
export type FitPhoto = (data: string, type: string) => Promise<{ data: string; type: string }>;

/** Whether the broker's photo can be read as a picture at all. */
export type ReadablePhoto = (data: string, type: string) => Promise<boolean>;

export class ProfileSetup extends Observable {
    #store: Store;
    #toPng: ToPng;
    #fit: FitPhoto;
    #readable: ReadablePhoto;
    #acc = '';
    #displayName = '';
    #nameStated = false;
    #given = '';
    #family = '';
    #photo = '';
    #photoType = '';
    #photoOrigin: '' | 'broker' | 'picked' = '';
    #listed = false;
    #pending = 0;
    #error = '';
    #done = false;
    /** Bumped by each begin, so a slow answer about the last account is dropped. */
    #run = 0;
    #offered = new Set<(acc: string) => void>();

    constructor(store: Store, toPng: ToPng = toPngByCanvas, fit: FitPhoto = fitAvatarImage, readable: ReadablePhoto = isPicture) {
        super();
        this.#store = store;
        this.#toPng = toPng;
        this.#fit = fit;
        this.#readable = readable;
    }

    get account(): string {
        return this.#acc;
    }

    get displayName(): string {
        return this.#displayName;
    }

    set displayName(name: string) {
        if (name === this.#displayName) return;
        this.#displayName = name;
        this.changed();
    }

    get givenName(): string {
        return this.#given;
    }

    get familyName(): string {
        return this.#family;
    }

    /** Whether the sign-in gave a name (kept true once the user edits it). */
    get nameStated(): boolean {
        return this.#nameStated;
    }

    /** A data: URL of the picture that would be published, or "" for none. */
    get photoSource(): string {
        return this.#photo ? `data:${this.#photoType || 'image/jpeg'};base64,${this.#photo}` : '';
    }

    get hasPhoto(): boolean {
        return this.#photo !== '';
    }

    /** Where the picture came from: "" | broker | picked. */
    get photoOrigin(): '' | 'broker' | 'picked' {
        return this.#photoOrigin;
    }

    get listed(): boolean {
        return this.#listed;
    }

    set listed(on: boolean) {
        if (on === this.#listed) return;
        this.#listed = on;
        this.changed();
    }

    get busy(): boolean {
        return this.#pending > 0;
    }

    get error(): string {
        return this.#error;
    }

    get done(): boolean {
        return this.#done;
    }

    /** Called when `begin` decides the screen is due (`ProfileSetup::offered`). */
    onOffered(fn: (acc: string) => void): () => void {
        this.#offered.add(fn);
        return () => this.#offered.delete(fn);
    }

    /** What the broker said: `ProfileSetup::loadProfile`. */
    loadProfile(p: SsoProfile): void {
        this.#given = p.given_name ?? '';
        this.#family = p.family_name ?? '';
        this.#displayName = p.display_name || `${this.#given} ${this.#family}`.trim();
        this.#nameStated = this.#displayName !== '';
        this.#photo = p.photo?.data ?? '';
        this.#photoType = this.#photo ? (p.photo?.type ?? '') : '';
        this.#photoOrigin = this.#photo ? 'broker' : '';
        this.#done = false;
        this.#error = '';
        this.changed();
    }

    /**
     * After a sign-in: load the profile, then ask the account whether this
     * screen was answered before and what its vCard says. `onOffered` hears
     * when it is due, with "listed" prefilled from a published FN; nothing
     * when the person answered once already. Unlisted until the vCard says
     * otherwise, as `ProfileSetupSheet.openFor` starts it. A photo that is
     * no picture is left out, as if the broker had sent none (issue #309).
     */
    async begin(acc: string, profile: SsoProfile): Promise<void> {
        const run = ++this.#run;
        this.#acc = acc;
        this.#pending = 0;
        this.#listed = false;
        this.loadProfile(profile);
        const api = this.#store.backend;
        const photo = profile.photo;
        const [answered, vcard, readable] = await Promise.all([
            api.request<string>('setting', 'get', { acc, key: 'profile_answered' }).catch(() => ''),
            api.request<Record<string, unknown>>('vcard', 'get', { acc }).catch(() => null),
            photo?.data ? this.#readable(photo.data, photo.type || 'image/jpeg') : true,
        ]);
        if (run !== this.#run) return;
        if (!readable && this.#photoOrigin === 'broker') this.dropPhoto();
        // Listed today means listed in the switch: what is published is the
        // truth the screen starts from, not a default.
        if (vcard && (vcard.fetched === true || vcard.fetched === 1)) this.listed = typeof vcard.fn === 'string' && vcard.fn !== '';
        if (typeof answered === 'string' && answered !== '') return;
        for (const fn of [...this.#offered]) fn(acc);
    }

    /** A picture chosen instead, already encoded (`encodeAvatar`). */
    pickPhoto(png: { data: string }): void {
        this.#photo = png.data;
        this.#photoType = 'image/png';
        this.#photoOrigin = 'picked';
        this.#error = '';
        this.changed();
    }

    /** A picture that could not be read. Nothing was sent. */
    photoUnreadable(why: string): void {
        this.#setError(why || t('Could not read that picture'));
    }

    dropPhoto(): void {
        if (!this.#photo) return;
        this.#photo = '';
        this.#photoType = '';
        this.#photoOrigin = '';
        this.changed();
    }

    /**
     * Publish: the vCard name (or clear it), the PEP nick, the picture --
     * all requests, and the screen is done when every one has answered
     * without an error. `ProfileSetup::save`, frame for frame.
     */
    save(): void {
        const acc = this.#acc;
        if (!acc) {
            this.#setError(t('Not connected.'));
            return;
        }
        if (this.busy) return;
        this.#error = '';
        const api = this.#store.backend;
        const name = this.#displayName.trim();
        const work: Array<Promise<unknown>> = [];
        // The directory lists what the vCard says: a name there when listed,
        // none when not. The photo is left to the avatar publish below.
        if (this.#listed && name) {
            work.push(
                api.request('vcard', 'set_name', {
                    acc,
                    fn: name,
                    given: this.#given,
                    family: this.#family,
                    nickname: name,
                }),
            );
        } else {
            work.push(api.request('vcard', 'clear_name', { acc }));
        }
        // Contacts see a name either way: the PEP nick is theirs to read, not
        // the directory's to index.
        if (name) work.push(api.request('nick', 'publish', { acc, nick: name }));
        if (this.#photo) {
            // tacky declares `data` base64 and decodes it.
            const photo = this.#photo;
            const photoType = this.#photoType || 'image/jpeg';
            // The broker's picture is kept as it came when it fits, else made
            // smaller (libtacky refuses a rendition over 72 KiB), with a PNG
            // beside it when it is not one (tacky refuses the publish without).
            const fitted =
                base64Bytes(photo) <= AVATAR_MAX_BYTES
                    ? Promise.resolve({ data: photo, type: photoType })
                    : this.#fit(photo, photoType);
            const args = fitted.then(({ data, type }) =>
                type === 'image/png' ? { acc, data, type } : this.#toPng(data, type).then((png) => ({ acc, data, type, png })),
            );
            work.push(args.then((a) => api.request('avatar', 'publish', a)));
        }
        this.#pending = work.length;
        this.changed();
        const run = this.#run;
        for (const w of work) {
            w.then(
                () => this.#finishOne(run, ''),
                (err: unknown) => this.#finishOne(run, errorText(err) || t('Could not save')),
            );
        }
    }

    reset(): void {
        this.#run++;
        this.#acc = '';
        this.#pending = 0;
        this.#given = '';
        this.#family = '';
        this.#displayName = '';
        this.#nameStated = false;
        this.#photo = '';
        this.#photoType = '';
        this.#photoOrigin = '';
        this.#listed = false;
        this.#done = false;
        this.#error = '';
        this.changed();
    }

    #finishOne(run: number, error: string): void {
        if (run !== this.#run || this.#pending === 0) return;
        if (error) this.#error = error;
        this.#pending--;
        if (this.#pending === 0 && !this.#error) {
            this.#done = true;
            // Answered: the next sign-in does not ask again.
            this.#store.backend.notify('setting', 'set', { acc: this.#acc, key: 'profile_answered', value: '1' });
        }
        this.changed();
    }

    #setError(error: string): void {
        if (error === this.#error) return;
        this.#error = error;
        this.changed();
    }
}

export function profileSetup(store: Store): ProfileSetup {
    return store.feature('profile-setup', (s) => new ProfileSetup(s));
}
