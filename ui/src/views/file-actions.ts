import type { Attachment } from '../protocol/model.js';
import { FileTooLarge, androidFiles } from '../state/android-files.js';
import { UndecryptableAttachment } from '../state/attachments.js';
import type { Store } from '../state/store.js';
import { t } from '../i18n/index.js';

/*
 * Save and Share for an attachment, with the word the reader gets either
 * way: the bubble menu (chat-actions.ts), the media viewer and the media
 * browser all hand a file out through these.
 */

type FileRef = Pick<Attachment, 'url' | 'name'> & { mime?: string };

/**
 * "Save…": through the host's file save (the desktop shell's downloads
 * folder, the Android app's public Downloads) or as the page's own download.
 */
export async function saveAttachment(store: Store, a: FileRef): Promise<void> {
    try {
        await store.saveAttachment(a.url, a.name || t('file'), a.mime ?? '');
        store.ui.toast(androidFiles() ? t('Saved to Downloads') : t('Saved'));
    } catch (err) {
        store.ui.toast(err instanceof FileTooLarge ? t('This file is too large to save from here.') : failure(err, t('Could not save the file.')), 5000);
    }
}

/** Share: the Android share sheet (`store.canShareFiles`). */
export async function shareAttachment(store: Store, a: FileRef): Promise<void> {
    try {
        await store.shareAttachment(a.url, a.name || t('file'), a.mime ?? '');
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
