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
    /** The challenge answered where both are offered: `pow` (tacky's default) or `captcha`. */
    challenge: string;
    /** A submit went: ejabberd deletes the form's challenge on every one, whatever the verdict. */
    spent?: boolean;
    /** The server closed the connection while the form was open (`mock.register_lapse`). */
    lapsed?: boolean;
    /** The form's number: each has a picture of its own (its cid). */
    form: number;
}

let pictures = 0;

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
 * `connect` is a notify whose answer is an event: `<Form>` (with the
 * challenges offered and the one answered, as libtacky says
 * them) once the server has sent its questions, then a `<MediaReady>` for a
 * CAPTCHA. Which challenges a host asks, by name: `closed.example` hands out
 * no accounts, `legacy.example` the pre-XEP-0004 fields alone,
 * `invited.example` registers by invitation alone (a token beginning `good`),
 * `plain.example` no challenge, `captcha.example` a picture, `pow.example`
 * a proof of work, every other both (ejabberd's captcha_pow with
 * captcha_cmd, another.im's).
 */
function offered(host: string): string[] {
    if (host === 'legacy.example' || host === 'plain.example' || host === 'invited.example') return [];
    if (host === 'captcha.example') return ['captcha'];
    if (host === 'pow.example') return ['pow'];
    return ['pow', 'captcha'];
}

function answered(s: SignUp): string {
    const o = offered(s.host);
    return o.length === 2 ? s.challenge : (o[0] ?? '');
}

function sendForm(ctx: MockContext, token: string, s: SignUp) {
    ctx.emit('register', 'Form', { token, challenges: offered(s.host), challenge: answered(s) });
    if (answered(s) === 'captcha') ctx.later(() => ctx.emit('register', 'MediaReady', { token, var: 'ocr' }), 20);
}

mockHandler('register.connect', (args, ctx) => {
    const token = String(args.token ?? '');
    // `domain`; `host` alone is its old spelling.
    const s = { host: String(args.domain ?? args.host ?? ''), challenge: String(args.challenge ?? 'pow'), form: ++pictures };
    signUps(ctx).set(token, s);
    ctx.later(() => {
        if (!signUps(ctx).has(token)) return;
        if (s.host === 'closed.example') {
            ctx.emit('register', 'Error', { token, message: 'Server does not support in-band registration' });
            return;
        }
        const preauth = String(args.preauth ?? '');
        if (s.host === 'invited.example' && !preauth.startsWith('good')) {
            const [condition, text] = preauth ? ['item-not-found', 'The token provided is either invalid or expired.'] : ['not-allowed', 'Registration on this server is by invitation only'];
            ctx.emit('register', 'Error', { token, message: text!, condition: condition!, type: 'cancel', text: text! });
            return;
        }
        sendForm(ctx, token, s);
    }, 250);
});

mockHandler('register.set_challenge', (args, ctx) => {
    const token = String(args.token ?? '');
    const s = session(ctx, token);
    if (!offered(s.host).includes(String(args.challenge))) throw new Error(`the form offers no ${String(args.challenge)} challenge`);
    s.challenge = String(args.challenge);
    ctx.later(() => sendForm(ctx, token, s));
});

/** The form as tacky hands it out: the challenge not answered left out, a proof of work's field never shown. */
mockHandler('register.form', (args, ctx) => {
    const s = session(ctx, String(args.token ?? ''));
    if (s.host === 'legacy.example') return LEGACY_FORM as unknown as JsonValue;
    const picture = answered(s) === 'captcha';
    const fields = REGISTER_FORM.fields.filter((f) => picture || !(f.var === 'ocr' || f.var?.startsWith('captcha-fallback'))).map((f) => (f.media ? { ...f, media: { ...f.media, cid: `sha1+mock${s.form}@bob.xmpp.org` } } : f));
    return { ...REGISTER_FORM, fields } as unknown as JsonValue;
});

mockHandler('register.media', (args, ctx) => {
    session(ctx, String(args.token ?? ''));
    return args.var === 'ocr' ? CAPTCHA_PNG : '';
});

/** A stanza error as `<Error>` tells it. */
function refusal(condition: string, text: string) {
    return { message: text, condition, type: 'cancel', text };
}

/*
 * The verdict, as an event. `taken` is a username the server already has,
 * and a wrong CAPTCHA is refused the way ejabberd refuses one -- as is a
 * second submit of a form with a challenge, which the first spent. After
 * `mock.register_lapse` the next submit finds the connection closed: a form
 * with a picture comes back new, asking the user again, as libtacky's does.
 */
mockHandler('register.submit', (args, ctx) => {
    const token = String(args.token ?? '');
    const s = session(ctx, token);
    const values = (args.values ?? {}) as Record<string, JsonValue>;
    if (answered(s) === 'pow') ctx.emit('register', 'Progress', { token, message: "Solving the server's proof of work" });
    if (s.lapsed && answered(s) === 'captcha') {
        s.lapsed = false;
        s.spent = false;
        s.form = ++pictures;
        ctx.later(() => sendForm(ctx, token, s), 300);
        return;
    }
    const spent = !!s.spent;
    if (offered(s.host).length) s.spent = true;
    ctx.later(() => {
        if (spent) {
            ctx.emit('register', 'Error', { token, ...refusal('not-allowed', 'The CAPTCHA verification has failed') });
        } else if (values.username === 'taken') {
            ctx.emit('register', 'Error', { token, ...refusal('conflict', 'The requested username already exists') });
        } else if (answered(s) === 'captcha' && values.ocr !== 'quack') {
            ctx.emit('register', 'Error', { token, ...refusal('not-allowed', 'The CAPTCHA verification has failed') });
        } else {
            ctx.emit('register', 'Success', { token });
        }
    }, 300);
});

mockHandler('mock.register_lapse', (_args, ctx) => {
    for (const s of signUps(ctx).values()) s.lapsed = true;
    return null;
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
        { var: 'captcha-fallback-text', type: 'fixed', label: '', required: false, value: ["If you don't see the CAPTCHA image here, visit the web page."], options: [] },
        { var: 'captcha-fallback-url', type: 'text-single', label: 'CAPTCHA web page', required: false, value: ['https://captcha.example/captcha/1/image'], options: [] },
        { var: 'tos', type: 'boolean', label: 'I accept the terms', required: true, value: ['0'], options: [] },
    ],
};

/** What register.tcl makes of a server's pre-XEP-0004 fields: no FORM_TYPE, plain fields. */
const LEGACY_FORM: DataForm = {
    legacy: true,
    title: '',
    instructions: 'Choose a username and password to register with this server.',
    fields: [
        { var: 'username', type: 'text-single', label: 'Username', required: true, value: [], options: [] },
        { var: 'password', type: 'text-private', label: 'Password', required: true, value: [], options: [] },
        { var: 'email', type: 'text-single', label: 'Email', required: false, value: [], options: [] },
    ],
};

/** A small striped PNG standing in for a CAPTCHA (the word is "quack"). */
export const CAPTCHA_PNG =
    'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAeklEQVR42u2ZyQ0AIAjAHMcRndg1dAUTbmwT/+0PYQwAAMjCXvO8vpLS6WI05EMiNMXdQyzlzSM85M0iPOVNIkoHRMirRUTKq0QQEBmQQV4UQQABBBBAAAEEME4wjRYPKP8j41P/62qFzVzb3WiL7XSb+0CLCw0AgIgL4GPkqbYdKvsAAAAASUVORK5CYII=';

/*
 * Not a tacky call: the server refuses the account's sign-in (connection.tcl
 * `conn <AuthError>`), the session down after it. `message` the server's
 * words; `code` one of libtacky's (CERT_PINNED_ONLY, DOWNGRADE_REFUSED,
 * SASL2_REQUIRED, ...) or none for a plain refusal; `relink` 1 for a
 * device link's token refused with no password to fall back on, which
 * only linking the device again can mend; `replaced` 1 for a session
 * another one took over.
 *
 *     anotherim.backend.notify('mock', 'authError', {})
 *     anotherim.backend.notify('mock', 'authError', { relink: 1, message: 'invalid-token' })
 */
mockHandler('mock.authError', (args, ctx) => {
    const on = (v: unknown) => v === true || v === 1 || v === '1';
    const acc = ctx.acc;
    ctx.state.set(`conn:${acc}`, 'disconnected');
    ctx.emit('conn', 'AuthError', {
        acc,
        message: String(args.message ?? 'not-authorized'),
        relink: on(args.relink),
        replaced: on(args.replaced),
        code: String(args.code ?? ''),
    });
    ctx.emit('conn', 'State', { acc, state: 'disconnected' });
    return null;
});
