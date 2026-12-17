// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { Colors } from '../src/state/colors.js';
import { AimAvatar } from '../src/views/avatar.js';
import { discHue, nickOf, useTints } from '../src/views/tint.js';
import { fakeBackend, flush } from './fake-transport.js';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const colors = new Colors(new TackyApi(backend));
    return { transport, colors };
}

/** Let the queued microtask send the batch. */
const tick = () => new Promise<void>((r) => queueMicrotask(r));

describe('Colors', () => {
    it("answers '' first and asks tacky for every key read in one turn, once", async () => {
        const { transport, colors } = await setup();
        expect(colors.jid('Juliet@Capulet.LIT/balcony')).toBe('');
        expect(colors.jid('romeo@montague.lit')).toBe('');
        expect(colors.nick('Romeo')).toBe('');
        expect(colors.jid('romeo@montague.lit')).toBe(''); // a second read, no second ask
        await tick();
        const calls = transport.calls('color', 'batch');
        expect(calls).toHaveLength(1);
        expect(calls[0]?.[0]).toEqual({
            jids: ['Juliet@Capulet.LIT/balcony', 'romeo@montague.lit'],
            nicks: ['Romeo'],
        });
        expect(colors.pending).toBe(3);
    });

    it('files the answers under what it asked with and tells its listeners', async () => {
        const { transport, colors } = await setup();
        let changes = 0;
        colors.subscribe(() => changes++);
        colors.jid('Juliet@Capulet.LIT/balcony');
        colors.nick('Romeo');
        await tick();
        transport.answer('color', 'batch', { 'Juliet@Capulet.LIT/balcony': '#008392', Romeo: '#dd00af' });
        await flush();
        expect(colors.jid('Juliet@Capulet.LIT/balcony')).toBe('#008392');
        expect(colors.nick('Romeo')).toBe('#dd00af');
        expect(changes).toBe(1);
        expect(colors.pending).toBe(0);
        // Known now: no further ask.
        colors.nick('Romeo');
        await tick();
        expect(transport.calls('color', 'batch')).toHaveLength(1);
    });

    it('keeps a nick and a JID of the same text apart', async () => {
        const { transport, colors } = await setup();
        colors.jid('romeo');
        colors.nick('romeo');
        await tick();
        expect(transport.calls('color', 'batch')[0]?.[0]).toEqual({ jids: ['romeo'], nicks: ['romeo'] });
    });

    it('forgets a failed batch so the next read asks again', async () => {
        const { transport, colors } = await setup();
        colors.jid('a@x');
        await tick();
        transport.fail('color', 'batch', 'no such module');
        await flush();
        expect(colors.pending).toBe(0);
        colors.jid('a@x');
        await tick();
        expect(transport.calls('color', 'batch')).toHaveLength(2);
    });

    it('reads nothing for an empty key', async () => {
        const { transport, colors } = await setup();
        expect(colors.jid('')).toBe('');
        expect(colors.nick('')).toBe('');
        await tick();
        expect(transport.calls('color', 'batch')).toHaveLength(0);
    });
});

describe('nickOf', () => {
    it('is the resource of a room sender and nothing for a bare JID', () => {
        expect(nickOf('room@conf.x/Romeo')).toBe('Romeo');
        expect(nickOf('romeo@montague.lit')).toBe('');
        expect(nickOf('')).toBe('');
    });
});

describe('<aim-avatar> tint', () => {
    it("draws the initial on the JID's colour once it lands, the nick's in a room", async () => {
        const { transport, colors } = await setup();
        useTints(colors);
        try {
            const el = new AimAvatar();
            el.jid = 'romeo@montague.lit';
            el.name = 'Romeo';
            document.body.append(el);
            await el.updateComplete;
            const shape = () => el.shadowRoot!.querySelector<HTMLElement>('.shape')!;
            expect(shape().textContent?.trim()).toBe('R');
            expect(shape().style.getPropertyValue('--tint')).toBe('');
            await tick();
            transport.answer('color', 'batch', { 'romeo@montague.lit': '#b11c00' });
            await flush();
            await el.updateComplete;
            expect(shape().style.getPropertyValue('--tint')).toBe('#b11c00');
            // Drawn in its hue at the design's muted saturation and lightness (the 2026-12-14 mockup).
            expect(shape().style.getPropertyValue('--tint-hue')).toBe('9');
            expect(shape().classList.contains('shape--hued')).toBe(true);

            el.nick = 'Romeo';
            await el.updateComplete;
            await tick();
            expect(transport.calls('color', 'batch')[1]?.[0]).toEqual({ jids: [], nicks: ['Romeo'] });
            transport.answer('color', 'batch', { Romeo: '#dd00af' });
            await flush();
            await el.updateComplete;
            expect(shape().style.getPropertyValue('--tint')).toBe('#dd00af');
            el.remove();
        } finally {
            useTints(null);
        }
    });
});

describe('a batch of colours redraws only who waits for one of them', () => {
    it('leaves the avatars already coloured, and those still waiting for another batch, alone (2026-12-17)', async () => {
        const { transport, colors } = await setup();
        useTints(colors);
        try {
            const mk = (jid: string) => {
                const el = new AimAvatar();
                el.jid = jid;
                el.name = jid;
                document.body.append(el);
                return el;
            };
            const updates = { a: 0, b: 0 };
            const count = (el: AimAvatar, k: 'a' | 'b') => {
                const u = el.requestUpdate.bind(el);
                el.requestUpdate = ((...args: Parameters<typeof u>) => {
                    if (args.length === 0) updates[k]++;
                    return u(...args);
                }) as typeof el.requestUpdate;
            };
            // Two batches on their way: a's, then b's.
            const a = mk('a@x');
            await a.updateComplete;
            await tick();
            const b = mk('b@x');
            await b.updateComplete;
            await tick();
            count(a, 'a');
            count(b, 'b');
            const [first, second] = transport.calls('color', 'batch');
            // b's lands first: b redraws, a (waiting for the other batch) does not.
            transport.deliver(['result', second![1]!, { 'b@x': '#00b11c' }]);
            await flush();
            expect(updates).toEqual({ a: 0, b: 1 });
            await b.updateComplete;
            // a's lands: a redraws, b (coloured already) does not.
            transport.deliver(['result', first![1]!, { 'a@x': '#b11c00' }]);
            await flush();
            expect(updates).toEqual({ a: 1, b: 1 });
            for (const el of [a, b]) el.remove();
        } finally {
            useTints(null);
        }
    });
});

describe('discHue', () => {
    it("is a colour's HSL hue in whole degrees, none for a grey or anything but #rrggbb", () => {
        expect(discHue('#ff0000')).toBe('0');
        expect(discHue('#00ff00')).toBe('120');
        expect(discHue('#0000ff')).toBe('240');
        expect(discHue('#dd00af')).toBe('312');
        expect(discHue('#808080')).toBe('');
        expect(discHue('red')).toBe('');
        expect(discHue('')).toBe('');
    });
});
