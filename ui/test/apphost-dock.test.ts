// @vitest-environment happy-dom
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/views/features.js';
import '../src/views/app-shell.js';
import '../src/views/apphost-pane.js';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { DEMO_BOT } from '../src/protocol/mock/webapps.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import { instanceId } from '../src/protocol/webxdc.js';
import { webAppInstance } from '../src/protocol/webapp.js';
import { tauriLink, type AppHostLink, type AppHostSpec } from '../src/state/apphost-link.js';
import { paneModel } from '../src/state/apphost-pane.js';
import { certificates } from '../src/state/certificates.js';
import { details } from '../src/state/details.js';
import { grantConsent } from '../src/state/webapp-consent.js';
import { Store } from '../src/state/store.js';
import { WebAppsHost } from '../src/state/webapps.js';
import { WebxdcHost } from '../src/state/webxdc.js';
import { registeredSheets } from '../src/views/sheets/registry.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { waitUntil } from './timing.js';
import { xdcSwitch } from '../src/state/webxdc-switch.js';

/*
 * An app over the side pane (state/apphost-dock.ts), the chat apps' and the
 * mini apps' alike: out of sight under anything of ours, never left running
 * with nobody to close it, and out of the way of a contact's profile.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const R = { x: 700, y: 60, width: 400, height: 600 };

beforeEach(() => {
    forgetLocal();
    xdcSwitch.set(true);
    // Wide enough for a column, and every element where it says it is.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
});
afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    return { backend, store };
}

/** The desktop shell in memory; `gate`: its open waits for `let`. */
function shell(over: Partial<AppHostLink> = {}) {
    const [placed, moved, closed, opened] = [[] as Array<[string, boolean]>, [] as string[], [] as string[], [] as AppHostSpec[]];
    const msgs = new Map<string, (m: string) => void>();
    let n = 0;
    const link: AppHostLink = {
        kind: 'tauri',
        docks: async () => true,
        open: async (s) => (opened.push(s), `app-${++n}`),
        place: (l, _r, v) => void placed.push([l, v]),
        detach: async (l, front) => void moved.push(`${front === false ? 'behind' : 'window'} ${l}`),
        reattach: async (l) => void moved.push(`pane ${l}`),
        send: () => undefined,
        close: (l) => void closed.push(l),
        onMessage: (l, cb) => (msgs.set(l, cb), () => msgs.delete(l)),
        onClosed: () => () => undefined,
        ...over,
    };
    /** What an app's chrome says. */
    const say = (l: string, m: object) => msgs.get(l)!(JSON.stringify(m));
    return { link, placed, moved, closed, opened, say };
}

const app = () =>
    ({
        timestamp: 9, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: PAVEL, nick: 'Pavel', id: 'm-1', thread: 'chess-1',
        content: media('', [attachment({ url: 'https://up/chess.xdc', name: 'chess.xdc', mime: 'application/webxdc+zip', size: 9, downloaded: true })]),
    }) as Message;

/** Both hosts, each with what it takes to open its app. */
const hosts = {
    'a chat app': async (store: Store, link: AppHostLink) => {
        const host = new WebxdcHost(store, link);
        const m = app();
        return { host, instance: await instanceId(ACC, PAVEL, 'chess-1'), open: () => host.open(ACC, PAVEL, m, m.content!.attachments![0]!) };
    },
    'a mini app': async (store: Store, link: AppHostLink) => {
        const host = new WebAppsHost(store, link);
        vi.spyOn(store.api.wire.mtproto, 'webapp_open').mockResolvedValue({ url: 'https://shop.example/app', session: 's', keep: 0, data: false, bridge: 'telegram', same_origin: false } as never);
        grantConsent(ACC, DEMO_BOT);
        return { host, instance: await webAppInstance(ACC, DEMO_BOT), open: () => host.open({ acc: ACC, chat: DEMO_BOT, title: 'Shop', ref: 'r' }) };
    },
} as const;
const each = Object.keys(hosts) as Array<keyof typeof hosts>;

