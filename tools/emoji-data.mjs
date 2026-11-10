#!/usr/bin/env node
/**
 * The reaction picker's emoji (ui/src/views/emoji-picker.ts), generated from
 * Unicode's emoji-test.txt and CLDR's annotations into ui/src/vendor/emoji/:
 *
 *   emoji.json         the groups in CLDR order, each a list of fully-qualified
 *                      emoji, the ones that take a skin tone, the code points
 *                      a tone goes after (the picker's applyTone) and the
 *                      variants of the few that rule gets wrong
 *   words-<lang>.json  per language, each emoji's CLDR name then its keywords,
 *                      "|"-joined, for the search field
 *
 *   node tools/emoji-data.mjs            fetch (cached in build/emoji-src, checked
 *                                        against the pinned sha256s) and write
 *   node tools/emoji-data.mjs --check    read-only: exit 1 when the files differ
 *
 * Emoji 15.1 and CLDR 44 (the release that annotates 15.1): what Android 14's
 * and current Linux/Windows emoji fonts draw. Older systems draw a 15.x emoji
 * they lack as a box, so MAX_VERSION can be lowered without touching the rest.
 * Only fully-qualified emoji, no Component group (the bare tones and hair
 * marks), and a toned variant is never listed: one tone applies to all.
 *
 * Plain node, no dependencies; run in the container (make emoji-data).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'build/emoji-src');
const OUT = join(ROOT, 'ui/src/vendor/emoji');
const MAX_VERSION = 15.1;
const LANGS = ['en', 'ru', 'uk', 'et', 'es'];
const CLDR = 'https://raw.githubusercontent.com/unicode-org/cldr/release-44/common';

/** Every source, where it comes from and the sha256 it must have. */
const SOURCES = {
    'emoji-test.txt': ['https://unicode.org/Public/emoji/15.1/emoji-test.txt', 'd876ee249aa28eaa76cfa6dfaa702847a8d13b062aa488d465d0395ee8137ed9'],
    'ann-en.xml': [`${CLDR}/annotations/en.xml`, '13db8bb0a85a1ab9c46dd70f6170d72e7938063eb04cb2ee65e46d0378cfebf6'],
    'ann-es.xml': [`${CLDR}/annotations/es.xml`, '7b832743f8f28ae59a477d6a91875fcdcbe382524dd35323196b348309dfcdfe'],
    'ann-et.xml': [`${CLDR}/annotations/et.xml`, '0edb27ba30f28825e7ce67e85fa12ac6f2c6475718b59d5de425ef9715358841'],
    'ann-ru.xml': [`${CLDR}/annotations/ru.xml`, '6de7170ec03f1d685b1c30d71c391d5893e366c57e9c9db37f687989893771cb'],
    'ann-uk.xml': [`${CLDR}/annotations/uk.xml`, '72a906748a695917ac5c239b6b061d233e852bcf6ce84facd9e47c5e36beda89'],
    'der-en.xml': [`${CLDR}/annotationsDerived/en.xml`, 'cfcadefede165fdad566f32894d4a7975a0bce76ca3d6758a5f8f448e550e6b2'],
    'der-es.xml': [`${CLDR}/annotationsDerived/es.xml`, '6dcbf894a715a6d947be33615305f076d6103445cf5dfe2ade9f1a9f79546fbb'],
    'der-et.xml': [`${CLDR}/annotationsDerived/et.xml`, '9f18caa813bc11932fa81b4a70e6f595b30aab2729d0ac591459f4982e04b3a9'],
    'der-ru.xml': [`${CLDR}/annotationsDerived/ru.xml`, 'c672c2fc917ea132f4a9358413e0b0dda6e3c292bc441bcf5b4b09683a7b391a'],
    'der-uk.xml': [`${CLDR}/annotationsDerived/uk.xml`, 'ab81387093b91e3b3eaadbfd7d41d29294204e0a691209512bfc4e3b9071673b'],
};

/** emoji-test.txt's groups, by the key the picker's tabs use. */
const GROUPS = {
    'Smileys & Emotion': 'smileys',
    'People & Body': 'people',
    'Animals & Nature': 'nature',
    'Food & Drink': 'food',
    'Travel & Places': 'travel',
    Activities: 'activities',
    Objects: 'objects',
    Symbols: 'symbols',
    Flags: 'flags',
};

const TONES = ['light', 'medium-light', 'medium', 'medium-dark', 'dark'];
const MODIFIERS = [0x1f3fb, 0x1f3fc, 0x1f3fd, 0x1f3fe, 0x1f3ff];
const VS16 = 0xfe0f;

async function source(name) {
    const [url, sum] = SOURCES[name];
    const path = join(CACHE, name);
    let buf = existsSync(path) ? readFileSync(path) : null;
    if (!buf || sha(buf) !== sum) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        buf = Buffer.from(await res.arrayBuffer());
        if (sha(buf) !== sum) throw new Error(`${url}: sha256 ${sha(buf)}, want ${sum}`);
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(path, buf);
    }
    return buf.toString('utf8');
}

function sha(buf) {
    return createHash('sha256').update(buf).digest('hex');
}

