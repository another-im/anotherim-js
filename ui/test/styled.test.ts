// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message, StyledBlock, StyledRun } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { styled, styledRun } from '../src/views/styled.js';
import { forgetTheme } from '../src/state/theme.js';
import '../src/views/features.js';
import '../src/views/message-row.js';
import '../src/views/overlays.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * The renderer of tacky's XEP-0393 tree (`views/styled.ts`), the row that
 * chooses between it and the plain body, and the preference that turns it
 * off. The trees here are what `styling.tcl` emits for the same text; its
 * own suite (another-tacky/tests/taco/test_styling.tcl) is where the parser
 * is proven, so nothing here parses.
 */

const run = (text: string, styles: StyledRun['styles'] = [], marker = false): StyledRun => ({ text, styles, marker });

/** The three runs of one span: marker, text, marker. */
function span(ch: string, style: StyledRun['styles'][number], text: string, over: StyledRun['styles'] = []): StyledRun[] {
    const styles = [...over, style];
    return [run(ch, styles, true), run(text, styles), run(ch, styles, true)];
}

function draw(blocks: StyledBlock[]): HTMLElement {
    const host = document.createElement('div');
    render(styled(blocks), host);
    return host;
}

function drawRun(r: StyledRun): HTMLElement {
    const host = document.createElement('div');
    render(styledRun(r), host);
    return host;
}

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function row(over: Partial<Message>): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'hello' },
        ...over,
    };
}

/** `*strong span*` as tacky parses it, the body as sent beside it. */
const STRONG: Partial<Message> = {
    content: { type: 'text', body: '*strong span*' },
    styled: [{ kind: 'plain', runs: span('*', 'bold', 'strong span') }],
};

describe('styledRun', () => {
    it('draws plain text bare and each style as its class', () => {
        expect(drawRun(run('just text')).querySelector('span')).toBeNull();
        expect(drawRun(run('just text')).textContent).toBe('just text');
        expect(drawRun(run('b', ['bold'])).querySelector('span')!.className).toBe('s-bold');
        expect(drawRun(run('i', ['italic'])).querySelector('span')!.className).toBe('s-italic');
        expect(drawRun(run('s', ['strike'])).querySelector('span')!.className).toBe('s-strike');
        expect(drawRun(run('m', ['mono'])).querySelector('span')!.className).toBe('s-mono');
    });

    it('accumulates the classes of nested spans, outermost first', () => {
        const el = drawRun(run('both', ['bold', 'italic'])).querySelector('span')!;
        expect(el.className).toBe('s-bold s-italic');
        expect(el.textContent).toBe('both');
    });

    it('keeps a directive visible, dimmed by the marker class, with the span it belongs to', () => {
        const el = drawRun(run('*', ['bold'], true)).querySelector('span')!;
        expect(el.className).toBe('s-bold marker');
        expect(el.textContent).toBe('*');
    });

    it('ignores a style it does not know rather than dropping the text', () => {
        const el = drawRun({ text: 'x', styles: ['sparkle' as 'bold'], marker: false });
        expect(el.textContent).toBe('x');
        expect(el.querySelector('span')).toBeNull();
    });
});

describe('styled', () => {
    it('draws one line per plain block, and an empty block as an empty line', () => {
        const host = draw([
            { kind: 'plain', runs: [run('one')] },
            { kind: 'plain', runs: [] },
            { kind: 'plain', runs: [run('three')] },
        ]);
        const lines = [...host.querySelectorAll('.line')];
        expect(lines.map((l) => l.textContent)).toEqual(['one', '', 'three']);
    });

    it('draws the XEP’s "This is *`monospace and bold`*" with the mono span inside the strong one', () => {
        const host = draw([
            {
                kind: 'plain',
                runs: [
                    run('This is '),
                    run('*', ['bold'], true),
                    ...span('`', 'mono', 'monospace and bold', ['bold']),
                    run('*', ['bold'], true),
                ],
            },
        ]);
        const spans = [...host.querySelectorAll('span')].map((s) => [s.className, s.textContent]);
        expect(spans).toEqual([
            ['s-bold marker', '*'],
            ['s-bold s-mono marker', '`'],
            ['s-bold s-mono', 'monospace and bold'],
            ['s-bold s-mono marker', '`'],
            ['s-bold marker', '*'],
        ]);
        expect(host.textContent).toBe('This is *`monospace and bold`*');
    });

    it('draws a preformatted block in a frame with the language as a label and no fences', () => {
        const host = draw([{ kind: 'pre', text: '(println "Hello, world!")', lang: 'clojure', fence: true }]);
        const pre = host.querySelector('pre.pre')!;
        expect(pre.querySelector('.lang')!.textContent).toBe('clojure');
        expect(pre.querySelector('code')!.textContent).toBe('(println "Hello, world!")');
        expect(pre.textContent).not.toContain('```');
    });

    it('draws a block with no language without the label', () => {
        const host = draw([{ kind: 'pre', text: 'x', lang: '', fence: true }]);
        expect(host.querySelector('.lang')).toBeNull();
        expect(host.querySelector('code')!.textContent).toBe('x');
    });

    it('draws a quotation as a blockquote and nests one inside another', () => {
        const host = draw([
            {
                kind: 'quote',
                depth: 1,
                blocks: [
                    { kind: 'quote', depth: 2, blocks: [{ kind: 'plain', runs: [run('That that is, is.')] }] },
                    { kind: 'plain', runs: [run('Said the old hermit of Prague.')] },
                ],
            },
            { kind: 'plain', runs: [run('Who?')] },
        ]);
        const outer = host.querySelector('blockquote.bq')!;
        expect(outer.getAttribute('data-depth')).toBe('1');
        const inner = outer.querySelector('blockquote.bq')!;
        expect(inner.getAttribute('data-depth')).toBe('2');
        expect(inner.textContent).toBe('That that is, is.');
        expect(outer.querySelectorAll('.line').length).toBe(2);
        // The markers are the rule, not text: nothing here says ">".
        expect(host.textContent).not.toContain('>');
        expect(host.querySelectorAll(':scope > .line').length).toBe(1);
    });

    it('parses nothing itself: the runs are drawn as given, directives and all', () => {
        const host = draw([{ kind: 'plain', runs: [run('*not bold *')] }]);
        expect(host.querySelector('span')).toBeNull();
        expect(host.textContent).toBe('*not bold *');
    });
});

