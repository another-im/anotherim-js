/*
 * The build's own words for its version lines, apart from the settings'
 * view so the drawer's foot can read them without loading Settings (and
 * its store-open hooks).
 */

/**
 * The commit a build's `git describe --long --always --dirty` names, `-dirty`
 * with it: `7e57e68e`, `1a2b3c4-dirty`; a bare hash as it came, '' when it
 * names none ("unknown"). Never the tag or the commits since it: a release
 * built before its tag was made would read as the last release "+N".
 */
export function commitOf(describe: string): string {
    const d = describe.trim();
    const m = /-g([0-9a-f]{7,}(?:-dirty)?)$/.exec(d);
    if (m) return m[1]!;
    return /^[0-9a-f]{7,}(-dirty)?$/.test(d) ? d : '';
}

/** libtacky's own version and commit as the build gives them (tools/tacky-version.sh): "1.2.14 (5b201e0b)", "(5b201e0b-dirty)". */
const TACKY_OWN = /^(?:(\S+) )?\(([0-9a-f]{7,}(?:-dirty)?)\)$/;

/**
 * libtacky's version and commit from the build's value: its own
 * LibraryVersion and commit (tools/tacky-version.sh), "1.2.14 (5b201e0b)";
 * from a `git describe --tags --long` the tag without its `v` and the
 * commit, never the commits since the tag; a bare hash is the commit alone;
 * anything else the version as it came.
 */
export function tackyParts(describe: string): { version: string; commit: string } {
    const d = describe.trim();
    const own = TACKY_OWN.exec(d);
    if (own) return { version: own[1] ?? '', commit: own[2]! };
    const m = /^(.+)-(\d+)-g([0-9a-f]{7,})(-dirty)?$/.exec(d);
    if (m) return { version: m[1]!.replace(/^v(?=\d)/, ''), commit: `${m[3]}${m[4] ?? ''}` };
    if (/^[0-9a-f]{7,}(-dirty)?$/.test(d)) return { version: '', commit: d };
    return { version: d, commit: '' };
}
