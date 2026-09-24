import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Attachment, Message } from '../protocol/model.js';
import { TauriTransport } from '../protocol/tauri-transport.js';
import { BUNDLE_CSP, WEBXDC_API, appIdOf, bundleXdc, isWebxdc, readXdc, type Xdc } from '../protocol/webxdc.js';
import type { Inflate } from '../protocol/zip.js';
import { drafts } from './drafts.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';

/*
 * XEP-0491 WebXDC, the controller (WEBXDC.md §4): what the cards know about
 * the apps in the open chat, the one app running, and the messages between
 * its frame and tacky's `webxdc` module.
 *
 * Tacky keeps the state (an instance's updates with their serials, the
 * launcher's document and summary on the attachment); this relays. A
 * `webxdc <Update>` patches the row it names and, when that instance is
 * running, goes to the frame; a `sendUpdate` from the frame becomes
 * `webxdc send`; `sendToChat` lands in the chat's composer and closes the
 * app, as the spec has it.
 *
 * How the frame gets its document is the host's business (`protocol/
 * webxdc.ts`): in a browser the bundle is put into the cache the service
 * worker serves `xdc/<id>/index.html` from, with the sandboxing policy in
 * its headers; in the desktop shell the zip is handed to a scheme handler
 * (`webxdc_mount`) and the frame loads `webxdc://<id>.localhost/index.html`,
 * an origin per instance, with the same sandbox in its response policy.
 */

export const WEBXDC_CACHE = 'anotherim-webxdc';

/** What a card shows once the file has been read: the manifest's word on the app. */
export interface XdcInfo {
    name: string;
    icon: string;
    sourceCodeUrl: string;
}

export interface WebxdcUpdate {
    serial: number;
    timestamp: number;
    msg_id: string;
    sender: string;
    is_own: boolean;
    payload: string;
    info: string;
    document: string;
    summary: string;
}

export interface WebxdcRun {
    id: string;
    acc: string;
    chat: string;
    instance: string;
    name: string;
    icon: string;
    sourceCodeUrl: string;
    document: string;
    summary: string;
    /** Where the frame goes; '' while the app is being unpacked. */
    src: string;
    error: string;
    mode: 'browser' | 'tauri' | 'none';
}

type Listener = () => void;

/** The shell-side half of the frame's document, one per host (see the module comment). */
export interface FrameHost {
    /** Put the app up; the url the frame loads. */
    mount(id: string, xdc: Xdc): Promise<string>;
    unmount(id: string): Promise<void>;
    mode: WebxdcRun['mode'];
}

const browserHost: FrameHost = {
    mode: 'browser',
    async mount(id, xdc) {
        if (typeof caches === 'undefined' || !navigator.serviceWorker?.controller) {
            throw new Error('Apps need the installed web client: no service worker is serving this page');
        }
        const html = bundleXdc(xdc, WEBXDC_API);
        const url = new URL(`xdc/${id}/index.html`, document.baseURI).toString();
        const cache = await caches.open(WEBXDC_CACHE);
        await cache.put(
            url,
            new Response(html, {
                status: 200,
                headers: {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Content-Security-Policy': BUNDLE_CSP,
                    'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff',
                },
            }),
        );
        return url;
    },
    async unmount(id) {
        if (typeof caches === 'undefined') return;
        try {
            await (await caches.open(WEBXDC_CACHE)).delete(new URL(`xdc/${id}/index.html`, document.baseURI).toString());
        } catch {
            // Nothing kept, nothing to delete.
        }
    },
};

