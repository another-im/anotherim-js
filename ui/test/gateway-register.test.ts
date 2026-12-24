// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { WireForm } from '../src/state/forms.js';
import { AUTO_ROUND_MS, GatewayRegistration, KEPT_LINK_KEY, KEPT_LINK_MS, linkSession, restoreLink, takeKeptLink, waitingStage } from '../src/state/gateway-register.js';
import { gateways } from '../src/state/gateways.js';
import { needsLink } from '../src/state/gateways.js';
import { Store } from '../src/state/store.js';
import { standing } from '../src/views/sheets/disco-browser.js';
import type { AimGatewayRegister } from '../src/views/sheets/gateway-register.js';
import '../src/views/sheets/disco-browser.js';
import '../src/views/sheets/gateway-register.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'toomas@another.im';
const REGISTER = 'jabber:iq:register';
const COMMANDS = 'http://jabber.org/protocol/commands';

const TG = {
    jid: 'tg.x',
    name: 'Telegram',
    category: 'gateway',
    type: 'telegram',
    features: [COMMANDS, REGISTER, 'jabber:iq:gateway'],
    identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }],
};
const WA = { ...TG, jid: 'wa.x', name: 'WhatsApp', type: 'whatsapp', features: [REGISTER], identities: [{ category: 'gateway', type: 'whatsapp', name: 'WhatsApp' }] };

/** A tackygram stage's form, as libtacky hands it on. */
function stageForm(step: string, fields: WireForm['fields'] = []): WireForm {
    return {
        type: 'form',
        instructions: `the ${step} stage`,
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', value: [REGISTER] },
            { var: 'step', type: 'hidden', value: [step] },
            { var: 'seen', type: 'hidden', value: ['3'] },
            ...fields,
        ],
    };
}
const PHONE = stageForm('method', [{ var: 'phone', type: 'text-single', label: 'Phone number', required: false, value: [] }]);
const CODE = stageForm('code', [{ var: 'code', type: 'text-single', label: 'Code', required: true, value: [] }]);
const QR = stageForm('qr', [{ var: 'qr', type: 'fixed', label: 'QR code', value: [], media: { cid: 'sha1+1@bob.xmpp.org', type: 'image/png' } }]);

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
    sessionStorage.clear();
});

