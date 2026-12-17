import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * The page under the Tauri shell's policy (src-tauri/tauri.conf.json). Tauri
 * puts a nonce on every <style> element of the page it serves and adds it
 * to style-src (tauri-utils' inject_nonce_token, tauri's replace_csp_nonce),
 * unless dangerousDisableAssetCspModification leaves style-src alone; and a
 * nonce in style-src makes the engine ignore 'unsafe-inline', so every
 * style="" lit sets is refused. 0.10.2's start spinner was a <style> in
 * index.html: the letter faces lost their --tint and --tint-hue and were
 * drawn see-through, black on the night theme, on Android and the desktop
 * alike. The smoke's "letter faces shell policy" screens serve the built
 * page the same way and look at the faces.
 */
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const html = read('../index.html');
const security = JSON.parse(read('../../src-tauri/tauri.conf.json')).app.security as {
    csp: string;
    dangerousDisableAssetCspModification?: boolean | string[];
};

/** The style elements of an HTML text, comments aside. */
const styleElements = (text: string) => text.replace(/<!--[\s\S]*?-->/g, '').match(/<style[\s>]/gi) ?? [];

describe("the shell's policy keeps style attributes working", () => {
    it("lets style attributes in: style-src says 'unsafe-inline'", () => {
        const styleSrc = /(?:^|;)\s*style-src ([^;]*)/.exec(security.csp)?.[1] ?? '';
        expect(styleSrc.split(/\s+/)).toContain("'unsafe-inline'");
    });

    it('serves no <style> element Tauri would give a nonce', () => {
        const off = security.dangerousDisableAssetCspModification;
        const untouched = off === true || (Array.isArray(off) && off.includes('style-src'));
        expect(untouched ? [] : styleElements(html)).toEqual([]);
    });

    it('finds a style element where there is one', () => {
        expect(styleElements('<div><style>a{}</style></div>')).toHaveLength(1);
        expect(styleElements('<!-- <style> --><div></div>')).toHaveLength(0);
    });
});
