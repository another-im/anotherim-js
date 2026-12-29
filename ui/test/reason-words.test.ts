/**
 * The page's own technical sentences never reach a reader (NATREV C10-3,
 * V12-8): a request with no answer, one made while the messages are closed,
 * one of a backend that is gone, each in short words of the app's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { errorCode, errorCondition, logText, reactionReason, reason, reasonWords, refusedAs } from '../src/state/reason.js';
import { uploadError } from '../src/state/store.js';
import { readFailure } from '../src/state/room-members.js';
import { refusal } from '../src/state/otr.js';
import { megolmRefusalText } from '../src/state/matrix.js';

describe('reasonWords', () => {
    it.each([
        ['no reply in 30000ms -- the backend must answer every token', 'No answer. Try again.'],
        [Backend.TIER_CLOSED, 'Your messages are locked'],
        ['the backend stopped: gone', 'another.im has stopped working. Restart it.'],
        ['backend stopped before it replied', 'another.im has stopped working. Restart it.'],
    ])('%s', (raw, words) => {
        expect(reasonWords(raw)).toBe(words);
        expect(reason(new BackendError('muc', 'set_config', raw))).toBe(words);
    });

    it("leaves a server's own text as it came", () => {
        expect(reasonWords('The room is closed for repairs')).toBe('The room is closed for repairs');
    });

    it("never says the app's own words for a server's text that holds them", () => {
        for (const text of ['the backend stopped: gone', 'no reply in 5ms', 'the main tier is closed', 'MESSAGE ROOM_UNKNOWN']) {
            expect(reason(new BackendError('muc', 'join', text, '', 'forbidden', 'auth'))).toBe(`Not allowed (${text})`);
            expect(reason(new BackendError('muc', 'join', text, '', 'undefined-condition', 'cancel'))).toBe(text);
            expect(uploadError(new BackendError('message', 'send_file', text, '', 'forbidden', 'auth'), new File([], 'x'))).toBe(`Not allowed (${text})`);
        }
        expect(Backend.tierRefusal('the main tier is closed', '', 'forbidden')).toBe(false);
        expect(Backend.tierRefusal('the main tier is closed')).toBe(true);
    });
});

/*
 * libtacky 1.5.0's ErrorDetail (issue #156): the code, or the stanza
 * error's condition, tells a refusal in whatever language its text is; the
 * English words are read only where the error brought neither.
 */
