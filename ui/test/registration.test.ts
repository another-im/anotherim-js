import { describe, expect, it } from 'vitest';
import { Registration, submission } from '../src/state/registration.js';
import { Store } from '../src/state/store.js';
import type { DataForm } from '../src/protocol/model.js';
import { fakeBackend, flush } from './fake-transport.js';

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('Registration', () => {
    const FORM: DataForm = {
        instructions: 'Hello',
        fields: [
            { var: 'FORM_TYPE', type: 'hidden', label: '', required: false, value: ['jabber:iq:register'], options: [] },
            { type: 'fixed', label: '', required: false, value: ['prose'], options: [] },
            { var: 'username', type: 'text-single', label: 'User', required: true, value: [], options: [] },
            { var: 'password', type: 'text-private', label: 'Pw', required: true, value: [], options: [] },
            {
                var: 'ocr',
                type: 'text-single',
                label: 'CAPTCHA',
                required: true,
                value: [],
                options: [],
                media: { cid: 'c1', type: 'image/jpeg' },
            },
            { var: 'tags', type: 'list-multi', label: 'Tags', required: false, value: ['a'], options: [] },
        ],
    };

    async function started(url = '') {
        const { transport, store } = await setup();
        const reg = new Registration(store);
        reg.start('pond.example', url);
        return { transport, store, reg };
    }

    it('connects with the token and the domain (dialled by its SRV records), and the URL only when given', async () => {
        const { transport, reg } = await started();
        expect(reg.token).toMatch(/^another-im-js-/);
        expect(transport.calls('register', 'connect')[0]).toEqual([{ token: reg.token, domain: 'pond.example' }, undefined]);
        expect(reg.state).toBe('connecting');
        const other = await started('wss://pond.example/ws');
        expect(other.transport.calls('register', 'connect')[0]![0]).toEqual({
            token: other.reg.token,
            domain: 'pond.example',
            url: 'wss://pond.example/ws',
        });
    });

    it('asks for the form on <Form> and the picture on <MediaReady>, both by token', async () => {
        const { transport, reg } = await started();
        // Another sign-up's events are not ours.
        transport.event('register', 'Form', { token: 'someone-else' });
        expect(transport.calls('register', 'form')).toHaveLength(0);
        transport.event('register', 'Form', { token: reg.token });
        expect(transport.calls('register', 'form')[0]![0]).toEqual({ token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        expect(reg.state).toBe('ready');
        // Hidden fields are kept out of sight.
        expect(reg.form!.fields.map((f) => f.var ?? '')).toEqual(['', 'username', 'password', 'ocr', 'tags']);
        transport.event('register', 'MediaReady', { token: reg.token, var: 'ocr' });
        expect(transport.calls('register', 'media')[0]![0]).toEqual({ token: reg.token, var: 'ocr' });
        transport.answer('register', 'media', 'AAAA');
        await flush();
        expect(reg.media.ocr).toBe('data:image/jpeg;base64,AAAA');
    });

    it('submits a string per field and a list for a -multi one, then learns the verdict', async () => {
        const { transport, reg } = await started();
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        reg.submit({ username: ['duck'], password: ['pw'], ocr: ['quack'], tags: ['a', 'b'] });
        expect(transport.calls('register', 'submit')[0]).toEqual([
            { token: reg.token, values: { username: 'duck', password: 'pw', ocr: 'quack', tags: ['a', 'b'] } },
            undefined,
        ]);
        expect(reg.state).toBe('submitting');
        transport.event('register', 'Error', { token: reg.token, message: 'conflict' });
        expect([reg.state, reg.error]).toEqual(['failed', 'conflict']);
        // libtacky 1.2.26 refuses to send a password over a plain stream itself, in words of its own.
        transport.event('register', 'Error', { token: reg.token, message: 'Registration refused: the connection is not encrypted' });
        expect([reg.state, reg.error]).toEqual(['failed', 'Registration refused: the connection is not encrypted']);
        // A retry reconnects with the same token; tacky replaces the session.
        reg.retry();
        expect(transport.calls('register', 'connect').map(([a]) => a.token)).toEqual([reg.token, reg.token]);
        expect(transport.calls('register', 'cancel')).toHaveLength(0);
        transport.event('register', 'Success', { token: reg.token });
        expect(reg.state).toBe('registered');
        expect(reg.registeredJid).toBe('duck@pond.example');
        expect(reg.registeredPassword).toBe('pw');
    });

    it('names an account registered with capitals in lower case, as the server binds it', async () => {
        const { transport, reg } = await started();
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        reg.submit({ username: ['Duck'], password: ['pw'], ocr: ['quack'], tags: ['a', 'b'] });
        transport.event('register', 'Success', { token: reg.token });
        expect(reg.registeredJid).toBe('duck@pond.example');
    });

    it('keeps a whole JID the server asked for, and cancels only a session it has', async () => {
        expect(submission(FORM, { username: ['a@b.c'] }).username).toBe('a@b.c');
        const { store, transport } = await setup();
        const idle = new Registration(store);
        idle.cancel();
        expect(transport.calls('register', 'cancel')).toHaveLength(0);
        idle.start('pond.example');
        idle.dispose();
        expect(transport.calls('register', 'cancel')[0]![0]).toEqual({ token: idle.token });
    });

    /*
     * ejabberd deletes a form's XEP-0158 challenge on every submit, refused
     * or not (anotherim-swift #31): a form refused for its name is spent, and
     * sent again it would answer "The CAPTCHA verification has failed" for
     * ever. The next submit asks for a fresh form and goes with it.
     */
    const POW_FORM: DataForm = { ...FORM, fields: FORM.fields.filter((f) => f.var !== 'ocr') };

    async function refused(form: DataForm) {
        const { transport, reg } = await started();
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', form as never);
        await flush();
        reg.submit({ username: ['taken'], password: ['pw'], ocr: ['quack'] });
        transport.event('register', 'Error', { token: reg.token, message: 'User already exists' });
        expect([reg.state, reg.error]).toEqual(['failed', 'User already exists']);
        return { transport, reg };
    }

    it('tells a refusal of the name from one taken, a captcha, a limit, and a server with words of its own', async () => {
        const { transport, reg } = await refused(POW_FORM);
        const said = (message: string) => {
            transport.event('register', 'Error', { token: reg.token, message });
            return reg.nameRefused;
        };
        for (const m of ['not-allowed', 'not-acceptable', 'jid-malformed', 'Not allowed', 'Malformed username']) expect(said(m), m).toBe('refused');
        for (const m of ['forbidden', 'Access denied by service policy']) expect(said(m), m).toBe('forbidden');
        for (const m of [
            'conflict',
            'User already exists',
            'The CAPTCHA verification has failed',
            'Users are not allowed to register accounts so quickly',
            'resource-constraint',
            'The password is too weak',
            'Names here have at least five letters',
        ])
            expect(said(m), m).toBe('');
        // By the condition libtacky 1.5.0 names beside the text, in whatever language that is.
        const told = (condition: string, text: string) => {
            transport.event('register', 'Error', { token: reg.token, message: text || condition, condition, type: 'cancel', text });
            return [reg.nameRefused, reg.refusal];
        };
        expect(told('jid-malformed', 'Неверное имя')).toEqual(['refused', 'Неверное имя']);
        expect(told('not-allowed', '')).toEqual(['refused', '']);
        expect(told('forbidden', '')).toEqual(['forbidden', '']);
        expect(told('forbidden', 'Access denied by service policy')).toEqual(['forbidden', '']);
        // A reason of the server's own stands beside our words, never dropped.
        expect(told('forbidden', 'Регистрация закрыта')).toEqual(['forbidden', 'Регистрация закрыта']);
        // A condition that answers more than a name says nothing of one: ejabberd's failed CAPTCHA is a not-allowed.
        expect(told('not-allowed', 'Проверка не пройдена')).toEqual(['', 'Проверка не пройдена']);
        expect(told('conflict', 'Имя занято')).toEqual(['', 'Имя занято']);
        // The next refusal with no condition is not read by this one's.
        expect(said('The password is too weak')).toBe('');
        // Before any answers went, it is not the name.
        reg.start('other.example');
        expect(said('Access denied by service policy')).toBe('');
    });

    it('after a refused submit, sends the answers with a fresh form, never the spent one', async () => {
        const { transport, reg } = await refused(POW_FORM);
        reg.submit({ username: ['duck'], password: ['pw'] });
        // No second submit of the spent form: a fresh one is asked for, same token.
        expect(transport.calls('register', 'submit')).toHaveLength(1);
        expect(transport.calls('register', 'connect').map(([a]) => a.token)).toEqual([reg.token, reg.token]);
        expect([reg.state, reg.error, reg.sending]).toEqual(['connecting', '', true]);
        transport.event('register', 'Form', { token: reg.token });
        expect(transport.calls('register', 'form')).toHaveLength(2);
        transport.answer('register', 'form', POW_FORM as never);
        await flush();
        // The fresh form comes back with what was typed, and goes at once.
        expect(reg.form!.fields.find((f) => f.var === 'username')!.value).toEqual(['duck']);
        expect(transport.calls('register', 'submit')).toHaveLength(2);
        expect(transport.calls('register', 'submit')[1]![0].values).toMatchObject({ username: 'duck', password: 'pw' });
        expect(reg.state).toBe('submitting');
        transport.event('register', 'Success', { token: reg.token });
        expect(reg.registeredJid).toBe('duck@pond.example');
    });

    it('after a refused submit with a picture, keeps the name, clears the old answer and waits for the new one', async () => {
        const { transport, reg } = await refused(FORM);
        reg.submit({ username: ['duck'], password: ['pw'], ocr: ['quack'] });
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        expect(reg.state).toBe('ready');
        const value = (v: string) => reg.form!.fields.find((f) => f.var === v)!.value;
        expect([value('username'), value('password'), value('ocr')]).toEqual([['duck'], ['pw'], []]);
        expect(transport.calls('register', 'submit')).toHaveLength(1);
        reg.submit({ ocr: ['moo'] });
        expect(transport.calls('register', 'submit')[1]![0].values).toMatchObject({ username: 'duck', ocr: 'moo' });
    });

    it('a fresh form by Refresh form or another start is not spent', async () => {
        const { transport, reg } = await refused(POW_FORM);
        reg.retry({ username: ['duck'] });
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', POW_FORM as never);
        await flush();
        expect(transport.calls('register', 'submit')).toHaveLength(1);
        reg.submit({ username: ['duck'], password: ['pw'] });
        expect(transport.calls('register', 'submit')).toHaveLength(2);
        expect(transport.calls('register', 'connect')).toHaveLength(2);
    });

    it('a form that comes after the connection failed takes its error away; the refusal of a submit stays', async () => {
        const { transport, reg } = await started();
        // The certificate is not trusted; once it is, libtacky dials again by itself.
        transport.event('register', 'Error', { token: reg.token, message: 'io: TLS with pond.example:5222: invalid peer certificate' });
        expect([reg.state, reg.error]).toEqual(['failed', 'io: TLS with pond.example:5222: invalid peer certificate']);
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        expect([reg.state, reg.error]).toEqual(['ready', '']);
        // The form is good to send, not a spent one.
        reg.submit({ username: ['ann'], password: ['pw'] });
        expect(transport.calls('register', 'submit')).toHaveLength(1);
        transport.event('register', 'Error', { token: reg.token, message: 'User already exists', condition: 'conflict' });
        // The other challenge's form, asked for with the refusal standing.
        transport.event('register', 'Form', { token: reg.token });
        transport.answer('register', 'form', FORM as never);
        await flush();
        expect(reg.error).toBe('User already exists');
    });

    it('fails with the reply when the form cannot be had', async () => {
        const { transport, reg } = await started();
        transport.event('register', 'Form', { token: reg.token });
        transport.fail('register', 'form', 'No registration form available');
        await flush();
        expect([reg.state, reg.error]).toEqual(['failed', 'No registration form available']);
    });
});
