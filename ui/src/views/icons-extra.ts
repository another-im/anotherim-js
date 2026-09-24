/*
 * Material Icons path data (Apache-2.0, google/material-design-icons,
 * src/av/<name>/materialicons/24px.svg) that another-im-qt's Icons.qml does
 * not carry yet, pasted the same way. Move an entry to Icons.qml -- and
 * regenerate icons.ts -- once the Qt client draws it too.
 */
export const extraIcons = {
    playArrow: 'M8 5v14l11-7z',
    pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
    /*
     * The networks a gateway stands for, drawn on the same 24px grid in the
     * same one-path filled style (ours, not Material's): Telegram's plane in
     * a ring, Matrix's bracketed m, and a dial pad for the telephone.
     */
    telegram:
        'M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20zM12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16zM16.9 7.6l-1.55 7.3c-.12.53-.43.66-.87.41l-2.38-1.76-1.15 1.11c-.13.13-.24.24-.49.24l.17-2.43 4.42-3.99c.19-.17-.04-.27-.3-.1l-5.46 3.44-2.35-.74c-.51-.16-.52-.51.11-.76l9.18-3.54c.43-.16.8.1.67.82z',
    matrix:
        'M3 3h4v2H5v14h2v2H3V3zm18 0v18h-4v-2h2V5h-2V3h4zM7.6 9.4h1.9v1.1c.5-.8 1.3-1.3 2.3-1.3 1 0 1.8.5 2.1 1.4.6-.9 1.4-1.4 2.5-1.4 1.6 0 2.6 1 2.6 2.9v5.3h-2v-5c0-1-.4-1.5-1.2-1.5-.9 0-1.5.7-1.5 1.8v4.7h-2v-5c0-1-.4-1.5-1.2-1.5-.9 0-1.5.7-1.5 1.8v4.7h-2v-8z',
    sip: 'M12 19c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 12c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    /** Material `download`, for a media cell the autofetch policy left unfetched. */
    download: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
    /** Material `link`, for the media browser's Links tab. */
    link: 'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z',
    /** Material `terminal`, for a service's commands. */
    terminal:
        'M20 4H4c-1.11 0-2 .9-2 2v12c0 1.1.89 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10zm-2-1h-6v-2h6v2zM7.5 17l-1.41-1.41L8.67 13l-2.59-2.59L7.5 9l4 4-4 4z',
} as const;