describe('a refusal by its code or condition', () => {
    const err = (text: string, code = '', condition = '', type = '') => new BackendError('m', 'n', text, code, condition, type);

    it("says a condition in short words, a server's text after it, no answer alone", () => {
        expect(reason(err('Здесь нельзя', '', 'forbidden', 'auth'))).toBe('Not allowed (Здесь нельзя)');
        expect(reason(err('forbidden', '', 'forbidden', 'auth'))).toBe('Not allowed');
        expect(reason(err('forbidden: Здесь нельзя', '', 'forbidden', 'auth'))).toBe('Not allowed (Здесь нельзя)');
        expect(reason(err('The archive did not respond', '', 'remote-server-timeout', 'wait'))).toBe('The server did not answer');
        expect(reason(err('Узел не найден (item-not-found)', '', 'item-not-found', 'cancel'))).toBe('Узел не найден (Not found)');
        expect(reason(err('Сеанс окончен (bad-request) (bad-sessionid)', '', 'bad-request', 'modify'))).toBe('Сеанс окончен (bad-sessionid)');
    });

    it('leaves the text of an error whose condition says nothing, or that has none', () => {
        for (const c of ['unknown', 'undefined-condition', '']) {
            expect(reason(err('Попробуйте позже', '', c, 'cancel'))).toBe('Попробуйте позже');
            expect(errorCondition(err('x', '', c))).toBe('');
        }
        expect(errorCode(new Error('CHATS ENCRYPT'))).toBe('');
    });

    it("says libtacky's own closed tier by its code", () => {
        expect(reason(err('закрыто', 'TACKY TIER call message'))).toBe('Your messages are locked');
        expect(reason(err('no such module here', 'TACKY TIER full ox'))).toBe('no such module here');
    });

    it('never takes another refusal for the one asked about by words in its text', () => {
        const signs = { code: /^A B$/, conditions: ['conflict'], text: /taken/ };
        expect(refusedAs(err('taken'), signs)).toBe(true);
        expect(refusedAs(err('занято', 'A B'), signs)).toBe(true);
        expect(refusedAs(err('занято', '', 'conflict'), signs)).toBe(true);
        expect(refusedAs(err('taken', 'A C'), signs)).toBe(false);
        expect(refusedAs(err('taken', '', 'forbidden'), signs)).toBe(false);
        // A condition that says nothing decides nothing.
        expect(refusedAs(err('taken', '', 'unknown'), signs)).toBe(true);
    });

    it('a list a role may not read (room members)', () => {
        expect(readFailure(err('Вам нельзя', '', 'forbidden', 'auth'))).toBe('Not allowed for your role');
        expect(readFailure(err('You do not have permission to do that'))).toBe('Not allowed for your role');
        expect(readFailure(err('Комнаты нет', '', 'item-not-found', 'cancel'))).toBe('Not found (Комнаты нет)');
    });

    it.each([
        ['OTR REFUSED offline', 'No device of theirs is online. A secret chat needs one.'],
        ['OTR REFUSED stranger', 'A secret chat is only for your contacts.'],
        ['OTR REFUSED disabled', 'Secret chats are turned off on this device.'],
        ['OTR REFUSED self', 'You cannot start a secret chat with yourself.'],
        ['OTR REFUSED muc', 'A room cannot have a secret chat.'],
        ['OTR NOT_ENCRYPTED', 'The secret chat is not encrypted yet.'],
        ['OTR NO_REQUEST', 'That request is no longer there.'],
        ['OTR NO_SMP', 'Nothing is waiting for an answer.'],
        ['OTR NO_FINGERPRINT', 'No fingerprint yet: the secret chat has not been set up.'],
        ['OTR FINGERPRINT_MISMATCH', 'Their key changed while you were comparing. Compare the new one.'],
        ['OTR FINGERPRINT_CHANGED', 'Their key changed. Look at the new one before you write.'],
        ['TACKY NOT_IMPLEMENTED', 'Secret chats are not available in this version.'],
    ])('a secret chat: %s', (code, said) => {
        expect(refusal(err('не вышло', code))).toBe(said);
        expect(refusal(err(code === 'TACKY NOT_IMPLEMENTED' ? 'not implemented: otr start' : `{${code}} no`))).toBe(said);
    });

    it.each([
        ['MATRIX NO_DEVICES', 'x cannot be a Megolm chat: no_devices', 'Not every member has Megolm'],
        ['MATRIX ANONYMOUS_ROOM', 'x cannot be a Megolm chat: anonymous_room', "The room hides its members' addresses"],
        ['MATRIX OPEN_ROOM', 'x cannot be a Megolm chat: open_room', 'The room is open to anyone'],
        ['MATRIX UNKNOWN_ROOM', 'x cannot be a Megolm chat: unknown_room', "The room hasn't said what kind it is yet"],
        ['MATRIX NO_MEMBERS', 'x cannot be a Megolm chat: no_members', "The room's member list hasn't come yet"],
        ['MATRIX NO_USER', 'x cannot be a Megolm chat: no_user', "This address can't use Megolm"],
        ['MATRIX NOT_READY', 'Megolm is off for this account', 'Megolm is off for this account'],
    ])('Megolm refused: %s', (code, words, said) => {
        expect(megolmRefusalText('не вышло', code)).toBe(said);
        expect(megolmRefusalText(words)).toBe(said);
    });
});

