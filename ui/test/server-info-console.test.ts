// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { mockServerInfo } from '../src/protocol/mock/server-info.js';
import { Store } from '../src/state/store.js';
import { XmlConsole, consoleFileName, consoleText, toMs } from '../src/state/xml-console.js';
import { contactAddresses, maxSizeText, serverInfoText, xepLabel } from '../src/views/sheets/server-info.js';
import type { AimXmlConsole } from '../src/views/sheets/xml-console.js';
import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import '../src/views/sheets/xml-console.js';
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
        expect(maxSizeText(104857600)).toBe('100 MB');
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
        // Drawn once the mock's answer is in, however long a loaded machine takes.
        const el = await vi.waitFor(
            () => {
                const page = overlays.shadowRoot!.querySelector('aim-server-info') as Shadowed | null;
                if (!page?.shadowRoot?.querySelector('.card')) throw new Error('not drawn yet');
                return page;
            },
            { timeout: 5000, interval: 10 },
        );
        await el.updateComplete;
        const root = el.shadowRoot!;
        const info = mockServerInfo(ACCOUNT);
        // One page, no tabs, and nothing of notifications: that is Settings'.
        expect(root.querySelector('[role="tablist"], .tab')).toBeNull();
        expect(root.querySelector('.delivery, .push-state')).toBeNull();
        const cards = [...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'));
        expect(cards.slice(0, 5)).toEqual(['Connection', 'Server', 'Supported XEPs', 'HTTP upload', 'Push']);

        const rows = [...root.querySelectorAll('.xep')];
        expect(rows).toHaveLength(info.xeps.length);
        // Label/value rows (the primitives): the name, the number and what it was found at under it, Supported or not.
        const sm = root.querySelector('.xep.x-0198')!;
        expect(sm.classList.contains('yes')).toBe(true);
        expect(sm.querySelector('.value')!.textContent!.trim()).toBe('Supported');
        expect(sm.querySelector('.sub')!.textContent).toBe('XEP-0198 · enabled');
        expect(sm.querySelector('.title')!.textContent).toBe('Stream Management');
        const fast = root.querySelector('.xep.x-0484')!;
        expect(fast.classList.contains('no')).toBe(true);
        expect(fast.querySelector('.value')!.textContent!.trim()).toBe('Not supported');
        const yes = info.xeps.filter((x) => x.supported).length;
        expect(root.querySelector('.xeps .desc')!.textContent).toBe(`${yes} of ${info.xeps.length}`);

        expect(root.querySelector('.xep.x-RFC-6121 .sub')!.textContent).toBe('RFC 6121');
        expect(root.querySelector('.xep.x-0045 .sub')!.textContent).toBe('XEP-0045 · conference.another.im');
        expect(root.querySelector('.xep.x-0363 .sub')!.textContent).toContain('upload.another.im');
        expect(root.querySelector('.upload .max-size .value')!.textContent).toBe('100 MB');

        expect(root.querySelector('.connection .direct-tls .value')!.textContent).toBe('Yes');
        expect(root.querySelector('.connection .endpoint-source .value')!.textContent).toBe('SRV records');
        expect(root.querySelector('.connection .sm .value')!.textContent).toBe('Enabled');
        expect(root.querySelector('.software .value')!.textContent).toBe('Prosody 13.0.2');
        expect(root.querySelector('.contacts')!.textContent).toContain('mailto:abuse@another.im');

        // The lists fold: our caps' features and the server's own.
        expect(root.querySelector('.caps-feature')).toBeNull();
        root.querySelector<HTMLButtonElement>('.caps-toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.caps-feature')).toHaveLength(info.our_caps.features.length);
        expect(root.querySelector('.server-feature')).toBeNull();
        root.querySelector<HTMLButtonElement>('.features-toggle')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.server-feature')).toHaveLength(info.features.length);
        // A dialog as New chat is: flat sections, the footer Refresh, Copy and Close.
        expect(root.querySelector('.settings.flat')).not.toBeNull();
        expect([...root.querySelectorAll('.foot button')].map((b) => b.textContent!.trim())).toEqual(['Refresh', 'Copy', 'Close']);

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
        expect(text).toContain('Maximum file size: 100 MB');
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

    it('shows received, sent and only errors by the toggles (Received, Sent, Error)', async () => {
        const { transport, c } = await console(20);
        void c.open();
        const send = (dir: string, xml: string) => transport.event('account', 'XmlConsole', { acc: ACC, dir, xml, bytes: xml.length, ts: 0 });
        send('in', "<iq type='result' id='a'/>");
        send('in', `<iq type="error" id='b'><error type='cancel'/></iq>`);
        send('out', "<iq type='get' id='c'/>");
        send('out', "<message type='error'><body>x</body></message>");
        send('in', "<message><body>an <error type='x'/> inside</body></message>");
        send('in', '<stream:error><conflict/></stream:error>');
        expect(c.visible()).toHaveLength(6);
        c.setShown('out', false);
        expect(c.dir).toBe('in');
        expect(c.visible().every((e) => e.dir === 'in')).toBe(true);
        c.setErrorsOnly(true);
        expect(c.visible().map((e) => e.xml.slice(0, 12))).toEqual(['<iq type="er', '<stream:erro']);
        c.setShown('out', true);
        expect(c.visible().map((e) => e.dir)).toEqual(['in', 'out', 'in']);
        c.setShown('in', false);
        c.setShown('out', false);
        expect(c.dir).toBe('none');
        expect(c.visible()).toEqual([]);
        c.setErrorsOnly(false);
        c.setDir('all');
        expect(c.visible()).toHaveLength(6);
    });

    it('lays out the filter with the toggles in it, Pause Clear Save and Send raw XML in a row; Stop, Pop out and Close in the header', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        const root = el.shadowRoot!;
        expect(root.querySelector('.controls')!.firstElementChild!.classList.contains('filter-row')).toBe(true);
        expect(root.querySelector('.filter-row > .filter + .kinds')).not.toBeNull();
        expect([...root.querySelectorAll('.actions-row button')].map((b) => b.className.split(' ').pop())).toEqual(['pause', 'clear', 'save', 'compose']);
        // No Auto-scroll: the list follows while at its foot.
        expect(root.querySelector('input[type=checkbox]')).toBeNull();
        // Stop is the header's, just before Pop out where there is one.
        const stopBtn = root.querySelector<HTMLButtonElement>('button.stop[slot=header]')!;
        expect(stopBtn.getAttribute('title')).toBe('Stop recording and close the console');
        expect(stopBtn.textContent!.trim()).toBe('Stop');
        const next = stopBtn.nextElementSibling;
        expect(next === null || next.matches('button.pop-out, button.close')).toBe(true);
        const kinds = [...root.querySelectorAll<HTMLButtonElement>('.filter-row .kinds button')];
        expect(kinds.map((b) => b.textContent!.trim())).toEqual(['←Received', '→Sent', 'Error']);
        expect(kinds.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false']);
        kinds[2]!.click();
        await el.updateComplete;
        expect(el.live!.errorsOnly).toBe(true);
        expect(root.querySelector('.kinds button.err')!.getAttribute('aria-pressed')).toBe('true');
        // Minimize is the sheet's; Close after it ends the capture as Stop does.
        const stop = vi.spyOn(xmlConsoleDock(store), 'stop').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('button[slot=header-end].close')!.click();
        stopBtn.click();
        expect(stop).toHaveBeenCalledTimes(2);
        el.remove();
    });

    it('says Sent and Received are both off when both toggles are, not that nothing matches (issue #251, K127)', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: '<a/>', bytes: 4, ts: 0 });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<b/>', bytes: 4, ts: 0 });
        await flush();
        const root = el.shadowRoot!;
        const empty = () => root.querySelector('.log .empty')?.textContent ?? null;
        el.live!.setShown('in', false);
        el.live!.setShown('out', false);
        await el.updateComplete;
        expect(empty()).toBe('Sent and Received are both off.');
        // A real filter that matches nothing still says so.
        el.live!.setShown('in', true);
        el.live!.setShown('out', true);
        el.live!.setFilter('nowhere');
        await el.updateComplete;
        expect(empty()).toBe('Nothing matches the filter.');
        el.remove();
    });

    it('sends raw XML from a row at the foot of the list: a tap for the send alone, the refusal said under the text', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        const root = el.shadowRoot!;
        // After Save, on its row.
        const compose = root.querySelector<HTMLButtonElement>('.actions-row button.save + button.compose')!;
        expect(compose.textContent!.trim()).toBe('Send raw XML');
        expect(root.querySelector('.draft')).toBeNull();
        compose.click();
        await el.updateComplete;
        const draft = root.querySelector('.log > .draft')!;
        expect(draft).not.toBeNull();
        expect(compose.getAttribute('aria-expanded')).toBe('true');
        const area = draft.querySelector<HTMLTextAreaElement>('textarea')!;
        expect(root.activeElement).toBe(area);
        // Blank: refused here, nothing asked of the backend.
        draft.querySelector<HTMLButtonElement>('button.send')!.click();
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.draft .why')!.textContent).toBe('Write a stanza to send.');
        expect(transport.calls('debugtap', 'on')).toHaveLength(0);
        // Refused by libtacky: the words stay under the text, and the tap is closed.
        area.value = '<iq/><iq/>';
        area.dispatchEvent(new Event('input'));
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
        await flush();
        expect(transport.calls('debugtap', 'on')[0]![0]).toEqual({ acc: ACC });
        transport.answer('debugtap', 'on', 7);
        await flush();
        expect(transport.calls('debugtap', 'write')[0]![0]).toEqual({ tap: 7, stanza: '<iq/><iq/>' });
        expect(transport.calls('debugtap', 'write')[0]![1]).not.toBeUndefined();
        transport.fail('debugtap', 'write', 'debugtap write: not a stanza: 2 elements');
        await flush();
        await el.updateComplete;
        expect(transport.calls('debugtap', 'off').map(([a]) => a)).toEqual([{ tap: 7 }]);
        expect(root.querySelector('.draft .why')!.textContent).toBe('not a stanza: 2 elements');
        expect(root.querySelector<HTMLTextAreaElement>('.draft textarea')!.value).toBe('<iq/><iq/>');
        // Sent: the row goes.
        const area2 = root.querySelector<HTMLTextAreaElement>('.draft textarea')!;
        area2.value = "  <iq type='get' id='p'><ping xmlns='urn:xmpp:ping'/></iq>\n";
        area2.dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('.draft button.send')!.click();
        await flush();
        transport.answer('debugtap', 'on', 8);
        await flush();
        expect(transport.calls('debugtap', 'write').at(-1)![0]).toEqual({ tap: 8, stanza: "<iq type='get' id='p'><ping xmlns='urn:xmpp:ping'/></iq>" });
        transport.answer('debugtap', 'write', null);
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.draft')).toBeNull();
        expect(transport.calls('debugtap', 'off').map(([a]) => a)).toEqual([{ tap: 7 }, { tap: 8 }]);
        // Esc in the text puts the draft away, not the console.
        compose.click();
        await el.updateComplete;
        const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });
        root.querySelector('.draft textarea')!.dispatchEvent(esc);
        await el.updateComplete;
        expect(root.querySelector('.draft')).toBeNull();
        expect(el.isConnected).toBe(true);
        el.remove();
    });

    it('offers no sending in a console whose source cannot send (its own window)', async () => {
        const source = { onXmlConsole: () => () => undefined, accountXmlConsole: async () => ({ enabled: true }) };
        const c = new XmlConsole(source as never, ACC);
        expect(c.canSend).toBe(false);
        await expect(c.send('<iq/>')).rejects.toThrow('This console cannot send.');
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.source = source as never;
        el.acc = ACC;
        el.windowed = true;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('button.compose')).toBeNull();
        el.remove();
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
        expect(entries[0]!.querySelector('.size')!.textContent).toBe('2.0 KB');
        expect(entries[0]!.querySelector('pre')!.textContent).toBe(
            "<message from='mira@another.im'>\n  <body>Hi</body>\n</message>",
        );
        // The header: the account under the title, the counts each way, the bytes in the tooltip.
        const sheet = root.querySelector('aim-sheet') as HTMLElement & { updateComplete: Promise<unknown> };
        await sheet.updateComplete;
        const head = sheet.shadowRoot!;
        expect(head.querySelector('.subheading .acc')!.textContent).toBe(ACC);
        expect(head.querySelector('.subheading .rx')!.textContent).toBe('← 1');
        expect(head.querySelector('.subheading .tx')!.textContent).toBe('→ 1');
        const tip = head.querySelector('.subheading .traffic')!.getAttribute('title')!;
        expect(tip).toContain('Received: 1 stanza, 2.0 KB');
        expect(tip).toContain('Sent: 1 stanza, 4 B');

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
        await sheet.updateComplete;
        expect(head.querySelector('.subheading .rx')!.textContent).toBe('← 0');

        el.remove();
        expect(transport.calls('account', 'xml_console').map(([a]) => a)).toEqual([
            { acc: ACC, enabled: 1 },
            { acc: ACC, enabled: 0 },
        ]);
    });

    it('writes the list as a text file: a line of time, direction and size over each element, the account in the name', () => {
        const ts = new Date(2026, 9, 16, 15, 21, 19, 7).getTime();
        expect(consoleText([])).toBe('');
        expect(
            consoleText([
                { id: 1, dir: 'in', xml: '<a/>', bytes: 4, ts },
                { id: 2, dir: 'out', xml: '<b>\n</b>', bytes: 2048, ts: ts + 1000 },
            ]),
        ).toBe('# 2026-10-16 15:21:19.007 <-- 4 bytes\n<a/>\n\n# 2026-10-16 15:21:20.007 --> 2048 bytes\n<b>\n</b>\n');
        expect(consoleFileName(ACC, new Date(2026, 9, 16, 15, 21, 19))).toBe('another-im-xml-ann@another.im-20261016-152119.txt');
        expect(consoleFileName('a b/c@h', new Date(2026, 0, 2, 3, 4, 5))).toBe('another-im-xml-a_b_c@h-20260102-030405.txt');
        expect(consoleFileName('', new Date(2026, 0, 2, 3, 4, 5))).toBe('another-im-xml-20260102-030405.txt');
    });

    it('takes the focus when it opens: its filter, not the menu it was opened from', async () => {
        const { backend } = await fakeBackend();
        const store = new Store(backend);
        const menu = document.createElement('button');
        document.body.appendChild(menu);
        menu.focus();
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.activeElement).toBe(el.shadowRoot!.querySelector('.filter'));
        el.remove();
        menu.remove();
    });

    it('saves what the list shows through the store, the filter applied, and says where it went', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-xml-console') as AimXmlConsole;
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('account', 'xml_console', { enabled: 1 });
        await flush();
        const root = el.shadowRoot!;
        const save = root.querySelector<HTMLButtonElement>('.save')!;
        // Nothing to save yet.
        expect(save.disabled).toBe(true);
        const ts = Date.now() * 1000;
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'in', xml: "<message from='mira@another.im'/>", bytes: 30, ts });
        transport.event('account', 'XmlConsole', { acc: ACC, dir: 'out', xml: '<r/>', bytes: 4, ts });
        await Promise.resolve();
        await el.updateComplete;
        expect(save.disabled).toBe(false);
        const filter = root.querySelector<HTMLInputElement>('.filter')!;
        filter.value = 'mira';
        filter.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const saved = vi.spyOn(store, 'saveBytes').mockResolvedValue('/home/ann/Downloads/x.txt');
        const toast = vi.spyOn(store.ui, 'toast').mockImplementation(() => {});
        save.click();
        await flush();
        expect(saved).toHaveBeenCalledTimes(1);
        const [name, bytes, mime] = saved.mock.calls[0]!;
        expect(name).toMatch(/^another-im-xml-ann@another\.im-\d{8}-\d{6}\.txt$/);
        expect(mime).toBe('text/plain');
        const text = new TextDecoder().decode(bytes);
        expect(text).toContain("<message from='mira@another.im'/>");
        expect(text).not.toContain('<r/>');
        expect(text).toMatch(/^# \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} <-- 30 bytes\n/);
        expect(toast).toHaveBeenCalledWith('Saved to /home/ann/Downloads/x.txt.', 5000);

        // A dialog the reader closed is not worth a word; a failure is.
        saved.mockRejectedValueOnce(new Error('cancelled'));
        save.click();
        await flush();
        expect(toast).toHaveBeenCalledTimes(1);
        saved.mockRejectedValueOnce(new Error('disk full'));
        save.click();
        await flush();
        expect(toast).toHaveBeenLastCalledWith('Could not save the file.', 5000);
        el.remove();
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
