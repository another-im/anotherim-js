import { isAnimation, messageAttachments, type Attachment } from '../protocol/model.js';
import { gifs } from '../state/gifs.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';

/*
 * "Save GIF" on a message's GIF (state/gifs.ts): a clip marked
 * https://ns.another.im/animation/0 (kind `animation`), received or sent, or any
 * image/gif picture. It keeps the bytes as they came, for the Media
 * sheet's GIFs tab of the message's account.
 */

/** The media types a saved GIF is sent again as (send_file -animation). */
const GIF_MIMES = new Set(['image/gif', 'video/webm', 'video/mp4']);

/** Whether the menu offers "Save GIF" for an attachment. */
export function savableGif(a: Pick<Attachment, 'url' | 'kind' | 'mime' | 'type'>): boolean {
    if (!a.url) return false;
    const mime = (a.mime ?? '').toLowerCase();
    if (mime === 'image/gif') return true;
    return isAnimation(a) && GIF_MIMES.has(mime);
}

/*
 * Opened on a file, that file alone; on the words, none; on the
 * bubble, every GIF it carries.
 */
contribute('message', 410, ({ acc, message: m, file, text }, store) => {
    if (m.retracted || m.sticker || text) return [];
    const all = messageAttachments(m);
    const atts = (file !== undefined ? all.slice(file, file + 1) : all).filter(savableGif);
    return atts.map((a, i) => ({
        label: atts.length > 1 ? t('Save GIF ({n})', { n: i + 1 }) : t('Save GIF'),
        icon: 'bookmark' as const,
        separator: i === 0,
        run: () => void gifs(store).saveFromMessage(acc, { ...a, own: m.is_outgoing }),
    }));
});