/** Opened over its pane, whose element is on the page. */
async function docked(which: keyof typeof hosts = 'a chat app', over: Partial<AppHostLink> = {}) {
    const { store, backend } = await onMock();
    const s = shell(over);
    const { host, instance, open } = await hosts[which](store, s.link);
    const opening = open();
    await waitUntil(() => !!paneModel(instance));
    const pane = document.createElement('aim-apphost-pane') as HTMLElement & { instance: string; inline: boolean; updateComplete: Promise<unknown> };
    Object.assign(pane, { instance, inline: true });
    document.body.append(pane);
    await pane.updateComplete;
    const place = pane.shadowRoot!.querySelector('.place')!;
    vi.spyOn(place, 'getBoundingClientRect').mockReturnValue(rect(R));
    window.dispatchEvent(new Event('resize'));
    await opening;
    await waitUntil(() => s.placed.at(-1)?.[1] === true);
    return { store, backend, host, instance, pane, ...s, shows: () => s.placed.at(-1)![1] };
}

const rect = (r: typeof R) => ({ ...r, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height, toJSON: () => r }) as DOMRect;
const turn = () => new Promise((r) => setTimeout(r, 0));

async function overlays(store: Store) {
    const el = document.createElement('aim-overlays') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
    el.store = store;
    document.body.append(el);
    await el.updateComplete;
    return el;
}

