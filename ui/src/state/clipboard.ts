/**
 * Text to the clipboard: true when it got there. The async clipboard first;
 * WebKitGTK refuses it outside a user gesture it can see, and some
 * embeddings refuse it outright, so then a selected textarea and
 * `execCommand('copy')`, the route that works everywhere. Shared by the
 * main window's toast (`ui.ts`) and the XML console's own window, which has
 * no store.
 */
export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}