describe('over the mock (mock.fail with a detail)', () => {
    let rig: MockRig;
    afterEach(() => rig?.stop());

    it('the fourth element reaches the error, and goes with its rule', async () => {
        rig = await mockRig();
        const ask = () => rig.call('polls', 'send').then(() => null, (e: unknown) => e as BackendError);
        await rig.call('mock', 'fail', { method: 'polls.send', reason: 'Нельзя', detail: { condition: 'forbidden', type: 'auth' } });
        expect(await ask()).toMatchObject({ condition: 'forbidden', type: 'auth', code: '' });
        expect(reason(await ask())).toBe('Not allowed (Нельзя)');
        await rig.call('mock', 'fail', { method: 'polls.send', reason: 'Нельзя' });
        expect(await ask()).toMatchObject({ condition: '', type: '' });
        expect(reason(await ask())).toBe('Нельзя');
    });
});

/*
 * `ErrorDetail.text` (issue #346): what the server, room or service wrote
 * with its refusal. Shown quoted, on one line; never in what is logged.
 */
describe("a refusal's own words", () => {
    const err = (message: string, condition: string, text: string, code = '') => new BackendError('muc', 'role', message, code, condition, 'cancel', text);

    it('are quoted after ours, or alone where the condition says nothing', () => {
        expect(reason(err('The server does not allow that action', 'not-allowed', 'Moderators only'))).toBe('Not allowed (“Moderators only”)');
        expect(reason(err('The action could not be completed', 'undefined-condition', 'Too many admins'))).toBe('“Too many admins”');
        // libtacky's message holds them already: said once.
        expect(reason(err('Too many admins (resource-constraint)', 'resource-constraint', 'Too many admins'))).toBe('The server is busy (“Too many admins”)');
        expect(reactionReason(err('the reaction was not sent: no', 'forbidden', 'no reactions here'))).toBe('Not allowed (“no reactions here”)');
        expect(readFailure(err('You do not have permission to do that', 'forbidden', 'Owners only'))).toBe('Not allowed for your role (“Owners only”)');
        expect(uploadError(err('send_file: no', 'not-acceptable', 'File too large'), new File([], 'x'))).toBe('Not accepted (“File too large”)');
    });

    it('are one line of plain characters, and no longer than one', () => {
        expect(reason(err('x', 'not-allowed', ' Ask\n\tan \u202eadmin <b>now</b> '))).toBe('Not allowed (“Ask an admin <b>now</b>”)');
        expect([...reason(err('x', 'undefined-condition', 'No. '.repeat(125)))]).toHaveLength(202);
    });

    it('leave what is said as it was where there are none, or only the condition again', () => {
        for (const text of ['', ' ', 'not-allowed']) expect(reason(err('The server does not allow that action', 'not-allowed', text))).toBe('Not allowed (The server does not allow that action)');
        expect(reason(err('закрыто', 'forbidden', 'locked', 'TACKY TIER call message'))).toBe('Your messages are locked');
    });

    it('are in nothing that is logged or printed of the error', () => {
        const long = `${'secret words '.repeat(38)}secret`.slice(0, 500);
        for (const e of [
            err('Could not publish: Ann left at noon (forbidden)', 'forbidden', 'Ann left at noon'),
            err(`${long} and more of the secret (forbidden)`, 'forbidden', long),
            err('The server does not allow that action', 'not-allowed', 'Ann left at noon'),
        ]) {
            for (const out of [logText(e), String(e), e.message, e.stack ?? '', JSON.stringify(e), JSON.stringify({ ...e })]) expect(out).not.toMatch(/Ann|secret/);
            expect(e.said).not.toBe('');
        }
        expect(logText(err('Could not publish: Ann left at noon (forbidden)', 'forbidden', 'Ann left at noon'))).toBe('muc.role: Could not publish: … (forbidden)');
        expect(logText(err('refused: forbidden', 'forbidden', 'forbidden'))).toBe('muc.role: refused: forbidden');
    });

    it("come with the frame of libtacky's", async () => {
        const rig = await mockRig();
        await rig.call('mock', 'fail', { method: 'muc.kick', reason: 'The action could not be completed', detail: { condition: 'resource-constraint', type: 'wait', text: 'Slow down' } });
        const e = await rig.call('muc', 'kick', { acc: 'ann@another.im', jid: 'x@y', nick: 'z' }).catch((x: unknown) => x);
        expect(reason(e)).toBe('The server is busy (“Slow down”)');
        await rig.stop();
    });
});