describe('a gateway that registers (XEP-0077)', () => {
    it('stands by what its registration says, not its presence; one without, by its presence as before', () => {
        const g = { features: [REGISTER], commands: false, registers: true, show: 'offline', kind: 'telegram' };
        // Not asked yet: by its presence, offline to us, as before.
        expect(needsLink(g)).toBe(true);
        expect(needsLink({ ...g, show: '' })).toBe(false);
        expect(needsLink({ ...g, registered: true })).toBe(false);
        // Registered says linked even while its presence has not come.
        expect(needsLink({ ...g, show: 'offline', registered: true })).toBe(false);
        expect(needsLink({ ...g, show: '', registered: false })).toBe(true);
        const row = { jid: 'wa.x', name: 'WhatsApp', category: 'gateway', type: 'whatsapp', identities: [], features: [REGISTER], kind: 'whatsapp', commands: false, registers: true, show: '', status: '' };
        expect(standing({ ...row, registered: false })).toBe('unlinked');
        expect(standing({ ...row, registered: true })).toBe('linked');
        expect(standing({ ...row, registers: false, features: [] })).toBe('server');
    });

    it('is asked its registration once listed, and again when its presence moves', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG, WA]);
        expect(transport.calls('gateway', 'registration').map(([a]) => a.jid)).toEqual(['tg.x', 'wa.x']);
        const [tg, wa] = transport.calls('gateway', 'registration');
        transport.deliver(['result', tg![1]!, { registered: true }]);
        transport.deliver(['result', wa![1]!, { registered: false, form: PHONE as unknown as JsonValue }]);
        await flush();
        expect(gateways(store).list(ACC).map((g) => [g.jid, g.registers, g.registered])).toEqual([
            ['tg.x', true, true],
            ['wa.x', true, false],
        ]);
        transport.event('presence', 'Changed', { acc: ACC, jid: 'wa.x' });
        expect(transport.calls('gateway', 'registration')).toHaveLength(3);
        // Listed again: what was known stays, nothing asked twice.
        gateways(store).apply(ACC, [TG, WA]);
        expect(transport.calls('gateway', 'registration')).toHaveLength(3);
        expect(gateways(store).find(ACC, 'tg.x')!.registered).toBe(true);
    });

    it('gets its form back as it came, `legacy` and all, with values for its own fields alone, after a reload too (libtacky #145)', async () => {
        const { transport, backend } = await fakeBackend();
        const form: WireForm = { ...CODE, legacy: true };
        const answers = { code: ['12345'], stray: ['x'] };
        const ctl = new GatewayRegistration(backend, ACC, 'tg.x');
        ctl.start();
        transport.answer('gateway', 'registration', { registered: false, form: form as unknown as JsonValue });
        await flush();
        ctl.submit(answers);
        const again = new GatewayRegistration(backend, ACC, 'tg.x');
        again.resume(JSON.parse(JSON.stringify(form)) as WireForm, '');
        again.submit(answers);
        const sent = transport.calls('gateway', 'register').map(([a]) => a);
        expect(sent).toEqual([
            { acc: ACC, jid: 'tg.x', form, values: { code: '12345' } },
            { acc: ACC, jid: 'tg.x', form, values: { code: '12345' } },
        ]);
    });

    it('is asked no registration while a Link sheet is open on it, and once when it closes (#71)', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        expect(transport.calls('gateway', 'registration')).toHaveLength(1);
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        // The sheet's own get.
        expect(transport.calls('gateway', 'registration')).toHaveLength(2);
        // The gateway's presence moves as its login starts, and with the
        // user's other devices: a get now would start the login over.
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        transport.event('presence', 'Changed', { acc: ACC, jid: 'TG.x' });
        gateways(store).readRegistration(ACC, 'tg.x');
        expect(transport.calls('gateway', 'registration')).toHaveLength(2);
        // Closed: what moved meanwhile is read once.
        el.remove();
        expect(transport.calls('gateway', 'registration')).toHaveLength(3);
        transport.event('presence', 'Changed', { acc: ACC, jid: 'tg.x' });
        expect(transport.calls('gateway', 'registration')).toHaveLength(4);
    });

    it('reads nothing when a Link sheet closes with no presence moved meanwhile', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        const first = gateways(store).linking(ACC, 'tg.x');
        const second = gateways(store).linking(ACC, 'tg.x');
        first();
        first();
        second();
        expect(transport.calls('gateway', 'registration')).toHaveLength(1);
    });
});

