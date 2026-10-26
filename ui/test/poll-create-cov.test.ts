// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { POLL_LIMITS, pollReady } from '../src/views/sheets/poll-create.js';
import type { AimPollCreate } from '../src/views/sheets/poll-create.js';
import { calls, overlaysFor, rig, sheetEl, shadow, tick, type, until } from './views2-cov-helpers.js';

/*
 * The attach menu's Poll sheet: a question, two to twelve options, Several
 * answers, Anonymous in a gateway's chat, and Send through polls send.
 */

const PAVEL = 'pavel@another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a poll ready to send', () => {
    it('needs a question and two filled options, each within its length', () => {
        expect(pollReady('Lunch?', ['Pizza', 'Ramen'])).toBe(true);
        expect(pollReady('  ', ['Pizza', 'Ramen'])).toBe(false);
        expect(pollReady('Lunch?', ['Pizza', '  '])).toBe(false);
        expect(pollReady('Lunch?', ['Pizza', '', 'Ramen'])).toBe(true);
        expect(pollReady('x'.repeat(POLL_LIMITS.question + 1), ['a', 'b'])).toBe(false);
        expect(pollReady('Lunch?', ['a', 'b'.repeat(POLL_LIMITS.option + 1)])).toBe(false);
        expect(pollReady('Lunch?', Array.from({ length: POLL_LIMITS.max + 1 }, (_, i) => `o${i}`))).toBe(false);
    });
});

async function opened(props: Record<string, unknown> = {}) {
    const r = await rig();
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('poll-create', { jid: PAVEL, ...props });
    const el = await sheetEl<AimPollCreate>(overlays, 'aim-poll-create');
    const root = await shadow(el);
    const send = () => root.querySelector('button.send') as HTMLButtonElement;
    const options = () => [...root.querySelectorAll<HTMLInputElement>('input.option-text')];
    return { r, el, root, send, options };
}

describe('the New poll sheet', () => {
    it('Send waits for a question and two options, then sends the poll and closes', async () => {
        const { r, el, root, send, options } = await opened();
        expect(el.acc).toBe(r.acc);
        expect(send().disabled).toBe(true);
        expect(options().length).toBe(2);
        // No Remove at two, and no Anonymous outside a gateway.
        expect(root.querySelector('button.remove')).toBeNull();
        expect(root.querySelector('input.anonymous')).toBeNull();
        type(root.querySelector('input.question'), ' Lunch? ');
        await el.updateComplete;
        expect(send().disabled).toBe(true);
        type(options()[0], ' Pizza ');
        type(options()[1], 'Ramen');
        await el.updateComplete;
        expect(send().disabled).toBe(false);
        const multiple = root.querySelector('input.multiple') as HTMLInputElement;
        multiple.checked = true;
        multiple.dispatchEvent(new Event('change'));
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(calls(r, 'polls', 'send')[0]!.a).toEqual({ acc: r.acc, jid: PAVEL, question: 'Lunch?', options: ['Pizza', 'Ramen'], multiple: 1 });
        await r.stop();
    });

    it('adds options up to twelve, focusing the new one, and removes any above two', async () => {
        const { r, el, root, options } = await opened();
        const add = () => root.querySelector('button.add-option') as HTMLButtonElement | null;
        add()!.click();
        await el.updateComplete;
        await tick();
        expect(options().length).toBe(3);
        expect(root.activeElement).toBe(options()[2]);
        expect(options()[2]!.getAttribute('aria-label')).toBe('Option 3');
        type(options()[0], 'one');
        type(options()[1], 'two');
        type(options()[2], 'three');
        await el.updateComplete;
        // Remove the first: the rest move up, with their words.
        (root.querySelectorAll('button.remove')[0] as HTMLButtonElement).click();
        await el.updateComplete;
        expect(options().map((o) => o.value)).toEqual(['two', 'three']);
        expect(root.querySelector('button.remove')).toBeNull();
        for (let i = 2; i < POLL_LIMITS.max; i++) {
            add()!.click();
            await el.updateComplete;
        }
        expect(options().length).toBe(POLL_LIMITS.max);
        expect(add()).toBeNull();
        await r.stop();
    });

    it("in a gateway's chat offers Anonymous, sent only when ticked", async () => {
        const { r, el, root, options } = await opened({ gateway: true });
        type(root.querySelector('input.question'), 'Where?');
        type(options()[0], 'Here');
        type(options()[1], 'There');
        const anon = root.querySelector('input.anonymous') as HTMLInputElement;
        expect(anon).not.toBeNull();
        anon.checked = true;
        anon.dispatchEvent(new Event('change'));
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(calls(r, 'polls', 'send')[0]!.a).toMatchObject({ question: 'Where?', multiple: 0, anonymous: 1 });
        await r.stop();
    });

    it('a refused send stays open with the reason; an unready form sends nothing; Cancel closes', async () => {
        const { r, el, root, options } = await opened();
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await tick(5);
        expect(calls(r, 'polls', 'send')).toEqual([]);
        const request = r.backend.request.bind(r.backend);
        r.backend.request = ((m: string, n: string, a?: never) =>
            m === 'polls' && n === 'send' ? Promise.reject(new Error('no polls here')) : request(m, n, a)) as typeof r.backend.request;
        type(root.querySelector('input.question'), 'Q');
        type(options()[0], 'a');
        type(options()[1], 'b');
        await el.updateComplete;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('[role=alert]')!.textContent).toBe('no polls here');
        expect(r.store.ui.state.sheets.length).toBe(1);
        (root.querySelector('button.btn--quiet') as HTMLButtonElement).click();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });
});
