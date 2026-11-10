import { t } from '../i18n/index.js';

/*
 * The words for a camera or microphone that could not be opened, shared by
 * the calls (`calls.ts`) and the recorded notes (`voice-recorder.ts`), so a
 * refused microphone reads the same wherever it was asked for. Its own file
 * so the recorder does not pull the calls module into a build without it.
 */

/**
 * How long a `getUserMedia`, a permission query or an `enumerateDevices` may
 * take before the page gives up on it. With no device, or a permission prompt
 * nobody answers, some browsers never settle the promise, and a call then sat
 * at "connecting" with the peer waiting for a session-initiate that never
 * came. Long enough for a person to read the browser's prompt and answer it.
 */
export const MEDIA_TIMEOUT_MS = 20_000;

/**
 * `p`, or a rejection named `MediaTimeout` after {@link MEDIA_TIMEOUT_MS}.
 * What `p` brings later is handed to `late` (a stream to stop), so a device
 * that opens after all is not left recording for nobody.
 */
export function bounded<T>(p: Promise<T>, late?: (v: T) => void, ms = MEDIA_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            reject(Object.assign(new Error('timed out'), { name: 'MediaTimeout' }));
        }, ms);
        p.then(
            (v) => {
                if (!timedOut) {
                    clearTimeout(timer);
                    resolve(v);
                } else late?.(v);
            },
            (err) => {
                if (timedOut) return;
                clearTimeout(timer);
                reject(err);
            },
        );
    });
}

/** Stops every track of a stream that came too late to be used. */
export function stopStream(m: MediaStream): void {
    for (const t of m.getTracks()) t.stop();
}

/**
 * A `getUserMedia` refusal, readable.
 *
 * The browser's own message is written for developers ("Permission denied",
 * "Requested device not found") and differs by engine, so the names that
 * mean something to the person in front of it are said plainly and the rest
 * keep the old `... unavailable: <message>` form, which is at least honest.
 */
export function mediaErrorText(err: unknown, video: boolean): string {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    switch (name) {
        case 'NotAllowedError':
        case 'PermissionDeniedError':
        case 'SecurityError':
            return video ? t('Camera or microphone access is off for another.im.') : t('Microphone access is off for another.im.');
        case 'NotFoundError':
        case 'DevicesNotFoundError':
            return video ? t('No camera or microphone was found.') : t('No microphone was found.');
        case 'NotReadableError':
        case 'TrackStartError':
            return video ? t('The camera or microphone is in use by another application.') : t('The microphone is in use by another application.');
        case 'OverconstrainedError':
            return video ? t('The chosen camera or microphone is not available.') : t('The chosen microphone is not available.');
        case 'MediaTimeout':
            return video ? t('The camera or microphone did not open in time.') : t('The microphone did not open in time.');
        case 'NoMediaDevices':
            return video
                ? t('This page cannot reach the camera or microphone: it is not served over HTTPS.')
                : t('This page cannot reach the microphone: it is not served over HTTPS.');
        default:
            return video
                ? t('camera or microphone unavailable: {why}', { why: message(err) })
                : t('microphone unavailable: {why}', { why: message(err) });
    }
}

function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