/** The picker's rule, kept in step with emoji-picker.ts applyTone. */
export function applyTone(e, mod, bases) {
    const cps = [...e].map((c) => c.codePointAt(0));
    const out = [];
    for (let i = 0; i < cps.length; i++) {
        const cp = cps[i];
        out.push(cp);
        if (bases.has(cp)) {
            out.push(mod);
            if (cps[i + 1] === VS16) i++;
        }
    }
    return String.fromCodePoint(...out);
}

const strip = (s) => s.replace(/\uFE0F/g, '');

function annotations(xml) {
    const out = new Map();
    const re = /<annotation cp="([^"]+)"( type="tts")?>([^<]*)<\/annotation>/g;
    for (const m of xml.matchAll(re)) {
        const cp = strip(unescapeXml(m[1]));
        const entry = out.get(cp) ?? { name: '', words: [] };
        const text = unescapeXml(m[3]).trim();
        if (m[2]) entry.name = text;
        else entry.words = text.split('|').map((w) => w.trim()).filter(Boolean);
        out.set(cp, entry);
    }
    return out;
}

function unescapeXml(s) {
    return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

async function generate() {
    const test = await source('emoji-test.txt');
    const groups = [];
    const byName = new Map();
    const names = new Map();
    const toned = [];
    let group = null;
    for (const line of test.split('\n')) {
        const g = /^# group: (.+)$/.exec(line);
        if (g) {
            const key = GROUPS[g[1].trim()];
            group = key ? { key, emoji: [] } : null;
            if (group) groups.push(group);
            continue;
        }
        const m = /^([0-9A-F ]+?)\s*; fully-qualified\s*# (\S+) E(\d+\.\d+) (.+)$/.exec(line);
        if (!m || !group) continue;
        if (Number(m[3]) > MAX_VERSION) continue;
        const e = String.fromCodePoint(...m[1].split(' ').map((h) => parseInt(h, 16)));
        const name = m[4].trim();
        if ([...e].some((c) => MODIFIERS.includes(c.codePointAt(0)))) {
            toned.push({ e, name });
            continue;
        }
        group.emoji.push(e);
        byName.set(name, e);
        names.set(e, name);
    }

    // The code points a tone goes after: whatever a modifier follows in a
    // listed variant. Then each base whose five one-tone variants are all
    // listed, and are what the rule makes of it, takes a tone.
    const bases = new Set();
    for (const { e } of toned) {
        const cps = [...e].map((c) => c.codePointAt(0));
        cps.forEach((cp, i) => {
            if (MODIFIERS.includes(cps[i + 1])) bases.add(cp);
        });
    }
    const variants = new Map();
    for (const { e, name } of toned) {
        const m = /^(.+): (light|medium-light|medium|medium-dark|dark) skin tone$/.exec(name);
        if (!m) continue;
        const base = byName.get(m[1]);
        if (!base) continue;
        const v = variants.get(base) ?? [];
        v[TONES.indexOf(m[2])] = e;
        variants.set(base, v);
    }
    // One the rule gets wrong (people holding hands: the handshake between
    // them takes no tone of its own) has its five variants listed instead.
    const tones = [];
    const toneVariants = {};
    for (const [base, v] of variants) {
        if (!MODIFIERS.every((_, i) => v[i])) continue;
        tones.push(base);
        if (!MODIFIERS.every((mod, i) => applyTone(base, mod, bases) === v[i])) toneVariants[base] = v;
    }

    const data = { version: String(MAX_VERSION), groups, tones, toneBases: [...bases].sort((a, b) => a - b), toneVariants };
    const files = { 'emoji.json': data };

    for (const lang of LANGS) {
        const ann = annotations(await source(`ann-${lang}.xml`));
        const der = annotations(await source(`der-${lang}.xml`));
        const words = {};
        for (const g of groups) {
            for (const e of g.emoji) {
                // English falls back on emoji-test's own name (the 15.1
                // "facing right" sequences CLDR 44 has no words for).
                const a = ann.get(strip(e)) ?? der.get(strip(e)) ?? (lang === 'en' ? { name: names.get(e), words: [] } : null);
                if (!a) continue;
                const list = [a.name, ...a.words.filter((w) => w.toLowerCase() !== a.name.toLowerCase())].filter(Boolean);
                if (list.length) words[e] = list.join('|');
            }
        }
        files[`words-${lang}.json`] = words;
    }
    return files;
}

const check = process.argv.includes('--check');
const files = await generate();
let stale = 0;
for (const [name, obj] of Object.entries(files)) {
    const text = `${JSON.stringify(obj)}\n`;
    const path = join(OUT, name);
    const now = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (now === text) continue;
    if (check) {
        console.error(`emoji-data: ${name} is stale`);
        stale++;
    } else {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(path, text);
        console.log(`emoji-data: wrote ${name} (${text.length} bytes)`);
    }
}
const count = files['emoji.json'].groups.reduce((n, g) => n + g.emoji.length, 0);
console.log(`emoji-data: ${count} emoji, ${files['emoji.json'].tones.length} take a tone`);
process.exit(stale ? 1 : 0);
