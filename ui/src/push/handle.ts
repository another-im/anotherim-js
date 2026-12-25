/**
 * What the service worker does with a push, short of showing it: open the
 * sealed summary with the account's key, look up the name and the mute the
 * page mirrored, and word the notice (`notice.ts`). Apart from `sw.ts` so
 * that it can be tested with stand-ins for IndexedDB.
 */
import { openEnvelope, summaryOf, type Summary } from './envelope.js';
import { mentionGetsThrough, mutedNow, notice, type PushBody } from './notice.js';
import type { PushRecord } from './keystore.js';
import { toldRow, type ToldRow } from './told.js';

/** What the page mirrored for the worker (`keystore.ts` names and mutes). */
export interface Mirror {
    names: { get(acc: string, jid: string): Promise<{ name: string } | undefined> };
    mutes: { get(acc: string, jid: string): Promise<{ until: string; mentions?: boolean } | undefined> };
}

/**
 * The account's private X25519 key, from the key object kept or else from
 * the JWK kept in its place; null for none, or for a JWK that will not
 * import.
 */
export async function privateKeyOf(rec: PushRecord | undefined): Promise<CryptoKey | null> {
    if (rec?.privateKey) return rec.privateKey;
    if (!rec?.privateJwk) return null;
    try {
        return await crypto.subtle.importKey('jwk', rec.privateJwk, { name: 'X25519' }, false, ['deriveBits']);
    } catch {
        return null;
    }
}

/** The summary inside a push, or null: no envelope, no key, or one that does not open. */
export async function openSummary(body: PushBody, rec: PushRecord | undefined): Promise<Summary | null> {
    if (!body.enc) return null;
    const key = await privateKeyOf(rec);
    if (!key) return null;
    try {
        return summaryOf(await openEnvelope(body.enc, key));
    } catch {
        return null;
    }
}

/**
 * The notice a push becomes, and what it tells of (`told.ts`): a message of a
 * named chat. Nothing for a muted chat's, shown only since the browser wants
 * a notice for every push: a mention found in it later still rings.
 */
export async function pushNotice(body: PushBody, rec: PushRecord | undefined, mirror: Mirror): Promise<ReturnType<typeof notice> & { told?: ToldRow }> {
    const summary = await openSummary(body, rec);
    // The roster name and the mute list the page mirrored (NOTIFY.md §2, push.md).
    const acc = rec?.acc ?? '';
    const sender = summary?.sender ?? '';
    const name = acc && sender ? (await mirror.names.get(acc, sender).catch(() => undefined))?.name : undefined;
    const mute = acc && sender ? await mirror.mutes.get(acc, sender).catch(() => undefined) : undefined;
    // A mention rings in a chat muted but for mentions; any other push of a
    // muted chat is shown silent (an older mirrored row, with no `mentions`,
    // reads as a mute outright until the page writes it again).
    const muted = mutedNow(mute?.until) && !mentionGetsThrough(summary, mute);
    const out = notice(body, rec, summary, { name, muted });
    if (!acc || !summary?.sender || muted || summary.kind !== 'message' || body.kind === 'call' || body.kind === 'callend' || !(summary.message || summary.t)) return out;
    return { ...out, told: toldRow(acc, sender, summary.message ?? '', summary.t ?? 0, summary.count, Date.now()) };
}
