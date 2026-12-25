// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGP_CHANGED, PGP_CODE, PGP_EXPIRED, PGP_OWN, PGP_PEER } from '../src/protocol/mock/openpgp.js';
import { menuItems } from '../src/views/menus.js';
import { applyScreenProtect } from '../src/state/screen-protect.js';
import { MockRefusal } from '../src/protocol/mock/handlers.js';
import { BackendError } from '../src/protocol/backend.js';
import { backedUp, keyChanged, keyFault, keyFrom, keyRefusal, openPgp } from '../src/state/openpgp.js';
import { mailChats } from '../src/state/chatmail.js';
import { pgpRows, sealedKeys } from '../src/state/key-list.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import type { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/encryption-info.js';
import type { AimOpenpgpOwn } from '../src/views/openpgp-own.js';
import { ANN, mount, page, settle, until, world } from './sealed-rig.js';

/*
 * OpenPGP in the app (libtacky 1.5's module `ox`), over the mock's own
 * (mock/openpgp.ts): nothing of it while its switch is off, the key and its
 * backup code, taking a key over, the padlock's choice, the keys, and a
 * message refused for a changed key.
 */

beforeEach(() => localStorage.clear());
afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

const menuLabels = (store: Store) => (store.ui.state.menu?.items ?? []).map((i) => i.label);

describe('off, nothing of OpenPGP shows', () => {
    /** Every way in, as what it shows of the two; '' for nothing. */
    const ENTRIES: Array<[string, (store: Store) => Promise<string> | string]> = [
        [
            'the padlock’s choice',
            async (store) => {
                const p = await page(store, PGP_PEER);
                await until(() => p.lock());
                p.hold();
                return menuLabels(store).filter((l) => /PGP|Delta/.test(l)).join();
            },
        ],
        [
            'the padlock’s menu of a contact without OMEMO',
            async (store) => {
                const p = await page(store, PGP_CHANGED);
                await until(() => p.lock());
                p.lock()!.click();
                p.hold();
                return menuLabels(store).filter((l) => /PGP|Delta/.test(l)).join();
            },
        ],
        [
            'the keys window',
            async (store) => {
                const el = await mount('aim-encryption-info', { store, acc: ANN, jid: PGP_PEER });
                await settle();
                return el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading') === 'OMEMO keys' ? '' : 'OpenPGP keys';
            },
        ],
        [
            'our own keys under the switches',
            async (store) => {
                const el = await mount('aim-openpgp-own', { store, acc: ANN });
                await until(() => el.shadowRoot!.querySelector('.switch'));
                await settle(40);
                return [...el.shadowRoot!.querySelectorAll('aim-trust-list, .buttons, .row.note')].map((x) => x.className).join();
            },
        ],
    ];

    it.each(ENTRIES)('%s', async (_name, look) => {
        const { store, transport } = await world();
        expect(await look(store)).toBe('');
        expect(transport.sent.filter((f) => f[0] === 'ox' || f[0] === 'chatmail')).toEqual([]);
    });

    it('while on, each of them is there (the table looks where it says)', async () => {
        const seen: string[] = [];
        for (const [name, look] of ENTRIES) {
            const { store } = await world({ openpgp: true });
            openPgp(store).keys(ANN, PGP_PEER);
            openPgp(store).keys(ANN, PGP_CHANGED);
            openPgp(store).chat(ANN, PGP_PEER);
            openPgp(store).chat(ANN, PGP_CHANGED);
            if (name === 'the keys window') await store.api.wire.ox.set_enabled({ acc: ANN, jid: PGP_PEER, value: true });
            await until(() => openPgp(store).offered(ANN, PGP_PEER) && openPgp(store).offered(ANN, PGP_CHANGED));
            if (!(await look(store))) seen.push(name);
            document.body.innerHTML = '';
        }
        expect(seen).toEqual([]);
    });

    it('the build is asked as the store opens, once: no menu asks for it', async () => {
        const w = await world({});
        await settle(50);
        expect(w.transport.calls('library', 'version')).toHaveLength(1);
        w.transport.sent = [];
        // Nor any chat, on an account whose switch was never touched.
        expect(openPgp(w.store).chosenOff(ANN, PGP_PEER)).toBe(false);
        menuItems('chat-row', { acc: ANN, chat: w.store.state.chats.find((c) => !c.groupchat)! } as never, w.store);
        expect(w.transport.sent).toEqual([]);
    });

    it('a library without them has no switch at all', async () => {
        const { store } = await world({ without: ['openpgp', 'chatmail'] });
        const el = await mount('aim-openpgp-own', { store, acc: ANN });
        await settle(60);
        expect(el.shadowRoot!.querySelector('.switch')).toBeNull();
        expect(el.hidden).toBe(true);
        const own = await mount('aim-encryption-info', { store, acc: ANN, jid: ANN });
        expect(own.shadowRoot!.querySelector('aim-openpgp-own')).toBeNull();
    });

    it('a chat set to OpenPGP by another build has its way out here, and no "Turn on" for what is not there', async () => {
        const { store, transport } = await world({ without: ['openpgp', 'chatmail'] });
        store.api.wire.setting.set({ acc: ANN, key: 'openpgp_enabled', value: '1' });
        store.api.wire.setting.set({ acc: ANN, key: `openpgp.chat.${PGP_PEER}`, value: '1' });
        const p = await page(store, PGP_PEER);
        await until(() => p.root.querySelector('aim-sealed-gate[why=openpgp-off]'));
        const gate = p.root.querySelector('aim-sealed-gate')!.shadowRoot!;
        expect(gate.querySelector('.turn-on')).toBeNull();
        gate.querySelector<HTMLButtonElement>('.other')!.click();
        await until(() => p.root.querySelector('aim-composer'));
        expect(transport.calls('setting', 'set').at(-1)).toMatchObject({ key: `openpgp.chat.${PGP_PEER}`, value: '0' });
        expect(transport.sent.filter((f) => f[0] === 'ox')).toEqual([]);
    });

    it('a library with OpenPGP alone has its one switch', async () => {
        const { store } = await world({ without: ['chatmail'] });
        const el = await mount('aim-openpgp-own', { store, acc: ANN });
        await until(() => el.shadowRoot!.querySelector('.openpgp-enabled'));
        expect(el.shadowRoot!.querySelector('.chatmail-enabled')).toBeNull();
    });
});

