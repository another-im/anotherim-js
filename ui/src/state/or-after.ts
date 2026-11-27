/** `p`'s answer, or `fallback` once `ms` have passed first; the timer goes either way. */
export async function orAfter<T, F>(p: Promise<T>, ms: number, fallback: F): Promise<T | F> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([p, new Promise<F>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
    } finally {
        clearTimeout(timer);
    }
}
