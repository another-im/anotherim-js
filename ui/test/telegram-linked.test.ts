// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Backend } from '../src/protocol/backend.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { TELEGRAM_LINKED, TelegramLinked } from '../src/state/telegram-linked.js';
import { TELEGRAM_LINKS, TelegramHandler, type LinkSystem } from '../src/state/telegram-handler.js';
import { telegramHere } from '../src/state/telegram-link.js';
import { FakeTransport } from './fake-transport.js';

/*
 * "Telegram is linked here" and what hangs on it (the owner's condition for
 * issue #318): this app is offered for Telegram links only while an account
 * has a login finished at a Telegram gateway, asked about once.
 */

const ANN = 'ann@x.example';
const BOB = 'bob@x.example';
const TG = 'tg.x.example';

const SERVICE = { jid: TG, name: 'Telegram', category: 'gateway', type: 'telegram', features: ['jabber:iq:gateway', 'jabber:iq:register'], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] };

/** What each account's gateway says: its registration and its presence; null for no answer. */
interface Says {
    registered: boolean | null;
    show: string;
}

/** One app: a store whose backend answers from `says` and keeps `settings` over a restart. */
class App {
    settings: Record<string, string>;
    says: Record<string, Says>;
    told: boolean[] = [];
    accounts: string[];
    store!: Store;
    linked!: TelegramLinked;
    handler!: TelegramHandler;
    asked = 0;
    #fire!: (module: string, name: string, args: Record<string, JsonValue>) => void;

    constructor(says: Record<string, Says>, settings: Record<string, string> = {}) {
        this.says = says;
        this.accounts = Object.keys(says);
        this.settings = settings;
    }

    async start(up = this.accounts): Promise<this> {
        const backend = new Backend(new FakeTransport(), { timeoutMs: 1000 });
        const on = new Map<string, Array<(a: Record<string, JsonValue>) => void>>();
        vi.spyOn(backend, 'on').mockImplementation(((m: string, n: string, fn: (a: Record<string, JsonValue>) => void) => {
            on.set(`${m}.${n}`, [...(on.get(`${m}.${n}`) ?? []), fn]);
            return () => undefined;
        }) as never);
        this.#fire = (m, n, a) => on.get(`${m}.${n}`)?.forEach((fn) => fn(a));
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a: Record<string, string>) => {
            const s = this.says[a?.acc ?? ''];
            if (m === 'gateway' && n === 'registration') {
                this.asked++;
                return s && s.registered !== null ? Promise.resolve({ registered: s.registered }) : Promise.reject(new Error('remote-server-timeout'));
            }
            if (m === 'presence' && n === 'get') return Promise.resolve({ show: s?.show ?? 'offline', status: '' });
            if (m === 'setting' && n === 'get') return Promise.resolve(this.settings[a.key!] ?? '');
            return new Promise(() => undefined);
        }) as never);
        vi.spyOn(backend, 'notify').mockImplementation(((m: string, n: string, a: Record<string, string>) => {
            if (m === 'setting' && n === 'set') this.settings[a.key!] = a.value!;
        }) as never);
        this.store = new Store(backend);
        const connState = Object.fromEntries(this.accounts.map((a) => [a, up.includes(a) ? 'connected' : 'disconnected']));
        Object.assign(this.store.state, { accounts: this.accounts, accountsKnown: true, storageBlocked: false, storageStatus: 'plaintext', activeAccount: ANN, connState });
        const system: LinkSystem = { available: () => Promise.resolve(true), set: (v) => (this.told.push(v), Promise.resolve()) };
        this.linked = this.store.feature('telegram-linked', (s) => new TelegramLinked(s, 1000));
        this.handler = this.store.feature('telegram-handler', (s) => new TelegramHandler(s, system, 100));
        this.linked.watch();
        this.handler.watch();
        for (const a of up) this.listed(a);
        await this.settle();
        return this;
    }

    /** The server's list, as libtacky tells it after a connect. */
    listed(acc: string, services: JsonValue[] = [SERVICE as unknown as JsonValue]) {
        this.#fire('search', 'Services', { acc, services });
    }

    event(m: string, n: string, a: Record<string, JsonValue>) {
        this.#fire(m, n, a);
    }

    /** The gateway's word changes, and its presence moves with it, as the gateway sends it. */
    async now(acc: string, says: Says, ms = 0) {
        this.says[acc] = says;
        this.#fire('presence', 'Changed', { acc, jid: TG });
        await this.settle(ms);
    }

    async settle(ms = 0) {
        await vi.advanceTimersByTimeAsync(ms);
        for (let i = 0; i < 20; i++) await Promise.resolve();
    }

    /** The question on screen, its time given. */
    async question(): Promise<string> {
        await this.settle(500);
        const d = this.store.ui.state.dialog;
        return d?.type === 'confirm' ? d.title : '';
    }

    async answer(yes: boolean) {
        const d = this.store.ui.state.dialog;
        if (d?.type !== 'confirm') throw new Error('no question');
        if (yes) d.resolve(true);
        else d.onAlternate!();
        await this.settle();
    }
}

