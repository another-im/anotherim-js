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
 * "Save…": through the host's file save (the desktop shell's save dialog,
 * the Android app's public Downloads) or as the page's own download. The
 * word says where it went when the host says (the path the reader chose in
 * the dialog); a dialog the reader closed is nothing to report.
 */
export async function saveAttachment(store: Store, a: FileRef): Promise<void> {
    try {
        const where = await store.saveAttachment(a.url, a.name || mtprotoFileName(a.url) || t('file'), a.mime ?? '');
        if (androidFiles()) store.ui.toast(t('Saved to Downloads'));
        else if (where) store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
        else store.ui.toast(t('Saved'));
    } catch (err) {
        if (saveCancelled(err)) return;
        store.ui.toast(err instanceof FileTooLarge ? t('This file is too large to save from here.') : failure(err, t('Could not save the file.')), 5000);
    }
}

/**
 * "Save all": every file of a message of several (#144), one after the
 * other, without a dialog each. On the desktop the folder is asked once
 * (the shell's folder chooser, `pickFolder`; the user, 2026-11-26: "save
 * it all") and each file goes into it under a name nothing there has; in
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
            await store.saveAttachment(a.url, a.name || mtprotoFileName(a.url) || t('file'), a.mime ?? '', folder ? { folder: folder.id } : { quiet: true });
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
        await store.shareAttachment(a.url, a.name || mtprotoFileName(a.url) || t('file'), a.mime ?? '');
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