describe('hidden under everything of ours', () => {
    it('every sheet there is, a menu and a question, and shown again after each', async () => {
        const { store, shows } = await docked();
        const over = await overlays(store);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const drawn: string[] = [];
        const props = { acc: ACC, jid: PAVEL, chat: PAVEL, instance: 'x', key: 'm-1', url: 'https://x/a.png' };
        for (const kind of registeredSheets()) {
            if (kind === 'apphost') continue;
            const id = store.ui.open(kind, props);
            let up = false;
            try {
                await over.updateComplete;
                await turn();
                // One that draws nothing without its own subject covers nothing.
                up = [...over.shadowRoot!.querySelectorAll('*')].some((e) => e.shadowRoot?.querySelector('aim-sheet') || e.localName === 'aim-sheet');
            } catch {
                up = false;
            }
            if (up) {
                drawn.push(kind);
                expect(shows(), kind).toBe(false);
            }
            store.ui.close(id as never);
            await over.updateComplete;
            await turn();
        }
        expect(drawn.length).toBeGreaterThan(25);
        await waitUntil(shows);
        store.ui.menu({ x: 0, y: 0, items: [{ label: 'x', run: () => undefined }] });
        await over.updateComplete;
        expect(shows()).toBe(false);
        store.ui.closeMenu();
        await over.updateComplete;
        expect(shows()).toBe(true);
        const asked = store.ui.confirm({ title: 'Sure?', text: '', confirm: 'Yes' });
        await over.updateComplete;
        expect(shows()).toBe(false);
        over.shadowRoot!.querySelector<HTMLButtonElement>('.dialog .cancel')!.click();
        await asked;
        await over.updateComplete;
        expect(shows()).toBe(true);
    }, 60_000);

    it('the certificate question that comes by itself, and "Add an account"', async () => {
        const { store, shows } = await docked();
        const q = document.createElement('aim-certificate-prompt') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        q.store = store;
        document.body.append(q);
        await q.updateComplete;
        expect(shows()).toBe(true);
        const c = certificates(store);
        const report = { scope: 'account', acc: ACC, token: '', source: 'xmpp', host: 'another.im', reason: 'expired', sha256: 'AB', subject: '', issuer: '', notBefore: 0, notAfter: 0, detail: '', changed: true, previousSha256: '', exceptionEnded: false };
        vi.spyOn(c, 'pending', 'get').mockReturnValue(report as never);
        (q as unknown as { requestUpdate(): void }).requestUpdate();
        await q.updateComplete;
        await turn();
        expect(q.shadowRoot!.querySelector('aim-sheet')).not.toBeNull();
        expect(shows()).toBe(false);
        q.remove();
        await turn();
        expect(shows()).toBe(true);
        const add = document.createElement('aim-add-account') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        add.store = store;
        document.body.append(add);
        await add.updateComplete;
        expect(shows()).toBe(false);
        add.remove();
        await turn();
        expect(shows()).toBe(true);
    });

    it('a toast only where the two meet', async () => {
        const { store, shows } = await docked();
        const over = await overlays(store);
        store.ui.toast('Saved');
        await over.updateComplete;
        const toast = over.shadowRoot!.querySelector('.toast')!;
        expect(shows()).toBe(true);
        vi.spyOn(toast, 'getBoundingClientRect').mockReturnValue(rect({ x: 500, y: 600, width: 300, height: 40 }));
        (over as unknown as { requestUpdate(): void }).requestUpdate();
        await over.updateComplete;
        expect(shows()).toBe(false);
        // Beside the chat the pane says how much of the window is the app's: the toast keeps out of it.
        expect(document.documentElement.style.getPropertyValue('--app-column')).not.toBe('');
    });

    /** A row whose reactions are folded, its list opened; `over`: drawn where the app is. */
    async function listed(over = true) {
        const el = document.createElement('aim-message-row') as HTMLElement & { message: Message; updateComplete: Promise<unknown> };
        el.message = { ...app(), id: 'm-9', thread: '', content: { type: 'text', body: 'hi' }, reactions: { '👍': { reactors: ['a@b'], mine: false }, '❤': { reactors: ['c@d'], mine: false } } } as unknown as Message;
        document.body.append(el);
        await el.updateComplete;
        const real = Element.prototype.getBoundingClientRect;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return this.classList.contains('reactions-pop') ? rect({ x: over ? 650 : 100, y: 100, width: 200, height: 40 }) : real.call(this);
        });
        const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction--folded')!;
        const press = async () => {
            pill.click();
            await el.updateComplete;
        };
        await press();
        expect(el.shadowRoot!.querySelector('.reactions-pop')).not.toBeNull();
        return { el, press };
    }

    it('a row’s card over it: out of sight, and back as the card goes, closed or with its row', async () => {
        const { shows } = await docked();
        const { el, press } = await listed();
        expect(shows()).toBe(false);
        await press();
        expect(el.shadowRoot!.querySelector('.reactions-pop')).toBeNull();
        expect(shows()).toBe(true);
        await press();
        expect(shows()).toBe(false);
        // The chat changed, the row taken out of the list.
        el.remove();
        expect(shows()).toBe(true);
    });

    it('keeps no card, nor its row, once it left the page, with no app docked at all', async () => {
        const { floatCount, noteFloat } = await import('../src/views/modal-layer.js');
        noteFloat(null);
        const n = floatCount();
        for (let i = 0; i < 3; i++) {
            const { el } = await listed();
            el.remove();
            vi.restoreAllMocks();
        }
        expect(floatCount()).toBe(n);
    });

    it('whatever the shell draws over its panes, and whatever covers the window, is a layer or a floating thing', () => {
        const dir = join(__dirname, '../src/views');
        const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith('.ts') ? [join(d, f)] : []));
        const sources = files(dir).map((f) => [f, readFileSync(f, 'utf8')] as const);
        const known = (src: string) => /<aim-sheet|holdLayer\(this|holdLayer\(el|noteFloat\(/.test(src);
        const shellSource = readFileSync(join(dir, 'app-shell.ts'), 'utf8');
        const after = shellSource.slice(shellSource.indexOf('${this.#columns.over()}'), shellSource.indexOf('/** A row picked;'));
        const tags = [...new Set([...after.matchAll(/<(aim-[a-z-]+)/g)].map((m) => m[1]!))];
        expect(tags).toContain('aim-device-verify');
        for (const tag of tags) {
            const src = sources.find(([, s]) => s.includes(`@customElement('${tag}')`))?.[1] ?? '';
            expect(known(src), `${tag} covers the page: hold a layer (modal-layer.ts) or say it floats (noteFloat)`).toBe(true);
        }
        // In place of the chat, not over it: their page has no pane (its app is hidden as the pane goes).
        const instead = ['guest.ts', 'welcome.ts', 'app-shell.ts', 'call-window-view.ts', 'window-controls.ts', 'shared-styles.ts'];
        for (const [f, src] of sources) {
            if (!src.includes('position: fixed') || instead.some((x) => f.endsWith(`/${x}`))) continue;
            expect(known(src), f).toBe(true);
        }
    });

    it('the lock screen in place of the chat: the pane off the page, its app out of sight', async () => {
        const { pane, placed, shows } = await docked();
        const n = placed.length;
        pane.remove();
        expect(placed.length).toBeGreaterThan(n);
        expect(shows()).toBe(false);
    });
});