describe('registering with a gateway (GatewayRegistration)', () => {
    async function rig() {
        const { transport, backend } = await fakeBackend();
        const done = vi.fn();
        const reg = new GatewayRegistration(backend, ACC, 'tg.x', done);
        return { transport, reg, done };
    }

    it('asks the form, sends it with the answers, takes the next form from the refusal with its words, and ends registered', async () => {
        const { transport, reg, done } = await rig();
        reg.start();
        expect(transport.calls('gateway', 'registration')[0]![0]).toEqual({ acc: ACC, jid: 'tg.x' });
        expect(reg.state.phase).toBe('asking');
        transport.answer('gateway', 'registration', { registered: false, instructions: 'Link your Telegram account.', form: PHONE as unknown as JsonValue });
        await flush();
        expect(reg.state).toMatchObject({ phase: 'form', instructions: 'Link your Telegram account.', error: '' });
        reg.submit({ phone: ['+3725551234'] });
        expect(reg.state.phase).toBe('sending');
        const [args] = transport.calls('gateway', 'register')[0]!;
        // The form goes back as it came, hidden fields and all; the answers beside it.
        expect(args).toEqual({ acc: ACC, jid: 'tg.x', form: PHONE, values: { phone: '+3725551234' } });
        transport.answer('gateway', 'register', { registered: false, form: CODE as unknown as JsonValue, instructions: 'the code stage', error: 'Telegram sent you a login code.' });
        await flush();
        expect(reg.state).toMatchObject({ phase: 'form', form: CODE, error: 'Telegram sent you a login code.' });
        reg.submit({ code: ['11111'] });
        transport.answer('gateway', 'register', { registered: false, form: CODE as unknown as JsonValue, instructions: 'the code stage', error: 'wrong code' });
        await flush();
        expect(reg.state.error).toBe('wrong code');
        expect(done).not.toHaveBeenCalled();
        reg.submit({ code: ['12345'] });
        transport.answer('gateway', 'register', { registered: true });
        await flush();
        expect(reg.state.phase).toBe('done');
        expect(done).toHaveBeenCalledOnce();
    });

    it('says registered already when the get says <registered/>', async () => {
        const { transport, reg, done } = await rig();
        reg.start();
        transport.answer('gateway', 'registration', { registered: true, instructions: 'Linked to Telegram as Ann.' });
        await flush();
        expect(reg.state).toMatchObject({ phase: 'already', instructions: 'Linked to Telegram as Ann.' });
        expect(done).toHaveBeenCalledOnce();
    });

    it('fails with the gateway\'s words on a refusal without a form, a get refused, and one that only sends to the web', async () => {
        const { transport, reg } = await rig();
        reg.start();
        transport.fail('gateway', 'registration', 'The service does not register accounts (service-unavailable)');
        await flush();
        expect(reg.state).toMatchObject({ phase: 'failed', error: 'The service does not register accounts (Not available)' });
        reg.start();
        transport.answer('gateway', 'registration', { registered: false, url: 'https://tg.x/join', instructions: 'On the web' });
        await flush();
        expect(reg.state).toMatchObject({ phase: 'failed', error: 'This gateway links on the web: https://tg.x/join' });
        reg.start();
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        reg.submit({});
        transport.fail('gateway', 'register', 'Linking failed: wrong phone');
        await flush();
        expect(reg.state).toMatchObject({ phase: 'failed', error: 'Linking failed: wrong phone', form: null });
    });

    it('sends a stage only waited on (a QR code) again by itself, and stops once disposed', async () => {
        vi.useFakeTimers();
        const { transport, reg } = await rig();
        expect(waitingStage(QR)).toBe(true);
        expect(waitingStage(CODE)).toBe(false);
        expect(waitingStage({ fields: [{ var: 'step', type: 'hidden', value: ['qr'] }] })).toBe(false);
        // A login stage's form: only https://ns.another.im/gateway-login/1, the retired names are not.
        const login = (type: string, step: string) => ({ fields: [{ var: 'FORM_TYPE', type: 'hidden', value: [type] }, { var: 'step', type: 'hidden', value: [step] }] });
        expect(waitingStage(login('https://ns.another.im/gateway-login/1', 'qr'))).toBe(true);
        expect(waitingStage(login('https://ns.another.im/gateway-login/1', 'wait'))).toBe(true);
        expect(waitingStage(login('urn:tacky:gateway-login:1', 'wait'))).toBe(false);
        expect(waitingStage(login('urn:tackygram:login:1', 'wait'))).toBe(false);
        expect(waitingStage(login('https://ns.another.im/gateway-login/1', 'code'))).toBe(false);
        expect(waitingStage(login('urn:example:other', 'qr'))).toBe(false);
        reg.start();
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await vi.advanceTimersByTimeAsync(0);
        reg.submit({});
        transport.answer('gateway', 'register', { registered: false, form: QR as unknown as JsonValue, media: { qr: { type: 'image/png', data: 'AAAA' } } });
        await vi.advanceTimersByTimeAsync(0);
        expect(reg.state.media).toEqual({ qr: { type: 'image/png', data: 'AAAA' } });
        expect(transport.calls('gateway', 'register')).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(AUTO_ROUND_MS);
        expect(transport.calls('gateway', 'register')).toHaveLength(2);
        expect(transport.calls('gateway', 'register')[1]![0].form).toEqual(QR);
        transport.answer('gateway', 'register', { registered: false, form: QR as unknown as JsonValue });
        await vi.advanceTimersByTimeAsync(0);
        reg.dispose();
        await vi.advanceTimersByTimeAsync(AUTO_ROUND_MS * 2);
        expect(transport.calls('gateway', 'register')).toHaveLength(2);
    });
});

