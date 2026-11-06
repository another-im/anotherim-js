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

    it('fails with the reply when the form cannot be had', async () => {
        const { transport, reg } = await started();
        transport.event('register', 'Form', { token: reg.token });
        transport.fail('register', 'form', 'No registration form available');
        await flush();
        expect([reg.state, reg.error]).toEqual(['failed', 'No registration form available']);
    });
});
