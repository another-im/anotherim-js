/** A local `datetime-local` value (`YYYY-MM-DDTHH:MM`) for a time in microseconds. */
export function localInput(us: number): string {
    const d = new Date(Math.floor(us / 1000));
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A `datetime-local` value as microseconds since the epoch, local time; 0 when it is not one. */
export function fromLocalInput(v: string): number {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
    if (!m) return 0;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), 0, 0);
    const ms = d.getTime();
    return Number.isFinite(ms) ? ms * 1000 : 0;
}