describe('no Back; Cancel drops the login and the next Link starts at the choice (#55, #63)', () => {
    async function linkSheet() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        store.ui.open('gateway-register', { acc: ACC, jid: 'tg.x', name: 'Telegram' });
        const id = store.ui.state.sheets.at(-1)!.id;
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        return { transport, store, el, id, root: el.shadowRoot! };
    }

    it('shows no Back at any stage; Cancel on the QR code closes the sheet and asks afresh, which drops the login at the gateway', async () => {
        vi.useFakeTimers();
        const { transport, store, el, id, root } = await linkSheet();
        transport.answer('gateway', 'registration', { registered: false, instructions: 'Link your Telegram account.', form: PHONE as unknown as JsonValue });
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(root.querySelector('.back')).toBeNull();
        root.querySelector<HTMLButtonElement>('.next')!.click();
        transport.answer('gateway', 'register', { registered: false, form: QR as unknown as JsonValue, media: { qr: { type: 'image/png', data: 'AAAA' } } });
        await vi.advanceTimersByTimeAsync(0);
        await el.updateComplete;
        expect(el.registration!.state.form).toEqual(QR);
        expect(root.querySelector('.back')).toBeNull();
        // The QR code goes again by itself; Cancel while that round is held.
        await vi.advanceTimersByTimeAsync(AUTO_ROUND_MS);
        expect(transport.calls('gateway', 'register')).toHaveLength(2);
        const asked = transport.calls('gateway', 'registration').length;
        const closed = vi.fn();
        el.addEventListener('close', closed);
        const cancel = root.querySelector<HTMLButtonElement>('.dismiss')!;
        expect(cancel.textContent!.trim()).toBe('Cancel');
        cancel.click();
        expect(closed).toHaveBeenCalledTimes(1);
        // What <aim-overlays> does with the close: the sheet goes, then its element.
        store.ui.close(id);
        el.remove();
        // The sheet gone: a fresh get, which tackygram answers by cancelling the login.
        expect(transport.calls('gateway', 'registration')).toHaveLength(asked + 1);
        // The held round's answer goes nowhere, and no round follows.
        transport.answer('gateway', 'register', { registered: false, form: QR as unknown as JsonValue });
        await vi.advanceTimersByTimeAsync(AUTO_ROUND_MS * 2);
        expect(transport.calls('gateway', 'register')).toHaveLength(2);
    });

    it('Esc on a later stage closes the sheet rather than going back a step', async () => {
        const { transport, store, el, id } = await linkSheet();
        transport.answer('gateway', 'registration', { registered: false, form: CODE as unknown as JsonValue });
        await flush();
        await el.updateComplete;
        expect(store.ui.back(id)).toBe(true);
        expect(store.ui.state.sheets.some((s) => s.id === id)).toBe(false);
        el.remove();
    });

    it('Link again after a Cancel draws what the gateway answers, the choice of method', async () => {
        const first = await linkSheet();
        first.transport.answer('gateway', 'registration', { registered: false, form: QR as unknown as JsonValue });
        await flush();
        const asked = first.transport.calls('gateway', 'registration').length;
        first.store.ui.close(first.id);
        first.el.remove();
        expect(first.transport.calls('gateway', 'registration')).toHaveLength(asked + 1);
        const again = await linkSheet();
        again.transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        await again.el.updateComplete;
        expect(again.el.registration!.state).toMatchObject({ phase: 'form', form: PHONE });
        expect(again.root.querySelector('.back')).toBeNull();
        again.el.remove();
    });

    it('closed half way through a login (or with the choice sent and unanswered), asks afresh; closed on the method or linked, asks nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const reg = new GatewayRegistration(backend, ACC, 'tg.x');
        reg.start();
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        reg.submit({});
        transport.answer('gateway', 'register', { registered: false, form: QR as unknown as JsonValue });
        await flush();
        expect(reg.loginUnderWay).toBe(true);
        reg.dispose();
        expect(transport.calls('gateway', 'registration')).toHaveLength(2);
        // The phone number sent, the code not asked yet: under way too.
        const sent = await fakeBackend();
        const mid = new GatewayRegistration(sent.backend, ACC, 'tg.x');
        mid.start();
        sent.transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        expect(mid.loginUnderWay).toBe(false);
        mid.submit({ phone: ['+3725551234'] });
        expect(mid.loginUnderWay).toBe(true);
        mid.dispose();
        expect(sent.transport.calls('gateway', 'registration')).toHaveLength(2);
        const other = await fakeBackend();
        const quiet = new GatewayRegistration(other.backend, ACC, 'tg.x');
        quiet.start();
        other.transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        quiet.dispose();
        expect(other.transport.calls('gateway', 'registration')).toHaveLength(1);
    });
});

