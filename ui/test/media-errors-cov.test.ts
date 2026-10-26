import { describe, expect, it } from 'vitest';
import { mediaErrorText } from '../src/state/media-errors.js';

/* Why the camera and microphone could not be had, in a video note's or a call's words. */

describe('the camera’s refusals', () => {
    it('says the camera where a video was asked for', () => {
        const err = (name: string) => Object.assign(new Error(name), { name });
        expect(mediaErrorText(err('OverconstrainedError'), true)).toBe('The chosen camera or microphone is not available.');
        expect(mediaErrorText(err('NoMediaDevices'), true)).toBe('This page cannot reach the camera or microphone: it is not served over HTTPS.');
        expect(mediaErrorText(err('OverconstrainedError'), false)).toBe('The chosen microphone is not available.');
    });
});
