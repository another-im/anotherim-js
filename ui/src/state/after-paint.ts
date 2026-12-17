/** Resolves after the frame that shows what is in the document now; at once where there are no frames. */
export function afterPaint(): Promise<void> {
    if (typeof requestAnimationFrame !== 'function' || typeof MessageChannel === 'undefined') return Promise.resolve();
    return new Promise((resolve) => {
        requestAnimationFrame(() => {
            const c = new MessageChannel();
            c.port1.onmessage = () => {
                c.port1.close();
                resolve();
            };
            c.port2.postMessage(0);
        });
    });
}