const NO: Says = { registered: false, show: 'offline' };
const IN: Says = { registered: true, show: 'available' };
const ASK = 'Open Telegram links in another.im?';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Telegram is linked here', () => {
    it('only once the login has succeeded: begun and given up it leaves no trace', async () => {
        const app = await new App({ [ANN]: { ...NO } }).start();
        expect([app.linked.any(), app.handler.offered, telegramHere()]).toEqual([false, false, false]);
        // The gateway holds its presence during a login, and says no by its registration.
        await app.now(ANN, { registered: false, show: 'xa' }, 5000);
        expect(app.linked.any()).toBe(false);
        // Its session not known to be good yet: <registered/> already, `away`.
        await app.now(ANN, { registered: true, show: 'away' }, 5000);
        expect(app.linked.any()).toBe(false);
        await app.now(ANN, { ...NO }, 60_000);
        expect([await app.question(), app.handler.offered, app.settings[TELEGRAM_LINKED] ?? '', app.told.filter(Boolean)]).toEqual(['', false, '', []]);
    });

    it('finished, it is known, asked about once, and the system told on yes', async () => {
        const app = await new App({ [ANN]: { ...NO } }).start();
        await app.now(ANN, { ...IN });
        expect([app.linked.any(), app.handler.offered, telegramHere()]).toEqual([true, true, true]);
        expect(app.told).toEqual([false]);
        expect(await app.question()).toBe(ASK);
        await app.answer(true);
        expect(app.told).toEqual([false, true]);
        // Restarted offline, behind nothing: still so, and not asked again.
        const again = await new App({ [ANN]: { ...IN } }, app.settings).start([]);
        expect([again.linked.any(), again.handler.on, again.told, await again.question()]).toEqual([true, true, [true], '']);
    });

    it('No is kept: never asked again, the system not told, the switch still there', async () => {
        const app = await new App({ [ANN]: { ...IN } }).start();
        expect(await app.question()).toBe(ASK);
        await app.answer(false);
        const again = await new App({ [ANN]: { ...IN } }, app.settings).start();
        expect([await again.question(), again.told, again.handler.offered, again.handler.on]).toEqual(['', [false], true, false]);
        again.handler.set(true);
        await again.settle();
        expect(again.told).toEqual([false, true]);
        again.handler.set(false);
        await again.settle();
        expect(again.told).toEqual([false, true, false]);
        expect(await again.question()).toBe('');
    });

    it('waits for another question or a sheet to go, and is not answered by one that takes its place', async () => {
        const app = await new App({ [ANN]: { ...NO } }).start();
        app.store.ui.open('gateway-register', { acc: ANN, jid: TG });
        await app.now(ANN, { ...IN });
        expect(await app.question()).toBe('');
        app.store.ui.close(app.store.ui.state.sheets[0]!.id);
        expect(await app.question()).toBe(ASK);
        void app.store.ui.confirm({ title: 'Something else?' });
        await app.settle();
        expect(app.settings[TELEGRAM_LINKS] ?? '').toBe('');
        const d = app.store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(false);
        expect(await app.question()).toBe(ASK);
    });

    it('an install linked before it had the feature is asked once', async () => {
        const app = await new App({ [ANN]: { ...IN } }, { gateways_registered: JSON.stringify([`${ANN} ${TG}`]) }).start();
        expect(await app.question()).toBe(ASK);
    });

    it('of two accounts one unlinked leaves the other, and both take it all back', async () => {
        const app = await new App({ [ANN]: { ...IN }, [BOB]: { ...IN } }, { [TELEGRAM_LINKS]: '1' }).start();
        expect(app.linked.list().map((x) => x.acc)).toEqual([ANN, BOB]);
        app.linked.unlinked(ANN, TG);
        await app.settle();
        expect([app.linked.list().map((x) => x.acc), app.handler.offered]).toEqual([[BOB], true]);
        // Unlinked from another device: the gateway goes out of the roster.
        app.event('roster', 'Changed', { acc: BOB, jid: TG, action: 'remove' });
        await app.settle();
        expect([app.linked.any(), app.handler.offered, telegramHere(), app.told.at(-1)]).toEqual([false, false, false, false]);
        // Linked again: as answered before, no second question.
        await app.now(BOB, { ...NO });
        await app.now(BOB, { ...IN });
        expect([app.told.at(-1), await app.question()]).toEqual([true, '']);
    });

    it('an account removed takes its link with it', async () => {
        const app = await new App({ [ANN]: { ...IN } }, { [TELEGRAM_LINKS]: '1' }).start();
        app.event('account', 'Removed', { acc: ANN });
        await app.settle();
        expect([app.linked.any(), app.told.at(-1)]).toEqual([false, false]);
    });

    it('the session ended on Telegram\'s side counts once the gateway says so twice', async () => {
        const app = await new App({ [ANN]: { ...IN } }, { [TELEGRAM_LINKS]: '1' }).start();
        await app.now(ANN, { registered: false, show: 'xa' });
        expect(app.linked.any()).toBe(true);
        await app.settle(1500);
        expect([app.linked.any(), app.told.at(-1)]).toEqual([false, false]);
    });

    it('a gateway just restarted, one that is silent and one not listed change nothing', async () => {
        const app = await new App({ [ANN]: { ...IN } }, { [TELEGRAM_LINKS]: '1' }).start();
        // Restarted: no accounts read yet, then connecting, then ready.
        await app.now(ANN, { ...NO });
        await app.now(ANN, { registered: true, show: 'away' }, 1500);
        await app.now(ANN, { ...IN }, 5000);
        expect(app.linked.any()).toBe(true);
        // Said no once and then nothing at all.
        await app.now(ANN, { ...NO });
        await app.now(ANN, { registered: null, show: 'offline' }, 5000);
        expect(app.linked.any()).toBe(true);
        // Not on the server's list: down, until it has been gone for a week.
        app.listed(ANN, [{ ...SERVICE, jid: 'muc.x.example', category: 'conference', type: 'text', identities: [] }] as unknown as JsonValue[]);
        await app.settle(5000);
        expect([app.linked.any(), app.told]).toEqual([true, [true]]);
        const week = 8 * 24 * 3600_000;
        await app.settle(week);
        app.listed(ANN, [{ ...SERVICE, jid: 'muc.x.example', category: 'conference', type: 'text', identities: [] }] as unknown as JsonValue[]);
        await app.settle();
        expect([app.linked.any(), app.told.at(-1)]).toEqual([false, false]);
    });

    it('an account that is down or turned off, or a stream that breaks, changes nothing', async () => {
        const app = await new App({ [ANN]: { ...IN } }, { [TELEGRAM_LINKS]: '1' }).start();
        app.event('presence', 'Changed', { acc: ANN, action: 'clear' });
        await app.settle(60_000);
        const off = await new App({ [ANN]: { registered: null, show: 'offline' } }, app.settings).start([]);
        await off.settle(60_000);
        expect([app.linked.any(), off.linked.any(), off.told]).toEqual([true, true, [true]]);
    });

    it('asks the gateway nothing while its Link sheet is open, which would start the login over', async () => {
        const app = await new App({ [ANN]: { ...IN } }).start();
        app.store.settings.set(TELEGRAM_LINKS, '0');
        await app.now(ANN, { registered: false, show: 'xa' });
        app.store.ui.open('gateway-register', { acc: ANN, jid: TG });
        const before = app.asked;
        await app.settle(10_000);
        expect([app.asked, app.linked.any()]).toEqual([before, true]);
        expect(gateways(app.store).find(ANN, TG)!.registered).toBe(false);
    });
});
