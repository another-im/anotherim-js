/**
 * A Conversations backup (`.ceb`) as the mock reads one, for `account
 * inspect_conversations_backup` and `import_conversations_backup`
 * (libtacky's cebimport.tcl). The header is read for real -- Java's
 * DataOutputStream: a big-endian int version, the app name and the account's
 * bare JID as `writeUTF` strings, a long stamp in ms, then the IV and the
 * salt -- so a real file from a phone shows its own account in `make dev`.
 * What follows is not opened: the mock takes any password but `wrong`, and
 * an import brings the account and no history, telling its progress
 * (`<ConversationsImportProgress>`) a phase at a time as libtacky's job does.
 */

export interface MockCebHeader {
    version: number;
    app: string;
    jid: string;
    /** Unix seconds. */
    created: number;
}

/** The messages the mock's import says it stored. */
export const MOCK_CEB_MESSAGES = 120;

/** The versions libtacky reads. */
const VERSIONS = [1, 2];

export function readMockCebHeader(bytes: Uint8Array | undefined, path: string): MockCebHeader {
    if (!bytes) throw new Error(`cannot read ${path}: no such file`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const truncated = () => new Error('the file ends inside its header');
    let pos = 0;
    if (bytes.byteLength < 4) throw truncated();
    const version = view.getInt32(0);
    if (version < 0 || version > 255) throw new Error('not a Conversations backup this can read: its first four bytes are no backup version');
    pos = 4;
    const utf = (): string => {
        if (pos + 2 > bytes.byteLength) throw truncated();
        const len = view.getUint16(pos);
        pos += 2;
        if (pos + len > bytes.byteLength) throw truncated();
        const text = new TextDecoder().decode(bytes.subarray(pos, pos + len));
        pos += len;
        return text;
    };
    const app = utf();
    const jid = utf();
    if (pos + 8 + 12 + 16 > bytes.byteLength) throw truncated();
    const created = Math.floor(Number(view.getBigInt64(pos)) / 1000);
    if (!VERSIONS.includes(version)) {
        throw new Error(`a backup of version ${version} (${app}), which this does not read (it reads versions 1 and 2)`);
    }
    if (!/^[^@/\s]+@[^@/\s]+$/.test(jid)) throw new Error('not a Conversations backup this can read: the header names no account');
    return { version, app, jid: jid.toLowerCase(), created };
}

/** The mock's import: the password checked as far as the mock can. */
export function checkMockCebPassword(password: string): void {
    if (!password) throw new Error("the backup's password must not be empty");
    if (password === 'wrong') throw new Error('the password does not open this backup (or the file is damaged)');
}

/**
 * The import's `omemo` and its older `replace_omemo`, as libtacky reads the
 * two (account.tcl CebOmemoChoice): `keep`, `replace` or '' (nothing said),
 * refused before the file is read when they contradict each other.
 */
export function mockCebOmemoChoice(omemo: unknown, replaceOmemo: unknown): '' | 'keep' | 'replace' {
    const o = omemo === undefined || omemo === null ? '' : String(omemo);
    if (o !== '' && o !== 'keep' && o !== 'replace') throw new Error(`-omemo must be keep or replace, not "${o}"`);
    if (replaceOmemo === undefined || replaceOmemo === null) return o;
    const r = replaceOmemo === true || replaceOmemo === 1 || replaceOmemo === '1';
    if (o === 'keep' && r) throw new Error('-omemo keep and -replace_omemo 1 contradict each other');
    if (o === 'replace' && !r) throw new Error('-omemo replace and -replace_omemo 0 contradict each other');
    return r ? 'replace' : o;
}

/** A header for a test: what Conversations writes before the ciphertext. */
export function mockCebFile(jid: string, app = 'Conversations', version = 2, createdMs = 1_764_000_000_000): Uint8Array<ArrayBuffer> {
    const enc = new TextEncoder();
    const appBytes = enc.encode(app);
    const jidBytes = enc.encode(jid);
    const out = new Uint8Array(4 + 2 + appBytes.length + 2 + jidBytes.length + 8 + 12 + 16 + 32);
    const view = new DataView(out.buffer);
    let pos = 0;
    view.setInt32(pos, version);
    pos += 4;
    view.setUint16(pos, appBytes.length);
    pos += 2;
    out.set(appBytes, pos);
    pos += appBytes.length;
    view.setUint16(pos, jidBytes.length);
    pos += 2;
    out.set(jidBytes, pos);
    pos += jidBytes.length;
    view.setBigInt64(pos, BigInt(createdMs));
    return out;
}