describe('the Link sheet and Unlink in Service discovery', () => {
    async function browser() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-disco-browser');
        el.store = store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('disco', 'info', { identities: [{ category: 'server', type: 'im', name: 'ejabberd' }], features: [], forms: [] });
        transport.answer('disco', 'items', [TG, WA].map((x) => ({ jid: x.jid, name: x.name, node: '' })));
        transport.answer('search', 'services', [TG, WA] as never);
        await flush();
        for (const [a, id] of transport.calls('gateway', 'registration')) {
            transport.deliver(['result', id!, a.jid === 'tg.x' ? { registered: false, form: PHONE as unknown as JsonValue } : { registered: true }]);
        }
        await flush();
        await el.updateComplete;
        return { transport, store, el, root: el.shadowRoot! };
    }

    it('links by registration in its own sheet, and unlinks by <remove/> once asked', async () => {
        const { transport, store, el, root } = await browser();
        const rows = [...root.querySelectorAll<HTMLElement>('.row.gateway')];
        expect(rows.map((r) => [r.dataset.jid, r.dataset.standing])).toEqual([
            ['tg.x', 'unlinked'],
            ['wa.x', 'linked'],
        ]);
        rows[0]!.querySelector<HTMLButtonElement>('.link')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'gateway-register', props: { acc: ACC, jid: 'tg.x', name: 'Telegram' } });
        // Unlink asks first: no, nothing sent; yes, <remove/>.
        rows[1]!.querySelector<HTMLButtonElement>('.unlink')!.click();
        await flush();
        let d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Unlink WhatsApp?');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(transport.calls('gateway', 'unregister')).toHaveLength(0);
        rows[1]!.querySelector<HTMLButtonElement>('.unlink')!.click();
        await flush();
        d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        expect(transport.calls('gateway', 'unregister')[0]![0]).toEqual({ acc: ACC, jid: 'wa.x' });
        transport.answer('gateway', 'unregister', '');
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.row.gateway[data-jid="wa.x"]')!.dataset.standing).toBe('unlinked');
    });

    it('a refused unlink says why and keeps the row linked', async () => {
        const { transport, store, el, root } = await browser();
        root.querySelector<HTMLButtonElement>('.row.gateway[data-jid="wa.x"] .unlink')!.click();
        await flush();
        const d = store.ui.state.dialog;
        if (d?.type === 'confirm') d.resolve(true);
        await flush();
        transport.fail('gateway', 'unregister', 'not-allowed');
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toBe('Could not unlink WhatsApp: Not allowed');
        expect(root.querySelector<HTMLElement>('.row.gateway[data-jid="wa.x"]')!.dataset.standing).toBe('linked');
    });

    it('draws the QR code centred and sized to the sheet, and the gateway\'s instructions once (#56)', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        // tackygram's <instructions/> are the form's own: said once, by the form.
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        el.registration!.submit({});
        // XEP-0077 3.3's text on a QR stage is "scan the code", not a refusal: no red line.
        transport.answer('gateway', 'register', { registered: false, instructions: 'the qr stage', error: 'Scan the code.', form: QR as unknown as JsonValue, media: { qr: { type: 'image/png', data: 'iVBORw0K' } } });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.instructions')).toBeNull();
        expect(root.querySelector('.refused')).toBeNull();
        el.registration!.dispose();
        const form = root.querySelector('aim-data-form')!;
        await form.updateComplete;
        expect(form.shadowRoot!.querySelector('.instructions')!.textContent).toBe('the qr stage');
        const img = form.shadowRoot!.querySelector<HTMLImageElement>('img.media')!;
        expect(img.classList.contains('code')).toBe(true);
        const css = String((form.constructor as typeof HTMLElement & { styles: unknown[] }).styles.map(String).join('\n'));
        expect(css).toMatch(/\.media\.code \{[^}]*margin: 4px auto 10px[^}]*\}/);
        expect(css).toMatch(/\.media\.code \{[^}]*min-width: min\(100%, 240px\)[^}]*\}/);
    });

    it('the sheet draws the form, sends it with Next, shows the refusal\'s words, and says linked at the end', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        transport.answer('gateway', 'registration', { registered: false, instructions: 'Link your Telegram account.', form: PHONE as unknown as JsonValue });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Link Telegram');
        expect(root.querySelector('.instructions')!.textContent).toBe('Link your Telegram account.');
        expect(root.querySelector('aim-data-form')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.next')!.click();
        expect(transport.calls('gateway', 'register')).toHaveLength(1);
        transport.answer('gateway', 'register', { registered: false, form: CODE as unknown as JsonValue, instructions: 'the code stage', error: 'wrong code' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.refused')!.textContent).toBe('wrong code');
        // A required field left empty is not sent.
        root.querySelector<HTMLButtonElement>('.next')!.click();
        await el.updateComplete;
        expect(transport.calls('gateway', 'register')).toHaveLength(1);
        expect(root.textContent).toContain('Fill in the required fields first.');
        el.registration!.submit({ code: ['12345'] });
        transport.answer('gateway', 'register', { registered: true });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.linked')!.textContent).toBe('Telegram is linked.');
        expect(root.querySelector('.next')).toBeNull();
        expect(gateways(store).find(ACC, 'tg.x')!.registered).toBe(true);
    });

    it('keeps a two-step password hidden while it is sent: dots, never the password, until the gateway answers', async () => {
        // The form goes read-only while Next waits on the gateway, and drew
        // every answer as text, the password too (reported by tlasol).
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const PASSWORD = stageForm('password', [{ var: 'password', type: 'text-private', label: 'Password', required: true, value: [] }]);
        transport.answer('gateway', 'registration', { registered: false, form: PASSWORD as unknown as JsonValue });
        await flush();
        await el.updateComplete;
        const form = root.querySelector('aim-data-form')!;
        await form.updateComplete;
        const input = form.shadowRoot!.querySelector<HTMLInputElement>('input[name="password"]')!;
        expect(input.type).toBe('password');
        input.value = 'hunter2-secret';
        input.dispatchEvent(new Event('input'));
        root.querySelector<HTMLButtonElement>('.next')!.click();
        await el.updateComplete;
        await form.updateComplete;
        expect(transport.calls('gateway', 'register')).toHaveLength(1);
        expect(form.readonly).toBe(true);
        const answer = form.shadowRoot!.querySelector<HTMLElement>('.answer[data-var="password"] .values')!;
        expect(answer.textContent).toBe('\u2022'.repeat(8));
        expect(form.shadowRoot!.textContent).not.toContain('hunter2-secret');
        expect(root.textContent).not.toContain('hunter2-secret');
    });
});

