// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { consoleSink, forwardConsole, restoreConsole } from '../src/console-sink.js';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { anonymousLines } from '../src/state/report.js';
import { Store } from '../src/state/store.js';
import { XmlConsole, consoleText } from '../src/state/xml-console.js';
import { backendNotices } from '../src/state/notices.js';
import '../src/views/backend-notice.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import '../src/views/sheets/log-view.js';
import { WAIT } from './timing.js';

/*
 * No backup code in anything of the page's a person can open, copy or send:
 * the notice, the console, the log's view, its copy, its file, the report.
 */

const CODE = 'K7QM-2VXH-9TRB-4WNE-L3ZC-8DPY';
const FIRST = 'K7QM';
const TRACE = `connection refused\n    while executing\n"Handler ${CODE} {} {}"\n    invoked from within\n"x Handler K7QM-2VXH-9TRB-4W..."`;

class Wire extends MockTransport {
    #onFrame?: (f: InboundFrame) => void;
    override start(onFrame: (f: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        return super.start(onFrame);
    }
    event(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#onFrame!(['event', module, name, args]);
    }
}

async function aStore() {
    const transport = new Wire({ autoScript: false, accounts: ['ann@another.im'] });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { store, transport, backend };
}

afterEach(() => {
    restoreConsole();
    vi.restoreAllMocks();
    mockHandler('log.read', () => ({ text: '', truncated: false, path: '' }));
    document.body.replaceChildren();
});

describe('a backup code in a text that may be handed on', () => {
    it.each(['Background', 'MethodError'])('is in no part of the page after <%s>', async (name) => {
        // The log as a file: what the page writes, after a line an earlier version left.
        const log = [`[2026-12-24 12:00:00.000 error] ::bgerror: ${TRACE}`];
        mockHandler('log.write', (args) => void log.push(`[2026-12-24 12:00:01.000 ${args.level}] ::${args.obj}: ${args.text}`));
        mockHandler('log.read', () => ({ text: log.join('\n'), truncated: false, path: '/c/tacky.log' }));
        const said: string[] = [];
        for (const m of ['debug', 'info', 'log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void said.push(a.map(String).join(' ')));
        const { store, transport, backend } = await aStore();
        forwardConsole();
        consoleSink((level, text) => store.api.logWrite(level, text, 'frontend.console'));
        const seen: unknown[] = [];
        backend.on(null, null, (args) => void seen.push(args));

        // The notice, and any other listener.
        const notice = document.createElement('aim-backend-notice') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        notice.store = store;
        document.body.append(notice);
        transport.event('error', name, { message: `stopped at ${CODE}`, errorinfo: TRACE, context: [CODE] });
        await notice.updateComplete;
        expect(notice.shadowRoot!.querySelector('button')!.textContent!.trim().length).toBeGreaterThan(0);
        expect(notice.shadowRoot!.textContent).not.toContain(FIRST);
        expect(JSON.stringify(seen)).toContain('Handler');
        expect(JSON.stringify(seen)).not.toContain(FIRST);
        backendNotices(store).report(`stopped at ${CODE}`, true);
        expect(backendNotices(store).message).toBe('stopped at [code]');

        // The console, and what goes from it into the log.
        console.error('anotherim: failed', new Error(`ox restore ${CODE}`));
        store.api.logWrite('warning', `ox sync: ${CODE}`);
        await vi.waitFor(() => expect(log.length).toBeGreaterThan(2), WAIT);
        expect(log.slice(1).join('\n')).not.toContain(FIRST);
        expect(said.filter((l) => l.includes('the backend reported')).join()).toContain('stopped at [code]');

        // The log's view, its copy and its file.
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        const host = document.createElement('div');
        document.body.append(host);
        render(sheetRenderer('log-view')!({}, { store, close: () => undefined, id: 1 }), host);
        const view = host.firstElementChild!.shadowRoot!;
        await vi.waitFor(() => expect(view.querySelector('pre')).not.toBeNull(), WAIT);
        expect(view.querySelector('pre')!.textContent).toContain('"Handler [code] {} {}');
        expect(view.querySelector('pre')!.textContent).not.toContain(FIRST);
        view.querySelector<HTMLButtonElement>('button.copy')!.click();
        expect(copy.mock.calls[0]![0]).toContain('[code]');
        expect(copy.mock.calls[0]![0]).not.toContain(FIRST);
        expect((await store.api.logRead(100000)).text).not.toContain(FIRST);

        // The report, from the file as it is on the disk.
        async function* files() {
            yield log.join('\n');
        }
        const report = await anonymousLines(files(), { accounts: [], rooms: [], jids: [], names: [] }, '');
        expect(report.lines.join('\n')).toContain('while executing');
        for (const part of CODE.split('-')) expect(report.lines.join('\n')).not.toContain(part);
        await backend.stop();
    });

    it('is not in a refusal’s words, nor in the last ones of a backend that stopped', async () => {
        expect(new BackendError('ox', 'restore', `bad ${CODE}`).message).toBe('ox.restore: bad [code]');
        const { store, transport } = await aStore();
        transport.event('backend', 'Dead', { error: `ox: ${CODE}` });
        expect(backendNotices(store).message).toContain('ox: [code]');
        expect(store.backend.closedReason).toBe('ox: [code]');
    });

    it('is not in the XML console, nor in what is saved of it', async () => {
        let live!: (e: never) => void;
        const xml = (c: string) => `<message><body>${c}</body></message>`;
        const c = new XmlConsole(
            {
                onXmlConsole: (_acc, fn) => ((live = fn as never), () => undefined),
                accountXmlConsole: async (_acc, enabled) => ({ enabled, backlog: enabled ? [{ dir: 'in', ts: 1, bytes: 60, xml: xml(CODE) }] : [] }) as never,
            },
            'ann@another.im',
        );
        await c.open();
        live({ dir: 'out', ts: 2, bytes: 60, xml: xml(CODE) } as never);
        expect(c.entries.map((e) => e.xml)).toEqual([xml('[code]'), xml('[code]')]);
        expect(consoleText(c.entries)).not.toContain(FIRST);
    });
});
