// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { mockServerInfo } from '../src/protocol/mock/server-info.js';
import { Store } from '../src/state/store.js';
import { XmlConsole, toMs, xmlRecorder } from '../src/state/xml-console.js';
import { identityText, type AimDiscoBrowser } from '../src/views/sheets/disco-browser.js';
import { contactAddresses, maxSizeText, serverInfoText, xepLabel } from '../src/views/sheets/server-info.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The account menu's Connection info (`account server_info`) and XML console
 * (`account xml_console`, `account <XmlConsole>`): the page drawn from the
 * mock's server, and the console's state -- on while open, off when closed,
 * the buffer capped, the filter, the traffic counted from the events.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

async function overMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

describe('the connection info page', () => {
    it('names the XEP numbers and an upload limit in words', () => {
        expect(xepLabel('0198')).toBe('XEP-0198');
        expect(xepLabel(45)).toBe('XEP-0045');
        expect(xepLabel('xep-0363')).toBe('XEP-0363');
        expect(xepLabel('RFC 6121')).toBe('RFC 6121');
        expect(maxSizeText(104857600)).toBe('100.0 MB');
        expect(maxSizeText(512 * 1024)).toBe('512 KB');
        expect(maxSizeText(null)).toBe('No limit given');
        expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
        expect(toMs(1_700_000_000_000)).toBe(1_700_000_000_000);
        expect(toMs(1_700_000_000_000_000)).toBe(1_700_000_000_000);
    });

    it('draws the connection, the XEP checklist, upload, push, the contact addresses and our caps', async () => {
        // The page and this test each build the mock's info; one clock for
        // both, or a second ticking between them changes "connected since".
        const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 9, 2, 1, 0, 0));
        onTestFinished(() => now.mockRestore());
        const { backend, store, overlays } = await overMock();
        store.ui.open('server-info', { acc: ACCOUNT });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-server-info') as Shadowed;
        await el.updateComplete;
        const root = el.shadowRoot!;
        const info = mockServerInfo(ACCOUNT);
        const tab = async (id: string) => {
            root.querySelector<HTMLButtonElement>(`.tab[data-tab="${id}"]`)!.click();
            await el.updateComplete;
        };
        // Four tabs, Connection in front.
        expect([...root.querySelectorAll<HTMLElement>('.tab')].map((b) => b.dataset.tab)).toEqual(['connection', 'xeps', 'console', 'notifications']);
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('connection');
        expect(root.querySelector('.xep')).toBeNull();

        await tab('xeps');
        const rows = [...root.querySelectorAll('.xep')];
        expect(rows).toHaveLength(info.xeps.length);
        const sm = root.querySelector('.xep[data-xep="0198"]')!;
        expect(sm.classList.contains('yes')).toBe(true);
        expect(sm.querySelector('.mark')!.textContent!.trim()).toBe('✓');
        expect(sm.querySelector('.num')!.textContent).toBe('XEP-0198');
        expect(sm.querySelector('.name')!.textContent).toBe('Stream Management');
        const fast = root.querySelector('.xep[data-xep="0484"]')!;
        expect(fast.classList.contains('no')).toBe(true);
        expect(fast.querySelector('.mark')!.textContent!.trim()).toBe('✗');
        const yes = info.xeps.filter((x) => x.supported).length;
        expect(root.querySelector('.xeps .desc')!.textContent).toBe(`${yes} of ${info.xeps.length}`);

        const roster = root.querySelector('.xep[data-xep="RFC 6121"]')!;
        expect(roster.querySelector('.num')!.textContent).toBe('RFC 6121');
        expect(roster.querySelector('.detail')).toBeNull();
        expect(root.querySelector('.xep[data-xep="0045"] .detail')!.textContent).toBe('conference.another.im');
        expect(root.querySelector('.xep[data-xep="0363"] .detail')!.textContent).toContain('upload.another.im');
        // HTTP upload sits with the XEPs.
        expect(root.querySelector('.upload .max-size .value')!.textContent).toBe('100.0 MB');

        await tab('connection');
        expect(root.querySelector('.connection .direct-tls .value')!.textContent).toBe('Yes');
        expect(root.querySelector('.connection .endpoint-source .value')!.textContent).toBe('SRV records');
        expect(root.querySelector('.connection .sm .value')!.textContent).toBe('Enabled');
        expect(root.querySelector('.software .value')!.textContent).toBe('Prosody 13.0.2');
        expect(root.querySelector('.contacts')!.textContent).toContain('mailto:abuse@another.im');

        // The lists fold: our caps' features and the server's own.
        expect(root.querySelector('#caps-features')).toBeNull();
        root.querySelector<HTMLButtonElement>('.caps-toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('#caps-features li')).toHaveLength(info.our_caps.features.length);
        expect(root.querySelector('#server-features')).toBeNull();
        root.querySelector<HTMLButtonElement>('.features-toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('#server-features li')).toHaveLength(info.features.length);

        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy')!.click();
        expect(copy).toHaveBeenCalledWith(serverInfoText(ACCOUNT, info));
        await backend.stop();
    });

    it('puts the whole page in the copied text', () => {
        const info = mockServerInfo(ACCOUNT);
        const text = serverInfoText(ACCOUNT, info);
        expect(text).toContain('[x] XEP-0198 Stream Management');
        expect(text).toContain('[ ] XEP-0484 Fast Authentication Streamlining Tokens');
        expect(text).toContain('Maximum file size: 100.0 MB');
        expect(text).toContain('[x] RFC 6121 Roster Versioning');
        expect(text).toContain('[x] XEP-0045 Multi-User Chat (conference.another.im)');
        expect(text).toContain('Direct TLS: Yes');
        expect(text).toContain('Endpoint found by: SRV records');
        expect(text).toContain('Abuse: mailto:abuse@another.im');
        expect(text).toContain('urn:xmpp:mam:2');
        expect(contactAddresses(info.forms).map((a) => a.kind)).toEqual(['abuse-addresses', 'admin-addresses', 'support-addresses']);
    });
});