const tauriHost: FrameHost = {
    mode: 'tauri',
    async mount(id, xdc) {
        const { invoke } = await import('@tauri-apps/api/core');
        // The files as they are, plus the API under the name apps load it by.
        const names: string[] = [];
        const chunks: Uint8Array[] = [];
        for (const [name, bytes] of xdc.files) {
            if (name === 'webxdc.js') continue;
            names.push(name);
            chunks.push(bytes);
        }
        const api = new TextEncoder().encode(WEBXDC_API);
        names.push('webxdc.js');
        chunks.push(api);
        // One raw body: the sizes in a header, the bytes in order.
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const body = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) {
            body.set(c, at);
            at += c.length;
        }
        const url = (await invoke('webxdc_mount', body, {
            headers: {
                'x-id': id,
                'x-names': encodeURIComponent(JSON.stringify(names)),
                'x-sizes': JSON.stringify(chunks.map((c) => c.length)),
            },
        })) as string;
        // The frame is loaded only from this instance's own origin: a url
        // naming another host would put the app beside another app's state.
        if (appIdOf(url) !== id) throw new Error(`The shell served the app under another origin: ${url}`);
        return url;
    },
    async unmount(id) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('webxdc_unmount', { id });
    },
};

export class WebxdcApps {
    #store: Store;
    #backend: Backend;
    #listeners = new Set<Listener>();
    #infos = new Map<string, XdcInfo>();
    #reading = new Set<string>();
    #run: WebxdcRun | null = null;
    #frame: Window | null = null;
    #listening = false;
    #updates: WebxdcUpdate[] = [];
    #self = { addr: '', name: '' };
    #host: FrameHost;
    #inflate: Inflate | undefined;
    #onMessage = (ev: MessageEvent) => this.#frameMessage(ev);

