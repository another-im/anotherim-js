import { t } from '../i18n/index.js';
import { BackendError, RouteWaits } from '../protocol/backend.js';
import { quotedWords } from './strangers-words.js';

/**
 * The text of a failed request as it came, without what is put in front of
 * it for the console -- the `module.method:` of a `BackendError`, and the
 * backend's own echo of the method's name after it (`calls.start: start:
 * calls are unavailable`). A prefix stays when nothing would be left after
 * it. An XMPP condition in front (`not-allowed: ...`) stays: the callers
 * that tell a refusal's kind (a condition, libtacky's `TACKY ...` code, its
 * English words) read it here. Not for the reader: `reason()` words it.
 * Nor for a log: it may hold a service's words (`logText`).
 */
export function rawReason(err: unknown): string {
    if (!(err instanceof BackendError)) return err instanceof Error ? err.message : String(err);
    let text = err.whole;
    for (const prefix of [`${err.module}.${err.method}: `, `${err.method}: `]) {
        if (text.startsWith(prefix) && text.length > prefix.length) text = text.slice(prefix.length);
    }
    return text;
}

/** A failure for the console and the log: without the words a server, room or service gave (`BackendError.said`). */
export function logText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/**
 * A refusal in short words, what whoever refused wrote quoted after them:
 * "Not allowed (“Only owners may do that”)"; the quotation alone where the
 * condition says nothing, '' with neither.
 */
export function refusalLine(condition: string, text: string): string {
    const words = conditionWords(condition);
    const said = quotedWords(text);
    return words && said ? `${words} (${said})` : words || said;
}

/** `words` for the refusal `err`, what whoever refused wrote quoted after them, if anything. */
export function withSaid(words: string, err: unknown): string {
    const said = err instanceof BackendError ? quotedWords(err.said) : '';
    return said ? `${words} (${said})` : words;
}

/** `refusalLine` of a failure that came with somebody's own words (1.5.0's `ErrorDetail.text`); '' for any other. */
export function saidLine(err: unknown): string {
    if (!(err instanceof BackendError) || !quotedWords(err.said) || NO_KEY.test(err.whole)) return '';
    return refusalLine(err.condition, err.said);
}

/** An edit, a retraction or a reaction to a Delta Chat contact whose key is not here. */
const NO_KEY = /\bno (Delta Chat )?key (is )?(known|here) for\b/i;

/** libtacky's own code for the failure (`CHATMAIL NO_KEY`, 1.5.0's ErrorDetail), '' for one that came without. */
export function errorCode(err: unknown): string {
    return err instanceof BackendError ? err.code : '';
}

/**
 * The defined condition of the stanza error behind the failure (RFC 6120
 * 8.3.3; 1.5.0's ErrorDetail), '' for none, or for one that says nothing
 * (`unknown`, `undefined-condition`).
 */
export function errorCondition(err: unknown): string {
    const c = err instanceof BackendError ? err.condition : '';
    return c === 'unknown' || c === 'undefined-condition' ? '' : c;
}

/** Whether the failure is that this build of libtacky has no such protocol ({TACKY NOT_BUILT <protocol>}): no fault, and nothing to try again. */
export function notBuilt(err: unknown): boolean {
    return refusedAs(err, { code: /^TACKY NOT_BUILT\b/, text: NOT_BUILT });
}

/** What needs a protocol this build has not. */
export function notHere(): string {
    return t('Not available in this app');
}

/** Whether the error came with a code or a condition, one that says nothing too: its text may be a server's. */
export function detailed(err: unknown): boolean {
    return err instanceof BackendError && !!(err.code || err.condition);
}

/** What tells one refusal: libtacky's code (a pattern over its words), the stanza error's conditions, and the English words of a libtacky that sends neither. */
export interface RefusalSigns {
    code?: RegExp;
    conditions?: readonly string[];
    text: RegExp;
}

/**
 * Whether `err` is the refusal `signs` describe. The code or the condition
 * decides where the error brought one: a server words its text in the
 * language it likes, and another refusal's words may hold ours. The words
 * are read only for an error with neither (libtacky before 1.5.0, an error
 * it gives no code, the page's own).
 */
export function refusedAs(err: unknown, signs: RefusalSigns): boolean {
    const code = errorCode(err);
    const condition = errorCondition(err);
    if (code || condition) return !!(code && signs.code?.test(code)) || !!(condition && signs.conditions?.includes(condition));
    return signs.text.test(rawReason(err));
}

/** What a wrong answer to a XEP-0158 picture is refused with: ejabberd's, Prosody's and Openfire's conditions; a name, a password or a missing invitation is refused with them too. */
const CAPTCHA_CONDITIONS = new Set(['not-allowed', 'not-acceptable', 'bad-request']);
/** The word those servers' texts for it have in every language they come in; the last, libtacky's for a room's bare not-acceptable. */
const CAPTCHA_WORDS = /captcha|капч|验证码|கேப்ட்சா|^The answer was not accepted$/i;