describe('the connection info page, with what the schema leaves out', () => {
    it('says so when the server names no upload limit and keeps its software to itself', async () => {
        const info = mockServerInfo(ACCOUNT);
        delete info.http_upload.max_file_size;
        delete info.server_software;
        const text = serverInfoText(ACCOUNT, info);
        expect(text).toContain('Maximum file size: No limit given');
        expect(text).not.toContain('Software:');

        const { backend, store, overlays } = await overMock();
        vi.spyOn(store.api, 'accountServerInfo').mockResolvedValue(info);
        store.ui.open('server-info', { acc: ACCOUNT });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-server-info') as Shadowed;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.software .value')!.textContent).toBe('Not told');
        root.querySelector<HTMLButtonElement>('.tab[data-tab="xeps"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.upload .max-size .value')!.textContent).toBe('No limit given');
        await backend.stop();
    });
});

describe('the XML console', () => {
    const ACC = 'ann@another.im';

    async function console(cap?: number) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const c = new XmlConsole(store.api, ACC, cap);
        return { transport, store, c };
    }

    it('turns the backend console on when opened and off when closed', async () => {
        const { transport, c } = await console();
        const opening = c.open();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([{ acc: ACC, enabled: 1 }]);
        transport.answer('account', 'xml_console', { enabled: 1 });
        await opening;
        expect(c.enabled).toBe(true);
        c.close();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([
            { acc: ACC, enabled: 1 },
            { acc: ACC, enabled: 0 },
        ]);
        // Closed, it takes no more events.
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: 1 });
        expect(c.entries).toHaveLength(0);
    });

    it('counts the traffic from the events, each way, and starts again on clear', async () => {
        const { transport, c } = await console();
        void c.open();
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<message/>', bytes: 1200, ts: Date.now() * 1000 });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<r/>', bytes: 30, ts: Date.now() * 1000 });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 34, ts: Date.now() * 1000 });
        // Another account's traffic is not this console's.
        transport.event('account', 'XmlConsole', { acc: 'other@x', dir: 'in', xml: '<a/>', bytes: 99, ts: 0 });
        expect(c.counters).toMatchObject({ bytesIn: 1234, bytesOut: 30, stanzasIn: 2, stanzasOut: 1 });
        // Paused, the list holds still and the counters still count.
        c.setPaused(true);
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<r/>', bytes: 10, ts: 0 });
        expect(c.entries).toHaveLength(3);
        expect(c.counters.bytesOut).toBe(40);
        c.clear();
        expect(c.entries).toHaveLength(0);
        expect(c.counters).toMatchObject({ bytesIn: 0, bytesOut: 0, stanzasIn: 0, stanzasOut: 0 });
    });

    it('tells its listeners once per burst of traffic, the list and counters moving at once', async () => {
        const { transport, c } = await console();
        void c.open();
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        let told = 0;
        c.subscribe(() => void told++);
        // A catch-up: hundreds of stanzas, one event each.
        for (let i = 0; i < 300; i++) transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: `<m n='${i}'/>`, bytes: 9, ts: 0 });
        expect(c.entries).toHaveLength(300);
        expect(c.counters.stanzasIn).toBe(300);
        expect(told).toBe(0);
        await Promise.resolve();
        expect(told).toBe(1);
        // What the reader does is told at once.
        c.setPaused(true);
        expect(told).toBe(2);
        // Closed with a burst still gathering: nobody is told after.
        c.setPaused(false);
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<late/>', bytes: 7, ts: 0 });
        c.close();
        await Promise.resolve();
        expect(told).toBe(3);
    });

    it("puts the backend's backlog in front of what came live meanwhile, once each", async () => {
        const { transport, c } = await console();
        const now = Date.now();
        const opening = c.open();
        // The subscription is made before the call: an element that went by
        // while the call was out is live, and the backlog's last one too.
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<r/>', bytes: 4, ts: now - 1000 });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: now });
        expect(c.entries.map((e) => e.xml)).toEqual(['<r/>', '<a/>']);
        transport.answer('account', 'xml_console', {
            enabled: 1,
            backlog: [
                { dir: 'in', xml: '<presence/>', bytes: 11, ts: now - 60_000 },
                { dir: 'in', xml: '<presence/>', bytes: 11, ts: now - 50_000 },
                { dir: 'out', xml: '<iq/>', bytes: 5, ts: now - 2000 },
                { dir: 'out', xml: '<r/>', bytes: 4, ts: now - 1000 },
            ],
        });
        await opening;
        expect(c.entries.map((e) => e.xml)).toEqual(['<presence/>', '<presence/>', '<iq/>', '<r/>', '<a/>']);
        // The rows stay keyed in order.
        const ids = c.entries.map((e) => e.id);
        expect([...ids].sort((a, b) => a - b)).toEqual(ids);
        expect(new Set(ids).size).toBe(ids.length);
        // Counted once each, from the oldest element on.
        expect(c.counters).toMatchObject({ bytesIn: 26, stanzasIn: 3, bytesOut: 9, stanzasOut: 2, since: now - 60_000 });
        // Live elements keep coming after it.
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<b/>', bytes: 4, ts: now + 1 });
        expect(c.entries.at(-1)!.xml).toBe('<b/>');
        expect(c.entries.at(-1)!.id).toBeGreaterThan(ids.at(-1)!);
    });

    it('takes a backlog with nothing live, keeps the cap, and takes none from an older backend', async () => {
        const { transport, c } = await console(3);
        const opening = c.open();
        transport.answer('account', 'xml_console', {
            enabled: 1,
            backlog: [1, 2, 3, 4, 5].map((i) => ({ dir: 'in', xml: `<x n='${i}'/>`, bytes: 8, ts: 1_700_000_000_000 + i })),
        });
        await opening;
        expect(c.entries.map((e) => e.xml)).toEqual(["<x n='3'/>", "<x n='4'/>", "<x n='5'/>"]);
        expect(c.counters).toMatchObject({ stanzasIn: 5, bytesIn: 40, since: 1_700_000_000_001 });
        c.close();

        const older = await console();
        const o = older.c.open();
        older.transport.answer('account', 'xml_console', { enabled: 1 });
        await o;
        expect(older.c.entries).toHaveLength(0);
        expect(older.c.enabled).toBe(true);
    });

    it('drops the backlog when cleared before the answer', async () => {
        const { transport, c } = await console();
        const opening = c.open();
        c.clear();
        transport.answer('account', 'xml_console', { enabled: 1, backlog: [{ dir: 'in', xml: '<a/>', bytes: 4, ts: 1 }] });
        await opening;
        expect(c.entries).toHaveLength(0);
        expect(c.counters.stanzasIn).toBe(0);
    });

    it('keeps only the newest elements and filters by text and direction', async () => {
        const { transport, c } = await console(5);
        void c.open();
        for (let i = 0; i < 8; i++) {
            transport.event('account', 'XmlConsole', {
                acc: ACC,
                dir: i % 2 ? 'out' : 'in',
                xml: `<iq id='n${i}'/>`,
                bytes: 12,
                ts: 0,
            });
        }
        expect(c.entries.map((e) => e.xml)).toEqual([3, 4, 5, 6, 7].map((i) => `<iq id='n${i}'/>`));
        expect(c.counters.stanzasIn + c.counters.stanzasOut).toBe(8);
        c.setFilter("ID='N6'");
        expect(c.visible().map((e) => e.xml)).toEqual(["<iq id='n6'/>"]);
        c.setFilter('');
        c.setDir('out');
        expect(c.visible().map((e) => e.xml)).toEqual(["<iq id='n3'/>", "<iq id='n5'/>", "<iq id='n7'/>"]);
    });

    it('draws the stanzas and the counters live, and turns off when the sheet goes', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([{ acc: ACC, enabled: 1 }]);
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        transport.event('account', 'XmlConsole', {
            acc: ACC,
            dir: 'in',
            xml: "<message from='mira@another.im'><body>Hi</body></message>",
            bytes: 2048,
            ts: Date.now() * 1000,
        });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<r/>', bytes: 4, ts: Date.now() * 1000 });
        // Told once the burst is in (state/batch.ts).
        await Promise.resolve();
        await el.updateComplete;
        const root = el.shadowRoot!;
        const entries = root.querySelectorAll('.entry');
        expect(entries).toHaveLength(2);
        expect(entries[0]!.classList.contains('in')).toBe(true);
        expect(entries[0]!.querySelector('.size')!.textContent).toBe('2 KB');
        expect(entries[0]!.querySelector('pre')!.textContent).toBe(
            "<message from='mira@another.im'>\n  <body>Hi</body>\n</message>",
        );
        expect(root.querySelector('.in-total')!.textContent).toContain('2 KB');
        expect(root.querySelector('.in-total')!.textContent).toContain('1 stanza');
        expect(root.querySelector('.out-total')!.textContent).toContain('4 B');

        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        entries[1]!.querySelector<HTMLButtonElement>('.copy-one')!.click();
        expect(copy).toHaveBeenCalledWith('<r/>');

        const filter = root.querySelector<HTMLInputElement>('.filter')!;
        filter.value = 'mira';
        filter.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelectorAll('.entry')).toHaveLength(1);

        root.querySelector<HTMLButtonElement>('.clear')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.entry')).toHaveLength(0);
        expect(root.querySelector('.in-total')!.textContent).toContain('0 B');

        el.remove();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([
            { acc: ACC, enabled: 1 },
            { acc: ACC, enabled: 0 },
        ]);
    });

    it('plays traffic from the mock while on, and stops it when off', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            const { backend, store } = await overMock();
            const seen: string[] = [];
            backend.on('account', 'XmlConsole', (a) => seen.push(String(a.dir)));
            await store.api.accountXmlConsole(ACCOUNT, true);
            vi.advanceTimersByTime(1200 * 3);
            await wait(10);
            expect(seen.length).toBe(3);
            await store.api.accountXmlConsole(ACCOUNT, false);
            vi.advanceTimersByTime(1200 * 3);
            await wait(10);
            expect(seen.length).toBe(3);
            await backend.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("Connection info's XML console tab", () => {
    it('starts the recorder, which goes on with the window closed, shows it again on opening, and stops; Open in a window detaches', async () => {
        const { backend, store, overlays } = await overMock();
        const open = async () => {
            store.ui.open('server-info', { acc: ACCOUNT, tab: 'console' });
            await wait(20);
            await overlays.updateComplete;
            const el = overlays.shadowRoot!.querySelector('aim-server-info') as Shadowed;
            await el.updateComplete;
            return el;
        };
        let el = await open();
        let root = el.shadowRoot!;
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('console');
        expect(root.querySelector('aim-xml-console')).toBeNull();
        root.querySelector<HTMLButtonElement>('.start-console')!.click();
        await wait(30);
        await el.updateComplete;
        const rec = xmlRecorder(store, ACCOUNT);
        expect(rec.running).toBe(true);
        const embedded = root.querySelector('aim-xml-console') as AimXmlConsole & Shadowed;
        expect(embedded.embedded).toBe(true);
        expect(embedded.live).toBe(rec);
        // Closed: the recorder goes on taking the stream.
        store.ui.closeAll();
        await overlays.updateComplete;
        expect(rec.running).toBe(true);
        // Opened again: the same console, with what it took meanwhile.
        el = await open();
        root = el.shadowRoot!;
        expect((root.querySelector('aim-xml-console') as AimXmlConsole).live).toBe(rec);
        // Open in a window: this browser blocks the popup, so it is the console's own sheet.
        const popup = vi.spyOn(window, 'open').mockReturnValue(null);
        root.querySelector<HTMLButtonElement>('.detach')!.click();
        await flush();
        expect(popup).toHaveBeenCalledOnce();
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['server-info', 'xml-console']);
        store.ui.close();
        await overlays.updateComplete;
        root.querySelector<HTMLButtonElement>('.stop-console')!.click();
        await el.updateComplete;
        expect(rec.running).toBe(false);
        expect(root.querySelector('.start-console')).not.toBeNull();
        await backend.stop();
    });
});