describe.each(each)('%s closed while it still opens', (which) => {
    it.each(['the shell is asked', 'the pane is laid out', 'the shell opens it'] as const)('while %s: nothing of it is left running', async (when) => {
        const { store } = await onMock();
        let go!: () => void;
        const gate = new Promise<void>((r) => (go = r));
        const s = shell();
        if (when === 'the shell is asked') s.link.docks = () => gate.then(() => true);
        if (when === 'the shell opens it') s.link.open = (spec) => (s.opened.push(spec), gate.then(() => 'app-1'));
        const { host, instance, open } = await hosts[which](store, s.link);
        const opening = open();
        if (when !== 'the shell is asked') await waitUntil(() => !!paneModel(instance));
        else await waitUntil(() => host.running === 1);
        if (when === 'the shell opens it') {
            paneModel(instance)!.rect(R);
            await waitUntil(() => s.opened.length === 1);
        }
        host.closeAll();
        expect(host.running).toBe(0);
        go();
        await opening;
        await turn();
        expect(paneModel(instance)).toBeUndefined();
        expect(s.closed).toEqual(when === 'the shell opens it' ? ['app-1'] : []);
        expect(s.opened.length).toBe(when === 'the shell opens it' ? 1 : 0);
    });

    it('before the shell is asked at all: never opened', async () => {
        const { store } = await onMock();
        const s = shell();
        const { host, instance, open } = await hosts[which](store, s.link);
        const opening = open();
        await Promise.resolve();
        // Its files, or its page's address, are still being asked for.
        await waitUntil(() => host.running === 0);
        host.closeAll();
        // Laid out at once, should it come up all the same.
        const t = setInterval(() => paneModel(instance)?.rect(R), 5);
        await opening;
        clearInterval(t);
        expect([s.opened.length, host.running]).toEqual([0, 0]);
    });

    it('run from another window of ours: its pane goes and nothing is said, the shell brings it up there', async () => {
        const { store } = await onMock();
        const s = shell({ open: async () => Promise.reject(new Error('open from another window')) });
        const toast = vi.spyOn(store.ui, 'toast');
        const { host, instance, open } = await hosts[which](store, s.link);
        const opening = open();
        await waitUntil(() => !!paneModel(instance));
        paneModel(instance)!.rect(R);
        await opening;
        expect([host.running, paneModel(instance)]).toEqual([0, undefined]);
        expect(toast).not.toHaveBeenCalled();
    });

    it('goes on in a window of its own when its column is wanted for a profile', async () => {
        const { store, host, moved, closed, instance } = await docked(which);
        expect(store.ui.attached('details')?.kind).toBe('apphost');
        details(store).open(ACC, PAVEL, false);
        await waitUntil(() => moved.length === 1);
        // Without the front or the keyboard: the person asked for the profile, and may be typing.
        expect(moved).toEqual(['behind app-1']);
        expect([closed, host.running]).toEqual([[], 1]);
        expect(store.ui.attached('details')?.kind).toBe('contact-info');
        await waitUntil(() => !paneModel(instance));
    });
});

it('an app asked out of its column while it still opens goes to its window as soon as it is there', async () => {
    const { store } = await onMock();
    let go!: () => void;
    const s = shell();
    s.link.open = (spec) => (s.opened.push(spec), new Promise((r) => (go = () => r('app-1'))));
    const { host, instance, open } = await hosts['a chat app'](store, s.link);
    const opening = open();
    await waitUntil(() => !!paneModel(instance));
    paneModel(instance)!.rect(R);
    await waitUntil(() => s.opened.length === 1);
    details(store).open(ACC, PAVEL, false);
    go();
    await opening;
    expect([s.moved, s.closed, host.running]).toEqual([['behind app-1'], [], 1]);
});

it('asked into a window by the button, and its column wanted before the shell has answered: it gets there and is not lost', async () => {
    const { store, host, moved, closed, instance, link } = await docked();
    let there!: () => void;
    let asked = 0;
    // The shell takes one move at a time: the second finds it in its window already.
    link.detach = (l) => (++asked > 1 ? Promise.reject(new Error('already in a window')) : new Promise((r) => (there = () => (moved.push(`window ${l}`), r()))));
    paneModel(instance)!.detach();
    details(store).open(ACC, PAVEL, false);
    await turn();
    there();
    await waitUntil(() => !paneModel(instance));
    expect([moved, asked, closed, host.running]).toEqual([['window app-1'], 1, [], 1]);
    expect(store.ui.attached('details')?.kind).toBe('contact-info');
});

