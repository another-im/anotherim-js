/*
 * The optional protocols this build of libtacky lacks, for the words of a row
 * that has no store to ask (state/build-protocols.ts keeps it).
 */
let missing: ReadonlySet<string> = new Set();

export function setMissing(protocols: readonly string[]): void {
    missing = new Set(protocols);
}

export function isMissing(protocol: string): boolean {
    return missing.has(protocol);
}
