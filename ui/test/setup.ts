/*
 * happy-dom's IntersectionObserver takes a callback and never calls it, which
 * no engine does: whatever waits to hear that it came into view would wait for
 * ever. Without one the views do what they do in an engine that has none, and
 * a test of the observer puts its own in place.
 */
if (typeof window !== 'undefined') Reflect.deleteProperty(globalThis, 'IntersectionObserver');

export {};
