// @vitest-environment happy-dom
/** The fallback fields of a picture CAPTCHA (XEP-0158 §4) in a server's form. */
import { afterEach, describe, expect, it } from 'vitest';
import type { DataForm } from '../src/protocol/model.js';
import type { AimDataForm } from '../src/views/data-form.js';
import '../src/views/data-form.js';

const PAGE = 'https://example.org:5443/captcha/123/image';
const form = (url = PAGE): DataForm =>
    ({
        title: '',
        instructions: '',
        fields: [
            { var: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
            { var: 'captcha-fallback-text', type: 'fixed', label: '', required: false, value: ["If you don't see the CAPTCHA image here, visit the web page."], options: [] },
            { var: 'captcha-fallback-url', type: 'text-single', label: 'CAPTCHA web page', required: false, value: [url], options: [] },
            { var: 'ocr', type: 'text-single', label: 'Enter the text you see', required: true, value: [], options: [], media: { cid: 'sha1+x@bob.xmpp.org', type: 'image/png' } },
        ],
    }) as unknown as DataForm;

async function draw(f: DataForm, media: Record<string, string> = {}): Promise<AimDataForm> {
    const el = document.createElement('aim-data-form') as AimDataForm;
    el.form = f;
    el.media = media;
    document.body.append(el);
    await el.updateComplete;
    return el;
}

afterEach(() => document.body.replaceChildren());

describe("a picture CAPTCHA's fallback fields", () => {
    it('come and go beside the same answer box: the caret in it stays when the picture arrives', async () => {
        const el = await draw(form());
        const box = el.shadowRoot!.querySelector<HTMLInputElement>('#f-ocr')!;
        el.reveal('ocr', true);
        expect(el.shadowRoot!.activeElement).toBe(box);
        el.media = { ocr: 'data:image/png;base64,AA==' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.fallback')).toBeNull();
        expect(el.shadowRoot!.querySelector('#f-ocr')).toBe(box);
        expect(el.shadowRoot!.activeElement).toBe(box);
    });

    it('are not drawn beside the picture, by its field or its cid, and stay in the answers', async () => {
        for (const key of ['ocr', 'sha1+x@bob.xmpp.org']) {
            const el = await draw(form(), { [key]: 'data:image/png;base64,AA==' });
            const root = el.shadowRoot!;
            expect(root.querySelector('img.media')).not.toBeNull();
            expect([...root.querySelectorAll('input')].map((i) => i.name)).toEqual(['username', 'ocr']);
            expect(root.textContent).not.toContain('visit the web page');
            expect(root.querySelector('a')).toBeNull();
            expect(el.answers['captcha-fallback-url']).toEqual([PAGE]);
        }
    });

    it('without the picture are the words and the address as a link, no box to type in', async () => {
        const el = await draw(form());
        const root = el.shadowRoot!;
        expect(root.textContent).toContain('visit the web page');
        const a = root.querySelector('a')!;
        expect([a.getAttribute('href'), a.target, a.rel]).toEqual([PAGE, '_blank', 'noopener noreferrer']);
        expect([...root.querySelectorAll('input')].map((i) => i.name)).toEqual(['username', 'ocr']);
        // The picture came after all.
        el.media = { ocr: 'data:image/png;base64,AA==' };
        await el.updateComplete;
        expect(root.querySelector('a')).toBeNull();
    });

    it('an address of no web page is no link', async () => {
        for (const bad of ['javascript:alert(1)', 'https://', 'xmpp:a@b', '']) {
            const el = await draw(form(bad));
            expect(el.shadowRoot!.querySelector('a')).toBeNull();
        }
    });
});
