/**
 * What a failed push registration says to the reader: the shells' and the
 * UnifiedPush connector's words (state/push.ts, PushServiceImpl.kt) are
 * English and technical, so a known one becomes a short sentence in the
 * reader's language with what to do; the raw words stay for Details.
 *
 * ntfy makes the endpoint on the phone and answers a register at once, its
 * server not asked (ntfy-android up/BroadcastReceiver.kt), so silence means
 * the distributor never took the request: UnifiedPush turned off in its
 * settings (which also stops it from hearing any later register), or the
 * app asleep or restricted.
 */
import { t } from '../i18n/index.js';
import { androidShell } from './android-shell.js';

export type PushErrorKind = 'no-answer' | 'no-distributor' | 'choose' | 'refused' | 'network' | 'key' | 'other';

export interface PushError {
    kind: PushErrorKind;
    /** One or two short sentences: what went wrong and what to do. */
    text: string;
    /** The words as the shell or the server said them, for Details. */
    raw: string;
}

/** Which kind a raw registration error is; none said is `other`. */
export function pushErrorKind(raw: string): PushErrorKind {
    const s = raw.trim();
    if (!s) return 'other';
    if (/gave no endpoint|timed? ?out|timeout/i.test(s)) return 'no-answer';
    if (/no UnifiedPush distributor|no distributor/i.test(s)) return 'no-distributor';
    // The Android shell's word while the reader is to pick (PushServiceImpl.CHOOSE).
    if (/^choose a UnifiedPush distributor/i.test(s)) return 'choose';
    // The connector's FailedReason names, as onRegistrationFailed passes them.
    if (/^(ACTION_REQUIRED|INTERNAL_ERROR|VAPID_REQUIRED)$/.test(s) || /unregistered|refused/i.test(s)) return 'refused';
    if (/^(NETWORK|TEMP_UNAVAILABLE)$/.test(s) || /temporarily unavailable/i.test(s)) return 'network';
    if (/VAPID key is not valid/i.test(s)) return 'key';
    return 'other';
}

/**
 * The reader's words for a raw registration error ('' when the shell said
 * none). `app` is the distributor's name as Android labels it (ntfy, Sunup),
 * '' unknown.
 */
export function pushError(raw: string, app = ''): PushError {
    const kind = pushErrorKind(raw);
    // A brand, in every language: "the app {app}" reads with either.
    const name = app.trim() || 'UnifiedPush';
    let text: string;
    switch (kind) {
        case 'no-answer':
            // A distributor's silence only where one was asked: Android, a
            // distributor named, or words that say so (the desktop shell's).
            // Elsewhere -- a browser's push service -- a plain sentence.
            if (!androidShell() && !app.trim() && !/UnifiedPush|distributor/i.test(raw)) {
                text = t('Push could not be set up. Retry; if it keeps failing, see Details.');
                break;
            }
            text = t('The {app} app does not answer. Open it, allow UnifiedPush, check its server, then Retry.', { app: name });
            break;
        case 'no-distributor':
            text = t('No UnifiedPush app is installed. Install ntfy or Sunup, then Retry.');
            break;
        case 'choose':
            text = t('Choose the app that brings push.');
            break;
        case 'refused':
            text = t('The {app} app refused the registration. Open {app}, allow UnifiedPush in its settings, then Retry.', { app: name });
            break;
        case 'network':
            text = t("The {app} app can't reach its server. If it's blocked here, pick another server in {app}.", { app: name });
            break;
        case 'key':
            text = t("This server's push key is not valid. Tell its admin.");
            break;
        default:
            text = t('Push could not be set up. Retry; if it keeps failing, see Details.');
    }
    return { kind, text, raw: raw.trim() };
}
