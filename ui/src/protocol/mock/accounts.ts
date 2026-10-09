import type { JsonValue } from '../frames.js';
import type { DataForm } from '../model.js';
import { AVATARS } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * The account pages' methods: registration, the nickname, the account's own
 * picture. What `mock-transport.ts`'s switch does not already answer.
 */

// -- registration (XEP-0077), keyed by the client's token --------------------

interface SignUp {
    host: string;
}

function signUps(ctx: MockContext): Map<string, SignUp> {
    let m = ctx.state.get('register') as Map<string, SignUp> | undefined;
    if (!m) ctx.state.set('register', (m = new Map()));
    return m;
}

function session(ctx: MockContext, token: string): SignUp {
    const s = signUps(ctx).get(token);
    // `register.tcl`'s own words for a token nobody connected.
    if (!s) throw new Error(`No registration session for token "${token}"`);
    return s;
}

/*
 * `connect` is a notify whose answer is an event: `<Form>` once the server
 * has sent its questions, then one `<MediaReady>` per CAPTCHA -- in that
 * order, so a client has the form before it is asked to fetch a picture for
 * it. A host named `closed.example` is one that hands out no accounts.
 */
mockHandler('register.connect', (args, ctx) => {
    const token = String(args.token ?? '');
    // `domain` since libtacky 1.0.0-alpha9; `host` alone is its old spelling.
    const host = String(args.domain ?? args.host ?? '');
    signUps(ctx).set(token, { host });
    ctx.later(() => {
        if (!signUps(ctx).has(token)) return;
        if (host === 'closed.example') {
            ctx.emit('register', 'Error', { token, message: 'Server does not support in-band registration' });
            return;
        }
        ctx.emit('register', 'Form', { token });
        ctx.later(() => ctx.emit('register', 'MediaReady', { token, var: 'ocr' }), 20);
    }, 250);
});

mockHandler('register.form', (args, ctx) => {
    session(ctx, String(args.token ?? ''));
    return REGISTER_FORM as unknown as JsonValue;
});

mockHandler('register.media', (args, ctx) => {
    session(ctx, String(args.token ?? ''));
    return args.var === 'ocr' ? CAPTCHA_PNG : '';
});

/*
 * The verdict, as an event. `taken` is a username the server already has,
 * and a wrong CAPTCHA is refused the way ejabberd refuses one.
 */
mockHandler('register.submit', (args, ctx) => {
    const token = String(args.token ?? '');
    session(ctx, token);
    const values = (args.values ?? {}) as Record<string, JsonValue>;
    ctx.later(() => {
        if (values.username === 'taken') {
            ctx.emit('register', 'Error', { token, message: 'The requested username already exists' });
        } else if (values.ocr !== undefined && values.ocr !== 'quack') {
            ctx.emit('register', 'Error', { token, message: 'The CAPTCHA verification has failed' });
        } else {
            ctx.emit('register', 'Success', { token });
        }
    }, 300);
});

mockHandler('register.cancel', (args, ctx) => {
    signUps(ctx).delete(String(args.token ?? ''));
});

// -- the account's own name and picture ---------------------------------------

/** A request, as `nick.tcl` answers it: the save is done when it replies. */
mockHandler('nick.set', (args, ctx) => {
    const nick = String(args.nick ?? '');
    if (nick === 'refused') throw new Error('forbidden');
    ctx.state.set(`nick:${ctx.acc}`, nick);
    ctx.later(() => ctx.emit('nick', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
});

/*
 * Published in the two steps `avatar.tcl` narrates, then the ordinary
 * `<Update>` every client learns a picture from. The bytes go where the
 * switch's `avatar.data` looks for them.
 */
mockHandler('avatar.publish', (args, ctx) => {
    const acc = ctx.acc;
    const data = String(args.data ?? '');
    const type = String(args.type ?? '') || 'image/png';
    // XEP-0084 has every avatar offer a PNG, and tacky refuses one without.
    if (type !== 'image/png' && !args.png) {
        throw new Error(`avatar publish: XEP-0084 needs an image/png; -data is ${type}, so give the PNG as -png`);
    }
    const hash = `mock-${data.length.toString(16)}-${Date.now().toString(16)}`;
    ctx.emit('avatar', 'Progress', { acc, message: 'Uploading avatar data...' });
    ctx.emit('avatar', 'Progress', { acc, message: 'Updating metadata...' });
    AVATARS[acc] = { hash, data };
    ctx.later(() => ctx.emit('avatar', 'Update', { acc, jid: acc, hash }), 10);
});

mockHandler('avatar.disable', (_args, ctx) => {
    const acc = ctx.acc;
    delete AVATARS[acc];
    ctx.later(() => ctx.emit('avatar', 'Update', { acc, jid: acc, hash: '' }), 10);
});

/**
 * A registration form with one field of every type the renderer handles, a
 * hidden one it must not draw, and a CAPTCHA. Keyed by `var`, as tacky's
 * `form` dict is on the wire.
 */
const REGISTER_FORM: DataForm = {
    title: 'Register an account',
    instructions: 'Choose a name and a password. The pond is small; be kind.',
    fields: [
        { var: 'FORM_TYPE', type: 'hidden', label: '', required: false, value: ['jabber:iq:register'], options: [] },
        { type: 'fixed', label: '', required: false, value: ['This server is run by volunteers.'], options: [] },
        { var: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
        { var: 'password', type: 'text-private', label: 'Password', required: true, value: [], options: [] },
        {
            var: 'email',
            type: 'text-single',
            label: 'Email',
            desc: 'Only for password resets.',
            required: false,
            value: [],
            options: [],
        },
        {
            var: 'locale',
            type: 'list-single',
            label: 'Language',
            required: false,
            value: ['en'],
            options: [
                { label: 'English', value: 'en' },
                { label: 'Eesti', value: 'et' },
                { label: 'Русский', value: 'ru' },
            ],
        },
        {
            var: 'interests',
            type: 'list-multi',
            label: 'Interests',
            required: false,
            value: ['ducks'],
            options: [
                { label: 'Ducks', value: 'ducks' },
                { label: 'Tcl', value: 'tcl' },
                { label: 'Rust', value: 'rust' },
            ],
        },
        { var: 'bio', type: 'text-multi', label: 'About you', required: false, value: [], options: [] },
        {
            var: 'ocr',
            type: 'text-single',
            label: 'Type the word in the picture',
            required: true,
            value: [],
            options: [],
            media: { cid: 'sha1+mock@bob.xmpp.org', type: 'image/png' },
        },
        { var: 'tos', type: 'boolean', label: 'I accept the terms', required: true, value: ['0'], options: [] },
    ],
};

/** A small striped PNG standing in for a CAPTCHA (the word is "quack"). */
const CAPTCHA_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAeklEQVR42u2ZyQ0AIAjAHMcRndg1dAUTbmwT/+0PYQwAAMjCXvO8vpLS6WI05EMiNMXdQyzlzSM85M0iPOVNIkoHRMirRUTKq0QQEBmQQV4UQQABBBBAAAEEME4wjRYPKP8j41P/62qFzVzb3WiL7XSb+0CLCw0AgIgL4GPkqbYdKvsAAAAASUVORK5CYII=';
