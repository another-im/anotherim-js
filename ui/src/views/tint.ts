import type { LitElement } from 'lit';

/** What a view asks for a colour; `Colors` in the app. */
export interface TintSource {
    jid(jid: string): string;
    nick(nick: string): string;
    subscribe(fn: () => void): () => void;
}

let source: TintSource | null = null;
let unsubscribe: (() => void) | undefined;

/**
 * Point every tinted view at the store's colours, the way `useAvatars` points
 * the avatars at its pictures: module-level, because a colour is read in a
 * dozen places and each would otherwise thread the same object through three
 * components to reach it.
 */
export function useTints(s: TintSource | null): void {
    unsubscribe?.();
    source = s;
    unsubscribe = s?.subscribe(() => {
        for (const el of live) el.requestUpdate();
    });
    for (const el of live) el.requestUpdate();
}

/** The elements that read a tint while rendering; repainted when one lands. */
const live = new Set<LitElement>();

export function watchTints(el: LitElement): void {
    live.add(el);
}

export function unwatchTints(el: LitElement): void {
    live.delete(el);
}

/** The XEP-0392 colour of a JID as `#rrggbb`, or '' while it is on its way. */
export function tintOfJid(jid: string): string {
    return source?.jid(jid) ?? '';
}

/** The XEP-0392 colour of a nick as `#rrggbb`, or '' while it is on its way. */
export function tintOfNick(nick: string): string {
    return source?.nick(nick) ?? '';
}

/** The nick in a `room@host/nick` sender, '' for a bare JID. */
export function nickOf(from: string): string {
    const i = from.indexOf('/');
    return i < 0 ? '' : from.slice(i + 1);
}
