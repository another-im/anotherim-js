import type { AppFile } from './apphost-link.js';
import { localJson, localSetJson } from './local.js';
import { XDC_CONSENT_KEY } from './local-keys.js';

/*
 * The apps from chats the user let open in this browser tab (asked once per
 * account and app: "This app may learn your IP address and send data out."),
 * kept in the page's localStorage as `acc\u001fdigest\u001fquestion` lines; dropped with the account
 * (local-keys.ts forgetLocal) and with Start over. By what the app is made
 * of, never by what a message says of it: another version asks again.
 */

const SEP = '\u001f';
/** Which question was answered: a new number when its words change, and it is asked anew. */
const QUESTION = '2';

const line = (acc: string, digest: string) => [acc, digest, QUESTION].join(SEP);

async function sha256(text: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The digest of an app's files as they are to run, whatever order they came in. */
export async function appDigest(files: readonly AppFile[]): Promise<string> {
    const each = await Promise.all(files.map(async (f) => [f.name, await sha256(f.data)]));
    return sha256(JSON.stringify(each.sort(([a], [b]) => (a! < b! ? -1 : 1))));
}

function all(): string[] {
    const v = localJson(XDC_CONSENT_KEY);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.endsWith(`${SEP}${QUESTION}`)) : [];
}

export function appAllowed(acc: string, digest: string): boolean {
    return all().includes(line(acc, digest));
}

export function allowApp(acc: string, digest: string): void {
    if (!appAllowed(acc, digest)) localSetJson(XDC_CONSENT_KEY, [...all(), line(acc, digest)]);
}