it('with the button it comes to the front; docked again and its column taken in that instant, it goes back and is not lost', async () => {
    const { store, host, moved, closed, instance, link, say } = await docked();
    let there!: () => void;
    paneModel(instance)!.detach();
    await waitUntil(() => !paneModel(instance));
    expect(moved).toEqual(['window app-1']);
    // While the shell docks it, it is still in its window to the shell.
    let docking = false;
    link.reattach = () => new Promise((r) => ((docking = true), (there = () => ((docking = false), r()))));
    link.detach = async (l, front) => {
        if (docking) throw new Error('already in a window');
        moved.push(`${front === false ? 'behind' : 'window'} ${l}`);
    };
    say('app-1', { t: 'attach' });
    await waitUntil(() => paneModel(instance)?.holds === 'place');
    paneModel(instance)!.rect(R);
    await waitUntil(() => docking);
    details(store).open(ACC, PAVEL, false);
    there();
    await waitUntil(() => moved.length === 2);
    expect([moved[1], closed, host.running]).toEqual(['behind app-1', [], 1]);
});

it('in a browser tab, which has no window for it, the column stays the app’s and a profile opens over the page', async () => {
    const { store } = await onMock();
    const s = shell({ kind: 'direct', docks: undefined, place: undefined, detach: undefined, reattach: undefined });
    const { host, open } = await hosts['a chat app'](store, s.link);
    vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
    await open();
    expect(store.ui.attached('details')?.kind).toBe('apphost');
    details(store).open(ACC, PAVEL, false);
    details(store).togglePeople(ACC, PAVEL);
    expect(store.ui.attached('details')?.kind).toBe('apphost');
    expect(store.ui.state.sheets.map((x) => x.kind)).toEqual(['contact-info', 'muc-people']);
    expect([host.running, s.closed]).toEqual([1, []]);
    // Closed, the column is anybody's again.
    host.closeAll();
    for (const x of [...store.ui.state.sheets]) store.ui.close(x.id);
    details(store).open(ACC, PAVEL, false);
    expect(store.ui.attached('details')?.kind).toBe('contact-info');
});

it('an account logged out closes its apps, whatever else is still to be deleted', async () => {
    const { store } = await onMock();
    const heard: Array<(a: Record<string, unknown>) => void> = [];
    const on = vi.spyOn(store.backend, 'on').mockImplementation(((mod: string, name: string, fn: (a: Record<string, unknown>) => void) => (mod === 'account' && name === 'Removed' && heard.push(fn), () => undefined)) as never);
    const s = shell();
    const { host, instance, open } = await hosts['a chat app'](store, s.link);
    on.mockRestore();
    const opening = open();
    await waitUntil(() => !!paneModel(instance));
    paneModel(instance)!.rect(R);
    await opening;
    for (const fn of heard) fn({ acc: ACC });
    expect([s.closed, host.running]).toEqual([['app-1'], 0]);
});

it('what a chrome says before the shell has answered who it is waits for its listener, another window’s app does not', async () => {
    let hear!: (e: { payload: unknown }) => void;
    let answer!: (label: string) => void;
    const link = tauriLink(async () => ({
        invoke: async (cmd) => (cmd === 'apphost_open' ? new Promise((r) => (answer = r)) : null),
        listen: async (ev, cb) => {
            if (ev === 'apphost://message') hear = cb;
            return () => undefined;
        },
    }));
    const opening = link.open({ instance: 'c'.repeat(32), kind: 'web', title: 'x', url: 'https://x/' });
    await waitUntil(() => !!answer);
    hear({ payload: { label: 'app-7', message: '{"t":"ready"}' } });
    hear({ payload: { label: 'app-3', message: '{"t":"ready"}' } });
    answer('app-7');
    const label = await opening;
    const got: string[] = [];
    link.onMessage(label, (m) => got.push(m));
    link.onMessage('app-3', (m) => got.push(`other ${m}`));
    await turn();
    expect(got).toEqual(['{"t":"ready"}']);
});