/**
 * Whether answers with a picture's among them were refused for the
 * picture's: by the condition, which must be one of a wrong answer's, and
 * what the server SAID beside it, read for the one word only ('' for a bare
 * condition: the picture is then the likeliest of what was sent).
 */
export function captchaRefused(condition: string, said: string): boolean {
    if (condition && !CAPTCHA_CONDITIONS.has(condition)) return false;
    return said ? CAPTCHA_WORDS.test(said) : condition === 'not-allowed' || condition === 'not-acceptable';
}

/**
 * Short words for an XMPP stanza error condition (RFC 6120 8.3.3), '' for a
 * condition with none here (its text then stays as it came).
 */
export function conditionWords(condition: string): string {
    switch (condition) {
        case 'not-allowed':
        case 'forbidden':
            return t('Not allowed');
        case 'not-authorized':
            return t('Not authorized');
        case 'item-not-found':
            return t('Not found');
        case 'service-unavailable':
            return t('Not available');
        case 'remote-server-not-found':
            return t('Server not found');
        case 'remote-server-timeout':
            return t('The server did not answer');
        case 'resource-constraint':
            return t('The server is busy');
        case 'policy-violation':
            return t("Against the server's rules");
        case 'bad-request':
            return t('Request not understood');
        case 'conflict':
            return t('Already in use');
        case 'not-acceptable':
            return t('Not accepted');
        case 'feature-not-implemented':
            return t('Not supported');
        case 'internal-server-error':
            return t('Server error');
        default:
            return '';
    }
}

const LEADING = /^([a-z]+(?:-[a-z]+)*)(?::\s*([\s\S]*))?$/;
const TRAILING = /^([\s\S]*\S)\s+\(([a-z]+(?:-[a-z]+)*)\)$/;
/** A refused command's stanza condition with the XEP-0050 one after it, which says more (libtacky 1.5: "... (bad-request) (bad-sessionid)"). */
const COMMAND = /\s+\([a-z]+(?:-[a-z]+)*\)(\s+\((?:bad-(?:action|locale|payload|sessionid)|malformed-action|session-expired)\))$/;

/** Why a row for a room that never answered was not sent (libtacky's fail_reason `room_unknown`, {MESSAGE ROOM_UNKNOWN}). */
export function roomSilentLine(): string {
    return t('The room did not answer.');
}

/** The refusal of a send into a chat known to be sealed with Megolm, which is switched off ({MESSAGE CARRIER_OFF matrix}): nothing goes in the clear. */
export function matrixOff(err: unknown): boolean {
    return refusedAs(err, { code: /^MESSAGE CARRIER_OFF (?:matrix|olm)\b/, text: MATRIX_OFF });
}

function matrixOffLine(): string {
    return t('Turn on Matrix encryption to write here');
}

/** libtacky's own words for that, as a failed row keeps them. */
const MATRIX_OFF = /\bencrypted (?:with Megolm|by matrix), which is off\b/;

/** libtacky's own words for it (tacky/core/build.tcl), as a failed row keeps them. */
const NOT_BUILT = /: this build has no .+ \(libtacky built with WITH_\w+=0\)/;

/** The words for a failed row whose chat is sealed with Megolm, off here or not in this build; '' for any other text. */
export function sealedOffWords(text: string): string {
    return MATRIX_OFF.test(text) ? matrixOffLine() : NOT_BUILT.test(text) ? notHere() : '';
}

/** The refusal of what an account that is turned off was asked to do ({TACKY ACCOUNT DISABLED}, libtacky 1.5-rc3). */
export function accountIsOff(err: unknown): boolean {
    return refusedAs(err, { code: /^TACKY ACCOUNT DISABLED\b/, text: ACCOUNT_OFF });
}

/** libtacky's own words for it, as a failed row keeps them. */
const ACCOUNT_OFF = /^account disabled$/;

/** What a tap on a file is told while its account is off. */
export function offToDownload(): string {
    return t('This account is off. Turn it on to download.');
}

/** In words: for a file to be fetched, what to do; else that it is off. */
function accountOffLine(err: unknown): string {
    const download = err instanceof BackendError && /^(?:http|file)\.download/.test(`${err.module}.${err.method}`);
    return download ? offToDownload() : t('Account is off');
}

/** What is said where something was asked of an account that waits for its route (protocol/backend.ts RouteWaits). */
export function waitsForRoute(): string {
    return t('Choose how this account connects first.');
}