describe('the Link sheet keeps its login across the app leaving and coming back (r12)', () => {
    async function atCode() {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        gateways(store).apply(ACC, [TG]);
        // The row's own read on listing, answered before the sheet opens.
        for (const [, id] of transport.calls('gateway', 'registration')) transport.deliver(['result', id!, { registered: false }]);
        await flush();
        const listed = transport.calls('gateway', 'registration').length;
        store.ui.open('gateway-register', { acc: ACC, jid: 'tg.x', name: 'Telegram' });
        const id = store.ui.state.sheets.at(-1)!.id;
        const el = mount(store);
        await el.updateComplete;
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        el.registration!.submit({ phone: ['+3725551234'] });
        transport.answer('gateway', 'register', { registered: false, form: CODE as unknown as JsonValue, instructions: 'the code stage', error: 'Telegram sent you a login code.' });
        await flush();
        await el.updateComplete;
        expect(el.registration!.state).toMatchObject({ phase: 'form', form: CODE });
        return { transport, backend, store, el, id, gets: listed + 1 };
    }

    function mount(store: Store): AimGatewayRegister {
        const el = document.createElement('aim-gateway-register') as AimGatewayRegister;
        el.store = store;
        el.acc = ACC;
        el.jid = 'tg.x';
        el.name = 'Telegram';
        document.body.appendChild(el);
        return el;
    }

    it('backgrounded and resumed (visibilitychange, Android pause/resume), asks the gateway nothing and sends the code on the same form', async () => {
        const { transport, el, gets } = await atCode();
        const hidden = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pagehide'));
        (window as unknown as { __anotherPaused?: () => void }).__anotherPaused?.();
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pageshow'));
        window.dispatchEvent(new Event('focus'));
        (window as unknown as { __anotherResumed?: (on?: boolean) => void }).__anotherResumed?.(true);
        if (hidden) Object.defineProperty(document, 'visibilityState', hidden);
        else delete (document as unknown as Record<string, unknown>).visibilityState;
        await flush();
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets);
        el.registration!.submit({ code: ['12345'] });
        const sent = transport.calls('gateway', 'register');
        expect(sent).toHaveLength(2);
        expect(sent[1]![0]).toEqual({ acc: ACC, jid: 'tg.x', form: CODE, values: { code: '12345' } });
    });

    it('its element rebuilt while the sheet stays open goes on at the code stage: no second get, the code on the same form', async () => {
        const { transport, store, el, gets } = await atCode();
        const ctl = el.registration;
        el.remove();
        // Taken out and drawn again (the overlays rebuilt): only redrawn.
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets);
        const again = mount(store);
        await again.updateComplete;
        expect(again.registration).toBe(ctl);
        expect(again.shadowRoot!.querySelector('aim-data-form')).not.toBeNull();
        // The gateway's row reads nothing meanwhile either (a reconnect, a disco refresh).
        gateways(store).readRegistration(ACC, 'tg.x');
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets);
        again.registration!.submit({ code: ['12345'] });
        expect(transport.calls('gateway', 'register').at(-1)![0]).toEqual({ acc: ACC, jid: 'tg.x', form: CODE, values: { code: '12345' } });
        transport.answer('gateway', 'register', { registered: true });
        await flush();
        expect(again.registration!.state.phase).toBe('done');
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets);
    });

    it('a page reloaded mid-login (the messages closed in the background) opens the sheet again at the code stage, asking nothing', async () => {
        await atCode();
        const kept = JSON.parse(sessionStorage.getItem(KEPT_LINK_KEY)!);
        expect(kept).toMatchObject({ acc: ACC, jid: 'tg.x', name: 'Telegram', form: CODE });
        // The new page: a new store, its gateways listed again as the account connects.
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        restoreLink(store);
        expect(sessionStorage.getItem(KEPT_LINK_KEY)).not.toBeNull();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'gateway-register', props: { acc: ACC, jid: 'tg.x', name: 'Telegram' } });
        gateways(store).apply(ACC, [TG]);
        const el = mount(store);
        await el.updateComplete;
        expect(transport.calls('gateway', 'registration')).toHaveLength(0);
        expect(el.registration!.state).toMatchObject({ phase: 'form', form: CODE });
        el.registration!.submit({ code: ['12345'] });
        expect(transport.calls('gateway', 'register')[0]![0]).toEqual({ acc: ACC, jid: 'tg.x', form: CODE, values: { code: '12345' } });
        // What was typed is never kept.
        expect(sessionStorage.getItem(KEPT_LINK_KEY) ?? '').not.toContain('12345');
        transport.answer('gateway', 'register', { registered: true });
        await flush();
        expect(sessionStorage.getItem(KEPT_LINK_KEY)).toBeNull();
        void backend;
    });

    it('Cancel ends it: nothing kept for a reload, and the next Link asks afresh', async () => {
        const { transport, store, el, id, gets } = await atCode();
        store.ui.close(id);
        el.remove();
        expect(sessionStorage.getItem(KEPT_LINK_KEY)).toBeNull();
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets + 1);
        linkSession(store, ACC, 'tg.x');
        expect(transport.calls('gateway', 'registration')).toHaveLength(gets + 2);
    });

    it('keeps no secret value, and drops a kept login that is too old', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const reg = linkSession(store, ACC, 'tg.x');
        transport.answer('gateway', 'registration', { registered: false, form: PHONE as unknown as JsonValue });
        await flush();
        reg.submit({ phone: ['+3725551234'] });
        const echoed = stageForm('code', [{ var: 'code', type: 'text-single', value: ['999'] }, { var: 'pw', type: 'text-private', value: ['x'] }]);
        transport.answer('gateway', 'register', { registered: false, form: echoed as unknown as JsonValue });
        await flush();
        const kept = takeKeptLink()!;
        expect(kept.form.fields.find((f) => f.var === 'code')!.value).toEqual([]);
        expect(kept.form.fields.find((f) => f.var === 'pw')!.value).toEqual([]);
        expect(kept.form.fields.find((f) => f.var === 'step')!.value).toEqual(['code']);
        sessionStorage.setItem(KEPT_LINK_KEY, JSON.stringify({ ...kept, at: 1000 }));
        expect(takeKeptLink(1000 + KEPT_LINK_MS + 1)).toBeNull();
        expect(sessionStorage.getItem(KEPT_LINK_KEY)).toBeNull();
    });
});
