// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { StoreUpgrade, UPGRADE_PATIENCE_MS, storeUpgrade } from '../src/state/store-upgrade.js';
import { AimStoreUpgrade } from '../src/views/store-upgrade.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The one-time store upgrade at the first open after an update (libtacky
 * 1.3.0-beta7: `storage <Upgrading>` with done 0..total-1, `<Upgraded>`
 * once): "Updating your messages…" over the whole window with a bar per
 * account, no buttons, gone at <Upgraded>, "This happens once." past half
 * a minute. Not the encryption migration's <MigrateProgress>.
 */

const ANN = 'ann@another.im';
const BOB = 'bob@example.net';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // As boot.ts does, before the store begins.
    const upgrade = storeUpgrade(store);
    return { transport, store, upgrade };
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

async function mount(store: Store): Promise<AimStoreUpgrade> {
    const el = new AimStoreUpgrade();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
});

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('StoreUpgrade', () => {
    it('is one feature per store, idle until <Upgrading>', async () => {
        const { store, upgrade } = await setup();
        expect(upgrade).toBeInstanceOf(StoreUpgrade);
        expect(storeUpgrade(store)).toBe(upgrade);
        expect([upgrade.active, upgrade.patient, upgrade.rows]).toEqual([false, false, []]);
    });

    it('follows <Upgrading> per account, done and total as numbers, and <Upgraded> ends that account alone', async () => {
        const { transport, upgrade } = await setup();
        let told = 0;
        upgrade.subscribe(() => told++);
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        expect(upgrade.active).toBe(true);
        expect(upgrade.rows).toMatchObject([{ acc: ANN, step: 'indexes', done: 0, total: 4, since: Date.now() }]);
        vi.advanceTimersByTime(1000);
        // As an older wire typed them: strings.
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: '2', total: '4' });
        transport.event('storage', 'Upgrading', { acc: BOB, step: 'indexes', done: 0, total: 3 });
        expect(upgrade.rows.map((r) => [r.acc, r.done, r.total])).toEqual([
            [ANN, 2, 4],
            [BOB, 0, 3],
        ]);
        // The first <Upgrading>'s moment is kept across the later ones.
        expect(upgrade.rows[0]!.since).toBe(Date.now() - 1000);
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        expect(upgrade.rows.map((r) => r.acc)).toEqual([BOB]);
        expect(upgrade.active).toBe(true);
        transport.event('storage', 'Upgraded', { acc: BOB, step: 'indexes' });
        expect([upgrade.active, upgrade.rows]).toEqual([false, []]);
        expect(told).toBe(5);
    });

    it('ignores an <Upgraded> for an account that was not upgrading, and a <MigrateProgress>', async () => {
        const { transport, upgrade } = await setup();
        let told = 0;
        upgrade.subscribe(() => told++);
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        transport.event('storage', 'MigrateProgress', { done: 1, total: 3 });
        expect([upgrade.active, told]).toEqual([false, 0]);
    });

    it('turns patient after 30 s and tells its listeners then, with no event', async () => {
        const { transport, upgrade } = await setup();
        let told = 0;
        upgrade.subscribe(() => told++);
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        expect(UPGRADE_PATIENCE_MS).toBe(30_000);
        vi.advanceTimersByTime(29_999);
        expect([upgrade.patient, told]).toEqual([false, 1]);
        vi.advanceTimersByTime(1);
        expect([upgrade.patient, told]).toEqual([true, 2]);
        // A second account's later start does not reset it.
        transport.event('storage', 'Upgrading', { acc: BOB, step: 'indexes', done: 0, total: 2 });
        expect(upgrade.patient).toBe(true);
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        transport.event('storage', 'Upgraded', { acc: BOB, step: 'indexes' });
        expect([upgrade.active, upgrade.patient]).toEqual([false, false]);
    });

    it('an upgrade that ends before 30 s never tells past its end', async () => {
        const { transport, upgrade } = await setup();
        let told = 0;
        upgrade.subscribe(() => told++);
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 1 });
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        vi.advanceTimersByTime(60_000);
        expect(told).toBe(2);
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('<aim-store-upgrade>', () => {
    it('is hidden while nothing upgrades', async () => {
        const { store } = await setup();
        const el = await mount(store);
        expect(el.hidden).toBe(true);
        expect(text(el)).toBe('');
    });

    it('shows what came before it was mounted: the title, one bar, the count, no account name, no button', async () => {
        const { transport, store } = await setup();
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 1, total: 4 });
        const el = await mount(store);
        expect(el.hidden).toBe(false);
        const root = el.shadowRoot!;
        expect(root.querySelector('.title')!.textContent).toBe('Updating your messages…');
        expect(root.querySelectorAll('.row')).toHaveLength(1);
        expect(root.querySelector('.who')).toBeNull();
        expect(root.querySelector('.count')!.textContent).toBe('1 of 4');
        const bar = root.querySelector('.bar') as HTMLElement;
        expect(bar.classList.contains('indeterminate')).toBe(false);
        expect(bar.getAttribute('aria-valuenow')).toBe('1');
        expect(bar.getAttribute('aria-valuemax')).toBe('4');
        expect((bar.querySelector('span') as HTMLElement).style.width).toBe('25%');
        expect(root.querySelector('button, a, input')).toBeNull();
        expect(root.querySelector('.once')).toBeNull();
        expect(root.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('polite');
    });

    it('moves the bar with each <Upgrading>, names the accounts when two upgrade, and goes at <Upgraded>', async () => {
        const { transport, store } = await setup();
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        const el = await mount(store);
        const root = el.shadowRoot!;
        expect((root.querySelector('.bar span') as HTMLElement).style.width).toBe('0%');
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 3, total: 4 });
        await el.updateComplete;
        expect((root.querySelector('.bar span') as HTMLElement).style.width).toBe('75%');
        expect(root.querySelector('.count')!.textContent).toBe('3 of 4');
        transport.event('storage', 'Upgrading', { acc: BOB, step: 'indexes', done: 0, total: 0 });
        await el.updateComplete;
        expect([...root.querySelectorAll('.who')].map((e) => e.textContent)).toEqual([ANN, BOB]);
        // A total not yet known: an indeterminate bar, no count.
        const bob = root.querySelector(`.row[data-acc="${BOB}"]`)!;
        expect(bob.querySelector('.bar')!.classList.contains('indeterminate')).toBe(true);
        expect(bob.querySelector('.count')).toBeNull();
        transport.event('storage', 'Upgraded', { acc: ANN, step: 'indexes' });
        await el.updateComplete;
        expect(root.querySelectorAll('.row')).toHaveLength(1);
        expect(root.querySelector('.who')).toBeNull();
        transport.event('storage', 'Upgraded', { acc: BOB, step: 'indexes' });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
        expect(text(el)).toBe('');
    });

    it('adds "This happens once." past 30 s, by itself', async () => {
        const { transport, store } = await setup();
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        const el = await mount(store);
        const root = el.shadowRoot!;
        vi.advanceTimersByTime(29_000);
        await el.updateComplete;
        expect(root.querySelector('.once')).toBeNull();
        vi.advanceTimersByTime(1_000);
        await el.updateComplete;
        expect(root.querySelector('.once')!.textContent).toBe('This happens once.');
    });

    it('stops listening when removed', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        el.remove();
        transport.event('storage', 'Upgrading', { acc: ANN, step: 'indexes', done: 0, total: 4 });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
    });
});
