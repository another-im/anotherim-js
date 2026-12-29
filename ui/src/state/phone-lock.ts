/**
 * The phone's lock, told to whatever holds its microphone or camera for
 * something other than a call: a note being recorded (views/composer.ts),
 * the devices' check in Settings, the QR scanner. The page lives on behind
 * the lock (state/device-lock.ts), so each lets go by itself.
 *
 * Only Android tells it: elsewhere the screen's lock ends nothing.
 */
const holders = new Set<() => void>();

/** Run `letGo` at every lock until the returned call. */
export function onPhoneLock(letGo: () => void): () => void {
    holders.add(letGo);
    return () => void holders.delete(letGo);
}

/** The phone locked (state/device-lock.ts `screenOff`). */
export function phoneLocked(): void {
    for (const letGo of [...holders]) {
        try {
            letGo();
        } catch {
            // One that fails keeps none of the others open.
        }
    }
}