/** libtacky's words where the archive answered and the device's store kept none of it (`ArchiveErrorText` of `store-failed`, 1.5). */
const NOT_SAVED = 'The messages could not be saved on this device';

/** Whether a page, a search or a jump failed so: not the server's doing, and nobody else says it. */
export function notSaved(err: unknown): boolean {
    return rawReason(err).trim() === NOT_SAVED;
}

/** The words for a failure the app itself, or a libtacky without codes, put in its own text; '' for any other. */
function ownWords(s: string): string {
    if (NOT_BUILT.test(s)) return notHere();
    if (s === NOT_SAVED) return t('The messages could not be saved on this device');
    if (MATRIX_OFF.test(s)) return matrixOffLine();
    if (ACCOUNT_OFF.test(s)) return t('Account is off');
    // The page's own transport (http.ts, worker-http.ts), whose trace keeps the detail (issue #250).
    if (s.includes('the request failed -- the host may be unreachable')) return t('The server did not answer');
    // And its requests (protocol/backend.ts): one that got no answer, one made while the messages are closed, one of a backend that is gone.
    if (/\bno reply in \d+ms\b/.test(s)) return t('No answer. Try again.');
    if (s.includes('the main tier is closed')) return t('Your messages are locked');
    if (/(^|: )(the )?backend stopped\b/.test(s)) return t('another.im has stopped working. Restart it.');
    // An upload into a room this device never heard (libtacky 1.4.5).
    if (/\{?MESSAGE ROOM_UNKNOWN\}?$/.test(s)) return roomSilentLine();
    return '';
}

/**
 * A failure's text in the reader's words: a stanza error condition in front
 * said in short words, the server's own text kept after them as the detail
 * ("not-allowed: the room's only owner cannot leave" -> "Not allowed (the
 * room's only owner cannot leave)"); libtacky's "<what failed>
 * (<condition>)", which it writes after a server's own text too since 1.5,
 * gets the words in place of the condition, and nothing for one that says
 * nothing. `condition`, the one the error reply named beside its text (1.5.0),
 * is said for a text that names none, in whatever language that is. Anything
 * else stays as it came. `foreign`: the text came with a code or a condition,
 * so it may be a server's, and the app's own words are not looked for in it.
 */
export function reasonWords(text: string, condition = '', foreign = !!condition): string {
    const s = text.trim().replace(COMMAND, '$1');
    const own = foreign ? '' : ownWords(s);
    if (own) return own;
    if (NO_KEY.test(s)) return t('Exchange invites with them first.');
    const lead = LEADING.exec(s);
    const words = lead ? conditionWords(lead[1]!) : '';
    if (lead && words) {
        const detail = (lead[2] ?? '').trim();
        return detail ? `${words} (${detail})` : words;
    }
    const tail = TRAILING.exec(s);
    const tailWords = tail ? conditionWords(tail[2]!) : '';
    if (tail && tailWords) return `${tail[1]} (${tailWords})`;
    if (tail?.[2] === 'undefined-condition') return tail[1]!;
    if (s !== text.trim()) return s;
    const said = conditionWords(condition);
    if (!said) return text;
    // No answer: the text is libtacky's own then, and says no more.
    return !s || s === condition || condition === 'remote-server-timeout' ? said : `${said} (${s})`;
}

/**
 * The words to show for a failed request: the backend's own (`rawReason()`),
 * an XMPP condition said in short words and the server's text kept as the
 * detail, or quoted where libtacky says which words are the service's
 * (`saidLine`). A caller that tells a refusal's kind asks `refusedAs()`, never
 * this.
 */
export function reason(err: unknown): string {
    const code = errorCode(err);
    if (/^TACKY TIER call\b/.test(code)) return t('Your messages are locked');
    if (code === 'MESSAGE ROOM_UNKNOWN') return roomSilentLine();
    if (err instanceof RouteWaits) return waitsForRoute();
    if (notBuilt(err)) return notHere();
    if (matrixOff(err)) return matrixOffLine();
    if (accountIsOff(err)) return accountOffLine(err);
    return saidLine(err) || reasonWords(rawReason(err), errorCondition(err), detailed(err));
}

/**
 * Why a reaction, or a poll's vote (one too), was refused, for a line that
 * already says it was not sent: without libtacky's own "the reaction was not
 * sent: " in front (1.5's {MESSAGE REACTION ENCRYPT}). Our set on the message
 * goes back by libtacky's own `message <Reactions>`.
 */
export function reactionReason(err: unknown): string {
    if (notBuilt(err)) return notHere();
    if (matrixOff(err)) return matrixOffLine();
    return saidLine(err) || reasonWords(rawReason(err).replace(/^the reaction was not sent: (?=\S)/, ''), errorCondition(err), detailed(err));
}
