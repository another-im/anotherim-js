import { t } from '../i18n/index.js';
import { isAnimated } from '../protocol/thumbs.js';
import { handOutBlob } from './android-files.js';
import { androidCallbacks, type AndroidShell } from './android-shell.js';
import { drafts, type QueuedFile } from './drafts.js';
import { heldOf, movedOut } from './held-file.js';
import { Observable } from './observable.js';
import { onAccountRemoved } from './per-account.js';
import { parseFile, sharedFile } from './share-in.js';
import type { Store } from './store.js';
import { threads } from './threads.js';

/**
 * Edit on a picture of the composer's tray, in the Android app: the phone's
 * own picture editor (forge #275; the shell's half is PictureEdits.kt). No
 * editor of ours, so nothing on the desktop or in a browser, and no button
 * where no app on the phone edits the picture's type.
 *
 * The edited picture takes the tile's place, the other tiles and the words
 * untouched, as a file the shell holds (`held-file.ts`), sent as a shared
 * one is. The shell is handed the whole tray: this page may be gone when
 * the editor returns (the phone's lock reloads it, a tray does not outlive
 * that), and the next page then gets the tray back as a share to the same
 * chat (`share-in.ts`), the words coming back as its draft.
 */

/** The still pictures a phone's editors take. */
const EDITABLE = /^image\/(jpeg|png|webp|heic|heif|avif|bmp)$/;

/** The tray's files handed over beside the picture, at most so many bytes together: a long video does not hold the editor up. */
export const KEEP_MAX = 64 * 1024 * 1024;

type EditShell = AndroidShell & Required<Pick<AndroidShell, 'canEditPicture' | 'editPicture' | 'takeEdited' | 'pictureEditsLeft'>>;

export class PictureEdit extends Observable {
    #store: Store;
    #shell: EditShell;
    /** By type, as the shell last said. */
    #can = new Map<string, boolean>();
    /** Whether a picture moves, once read. */
    #moves = new WeakMap<File, boolean>();
    /** The pictures out, or back and still in a tray, by the shell's id. */
    #out = new Map<string, { acc: string; tile: string; file: File; settled?: boolean }>();
    #starting = false;

    constructor(store: Store, shell: EditShell) {
        super();
        this.#store = store;
        this.#shell = shell;
        store.subscribe(() => this.#settle());
        drafts(store).subscribe(() => this.#settle());
        threads(store).subscribe(() => this.#settle());
        // A removed account's tray is not kept: the next page would offer it to another's chat.
        onAccountRemoved(store.backend, (acc) => {
            for (const [id, out] of this.#out) {
                if (out.acc !== acc) continue;
                this.#out.delete(id);
                this.#shell.shareDiscard(id);
            }
        });
        // An editor may have been installed or removed meanwhile.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') return;
            this.#can.clear();
            this.changed();
        });
    }

    /** Whether the tile has an Edit button. */
    editable(f: QueuedFile): boolean {
        if (f.cloud || !EDITABLE.test(f.mime) || this.#moving(f.file)) return false;
        let can = this.#can.get(f.mime);
        if (can === undefined) this.#can.set(f.mime, (can = this.#shell.canEditPicture(f.mime)));
        return can;
    }

    #moving(file: File): boolean {
        const held = heldOf(file);
        if (held) return !!held.animated;
        if (file.type !== 'image/webp') return false;
        const known = this.#moves.get(file);
        if (known !== undefined) return known;
        // Until it is read: no button.
        this.#moves.set(file, true);
        void isAnimated(file).then(
            (moves) => {
                this.#moves.set(file, moves);
                if (!moves) this.changed();
            },
            () => undefined,
        );
        return true;
    }

    /** The tile `id` of `tray`, the composer's of `jid`, to the phone's editor. */
    async edit(acc: string, jid: string, tray: readonly QueuedFile[], id: string): Promise<void> {
        const picture = tray.find((q) => q.id === id);
        if (!picture || this.#starting) return;
        this.#starting = true;
        const staged: string[] = [];
        try {
            const files: Array<{ id?: string; path?: string; name: string; mime: string }> = [];
            let room = KEEP_MAX;
            let at = 0;
            for (const q of tray) {
                if (q.cloud) continue;
                if (q === picture) at = files.length;
                else if ((room -= q.size) < 0) {
                    room += q.size;
                    continue;
                }
                const held = heldOf(q.file);
                const about = { name: q.name, mime: q.mime };
                if (held) files.push({ path: held.left ? held.path : (held.adopted ?? held.path), ...about });
                else {
                    const handed = await handOutBlob(this.#shell, q.name, q.file);
                    staged.push(handed);
                    files.push({ id: handed, ...about });
                }
            }
            // Sent or taken out of the tray meanwhile.
            if (!this.#inTray(picture.file)) throw new Error('gone');
            const answer = this.#shell.editPicture(JSON.stringify({ acc, jid, at, files }));
            if (!answer.startsWith('edit:')) throw new Error(answer);
            this.#out.set(answer.slice('edit:'.length), { acc, tile: id, file: picture.file });
        } catch (err) {
            for (const s of staged) this.#shell.fileAbort(s);
            if (!this.#inTray(picture.file)) return;
            console.warn('anotherim: the picture editor did not open:', err instanceof Error ? err.message : String(err));
            this.#store.ui.toast(t('The picture editor could not be opened'), 4000);
        } finally {
            this.#starting = false;
        }
    }

    /** The editor is back (`__anotherEdited`). */
    back(id: string): void {
        const out = this.#out.get(id);
        if (!out) return;
        let r: { result?: string; file?: Record<string, unknown> };
        try {
            r = JSON.parse(this.#shell.takeEdited(id)) as typeof r;
        } catch {
            return;
        }
        if (r.result === 'edited' && r.file) {
            const file = sharedFile(id, parseFile(r.file));
            const tile = out.file;
            out.file = file;
            if (!drafts(this.#store).replace(out.tile, file) && !threads(this.#store).replace(out.tile, file)) out.file = tile;
        } else if (r.result === 'none') this.#store.ui.toast(t('The editor gave no picture back'), 4000);
        else if (r.result === 'failed') this.#store.ui.toast(t('The edited picture could not be read'), 4000);
        this.#settle();
    }

    #inTray(file: File): boolean {
        return drafts(this.#store).holds(file) || threads(this.#store).tray.some((q) => q.file === file);
    }

    /**
     * A picture that left its tray (sent, or taken out) is no page's to be
     * given again; its files go once the backend has the one that is sent.
     */
    #settle(): void {
        for (const [id, out] of this.#out) {
            const { file } = out;
            if (this.#inTray(file)) continue;
            if (!out.settled) this.#shell.shareTaken(id);
            out.settled = true;
            const h = heldOf(file);
            if (this.#store.holdsUpload(file) && !(h && movedOut(h))) continue;
            this.#out.delete(id);
            this.#shell.shareDiscard(id);
        }
    }
}

/** The tray's Edit, where the Android shell made one (`installPictureEdit`); null elsewhere. */
export function pictureEdit(store: Store): PictureEdit | null {
    return store.peekFeature<PictureEdit>('picture-edit') ?? null;
}

/** Edit through the Android shell, where it can; after `installShareIn`, which an earlier page's tray comes back through. */
export function installPictureEdit(store: Store, shell: AndroidShell): void {
    if (typeof shell.editPicture !== 'function') return;
    const edit = store.feature('picture-edit', (s) => new PictureEdit(s, shell as EditShell));
    androidCallbacks().__anotherEdited = (id) => edit.back(id);
    (shell as EditShell).pictureEditsLeft();
}
