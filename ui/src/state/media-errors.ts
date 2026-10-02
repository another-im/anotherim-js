import { t } from '../i18n/index.js';

/*
 * The words for a camera or microphone that could not be opened, shared by
 * the calls (`calls.ts`) and the recorded notes (`voice-recorder.ts`), so a
 * refused microphone reads the same wherever it was asked for. Its own file
 * so the recorder does not pull the calls module into a build without it.
 */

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
