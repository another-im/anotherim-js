// @vitest-environment happy-dom
/*
 * Settings, Licenses (the user, 2026-11-23): the list tools/licenses.py wrote
 * holds what the manifests say ships, every text it names is bundled, and
 * the page shows the app's and libtacky's licences, the components grouped
 * by licence, and a text as a page under it, the way back over its title.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { licenseGroups, licenseIds, licenseKey, type Licenses } from '../src/state/licenses.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

const UI = resolve(__dirname, '..');
const DIR = resolve(UI, 'public/licenses');
const doc = JSON.parse(readFileSync(resolve(DIR, 'components.json'), 'utf8')) as Licenses;
const has = (name: string, version?: string) => doc.components.some((c) => c.name === name && (version === undefined || c.version === version));

/** The version Cargo.lock pins for a crate a manifest names. */
function locked(lock: string, name: string): string[] {
    const text = readFileSync(resolve(UI, '..', lock), 'utf8');
    return [...text.matchAll(new RegExp(`\\[\\[package\\]\\]\\nname = "${name.replace(/[-]/g, '[-]')}"\\nversion = "([^"]+)"`, 'g'))].map((m) => m[1]!);
}

describe('the licences list', () => {
    it("lists the UI's packages at their installed versions", () => {
        const pkg = JSON.parse(readFileSync(resolve(UI, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
        for (const name of Object.keys(pkg.dependencies)) {
            const installed = (JSON.parse(readFileSync(resolve(UI, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version;
            expect(has(name, installed), `${name} ${installed}`).toBe(true);
        }
        // Lit's own parts with it.
        expect(has('lit-html')).toBe(true);
        expect(has('@lit/reactive-element')).toBe(true);
        // No type packages, nothing the build only uses.
        expect(doc.components.some((c) => c.name.startsWith('@types/') || c.name === 'vite' || c.name === 'typescript')).toBe(false);
    });

    it("lists the shell's crates and libtacky's at their Cargo.lock versions, not the projects' own", () => {
        for (const [lock, names] of [
            ['src-tauri/Cargo.lock', ['tauri', 'serde', 'serde_json', 'tokio', 'zbus']],
            ['libtacky/tacky-olm/Cargo.lock', ['vodozemac']],
            ['libtacky/tacky-core/Cargo.lock', ['rustls']],
        ] as const) {
            for (const name of names) {
                const versions = locked(lock, name);
                expect(versions.length, `${name} in ${lock}`).toBeGreaterThan(0);
                expect(versions.some((v) => has(name, v)), `${name} ${versions.join('/')}`).toBe(true);
            }
        }
        expect(doc.components.some((c) => /^(tacky[-_]|anotherim[-_])/.test(c.name))).toBe(false);
        // A proc-macro runs at build time and is not in the binary.
        expect(has('serde_derive')).toBe(false);
    });

    it('lists the native parts at the versions the build pins', () => {
        const tcl = /^TCL_VER\s*:=\s*(\S+)/m.exec(readFileSync(resolve(UI, '../libtacky/tcl.mk'), 'utf8'))![1]!;
        const sqlcipher = /^SQLCIPHER_VER\s*:=\s*(\S+)/m.exec(readFileSync(resolve(UI, '../libtacky/deps.mk'), 'utf8'))![1]!;
        const webrtc = /^WEBRTC_RELEASE\s*\?=\s*(\S+)/m.exec(readFileSync(resolve(UI, '../webrtc.mk'), 'utf8'))![1]!;
        expect(has('Tcl', tcl)).toBe(true);
        expect(has('SQLCipher', sqlcipher)).toBe(true);
        expect(has('libwebrtc', webrtc)).toBe(true);
        expect(has('Lucide icons')).toBe(true);
        expect(has('Fira Sans, Fira Sans Condensed and Fira Mono (Latin, Latin Extended and Cyrillic subsets)')).toBe(true);
    });

    // Issue #251 K222: MIT's text opened with SPDX's template, "Copyright (c) <year> <copyright holders>".
    it("shows no licence text with the template's placeholder copyright line at its head", () => {
        for (const id of doc.texts) {
            const head = readFileSync(resolve(DIR, `${id}.txt`), 'utf8').split('\n').slice(0, 4).join('\n');
            expect(head, id).not.toMatch(/^Copyright\b.*<(year|owner|copyright holders?)>/im);
        }
        expect(readFileSync(resolve(DIR, 'MIT.txt'), 'utf8')).toMatch(/^MIT License\n\nPermission is hereby granted/);
    });

    it('bundles every text it names: each licence, the native terms, the notices', () => {
        expect(doc.app.license).toBe('MPL-2.0');
        expect(doc.libtacky.license).toBe('GPL-3.0-or-later');
        expect(readFileSync(resolve(DIR, 'MPL-2.0.txt'), 'utf8')).toBe(readFileSync(resolve(UI, '../LICENSE'), 'utf8'));
        expect(readFileSync(resolve(DIR, 'GPL-3.0-or-later.txt'), 'utf8')).toContain('GNU GENERAL PUBLIC LICENSE');
        for (const g of licenseGroups(doc.components, doc.texts)) {
            for (const x of g.texts) expect(existsSync(resolve(DIR, x.file)), `${g.license}: ${x.file}`).toBe(true);
            // Each group's licence has its text, unless the expression names none we know.
            expect(g.texts.length, g.license).toBeGreaterThan(0);
        }
        expect(readFileSync(resolve(DIR, 'NOTICES.txt'), 'utf8')).toMatch(/^(.*, )?serde \d\S*(,|$)/m);
    });
});

describe('licences grouped', () => {
    it('spells one choice of licences one way, and keeps AND, WITH and brackets as written', () => {
        expect(licenseKey('MIT/Apache-2.0')).toBe('Apache-2.0 OR MIT');
        expect(licenseKey('Apache-2.0 / MIT')).toBe('Apache-2.0 OR MIT');
        expect(licenseKey('MIT OR Apache-2.0')).toBe('Apache-2.0 OR MIT');
        expect(licenseKey('Zlib OR Apache-2.0 OR MIT')).toBe('Apache-2.0 OR MIT OR Zlib');
        expect(licenseKey('(MIT OR Apache-2.0) AND Unicode-3.0')).toBe('(MIT OR Apache-2.0) AND Unicode-3.0');
        expect(licenseIds('Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT')).toEqual(['Apache-2.0', 'MIT']);
        expect(licenseIds('(MIT OR Apache-2.0) AND Unicode-3.0')).toEqual(['MIT', 'Apache-2.0', 'Unicode-3.0']);
    });

    it('groups the components by licence, the largest first, with their texts and notes', () => {
        const groups = licenseGroups(
            [
                { name: 'b', version: '1', license: 'MIT/Apache-2.0', kind: 'rust' },
                { name: 'a', version: '2', license: 'Apache-2.0 OR MIT', kind: 'rust' },
                { name: 'Tcl', version: '9.0.3', license: 'TCL', kind: 'native', text: 'tcl.txt', note: 'the interpreter' },
            ],
            ['Apache-2.0', 'MIT', 'TCL'],
        );
        expect(groups.map((g) => [g.license, g.components.map((c) => c.name)])).toEqual([
            ['Apache-2.0 OR MIT', ['a', 'b']],
            ['TCL', ['Tcl']],
        ]);
        expect(groups[0]!.texts).toEqual([
            { name: 'Apache-2.0', file: 'Apache-2.0.txt' },
            { name: 'MIT', file: 'MIT.txt' },
        ]);
        expect(groups[1]!.texts).toEqual([
            { name: 'TCL', file: 'TCL.txt' },
            { name: 'Tcl', file: 'tcl.txt' },
        ]);
        expect(groups[1]!.notes).toEqual(['Tcl: the interpreter']);
    });
});

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

/** The Preferences sheet once the overlays drew it. */
async function prefsSheet(overlays: AimOverlays): Promise<Prefs> {
    return vi.waitFor(async () => {
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector<Prefs>('aim-preferences');
        if (!el) throw new Error('no Preferences yet');
        await el.updateComplete;
        return el;
    }, WAIT);
}

describe('Settings, Licenses', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    /** fetch over ui/public, as the page's origin serves it. */
    function servePublic() {
        vi.stubGlobal('fetch', async (url: string) => {
            const file = resolve(UI, 'public', String(url));
            if (!existsSync(file)) return new Response('', { status: 404 });
            return new Response(readFileSync(file, 'utf8'), { status: 200 });
        });
    }

    it('comes right after Advanced settings: the two licences, the components by licence, a text as a page under it with the way back over its title', async () => {
        servePublic();
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        const el = await prefsSheet(overlays);
        const root = el.shadowRoot!;
        // The last category, right after Advanced settings.
        const nav = [...root.querySelectorAll<HTMLElement>('.side > *')];
        const at = nav.findIndex((x) => x.dataset.section === 'licenses');
        expect(at).toBeGreaterThan(0);
        // Right after Advanced settings, no line between (the user, 2026-11-30: one flat list).
        expect(nav[at - 1]!.dataset.section).toBe('expert');
        expect(nav[at - 1]!.textContent!.trim()).toBe('Advanced settings');
        // No System page in this mount, which has no tray shell.
        expect([...root.querySelectorAll<HTMLElement>('.side .nav-item.category')].map((x) => x.dataset.section)).toEqual([
            'accounts',
            'privacy',
            'notifications',
            'appearance',
            'storage',
            'expert',
            'licenses',
        ]);
        expect([...root.querySelectorAll<HTMLElement>('.side .nav-item.category')].at(-1)!.dataset.section).toBe('licenses');
        nav[at]!.click();
        await el.updateComplete;
        // About since 2026-12-14 (the owner): this build first, with Copy, then the licences.
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe('About');
        // No way back on the page itself: it is under no other.
        expect(root.querySelector('.crumb')).toBeNull();
        // Version: the front, the back, everything, each with its copy icon; a tap opens the details.
        const vrows = [...root.querySelectorAll('.about-build .version-row')];
        expect(vrows.map((r) => r.querySelector('.title')!.textContent!.trim().split(' ')[0])).toEqual(['anotherim-js', 'libtacky']);
        const copy = vi.spyOn((el as unknown as { store: { ui: { copy: (text: string, said: string) => Promise<unknown> } } }).store.ui, 'copy').mockResolvedValue(true as never);
        root.querySelector<HTMLButtonElement>('.copy-build')!.click();
        const all = copy.mock.calls.at(-1)![0] as string;
        expect(all).toMatch(/^anotherim-js .*\ncommit /);
        expect(all).toContain('\nlibtacky ');
        expect(all).toMatch(/\nbuilt .+$/);
        // Each row's icon copies the whole text; a tap opens the row's own details.
        root.querySelectorAll<HTMLButtonElement>('.version-copy')[1]!.click();
        expect(copy.mock.calls.at(-1)![0]).toBe(all);
        vrows[1]!.querySelector<HTMLButtonElement>('.version-open')!.click();
        await el.updateComplete;
        expect(root.querySelector('.version-details')).not.toBeNull();
        copy.mockRestore();
        expect(root.querySelector('.licenses-own .desc')).toBeNull();
        expect(root.querySelector('.license-app .sub')!.textContent!.trim()).toBe('Free software under the MPL 2.0');
        expect(root.querySelector('.license-libtacky .sub')!.textContent!.trim()).toBe('Free software under the GPL 3.0 or later');
        // The components are a page under About: one row there.
        expect(root.querySelector('.license-group')).toBeNull();
        root.querySelector<HTMLButtonElement>('.license-components')!.click();
        await el.updateComplete;
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe('Open source components');
        // The groups once the list is read: the largest first, closed.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelectorAll('.license-group').length).toBeGreaterThan(5);
        }, WAIT);
        const groups = licenseGroups(doc.components, doc.texts);
        const first = root.querySelector<HTMLButtonElement>('.license-group')!;
        expect(first.querySelector('.title')!.textContent!.trim()).toBe(groups[0]!.license);
        // One row per licence expression, closed: how many components, each counted once (2026-12-14).
        const { componentNames } = await import('../src/views/preferences.js');
        expect(first.querySelector('.sub')!.textContent!.trim()).toBe(`${componentNames(groups[0]!.components).length} components`);
        expect(root.querySelector('.license-group-body')).toBeNull();
        // Opened: its components and its texts.
        first.click();
        await el.updateComplete;
        const body = root.querySelector('.license-group-body')!;
        // Each name once; name@version only where its versions differ.
        const names = body.querySelector('.license-names')!.textContent!.split(', ');
        expect(new Set(names).size).toBe(names.length);
        expect(names).toContain(componentNames(groups[0]!.components)[0]!);
        expect([...body.querySelectorAll<HTMLElement>('.license-view')].map((b) => b.dataset.file)).toEqual(groups[0]!.texts.map((x) => x.file));
        // A text as a page under Licenses, in place of the cards: the licence's name the title, the card
        // bare, no Back row among them; the way back is the page above by name, over the title.
        body.querySelector<HTMLButtonElement>('.license-view')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.license-text')!.textContent).toBe(readFileSync(resolve(UI, 'public/licenses', groups[0]!.texts[0]!.file), 'utf8'));
        }, WAIT);
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe(groups[0]!.texts[0]!.name);
        expect(root.querySelector('.license-text-card > header')).toBeNull();
        expect(root.querySelector('.license-back')).toBeNull();
        expect(root.querySelectorAll('.settings > .card').length).toBe(1);
        const crumb = () => root.querySelector<HTMLButtonElement>('button.crumb')!;
        expect(crumb().textContent!.trim()).toBe('Open source components');
        crumb().click();
        await el.updateComplete;
        expect(root.querySelector('.license-text')).toBeNull();
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe('Open source components');
        expect(root.querySelector('.license-group-body')).toBeTruthy();
        // Every notice, from the components' page.
        root.querySelector<HTMLButtonElement>('.license-notices')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.license-text')!.textContent).toMatch(/^Third-party notices/);
        }, WAIT);
        crumb().click();
        await el.updateComplete;
        // Back to About.
        expect(crumb().textContent!.trim()).toBe('About');
        crumb().click();
        await el.updateComplete;
        expect(root.querySelector('.crumb')).toBeNull();
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe('About');
        // The app's own licence and every notice.
        root.querySelector<HTMLButtonElement>('.license-app')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.license-text')!.textContent).toContain('Mozilla Public License Version 2.0');
        }, WAIT);
        expect(root.querySelector('.page-title')!.textContent!.trim()).toBe('anotherim-js · MPL-2.0');
        crumb().click();
        await el.updateComplete;
        await backend.stop();
    });

    it('says so when the list will not load', async () => {
        vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences', { section: 'licenses' });
        const el = await prefsSheet(overlays);
        await vi.waitFor(async () => {
            await el.updateComplete;
            el.shadowRoot!.querySelector<HTMLButtonElement>('.license-components')!.click();
        }, WAIT);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.licenses-components .note.error')!.textContent!.trim()).toBe('Could not load the list.');
        }, WAIT);
        await backend.stop();
    });
});