describe('Service discovery', () => {
    it("lists the server's identity, features and items, goes down into one and back, and offers Commands… where advertised", async () => {
        const { backend, store, overlays } = await overMock();
        store.ui.open('disco', { acc: ACCOUNT, jid: 'another.im' });
        await wait(30);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-disco-browser') as AimDiscoBrowser & Shadowed;
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.here')!.textContent).toBe('another.im');
        expect(root.querySelector('.back')).toBeNull();
        expect(root.querySelector('.identity .value')!.textContent).toBe('server/im');
        // The server offers commands.
        expect(root.querySelector('.row.commands')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.features-toggle')!.click();
        await el.updateComplete;
        expect([...root.querySelectorAll('#disco-features li')].map((l) => l.textContent)).toContain('urn:xmpp:mam:2');
        const items = [...root.querySelectorAll<HTMLButtonElement>('.row.item')];
        expect(items.map((r) => r.querySelector('.title')!.textContent)).toEqual(['Chatrooms', 'People on another.im', 'Telegram', 'Telephone']);
        items[2]!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('telegram.another.im');
        expect(root.querySelector('.here')!.textContent).toBe('Telegram');
        expect(root.querySelector('.identity .value')!.textContent).toBe('gateway/telegram');
        root.querySelector<HTMLButtonElement>('.row.commands')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'adhoc', props: { acc: ACCOUNT, jid: 'telegram.another.im', name: 'Telegram' } });
        store.ui.close();
        root.querySelector<HTMLButtonElement>('.back')!.click();
        await wait(30);
        await el.updateComplete;
        expect(el.here.jid).toBe('another.im');
        // An entry that offers no commands has no Commands….
        root.querySelectorAll<HTMLButtonElement>('.row.item')[3]!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('.row.commands')).toBeNull();
        expect(identityText({ category: 'gateway', type: 'sip', name: 'Telephone' })).toEqual({ kind: 'gateway/sip', name: 'Telephone' });
        await backend.stop();
    });
});