    constructor(store: Store, host?: FrameHost, inflate?: Inflate) {
        this.#store = store;
        this.#backend = store.backend;
        this.#host = host ?? (TauriTransport.available() ? tauriHost : browserHost);
        this.#inflate = inflate;
        this.#backend.on('webxdc', 'Update', (args) => this.#onUpdate(args));
        if (typeof window !== 'undefined') window.addEventListener('message', this.#onMessage);
        // Cards read the manifest once the file is here.
        store.subscribe((s) => {
            for (const [url, t] of Object.entries(s.transfers)) {
                if (t.state !== 'done' || this.#infos.has(url) || this.#reading.has(url)) continue;
                const att = s.messages.flatMap((m) => m.content?.attachments ?? []).find((a) => a.url === url);
                if (att && isWebxdc(att)) void this.describe(url);
            }
        });
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    #notify() {
        for (const fn of this.#listeners) fn();
    }

    /** What the manifest said about the app at `url`, once read. */
    info(url: string): XdcInfo | undefined {
        return this.#infos.get(url);
    }

    get run(): WebxdcRun | null {
        return this.#run;
    }

    get self(): { addr: string; name: string } {
        return this.#self;
    }

    /** Read the manifest and the icon of a fetched `.xdc`, for its card. */
    async describe(url: string): Promise<XdcInfo | undefined> {
        if (this.#infos.has(url)) return this.#infos.get(url);
        if (this.#reading.has(url)) return undefined;
        this.#reading.add(url);
        try {
            const xdc = await readXdc(await this.#store.attachmentBytes(url), this.#inflate);
            const info = { name: xdc.manifest.name, icon: xdc.icon, sourceCodeUrl: xdc.manifest.source_code_url };
            this.#infos.set(url, info);
            this.#notify();
            return info;
        } catch (err) {
            console.error('anotherim: could not read the app', url, err);
            return undefined;
        } finally {
            this.#reading.delete(url);
        }
    }

    /**
     * Run the app an attachment is: fetch and unpack the file, ask tacky who
     * we are and what has happened, put the document up and open the sheet.
     */
    async start(m: Message, a: Attachment): Promise<void> {
        const acc = this.#store.state.activeAccount;
        const chat = m.jid ?? this.#store.state.openChat;
        const instance = a.webxdc ?? '';
        if (!acc || !chat || !instance || !a.url) return;
        await this.stop();
        const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        this.#run = {
            id,
            acc,
            chat,
            instance,
            name: a.name,
            icon: '',
            sourceCodeUrl: '',
            document: a.document ?? '',
            summary: a.summary ?? '',
            src: '',
            error: '',
            mode: this.#host.mode,
        };
        this.#updates = [];
        this.#listening = false;
        this.#notify();
        this.#store.ui.open('webxdc', { id });
        try {
            const xdc = await readXdc(await this.#store.attachmentBytes(a.url), this.#inflate);
            if (!xdc.hasIndex) throw new Error('This app has no index.html');
            this.#infos.set(a.url, { name: xdc.manifest.name, icon: xdc.icon, sourceCodeUrl: xdc.manifest.source_code_url });
            const [self, updates] = await Promise.all([
                this.#backend.request<{ addr: string; name: string }>('webxdc', 'self', { acc, chat }),
                this.#backend.request<WebxdcUpdate[]>('webxdc', 'updates', { acc, chat, instance, since: 0 }),
            ]);
            if (this.#run?.id !== id) return;
            this.#self = { addr: self.addr ?? '', name: self.name ?? '' };
            this.#updates = updates ?? [];
            const src = await this.#host.mount(id, xdc);
            if (this.#run?.id !== id) {
                await this.#host.unmount(id);
                return;
            }
            this.#run = {
                ...this.#run,
                name: xdc.manifest.name || a.name,
                icon: xdc.icon,
                sourceCodeUrl: xdc.manifest.source_code_url,
                src,
            };
        } catch (err) {
            if (this.#run?.id !== id) return;
            this.#run = { ...this.#run, error: err instanceof Error ? err.message : String(err) };
        }
        this.#notify();
    }

    /** The sheet tells us which window is the app's, so its messages are believed. */
    attachFrame(win: Window | null): void {
        this.#frame = win;
    }

    async stop(): Promise<void> {
        const run = this.#run;
        if (!run) return;
        this.#run = null;
        this.#frame = null;
        this.#listening = false;
        this.#notify();
        try {
            await this.#host.unmount(run.id);
        } catch {
            // Already gone.
        }
    }

    #post(msg: Record<string, JsonValue>) {
        this.#frame?.postMessage(msg, '*');
    }

    #storageKey(run: WebxdcRun): string {
        return `webxdc-storage:${run.acc}:${run.chat}:${run.instance}`;
    }

    /** A message from the frame: only its own window is heard. */
    #frameMessage(ev: MessageEvent): void {
        const run = this.#run;
        if (!run || !this.#frame || ev.source !== this.#frame) return;
        const m = ev.data as Record<string, unknown> | null;
        if (!m || typeof m !== 'object' || typeof m.webxdc !== 'string') return;
        this.handleFrameMessage(m as { webxdc: string } & Record<string, unknown>);
    }

    /** Public for tests: what the frame said, acted on. */
    handleFrameMessage(m: { webxdc: string } & Record<string, unknown>): void {
        const run = this.#run;
        if (!run) return;
        switch (m.webxdc) {
            case 'ready': {
                let storage: Record<string, string> = {};
                try {
                    storage = JSON.parse(localStorage.getItem(this.#storageKey(run)) ?? '{}') as Record<string, string>;
                } catch {
                    storage = {};
                }
                this.#post({ webxdc: 'init', selfAddr: this.#self.addr, selfName: this.#self.name, storage });
                return;
            }
            case 'listen': {
                this.#listening = true;
                const since = typeof m.serial === 'number' ? m.serial : 0;
                this.#post({ webxdc: 'updates', list: this.#wire(this.#updates.filter((u) => u.serial > since)), max_serial: this.#max() });
                return;
            }
            case 'sendUpdate': {
                const u = (m.update ?? {}) as Record<string, unknown>;
                const args: Record<string, JsonValue> = { acc: run.acc, chat: run.chat, instance: run.instance };
                if (u.payload !== undefined && u.payload !== null) args.payload = JSON.stringify(u.payload);
                else if (u.payload === null) args.payload = 'null';
                for (const k of ['info', 'document', 'summary'] as const) {
                    if (typeof u[k] === 'string' && u[k]) args[k] = u[k] as string;
                }
                if (typeof args.payload === 'string' && args.payload.length > 128000) {
                    this.#post({ webxdc: 'error', message: 'update above 128000 bytes' });
                    return;
                }
                this.#backend.notify('webxdc', 'send', args);
                return;
            }
            case 'sendToChat': {
                const text = typeof m.text === 'string' ? m.text : '';
                const name = typeof m.name === 'string' ? m.name : '';
                const base64 = typeof m.base64 === 'string' ? m.base64 : '';
                if (text) drafts(this.#store).setText(run.acc, run.chat, text);
                if (name) {
                    const bin = atob(base64);
                    const bytes = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                    drafts(this.#store).attach(run.acc, run.chat, [new File([bytes], name.split('/').pop() || 'file')]);
                }
                this.#store.ui.closeKind?.('webxdc');
                void this.stop();
                return;
            }
            case 'openLink': {
                const url = typeof m.url === 'string' ? m.url : '';
                if (!/^https?:/i.test(url)) return;
                void this.#store.ui
                    .confirm({
                        title: t('Open in browser?'),
                        text: t('The app wants to open {url} outside. The page will not know who you are, but the address itself may reveal what you did in the app.', { url }),
                        confirm: t('Open'),
                    })
                    .then((yes) => {
                        if (yes) window.open(url, '_blank', 'noopener,noreferrer');
                    });
                return;
            }
            case 'storage': {
                try {
                    localStorage.setItem(this.#storageKey(run), JSON.stringify(m.data ?? {}));
                } catch {
                    // Browser storage unavailable: the app's state lives for the run.
                }
                return;
            }
            default:
                return;
        }
    }

    #max(): number {
        return this.#updates.at(-1)?.serial ?? 0;
    }

    #wire(list: WebxdcUpdate[]): JsonValue {
        const max = this.#max();
        return list.map((u) => ({
            serial: u.serial,
            max_serial: max,
            payload: u.payload,
            info: u.info,
            document: u.document,
            summary: u.summary,
        }));
    }

    /** `webxdc <Update>`: the row's launcher line, and the running frame. */
    #onUpdate(args: Record<string, JsonValue>): void {
        const acc = String(args.acc ?? '');
        const jid = String(args.jid ?? '').replace(/\?join$/, '');
        const instance = String(args.instance ?? '');
        const document = String(args.document ?? '');
        const summary = String(args.summary ?? '');
        const max = Number(args.max_serial ?? 0);
        if (acc !== this.#store.state.activeAccount || !instance) return;
        if (jid === this.#store.state.openChat.replace(/\?join$/, '')) {
            this.#store.history.amendRows((m) => {
                const atts = m.content?.attachments;
                if (!atts?.some((a) => a.webxdc === instance)) return null;
                return {
                    ...m,
                    content: {
                        ...m.content!,
                        attachments: atts.map((a) => (a.webxdc === instance ? { ...a, document, summary, serial: max } : a)),
                    },
                };
            });
        }
        const run = this.#run;
        if (!run || run.acc !== acc || run.chat.replace(/\?join$/, '') !== jid || run.instance !== instance) return;
        const u = args.update as unknown as WebxdcUpdate | undefined;
        if (u && u.serial > this.#max()) {
            this.#updates.push(u);
            if (this.#listening) this.#post({ webxdc: 'updates', list: this.#wire([u]), max_serial: u.serial });
        }
        this.#run = { ...run, document: document || run.document, summary: summary || run.summary };
        this.#notify();
    }
}

export function webxdcApps(store: Store): WebxdcApps {
    return store.feature('webxdc', (s) => new WebxdcApps(s));
}
