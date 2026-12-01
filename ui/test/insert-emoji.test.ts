// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Store } from '../src/state/store.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import { focusedField, insertEmoji, installInsertEmoji, INSERT_EMOJI_EVENT } from '../src/views/insert-emoji.js';

/*
 * The text field menu's Insert Emoji (the Linux shell's entry in place of
 * WebKitGTK's): a chat composer's Media sheet on Emoji, any other field
 * the picker in a sheet of its own, the pick typed in where the caret was.
 */

type Open = Mock<(kind: string, props: Record<string, unknown>) => void>;

function fakeStore(): { store: Store; open: Open } {
    const open: Open = vi.fn();
    return { store: { ui: { open } } as unknown as Store, open };
}

async function composer(init: Partial<AimComposer> = {}): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, init);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const area = (c: AimComposer) => c.shadowRoot!.querySelector('textarea')!;

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the field menu’s Insert Emoji', () => {
    it('opens a chat composer’s Media sheet on Emoji, and no sheet of its own', async () => {
        const c = await composer({ media: true });
        area(c).focus();
        const media = vi.fn();
        c.addEventListener('media', (e) => media((e as CustomEvent).detail));
        const { store, open } = fakeStore();
        insertEmoji(store);
        expect(media).toHaveBeenCalledWith({ tab: 'emoji' });
        expect(open).not.toHaveBeenCalled();
    });

    it('gives a composer without the sheet the picker, the pick into its field', async () => {
        const c = await composer({ media: false });
        const el = area(c);
        el.focus();
        el.value = 'hi there';
        el.setSelectionRange(3, 8);
        const { store, open } = fakeStore();
        insertEmoji(store);
        expect(open).toHaveBeenCalledWith('emoji-insert', expect.objectContaining({ insert: expect.any(Function) }));
        (open.mock.calls[0][1].insert as (e: string) => void)('🙂');
        expect(el.value).toBe('hi 🙂');
    });

    it('types the pick over another field’s selection', () => {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.value = 'find cats';
        input.focus();
        input.setSelectionRange(5, 9);
        const seen = vi.fn();
        input.addEventListener('input', seen);
        const { store, open } = fakeStore();
        insertEmoji(store);
        (open.mock.calls[0][1].insert as (e: string) => void)('🐈');
        expect(input.value).toBe('find 🐈');
        expect(seen).toHaveBeenCalled();
    });

    it('does nothing without a field to type into', () => {
        const button = document.createElement('button');
        document.body.appendChild(button);
        button.focus();
        const ro = document.createElement('textarea');
        ro.readOnly = true;
        document.body.appendChild(ro);
        const { store, open } = fakeStore();
        insertEmoji(store);
        ro.focus();
        expect(focusedField()).toBeNull();
        insertEmoji(store);
        expect(open).not.toHaveBeenCalled();
    });

    it('is heard on the shell’s event, this window’s own', async () => {
        const input = document.createElement('input');
        document.body.appendChild(input);
        input.focus();
        let fire = () => {};
        const on = vi.fn((_: string, fn: () => void) => ((fire = fn), Promise.resolve()));
        const { store, open } = fakeStore();
        installInsertEmoji(store, async () => on);
        await vi.waitFor(() => expect(on).toHaveBeenCalledWith(INSERT_EMOJI_EVENT, expect.any(Function)));
        fire();
        expect(open).toHaveBeenCalledWith('emoji-insert', expect.anything());
    });

    it('stays quiet where the shell cannot be listened to', async () => {
        const { store, open } = fakeStore();
        installInsertEmoji(store, () => Promise.reject(new Error('no shell')));
        await Promise.resolve();
        expect(open).not.toHaveBeenCalled();
    });
});
