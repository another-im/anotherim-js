// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockServerInfo } from '../src/protocol/mock/server-info.js';
import type { ServerInfo } from '../src/protocol/generated/api.js';
import { serverInfoText } from '../src/views/sheets/server-info.js';
import '../src/views/sheets/server-info.js';
import { overlaysFor, rig, sheetEl, until, type Rig } from './views2-cov-helpers.js';

/*
 * Connection info for connections the mock's does not show: stream
 * management enabled but not resumed, or off; the endpoint found by
 * host-meta, set by hand, or not said; no HTTP upload; and a server whose
 * info cannot be read.
 */

type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

function variant(r: Rig, conn: Partial<ServerInfo['connection']>, over: Partial<ServerInfo> = {}): ServerInfo {
    const info = mockServerInfo(r.acc);
    return { ...info, ...over, connection: { ...info.connection, ...conn } };
}

async function page(r: Rig, info: ServerInfo | Error) {
    if (info instanceof Error) vi.spyOn(r.store.api, 'accountServerInfo').mockRejectedValue(info);
    else vi.spyOn(r.store.api, 'accountServerInfo').mockResolvedValue(info);
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('server-info', { acc: r.acc });
    const el = await sheetEl<Shadowed>(overlays, 'aim-server-info');
    await until(() => !!el.shadowRoot!.querySelector('.card, .failed'));
    await el.updateComplete;
    return el.shadowRoot!;
}

const value = (root: ShadowRoot, cls: string) => root.querySelector(`.${cls}`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

describe('the connection info page', () => {
    it('says stream management is on without a resume, and the endpoint came from host-meta', async () => {
        const r = await rig();
        const info = variant(r, { sm: 'enabled', endpoint_source: 'host-meta' });
        const root = await page(r, info);
        expect(value(root, 'sm')).toContain('Enabled');
        expect(value(root, 'endpoint-source')).toContain('host-meta (XEP-0156)');
        const text = serverInfoText(r.acc, info);
        expect(text).toContain('Stream management: Enabled');
        expect(text).toContain('Endpoint found by: host-meta (XEP-0156)');
        await r.stop();
    });

    it('says stream management is off, names no endpoint source when there is none, and no upload service', async () => {
        const r = await rig();
        const info = variant(r, { sm: '', endpoint_source: '' }, { http_upload: undefined as never });
        const root = await page(r, info);
        expect(value(root, 'sm')).toContain('Off');
        expect(root.querySelector('.endpoint-source')).toBeNull();
        expect(root.querySelector('.card.upload')!.textContent).toContain('Not offered by this server');
        await r.stop();
    });

    it('words an endpoint set in the account, and one found some other way as it was told', async () => {
        const r = await rig();
        expect(serverInfoText(r.acc, variant(r, { endpoint_source: 'manual' }))).toContain('Endpoint found by: Set in the account');
        expect(serverInfoText(r.acc, variant(r, { endpoint_source: 'dns-txt' }))).toContain('Endpoint found by: dns-txt');
        await r.stop();
    });

    it("says why when the server's info cannot be read", async () => {
        const r = await rig();
        const root = await page(r, new Error('not connected'));
        expect(root.querySelector('.failed')!.textContent).toBe('not connected');
        await r.stop();
    });
});
