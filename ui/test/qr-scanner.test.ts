import { afterEach, describe, expect, it, vi } from 'vitest';
import { QrScanner } from '../src/views/qr-scanner.js';
import { phoneLocked } from '../src/state/phone-lock.js';
import { Ecc, QrCode } from '../src/vendor/qrcodegen.js';

/*
 * The scanner on Android (issue #272): the browser's own BarcodeDetector is
 * backed by Google Play Services there, and binding it in an app without
 * them kills the app, so it is never made; the page reads the frames itself.
 */
const CODE = 'xmpp:ann@another.im?omemo-sid-1990476267=' + 'c0ffee42'.repeat(8);

/** `text`'s code as a camera frame: RGBA, `px` pixels a module, grey on a lighter grey. */
function frame(text: string, px = 5): { width: number; height: number; data: Uint8ClampedArray } {
    const qr = QrCode.encodeText(text, Ecc.MEDIUM);
    const width = (qr.size + 8) * px;
    const data = new Uint8ClampedArray(width * width * 4);
    for (let y = 0; y < width; y++) {
        for (let x = 0; x < width; x++) {
            const dark = qr.getModule(Math.floor(x / px) - 4, Math.floor(y / px) - 4);
            data.set([dark ? 60 : 190, dark ? 60 : 190, dark ? 60 : 190, 255], (y * width + x) * 4);
        }
    }
    return { width, height: width, data };
}

function agent(userAgent: string) {
    vi.stubGlobal('navigator', {
        userAgent,
        mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    });
}

/** A <video> showing `shown`, and a canvas that reads it. */
function video(shown: ReturnType<typeof frame>): HTMLVideoElement {
    vi.stubGlobal(
        'OffscreenCanvas',
        class {
            getContext = () => ({ drawImage() {}, getImageData: () => shown });
        },
    );
    vi.stubGlobal('DOMRectReadOnly', class {});
    return { [Symbol.toStringTag]: 'HTMLVideoElement', readyState: 4, videoWidth: shown.width, videoHeight: shown.height } as unknown as HTMLVideoElement;
}

afterEach(() => vi.unstubAllGlobals());

describe('the QR scanner', () => {
    it("issue #272: on Android reads the code itself and never makes the browser's BarcodeDetector", async () => {
        agent('Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36');
        const made = vi.fn();
        vi.stubGlobal('BarcodeDetector', class {
            constructor() {
                made();
            }
            detect = async () => [];
        });
        const seen: string[] = [];
        const el = video(frame(CODE));
        const scanner = new QrScanner((text) => seen.push(text), () => el);
        expect(QrScanner.supported).toBe(true);
        expect(await scanner.start()).toBe('on');
        await vi.waitFor(() => expect(seen[0]).toBe(CODE), { timeout: 5000 });
        scanner.stop();
        expect(made).not.toHaveBeenCalled();
    });

    it('needs no BarcodeDetector on Android, and stays as it was elsewhere', () => {
        agent('Mozilla/5.0 (Linux; Android 16; Pixel 9; wv)');
        expect(QrScanner.supported).toBe(true);
        agent('Mozilla/5.0 (X11; Linux x86_64)');
        expect(QrScanner.supported).toBe(false);
        vi.stubGlobal('BarcodeDetector', class {});
        expect(QrScanner.supported).toBe(true);
    });

    it('the phone locks: the camera is let go, and opened again in sight unless the sheet stopped it', async () => {
        const stops: number[] = [];
        vi.stubGlobal('navigator', {
            userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9; wv)',
            mediaDevices: {
                getUserMedia: async () => {
                    const n = stops.push(0) - 1;
                    return { getTracks: () => [{ stop: () => void stops[n]!++ }] };
                },
            },
        });
        const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
        vi.stubGlobal('document', page);
        const sight = () => {
            page.visibilityState = 'visible';
            page.dispatchEvent(new Event('visibilitychange'));
        };
        const el = { readyState: 0, srcObject: null as unknown, play: async () => undefined };
        const scanner = new QrScanner(() => undefined, () => el as unknown as HTMLVideoElement);
        expect(await scanner.start()).toBe('on');
        phoneLocked();
        expect(stops).toEqual([1]);
        expect(scanner.stream).toBeNull();
        sight();
        await vi.waitFor(() => expect(el.srcObject).not.toBeNull());
        expect(stops).toEqual([1, 0]);
        phoneLocked();
        scanner.stop();
        sight();
        await new Promise((r) => setTimeout(r, 20));
        expect(stops).toEqual([1, 1]);
    });
});
