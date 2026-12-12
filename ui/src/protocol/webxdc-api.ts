import type { Backend } from './backend.js';

/*
 * libtacky's webxdc calls this branch needs ahead of its generated wire
 * (libtacky feat/webxdc, "since 1.3.11"): `describe`, `file` and `inspect`.
 * Asked by name, as protocol/api.ts asks a call the pin lacks; dropped once
 * the pin's generated api.ts has them.
 *
 * `path` (a file in the backend's tree, put there through the transport's
 * files) or `data` (base64) hands libtacky the archive where it does not
 * hold the file itself: a browser tab keeps attachments in the page.
 */

/** One entry of an app archive. */
export interface WebxdcEntry {
    name: string;
    size: number;
}

/** What `webxdc inspect` reads out of an archive. */
export interface WebxdcInspected {
    name: string;
    source_code_url: string;
    /** Base64, '' for none. */
    icon: string;
    icon_mime: string;
    files: WebxdcEntry[];
    size: number;
}

/** What `webxdc describe` says about an app instance. */
export interface WebxdcApp extends WebxdcInspected {
    self_addr: string;
    self_name: string;
    document: string;
    summary: string;
    max_serial: number;
}

/** Where the archive is, when libtacky does not hold it. */
export type ArchiveSource = { path: string } | { data: string } | Record<string, never>;

export function webxdcDescribe(b: Pick<Backend, 'request'>, acc: string, jid: string, appId: string, src: ArchiveSource = {}): Promise<WebxdcApp> {
    return b.request<WebxdcApp>('webxdc', 'describe', { acc, jid, app_id: appId, ...src });
}

/** One file of the app, base64. */
export async function webxdcFile(b: Pick<Backend, 'request'>, acc: string, jid: string, appId: string, name: string, src: ArchiveSource = {}): Promise<string> {
    const r = await b.request<string | { data?: string }>('webxdc', 'file', { acc, jid, app_id: appId, name, ...src });
    return typeof r === 'string' ? r : String(r?.data ?? '');
}

export function webxdcInspect(b: Pick<Backend, 'request'>, src: { path: string } | { data: string }): Promise<WebxdcInspected> {
    return b.request<WebxdcInspected>('webxdc', 'inspect', src);
}
