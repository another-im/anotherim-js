/*
 * A QR code read off the camera, for the sheets that take a code from
 * another device (verify-keys.ts, relink-sheet.ts, the sign-in card's
 * signin-qr.ts): the back camera opened,
 * a BarcodeDetector looking at the <video> the sheet draws three times a
 * second, and each code it reads handed to the sheet.
 *
 * The detector is the browser's (the Shape Detection API), but never on
 * Android: Chromium's is backed by Google Play Services there, and binding it
 * in an app without them, on a de-Googled WebView, kills the app
 * (issue #272). The page reads the frames itself there, with the `qr`
 * package's class of the same shape.
 *
 * Opening the camera is asynchronous, so every start and stop counts a
 * generation: a stream that arrives after the scanner was stopped, or
 * started again, is stopped on arrival rather than kept beside the newer
 * one.
 */

import { onPhoneLock } from '../state/phone-lock.js';

/* The slice of the Shape Detection API used here. */
interface BarcodeDetectorLike {
    detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

const onAndroid = () => /\bAndroid\b/.test(navigator.userAgent);

export class QrScanner {
    #onCode: (text: string) => void;
    #video: () => HTMLVideoElement | null;
    #stream: MediaStream | null = null;
    #detector: BarcodeDetectorLike | null = null;
    #ticker: ReturnType<typeof setInterval> | undefined;
    #gen = 0;

    /** `onCode` for each code read; `video` the element the sheet shows the stream in. */
    constructor(onCode: (text: string) => void, video: () => HTMLVideoElement | null) {
        this.#onCode = onCode;
        this.#video = video;
    }

    /** Whether this browser can read a QR code off a camera at all. */
    static get supported(): boolean {
        return (onAndroid() || 'BarcodeDetector' in globalThis) && !!navigator.mediaDevices?.getUserMedia;
    }

    /** The camera's stream while it is open, for the sheet's <video>. */
    get stream(): MediaStream | null {
        return this.#stream;
    }

    /**
     * Open the camera and start looking: 'on', 'failed' when it could not be
     * opened, 'stopped' when the scanner was stopped (or started again)
     * meanwhile, whose stream is then already let go.
     */
    async start(): Promise<'on' | 'failed' | 'stopped'> {
        if (this.#stream) return 'on';
        const gen = ++this.#gen;
        this.#offPhoneLock ??= onPhoneLock(() => this.#pause());
        try {
            const { BarcodeDetector: Detector } = (onAndroid() ? await import('qr/decode.js') : globalThis) as unknown as {
                BarcodeDetector: BarcodeDetectorCtor;
            };
            const detector = new Detector({ formats: ['qr_code'] });
            const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
            if (gen !== this.#gen) {
                for (const track of stream.getTracks()) track.stop();
                return 'stopped';
            }
            this.#detector = detector;
            this.#stream = stream;
            this.#ticker = setInterval(() => void this.#tick(), 300);
            return 'on';
        } catch {
            if (gen !== this.#gen) return 'stopped';
            this.stop();
            return 'failed';
        }
    }

    #offPhoneLock: (() => void) | null = null;

    /** The phone locked: the camera let go, and opened again as the page is back in sight, unless stopped by then. */
    #pause(): void {
        this.stop();
        const gen = this.#gen;
        const back = () => {
            if (document.visibilityState === 'hidden') return;
            document.removeEventListener('visibilitychange', back);
            if (gen !== this.#gen) return;
            void this.start().then((how) => {
                const video = this.#video();
                if (how !== 'on' || !video) return;
                video.srcObject = this.#stream;
                void video.play()?.catch(() => undefined);
            });
        };
        document.addEventListener('visibilitychange', back);
    }

    /** Let the camera go; a start still opening it drops its stream when it arrives. */
    stop(): void {
        this.#gen++;
        this.#offPhoneLock?.();
        this.#offPhoneLock = null;
        if (this.#ticker !== undefined) clearInterval(this.#ticker);
        this.#ticker = undefined;
        if (this.#stream) for (const track of this.#stream.getTracks()) track.stop();
        this.#stream = null;
        this.#detector = null;
        try {
            const video = this.#video();
            if (video) video.srcObject = null;
        } catch {
            // A video that never had a stream.
        }
    }

    async #tick() {
        const video = this.#video();
        const detector = this.#detector;
        if (!video || !detector || video.readyState < 2) return;
        try {
            const codes = await detector.detect(video);
            const text = codes.find((c) => c.rawValue)?.rawValue;
            if (text && this.#stream) this.#onCode(text);
        } catch {
            // A frame the detector would not take; the next one may do.
        }
    }
}