describe('the switch and the key, in our own keys window', () => {
    async function own(before?: (w: Awaited<ReturnType<typeof world>>) => void, w?: Awaited<ReturnType<typeof world>>, setup = false) {
        w ??= await world();
        before?.(w);
        const el = await mount<AimOpenpgpOwn>('aim-openpgp-own', { store: w.store, acc: ANN, setup });
        const q = <E extends HTMLElement = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<E>(sel);
        await until(() => q('.openpgp-enabled'));
        return { ...w, el, q };
    }

    it('is that window: "My keys", OMEMO’s list as it was, the switches under it', async () => {
        const { store } = await world();
        openPgp(store).built('openpgp');
        await settle(40);
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: ANN });
        expect(el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBe('My keys');
        expect(el.shadowRoot!.querySelector('aim-trust-list.ours')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('aim-openpgp-own')).not.toBeNull();
    });

    it('turned on, the key is made once and its code shown, once, with what it opens; the code goes nowhere else', async () => {
        const logs = (['log', 'info', 'warn', 'debug', 'error'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined));
        const { store, transport, el, q } = await own();
        q('.openpgp-enabled')!.click();
        expect(transport.calls('setting', 'set').at(-1)).toEqual({ acc: ANN, key: 'openpgp_enabled', value: '1' });
        await until(() => q('.code'));
        expect(transport.calls('ox', 'ensure')).toHaveLength(1);
        expect(transport.calls('ox', 'backup')).toHaveLength(1);
        expect(q('.code')!.textContent!.replace(/\s+/g, ' ').trim()).toBe(PGP_CODE.replace(/-/g, ' '));
        expect(q('.what')!.textContent).toBe('This code brings your OpenPGP key to a new device and opens messages encrypted to it. Keep it safe.');
        const copied: string[] = [];
        store.ui.copySecret = async (text) => void copied.push(text);
        const saved: string[] = [];
        store.saveBytes = async (name, bytes) => (saved.push(name, new TextDecoder().decode(bytes)), '');
        q('.copy')!.click();
        q('.save')!.click();
        expect(copied).toEqual([PGP_CODE]);
        expect(saved[0]).not.toContain(PGP_CODE);
        expect(saved[1]).toContain(PGP_CODE);
        // A file that was not written is said: the code is on the screen this once.
        const toast = vi.spyOn(store.ui, 'toast');
        store.saveBytes = async () => Promise.reject(new Error('no space'));
        q('.save')!.click();
        await until(() => toast.mock.calls.some(([w]) => w === 'Could not save the file.'));
        expect(q('.code')).not.toBeNull();
        q('.saved')!.click();
        await until(() => q('aim-trust-list.pgp'));
        expect(q('.code')).toBeNull();
        expect(el.shadowRoot!.innerHTML).not.toContain(PGP_CODE.slice(0, 4));
        expect(JSON.stringify(store.ui.state)).not.toContain(PGP_CODE.slice(0, 9));
        expect(JSON.stringify({ ...localStorage })).not.toContain(PGP_CODE.slice(0, 9));
        for (const l of logs) expect(JSON.stringify(l.mock.calls)).not.toContain(PGP_CODE.slice(0, 9));
        // The key in OMEMO's own list, as this device's.
        const list = q('aim-trust-list.pgp')!.shadowRoot!;
        await until(() => list.querySelector('aim-fingerprint.this-device'));
        expect((list.querySelector('aim-fingerprint.this-device') as unknown as { value: string }).value).toBe(PGP_OWN);
        // Off: the switch alone is left.
        q('.openpgp-enabled')!.click();
        expect(transport.calls('setting', 'set').at(-1)).toEqual({ acc: ANN, key: 'openpgp_enabled', value: '0' });
        await until(() => !q('aim-trust-list.pgp') && !q('.buttons'));
    });

    it('the code’s window stays protected whatever the switch is set to meanwhile, and it is copied as a secret', async () => {
        const secure: boolean[] = [];
        const secrets: string[] = [];
        (window as { AndroidShell?: unknown }).AndroidShell = { setSecure: (on: boolean) => void secure.push(on), copySensitive: (x: string) => void secrets.push(x), pushStatus: () => '' };
        try {
            applyScreenProtect(false);
            const { q } = await own();
            q('.openpgp-enabled')!.click();
            await until(() => q('.code'));
            expect(secure.at(-1)).toBe(true);
            applyScreenProtect(false);
            expect(secure.at(-1)).toBe(true);
            q('.copy')!.click();
            expect(secrets).toEqual([PGP_CODE]);
            q('.saved')!.click();
            await until(() => !q('.code'));
            expect(secure.at(-1)).toBe(false);
        } finally {
            delete (window as { AndroidShell?: unknown }).AndroidShell;
        }
    });

    it('a code made as the window closed is said to be one nobody saw', async () => {
        const { store, el, q } = await own();
        const toast = vi.spyOn(store.ui, 'toast');
        vi.spyOn(store.api.wire.ox, 'backup').mockImplementation((async () => (el.remove(), { code: PGP_CODE, fpr: PGP_OWN })) as never);
        q('.openpgp-enabled')!.click();
        await until(() => toast.mock.calls.some(([w]) => w === 'Your new backup code was not shown. Make another in My keys.'));
        expect(JSON.stringify(toast.mock.calls)).not.toContain(PGP_CODE.slice(0, 4));
    });

    it('a key of another device is taken over with its code, asked in the app’s prompt; a wrong one is said', async () => {
        const { store, transport, q } = await own(({ backend }) => backend.notify('mock', 'pgpElsewhere', {}));
        const ask = vi.spyOn(store.ui, 'prompt').mockResolvedValueOnce('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA');
        q('.openpgp-enabled')!.click();
        await until(() => q('.pgp-error'));
        expect(ask).toHaveBeenCalledTimes(1);
        expect(q('.pgp-error')!.textContent!.trim()).toBe('Wrong code. Check it and try again.');
        expect(transport.calls('ox', 'ensure').length + transport.calls('ox', 'backup').length).toBe(0);
        ask.mockResolvedValueOnce(PGP_CODE.toLowerCase().replace(/-/g, ' '));
        q('.enter-code')!.click();
        await until(() => q('aim-trust-list.pgp'));
        expect(openPgp(store).status(ANN)).toMatchObject({ fpr: PGP_OWN, state: 'ready' });
        expect(q('.pgp-error')).toBeNull();
    });

    it('switched on offline with the key here says nothing in red; a key that is to be made says why it cannot', async () => {
        const { store, el, q } = await own();
        const status = vi.spyOn(store.api.wire.ox, 'status').mockResolvedValue({ fpr: PGP_OWN, state: 'unpublished', backup: false } as never);
        // As `ox ensure` refuses offline: its words, and no code.
        const ensure = vi.spyOn(store.api.wire.ox, 'ensure').mockRejectedValue(new BackendError('ox', 'ensure', 'not connected', ''));
        q('.openpgp-enabled')!.click();
        await until(() => ensure.mock.calls.length && q<HTMLButtonElement>('.backup')?.disabled === false);
        expect(q('aim-trust-list.pgp')).not.toBeNull();
        expect(q('.pgp-error')).toBeNull();
        status.mockResolvedValue({ fpr: '', state: 'none', backup: false } as never);
        el.remove();
        const again = await mount<AimOpenpgpOwn>('aim-openpgp-own', { store, acc: ANN, setup: true });
        await until(() => again.shadowRoot!.querySelector('.pgp-error'));
        expect(again.shadowRoot!.querySelector('.pgp-error')!.textContent!.trim()).toBe('Not connected.');
    });

    it('a switch libtacky did not take goes back to what it holds', async () => {
        const { store, q } = await own();
        vi.spyOn(store.api.wire.setting, 'set').mockImplementation(() => undefined);
        q('.openpgp-enabled')!.click();
        await until(() => q('.openpgp-enabled')!.getAttribute('aria-checked') === 'false' && !openPgp(store).on(ANN, 'openpgp'));
    });

    it('a list of keys nobody looks at follows nothing', async () => {
        const { store } = await world({ openpgp: true });
        const from = vi.spyOn(mailChats(store), 'subscribe');
        const list = sealedKeys(store, ANN, 'someone@example.org');
        expect(from).not.toHaveBeenCalled();
        const [a, b] = [list.subscribe(() => undefined), list.subscribe(() => undefined)];
        expect(from).toHaveBeenCalledTimes(1);
        a();
        b();
        list.subscribe(() => undefined)();
        // Let go with the last one, taken up again with the next.
        expect(from).toHaveBeenCalledTimes(2);
    });

    it('told only as a key is to be made that another device has one, it keeps asking for the code: no "Make a key"', async () => {
        const { store, q } = await own();
        // libtacky's status says none: the server lists no key to this device yet.
        vi.spyOn(store.api.wire.ox, 'status').mockResolvedValue({ fpr: '', state: 'none', backup: false } as never);
        vi.spyOn(store.api.wire.ox, 'ensure').mockRejectedValue(new BackendError('ox', 'ensure', "the account's OpenPGP key is on another device: restore it with its backup code", 'OX KEY_ELSEWHERE'));
        vi.spyOn(store.api.wire.ox, 'restore').mockRejectedValueOnce(new BackendError('ox', 'restore', 'x', 'OX BAD_CODE'));
        const ask = vi.spyOn(store.ui, 'prompt').mockResolvedValueOnce('AAAA').mockResolvedValue(null);
        q('.openpgp-enabled')!.click();
        await until(() => q('.pgp-error'));
        expect(q('.pgp-error')!.textContent).toContain('Wrong code');
        expect(q('.make-key')).toBeNull();
        expect(q('.no-key')!.textContent).toBe('Your OpenPGP key is on another device.');
        q('.enter-code')!.click();
        await until(() => ask.mock.calls.length === 2);
    });

    it('with the code lost another key is made only once the user has said so', async () => {
        const { store, transport, q } = await own(({ backend }) => backend.notify('mock', 'pgpElsewhere', {}));
        vi.spyOn(store.ui, 'prompt').mockResolvedValue(null);
        q('.openpgp-enabled')!.click();
        await until(() => q('.fresh'));
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false);
        await until(() => !q<HTMLButtonElement>('.fresh')!.disabled);
        q('.fresh')!.click();
        await until(() => ask.mock.calls.length);
        expect(ask.mock.calls[0]![0]).toMatchObject({ danger: true, safeFocus: true, text: 'Older OpenPGP messages stay unreadable here, and the earlier backup code stops working.' });
        await until(() => !q<HTMLButtonElement>('.fresh')!.disabled);
        expect(transport.calls('ox', 'ensure')).toHaveLength(0);
        ask.mockResolvedValueOnce(true);
        q('.fresh')!.click();
        await until(() => q('.code'));
        expect(transport.calls('ox', 'ensure')).toEqual([{ acc: ANN, new: true }]);
    });

    it('the question speaks of an earlier code only where the server has a backup, and in doubt it does', async () => {
        const { store } = await world({ openpgp: true });
        const answers: Array<[unknown, boolean]> = [
            [new BackendError('ox', 'restore', 'x', 'OX NO_BACKUP'), false],
            [new BackendError('ox', 'restore', 'no key backup on the server'), false],
            [new BackendError('ox', 'restore', 'x', 'OX BAD_CODE'), true],
            [new BackendError('ox', 'restore', 'x', 'OX OFFLINE'), true],
            [new BackendError('ox', 'restore', 'no reply in 30000ms'), true],
        ];
        for (const [err, there] of answers) {
            const ask = vi.spyOn(store.api.wire.ox, 'restore').mockRejectedValueOnce(err);
            expect(await backedUp(store, ANN), String((err as BackendError).code || (err as Error).message)).toBe(there);
            // Zeros are in no code libtacky makes: this can open nothing.
            expect(ask.mock.calls[0]![0]).toEqual({ acc: ANN, code: '0000-0000-0000-0000-0000-0000' });
            ask.mockRestore();
        }
        const { store: bare, q } = await own(({ backend }) => backend.notify('mock', 'pgpElsewhere', {}));
        vi.spyOn(bare.ui, 'prompt').mockResolvedValue(null);
        q('.openpgp-enabled')!.click();
        await until(() => q('.fresh') && !q<HTMLButtonElement>('.fresh')!.disabled);
        vi.spyOn(bare.api.wire.ox, 'restore').mockRejectedValueOnce(new BackendError('ox', 'restore', 'x', 'OX NO_BACKUP'));
        const said = vi.spyOn(bare.ui, 'confirm').mockResolvedValue(false);
        q('.fresh')!.click();
        await until(() => said.mock.calls.length);
        expect(said.mock.calls[0]![0]).toMatchObject({ text: 'Older OpenPGP messages stay unreadable on this device.' });
    });

    it('a key already here makes no new code by itself: that would end the one in the drawer', async () => {
        const w = await world({ openpgp: true });
        // Turned on elsewhere (a chat's line), the window seeing to the key.
        const { q, store, transport } = await own(undefined, w, true);
        await until(() => q('.backup') && !q<HTMLButtonElement>('.backup')!.disabled);
        await settle(40);
        expect(transport.calls('ox', 'backup')).toHaveLength(0);
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(true);
        q('.backup')!.click();
        await until(() => q('.code'));
        expect(ask.mock.calls[0]![0].text).toBe('An older code stops working.');
    });

    it('another key on our own list is told once, and not whose it is, which the library cannot say', async () => {
        const { store, backend } = await world({ openpgp: true });
        const pgp = openPgp(store);
        const toast = vi.spyOn(store.ui, 'toast');
        await until(() => (pgp.others(ANN), pgp.keys(ANN, ANN).length === 1));
        backend.notify('mock', 'pgpOwnKey', {});
        await until(() => pgp.others(ANN).length === 1);
        expect(toast.mock.calls.map((c) => c[0])).toEqual(['A new OpenPGP key was added to your account']);
        const list = await mount('aim-trust-list', { store, acc: ANN, jid: ANN, list: sealedKeys(store, ANN, ANN), own: true, headed: true, ownControls: false });
        expect(list.shadowRoot!.querySelector('.device .label')!.textContent).toBe('Another app or gateway');
        backend.notify('mock', 'pgpOwnKey', {});
        await settle(60);
        expect(toast).toHaveBeenCalledTimes(1);
    });

    it('another key on our own list waits in the review card of a chat under OpenPGP until it is decided, however it was told', async () => {
        for (const said of [true, false]) {
            localStorage.clear();
            const { store, backend, transport } = await world({ openpgp: true });
            // Told by a list alone, before any view asked for our own key: it was judged by nobody.
            backend.notify('mock', 'pgpOwnKey', {});
            const pgp = openPgp(store);
            await pgp.setChat(ANN, PGP_PEER, true);
            const p = await page(store, PGP_PEER);
            const bar = () => p.root.querySelector('aim-key-review-bar')!;
            const words = () => bar().shadowRoot?.querySelector('.text')?.textContent?.trim() ?? '';
            await until(() => /1 key of yours to review/.test(words()));
            // Nothing else to look at there: it leads to My keys.
            for (const k of pgp.keys(ANN, PGP_PEER)) if (k.trust === 'undecided') await pgp.trust(ANN, PGP_PEER, k.fingerprint, 'trusted');
            await until(() => words() === '1 key of yours to review');
            await settle(100);
            bar().shadowRoot!.querySelector<HTMLButtonElement>('.bar')!.click();
            expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ANN, jid: ANN } });
            const key = pgp.toReview(ANN)[0]!;
            await pgp.trust(ANN, ANN, key.fingerprint, said ? 'trusted' : 'untrusted');
            await until(() => !words());
            expect(transport.calls('ox', 'trust').at(-1)).toMatchObject({ jid: ANN, fingerprint: key.fingerprint });
            document.body.innerHTML = '';
        }
    });

    it('a word on a key that libtacky refuses is said, on our own address too', async () => {
        const { store, backend } = await world({ openpgp: true });
        backend.notify('mock', 'pgpOwnKey', {});
        const list = sealedKeys(store, ANN, ANN);
        await until(() => list.rows.length === 1);
        const toast = vi.spyOn(store.ui, 'toast');
        vi.spyOn(store.api.wire.ox, 'trust').mockRejectedValue(new BackendError('ox', 'trust', 'no such key here', 'OX NO_KEY'));
        list.setLevel(list.rows[0]!.device, 'verified');
        await until(() => toast.mock.calls.length);
        expect(toast.mock.calls[0]![0]).toBe('Could not change the verification: no such key here');
        expect(list.rows[0]!.trust).toBe('undecided');
    });

    it('words a refused restore by its code, else by its text', () => {
        const err = (code: string, text: string) => new BackendError('ox', 'restore', text, code);
        // libtacky's own codes and texts (ox.tcl OnBackupRead).
        const both: Array<[string, string, string]> = [
            ['OX NO_BACKUP', 'no key backup on the server', 'There is no backup of the key on the server.'],
            ['OX BAD_CODE', 'the backup code does not open the key backup', 'Wrong code. Check it and try again.'],
            ['OX KEY_KIND', 'the backup holds a kind of OpenPGP key this library does not use (RSA)', "This backup is another app's and can't be used here."],
            ['OX OTHER_KEY', `this device holds another OpenPGP key (${PGP_OWN})`, 'This device keeps its own OpenPGP key. This code opens the older messages.'],
            ['OX OFFLINE', 'not connected', 'Not connected.'],
        ];
        for (const [code, text, words] of both) {
            expect(keyRefusal(err(code, 'x')), code).toBe(words);
            expect(keyRefusal(err('', text)), text).toBe(words);
        }
        // The code decides where both speak.
        expect(keyRefusal(err('OX BAD_CODE', 'no key backup on the server'))).toBe('Wrong code. Check it and try again.');
        expect(new MockRefusal('A B', 'c').code).toBe('A B');
    });
});

