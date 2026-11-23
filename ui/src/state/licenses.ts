/*
 * Settings, Licenses: what tools/licenses.py wrote into ui/public/licenses/
 * -- the list of every third-party component the app and libtacky ship
 * (components.json) and each licence's text beside it -- read when the page
 * is first shown, and grouped by licence for it.
 */

/** One component as components.json lists it. */
export interface LicenseComponent {
    name: string;
    version: string;
    /** Its SPDX expression as its manifest gives it ("MIT OR Apache-2.0", "MIT/Apache-2.0"). */
    license: string;
    url?: string;
    /** rust (a crate), npm (a package), native (a library, a font, data). */
    kind: string;
    /** Its own terms beside the licence texts (tcl.txt, libwebrtc-NOTICE.txt). */
    text?: string;
    /** A short fact about it: what it carries, which builds have it. */
    note?: string;
}

/** components.json. */
export interface Licenses {
    app: { name: string; license: string };
    libtacky: { name: string; license: string };
    /** The SPDX ids whose texts are bundled, as `<id>.txt`. */
    texts: string[];
    components: LicenseComponent[];
}

/** A licence and the components under it, for the page. */
export interface LicenseGroup {
    /** The expression, normalised (`licenseKey`). */
    license: string;
    components: LicenseComponent[];
    /** The texts to open: each licence the expression names, then the components' own terms. */
    texts: Array<{ name: string; file: string }>;
    /** The components' notes, "name: note". */
    notes: string[];
}

/**
 * One spelling per licence: "MIT/Apache-2.0", "Apache-2.0 OR MIT" and "MIT
 * OR Apache-2.0" are one choice of the two, written "Apache-2.0 OR MIT"; an
 * expression with AND, WITH or brackets stays as written.
 */
export function licenseKey(expr: string): string {
    const e = expr.replace(/\s*\/\s*/g, ' OR ').replace(/\s+/g, ' ').trim();
    if (/\bAND\b|\bWITH\b|[()]/.test(e)) return e;
    return [...new Set(e.split(' OR '))].sort((a, b) => a.localeCompare(b)).join(' OR ');
}

/** The licence ids an expression names, without its operators and exceptions. */
export function licenseIds(expr: string): string[] {
    const words = expr.replace(/\//g, ' ').split(/[\s()]+/).filter(Boolean);
    const out: string[] = [];
    for (let i = 0; i < words.length; i++) {
        const w = words[i]!;
        if (w === 'AND' || w === 'OR') continue;
        if (w === 'WITH') {
            i++;
            continue;
        }
        if (!out.includes(w)) out.push(w);
    }
    return out;
}

/** The components by licence, the largest group first, names in order within each. */
export function licenseGroups(components: readonly LicenseComponent[], texts?: readonly string[]): LicenseGroup[] {
    const groups = new Map<string, LicenseComponent[]>();
    for (const c of components) {
        const key = licenseKey(c.license);
        groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    return [...groups]
        .map(([license, list]) => {
            const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
            const ids = licenseIds(license).filter((id) => !texts || texts.includes(id));
            return {
                license,
                components: sorted,
                texts: [
                    ...ids.map((id) => ({ name: id, file: `${id}.txt` })),
                    ...sorted.filter((c) => c.text).map((c) => ({ name: c.name, file: c.text! })),
                ],
                notes: sorted.filter((c) => c.note).map((c) => `${c.name}: ${c.note}`),
            };
        })
        .sort((a, b) => b.components.length - a.components.length || a.license.localeCompare(b.license));
}

/** components.json, or null when it would not load. */
export async function loadLicenses(): Promise<Licenses | null> {
    try {
        const r = await fetch('licenses/components.json');
        if (!r.ok) return null;
        const doc = (await r.json()) as Licenses;
        return Array.isArray(doc?.components) ? doc : null;
    } catch {
        return null;
    }
}

/** A text from ui/public/licenses/, or null when it would not load. */
export async function loadLicenseText(file: string): Promise<string | null> {
    try {
        const r = await fetch(`licenses/${encodeURIComponent(file)}`);
        return r.ok ? await r.text() : null;
    } catch {
        return null;
    }
}
