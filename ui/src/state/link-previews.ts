import type { ChatEntry, LinkMetadata } from '../protocol/model.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import { linkPreviewMode } from './preferences.js';
import { bodyLinks } from '../views/linkify.js';

/**
 * The composer's link preview under Send and show (`link_previews` `always`,
 * XEP-0511, #41). Nothing is fetched while the user types or pastes (the
 * final audit of 2026-10-27, M5: a link pasted and deleted unsent must not
 * have been fetched already): while the words have an https address the
 * composer offers it as a chip with "Show preview" and a cross. Only a tap on
 * "Show preview" asks libtacky's `linkmeta preview` for it before the send,
 * and the chip then shows what will be attached; otherwise the page is read
 * at Send, by libtacky's send itself (linkmeta ForSend), as the setting says.
 * The cross sends with `-link_preview 0`: nothing attached, nothing fetched.
 * libtacky keeps an answer ten minutes, so the send reuses the page it read
 * for the chip.
 *
 * A secret chat (OTR `secret`, MTProto `mtproto`) gets no chip at all:
 * libtacky's send hands it to the secret chat's own module before any
 * preview (message.tcl `send`, `$private Send`), so none would go, and
 * nothing is fetched for it.
 */

interface Entry {
    url: string;
    meta: LinkMetadata | null;
    dismissed: boolean;
    /** "Show preview" was tapped: asked, or answered with nothing to show. */
    asked: boolean;
    failed: boolean;
}

/** What the composer's chip is for a chat: an address offered, being read, or nothing. */
export interface LinkOffer {
    url: string;
    loading: boolean;
}

/** The first https address the words have, as typed; '' for none. */
export function firstHttpsLink(text: string): string {
    for (const r of bodyLinks(text)) {
        if (r.kind !== 'web') continue;
        const typed = text.slice(r.start, r.end);
        if (/^https:\/\//i.test(typed)) return typed;
    }
    return '';
}

/** A secret chat's row (OTR or MTProto): no preview is ever made for it. */
export function secretChat(chat: Pick<ChatEntry, 'kind'> | null | undefined): boolean {
    const kind = chat?.kind as string | undefined;
    return kind === 'secret' || kind === 'mtproto';
}

export class LinkPreviews extends Observable {
    #store: Store;
    #entries = new Map<string, Entry>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** Whether the composer previews at all: Send and show. */
    get active(): boolean {
        return linkPreviewMode(this.#store.settings) === 'always';
    }

    /** The words of a chat's composer changed: the address offered, never fetched. */
    typed(acc: string, jid: string, text: string): void {
        const k = `${acc}\n${jid}`;
        const url = this.active ? firstHttpsLink(text) : '';
        const had = this.#entries.get(k);
        if ((had?.url ?? '') === url) return;
        if (!url) {
            this.#entries.delete(k);
        } else {
            this.#entries.set(k, { url, meta: null, dismissed: false, asked: false, failed: false });
        }
        this.changed();
    }

    /** "Show preview" tapped: the one fetch before Send, the user's asking. */
    show(acc: string, jid: string): void {
        if (!this.active) return;
        const k = `${acc}\n${jid}`;
        const entry = this.#entries.get(k);
        if (!entry || entry.asked || entry.dismissed) return;
        entry.asked = true;
        this.changed();
        const settle = (meta: LinkMetadata | null) => {
            // Still the address in the field.
            if (this.#entries.get(k) !== entry) return;
            if (meta && (meta.title || meta.description || meta.image)) entry.meta = meta;
            else entry.failed = true;
            this.changed();
        };
        this.#store.api.wire.linkmeta.preview({ acc, url: entry.url }).then(settle, () => settle(null));
    }

    /** What the chip shows for a chat: the preview, unless removed or none. */
    chip(acc: string, jid: string): LinkMetadata | null {
        if (!this.active) return null;
        const e = this.#entries.get(`${acc}\n${jid}`);
        return e && !e.dismissed ? e.meta : null;
    }

    /** The address offered before any preview is read, while "Show preview" may still be tapped. */
    offer(acc: string, jid: string): LinkOffer | null {
        if (!this.active) return null;
        const e = this.#entries.get(`${acc}\n${jid}`);
        if (!e || e.dismissed || e.meta || e.failed) return null;
        return { url: e.url, loading: e.asked };
    }

    /** The chip's cross: this address goes without a preview. */
    dismiss(acc: string, jid: string): void {
        const e = this.#entries.get(`${acc}\n${jid}`);
        if (!e || e.dismissed) return;
        e.dismissed = true;
        this.changed();
    }

    /**
     * The words go: whether they go without a preview (the chip was removed
     * from the address they still have), and the chip goes with them.
     */
    take(acc: string, jid: string, body: string): { linkPreview?: false } {
        const k = `${acc}\n${jid}`;
        const e = this.#entries.get(k);
        this.#entries.delete(k);
        if (e) this.changed();
        return this.active && e?.dismissed && body.includes(e.url) ? { linkPreview: false } : {};
    }
}

export function linkPreviews(store: Store): LinkPreviews {
    return store.feature('linkPreviews', (s) => new LinkPreviews(s));
}
