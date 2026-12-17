import type { Attachment } from '../protocol/model.js';
import { saveCancelled } from '../protocol/transport.js';
import { FileTooLarge, androidFiles } from '../state/android-files.js';
import { mtprotoFileName, UndecryptableAttachment } from '../state/attachments.js';
import type { Store } from '../state/store.js';
import { t, tn } from '../i18n/index.js';

/*
 * Save and Share for an attachment, with the word the reader gets either
 * way: the bubble menu (chat-actions.ts), the media viewer and the media
 * browser all hand a file out through these.
 */

type FileRef = Pick<Attachment, 'url' | 'name'> & { mime?: string };

/**
 * The name a file goes out under: its own, else an MTProto file's, else --
 * for a picture drawn from a `data:` URI with no name (a link preview's,
 * shown alone in the viewer) -- "Photo" with the extension of the URI's
 * own image type, never words of the link; else "file".
 */
function fileName(a: FileRef): string {
    if (a.name) return a.name;
    const m = /^data:image\/(png|jpeg|gif|webp);base64,/.exec(a.url);
    return mtprotoFileName(a.url) || (m ? `${t('Photo')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}` : t('file'));
}

/**
 * "Save…": through the host's file save (the desktop shell's save dialog,
 * the Android app's public Downloads) or as the page's own download. The
 * word says where it went when the host says (the path the reader chose in
 * the dialog); a dialog the reader closed is nothing to report.
 */
export async function saveAttachment(store: Store, a: FileRef): Promise<void> {
    try {
        const where = await store.saveAttachment(a.url, fileName(a), a.mime ?? '');
        if (androidFiles()) store.ui.toast(t('Saved to Downloads'));
        else if (where) store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
        else store.ui.toast(t('Saved'));
    } catch (err) {
        if (saveCancelled(err)) return;
        store.ui.toast(err instanceof FileTooLarge ? t('This file is too large to save from here.') : failure(err, t('Could not save the file.')), 5000);
    }
}

/**
 * "Save all": every file of a message of several, one after the
 * other, without a dialog each. On the desktop the folder is asked once
 * (the shell's folder chooser, `pickFolder`) and each file goes into it under a name nothing there has; in
 * the Android app to Downloads, as Save puts one; in a browser as the
 * page's own downloads. One word at the end says how many went and where;
 * a file that did not is what the word says, the rest still go.
 */
export async function saveAll(store: Store, files: readonly FileRef[]): Promise<void> {
    const pick = androidFiles() ? undefined : store.backend.files?.pickFolder;
    let folder: { id: string; path: string } | undefined;
    if (pick) {
        try {
            folder = await pick();
        } catch (err) {
            if (saveCancelled(err)) return;
            store.ui.toast(failure(err, t('Could not save the file.')), 5000);
            return;
        }
    }
    let saved = 0;
    let failed: unknown = null;
    for (const a of files) {
        try {
            await store.saveAttachment(a.url, fileName(a), a.mime ?? '', folder ? { folder: folder.id } : { quiet: true });
            saved++;
        } catch (err) {
            if (saveCancelled(err)) return;
            failed ??= err;
        }
    }
    if (failed) store.ui.toast(failed instanceof FileTooLarge ? t('This file is too large to save from here.') : failure(failed, t('Could not save the file.')), 5000);
    else if (saved && folder) store.ui.toast(t('Saved to {path}.', { path: folder.path }), 5000);
    else if (saved) store.ui.toast(tn('{n} file saved to your downloads', '{n} files saved to your downloads', saved));
}

/** Share: the Android share sheet (`store.canShareFiles`). */
export async function shareAttachment(store: Store, a: FileRef): Promise<void> {
    try {
        await store.shareAttachment(a.url, fileName(a), a.mime ?? '');
    } catch (err) {
        store.ui.toast(err instanceof FileTooLarge ? t('This file is too large to share from here.') : failure(err, t('Could not share the file.')), 5000);
    }
}

/**
 * The words for a hand-out that failed: an encrypted share that did not
 * decrypt says why (`UndecryptableAttachment`), anything else `fallback`.
 */
export function failure(err: unknown, fallback: string): string {
    return err instanceof UndecryptableAttachment ? err.message : fallback;
}