describe('a chat', () => {
    it('OpenPGP is among the encryptions where the contact has a key, and is one choice with OMEMO', async () => {
        const { store, transport } = await world({ openpgp: true });
        const p = await page(store, PGP_PEER);
        await until(() => p.lock() && openPgp(store).offered(ANN, PGP_PEER));
        p.hold();
        const items = () => store.ui.state.menu!.items;
        expect(items().map((i) => [i.label, !!i.checked]).slice(0, 3)).toEqual([
            ['OMEMO', true],
            ['OpenPGP', false],
            ['No encryption', false],
        ]);
        items()[1]!.run();
        await until(() => /OpenPGP/.test(p.lock()?.title ?? ''));
        expect(transport.calls('ox', 'set_enabled')).toEqual([{ acc: ANN, jid: PGP_PEER, value: true }]);
        expect(p.lock()!.title).toBe('OpenPGP · keys trusted without checking; click for the keys, right-click to choose the encryption');
        expect(omemoChats(store).get(ANN, PGP_PEER)).toMatchObject({ enabled: true, reason: 'openpgp' });
        // Back to OMEMO: OpenPGP is put away first.
        store.ui.closeMenu();
        p.hold();
        expect(items().find((i) => i.label === 'OpenPGP')!.checked).toBe(true);
        items().find((i) => i.label === 'OMEMO')!.run();
        await until(() => p.lock() && !/OpenPGP/.test(p.lock()!.title));
        expect(transport.calls('ox', 'set_enabled').at(-1)).toEqual({ acc: ANN, jid: PGP_PEER, value: false });
    });

    it('is not offered to a contact with no key that can take a message, nor in a room', async () => {
        const { store } = await world({ openpgp: true });
        const pgp = openPgp(store);
        pgp.keys(ANN, PGP_EXPIRED);
        pgp.chat(ANN, PGP_EXPIRED);
        await until(() => pgp.keys(ANN, PGP_EXPIRED).length && pgp.chat(ANN, PGP_EXPIRED).known);
        expect(pgp.offered(ANN, PGP_EXPIRED)).toBe(false);
        expect(pgp.chat(ANN, 'tacky@conference.another.im?join').known).toBe(false);
    });

    it('one set to OpenPGP while that is off says so in the composer’s place, with no way to send', async () => {
        const { store, transport } = await world();
        store.api.wire.setting.set({ acc: ANN, key: 'openpgp_enabled', value: '0' });
        store.api.wire.setting.set({ acc: ANN, key: `openpgp.chat.${PGP_PEER}`, value: '1' });
        const p = await page(store, PGP_PEER);
        await until(() => p.root.querySelector('aim-sealed-gate'));
        const gate = p.root.querySelector<HTMLElement>('aim-sealed-gate')!;
        expect(gate.getAttribute('why')).toBe('openpgp-off');
        expect(p.root.querySelector('aim-composer')).toBeNull();
        expect(transport.sent.filter((f) => f[0] === 'ox')).toEqual([]);
        await until(() => gate.shadowRoot!.querySelector('.turn-on'));
        gate.shadowRoot!.querySelector<HTMLButtonElement>('.turn-on')!.click();
        expect(transport.calls('setting', 'set').at(-1)).toEqual({ acc: ANN, key: 'openpgp_enabled', value: '1' });
    });

    it('a changed key is what a changed OMEMO key is: the card over the chat, "now uses a new key", Accept new key', async () => {
        const { store, transport } = await world({ openpgp: true });
        await store.api.wire.ox.set_enabled({ acc: ANN, jid: PGP_CHANGED, value: true });
        const p = await page(store, PGP_CHANGED);
        await until(() => /a key that changed/.test(p.lock()?.title ?? ''));
        const bar = p.root.querySelector<HTMLElement>('aim-key-review-bar')!;
        // OMEMO's own two until the chat's choice is read.
        await until(() => /^1 key of .+ to review$/.test(bar.shadowRoot!.querySelector('.text')?.textContent ?? ''));
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: PGP_CHANGED });
        expect(el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBe('OpenPGP keys');
        const list = el.shadowRoot!.querySelector('aim-trust-list.theirs')!.shadowRoot!;
        await until(() => list.querySelector('.accept-key'));
        expect(list.querySelectorAll('.device')).toHaveLength(1);
        expect(list.querySelector('.new-key-text')!.textContent).toBe('This device now uses a new key. Check it with the contact before you accept it.');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false);
        list.querySelector<HTMLButtonElement>('.accept-key')!.click();
        await settle();
        expect(ask.mock.calls[0]![0]).toMatchObject({ safeFocus: true });
        expect(transport.calls('ox', 'trust')).toEqual([]);
        ask.mockResolvedValueOnce(true);
        list.querySelector<HTMLButtonElement>('.accept-key')!.click();
        await until(() => /keys verified/.test(p.lock()?.title ?? ''));
        expect(transport.calls('ox', 'trust')).toHaveLength(1);
        expect(transport.calls('ox', 'trust')[0]).toMatchObject({ acc: ANN, jid: PGP_CHANGED, state: 'trusted' });
        // The old one is among the inactive keys, and says why.
        await until(() => list.querySelector('.show-inactive'));
        list.querySelector<HTMLButtonElement>('.show-inactive')!.click();
        await until(() => list.querySelector('.inactive-devices .trust'));
        expect(list.querySelector('.inactive-devices .trust')!.textContent).toContain('Revoked');
        await until(() => bar.hidden);
    });

    it('its keys are chosen as OMEMO’s are, without an "Accepted" OpenPGP does not know', async () => {
        const { store, transport } = await world({ openpgp: true });
        await store.api.wire.ox.set_enabled({ acc: ANN, jid: PGP_PEER, value: true });
        openPgp(store).chat(ANN, PGP_PEER);
        await until(() => openPgp(store).chosen(ANN, PGP_PEER));
        const el = await mount('aim-encryption-info', { store, acc: ANN, jid: PGP_PEER });
        const list = el.shadowRoot!.querySelector('aim-trust-list.theirs')!.shadowRoot!;
        await until(() => list.querySelector('button.trust'));
        list.querySelector<HTMLButtonElement>('button.trust')!.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Verified', 'Not trusted']);
        items[1]!.run();
        await until(() => transport.calls('ox', 'trust').length);
        expect(transport.calls('ox', 'trust')[0]).toMatchObject({ jid: PGP_PEER, state: 'untrusted' });
        await until(() => el.shadowRoot!.querySelector('.status.sealed .why'));
        expect(el.shadowRoot!.querySelector('.status.sealed .why')!.textContent).toMatch(/^You trust none of the keys of /);
    });

    it('judges a key by what the library says of it', () => {
        const k = (over: object) => keyFrom({ fingerprint: 'AA', trust: 'undecided', active: true, usable: true, revoked: false, encrypts: true, created: '', first_seen: 10, ...over });
        expect(keyFault(k({}))).toBe('');
        expect(keyFault(k({ revoked: true, active: false }))).toBe('revoked');
        expect(keyFault(k({ active: false }))).toBe('gone');
        expect(keyFault(k({ encrypts: false }))).toBe('expired');
        const now = k({ first_seen: 20 });
        expect(keyChanged(now, [now, k({ fingerprint: 'BB', active: false })])).toBe(true);
        // A second key beside one still in use is no change; nor is one the user has judged.
        expect(keyChanged(now, [now, k({ fingerprint: 'BB' })])).toBe(false);
        const judged = k({ first_seen: 20, trust: 'trusted' });
        expect(keyChanged(judged, [judged, k({ fingerprint: 'BB', active: false })])).toBe(false);
        const rows = pgpRows([now, k({ fingerprint: 'BB', active: false }), k({ fingerprint: 'CC', encrypts: false, first_seen: 30 })]);
        expect(rows.map((r) => [r.fingerprint, r.newFingerprint, r.trust, r.active, r.state])).toEqual([
            ['BB', 'AA', 'compromised', true, ''],
            ['CC', '', 'undecided', false, 'Expired'],
        ]);
    });
});