describe('<aim-message-row> with a styled body', () => {
    afterEach(() => document.body.replaceChildren());

    it('draws the tree when the row has one, directives dimmed and kept', async () => {
        const el = await mount(document.createElement('aim-message-row') as AimMessageRow);
        el.message = row(STRONG);
        await el.updateComplete;
        const body = el.shadowRoot!.querySelector('.body')!;
        expect(body.classList.contains('body--styled')).toBe(true);
        expect(body.querySelector('.s-bold:not(.marker)')!.textContent).toBe('strong span');
        expect([...body.querySelectorAll('.marker')].map((m) => m.textContent)).toEqual(['*', '*']);
        expect(body.textContent).toBe('*strong span*');
    });

    it('draws the plain body as before when the row has no tree', async () => {
        const el = await mount(document.createElement('aim-message-row') as AimMessageRow);
        el.message = row({ content: { type: 'text', body: 'say it loud' } });
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body--styled')).toBeNull();
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('say it loud');
        expect(el.shadowRoot!.querySelector('.body span')).toBeNull();
    });

    it('draws the plain body with the preference off', async () => {
        const el = await mount(document.createElement('aim-message-row') as AimMessageRow);
        el.message = row(STRONG);
        el.plain = true;
        await el.updateComplete;
        const body = el.shadowRoot!.querySelector('.body')!;
        expect(body.classList.contains('body--styled')).toBe(false);
        expect(body.querySelector('.marker')).toBeNull();
        expect(body.querySelector('span')).toBeNull();
        expect(body.textContent).toBe('*strong span*');
    });

    it('draws a marked row as the washed body it indexes, even when it has a tree', async () => {
        const el = await mount(document.createElement('aim-message-row') as AimMessageRow);
        el.message = row(STRONG);
        el.marks = [{ offset: 1, length: 6 }];
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.body--styled')).toBeNull();
        expect(el.shadowRoot!.querySelector('.m-match')!.textContent).toBe('strong');
        expect(el.shadowRoot!.querySelector('.body')!.textContent).toBe('*strong span*');
    });

    it('draws the mock history’s styled rows: a span line, a pre block, a nested quote', async () => {
        const rows = HISTORY['pavel@another.im']!.filter((m) => m.styled);
        expect(rows.length).toBe(3);
        for (const m of rows) {
            const el = await mount(document.createElement('aim-message-row') as AimMessageRow);
            el.message = m;
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.body--styled')).not.toBeNull();
        }
        const bodies = [...document.querySelectorAll('aim-message-row')].map((r) => r.shadowRoot!.querySelector('.body')!);
        expect(bodies[0]!.querySelector('.s-strike:not(.marker)')!.textContent).toBe('struck');
        expect(bodies[1]!.querySelector('pre.pre .lang')!.textContent).toBe('tcl');
        expect(bodies[2]!.querySelector('.bq .bq')!.textContent).toBe('Did the archive relink?');
    });
});

describe('the "Render message styling" preference', () => {
    afterEach(() => {
        forgetTheme();
        document.body.replaceChildren();
    });

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it("sits in Appearance and chats' Interface card as Text formatting, is on by default, and writes message_styling when flipped", async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        await wait(30);
        // One page per category since 2026-10-05: straight to the one this looks at.
        // How text looks: Appearance since 2026-11-22, its Messages card since 2026-11-29.
        store.ui.open('preferences', { section: 'appearance' });
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const toggle = () => root.querySelector<HTMLButtonElement>('.card.appearance .message-styling')!;
        expect(toggle().closest('.card')!.getAttribute('aria-label')).toBe('Interface');
        expect(toggle().closest('.row')!.querySelector('.title')!.textContent).toBe('Text formatting');
        expect(toggle().getAttribute('role')).toBe('switch');
        expect(toggle().getAttribute('aria-checked')).toBe('true');
        toggle().click();
        await wait(20);
        await el.updateComplete;
        expect(await store.api.settingGet('message_styling')).toBe('0');
        expect(toggle().getAttribute('aria-checked')).toBe('false');
        expect(store.settings.get('message_styling', '1')).toBe('0');
        await backend.stop();
    });
});
