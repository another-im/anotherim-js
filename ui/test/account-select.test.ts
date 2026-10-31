// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { MenuSpec } from '../src/state/ui.js';
import '../src/views/account-select.js';
import type { AimAccountSelect } from '../src/views/account-select.js';

const ACC = 'ann@another.im';
const BOB = 'bob@example.org';

async function aStore(accounts: string[]) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return store;
}

async function drawn(accounts: string[], value = ACC) {
    const store = await aStore(accounts);
    let spec: MenuSpec | null = null;
    vi.spyOn(store.ui, 'menu').mockImplementation((s) => void (spec = s as MenuSpec));
    const el = document.createElement('aim-account-select') as AimAccountSelect;
    el.store = store;
    el.value = value;
    const picked: string[] = [];
    el.addEventListener('change', (e) => picked.push((e as CustomEvent<string>).detail));
    document.body.appendChild(el);
    await el.updateComplete;
    return { store, el, root: el.shadowRoot!, menu: () => spec, picked };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the account selector (the user, 2026-10-31: "a dropdown row in the header")', () => {
    it('draws nothing with one account', async () => {
        const { el, root } = await drawn([ACC]);
        expect(root.querySelector('button')).toBeNull();
        // Hidden, so the header keeps no empty box.
        expect(el.hidden).toBe(true);
    });

    it('is one compact button with more: a 24px picture, the account named as the chat list header names it, a chevron', async () => {
        const { el, root } = await drawn([ACC, BOB]);
        expect(el.hidden).toBe(false);
        const b = root.querySelector<HTMLButtonElement>('button.account-select')!;
        expect(b).not.toBeNull();
        expect(b.getAttribute('aria-haspopup')).toBe('menu');
        expect(b.dataset.acc).toBe(ACC);
        expect(b.title).toBe(ACC);
        expect(b.querySelector('.sr-only')!.textContent).toBe('Account');
        expect(b.querySelector('.name')!.textContent).toBe('ann');
        expect(b.querySelector('aim-avatar')!.getAttribute('style')).toContain('--size:24px');
        expect(b.querySelector('.chev [data-icon=keyboardArrowDown], .chev svg')).not.toBeNull();
    });

    it("opens the app's menu under itself: every account with its picture, the one shown ticked", async () => {
        const { root, menu } = await drawn([ACC, BOB]);
        root.querySelector<HTMLButtonElement>('button')!.click();
        const spec = menu()!;
        expect(spec).not.toBeNull();
        expect(spec.items.map((i) => [i.label, i.checked, i.avatar?.jid])).toEqual([
            ['ann', true, ACC],
            ['bob', false, BOB],
        ]);
    });

    it('says which account was picked in a change event and leaves its value to the owner; the shown one picked again says nothing', async () => {
        const { el, root, menu, picked } = await drawn([ACC, BOB]);
        root.querySelector<HTMLButtonElement>('button')!.click();
        menu()!.items[1]!.run();
        expect(picked).toEqual([BOB]);
        expect(el.value).toBe(ACC);
        menu()!.items[0]!.run();
        expect(picked).toEqual([BOB]);
    });

    it('takes the accounts it is given, and lists the shown one among them', async () => {
        const { el, root } = await drawn([ACC]);
        el.accounts = [BOB];
        await el.updateComplete;
        expect(el.list()).toEqual([BOB, ACC]);
        expect(root.querySelector('button')).not.toBeNull();
    });
});
