/*
 * Video coming into and going out of a running call, where the page holds
 * the peer connection (the remote engine): the browser half of libtacky
 * 1.2.0-beta4's mid-call renegotiation (anotherim-js #80, #81).
 *
 * There is no method of its own. Adding video is the page's renegotiation
 * over the seam the call already speaks: a track added to the peer
 * connection, a new offer handed to `calls local_description`, which
 * libtacky turns into a Jingle content-add (XEP-0166 7.2.1), and its answer
 * back as `<MediaRemote>`; the peer's content-add arrives as a
 * `<MediaRemote>` offer the page answers as it answered the first one.
 * `<Renegotiated>` closes each round with what the call now carries, and
 * says when the peer refused our video (a Telegram contact through the
 * gateway does: it bridges sound only). Turning the camera off stays the
 * cheap path, a disabled track and a Jingle <mute/>, as Conversations does.
 *
 * Sharing the screen is the same video content with another picture on
 * it: `getDisplayMedia`'s track replaces the camera's on the sender (no
 * renegotiation), and `calls set_screen_share` marks the content's XEP-0507
 * category so the peer lays it out as a screen.
 *
 * The native engine (the desktop and Android apps) keeps the media in the
 * backend, and none of this runs there: `Calls` sends such a call's Camera
 * and Share screen to `calls set_video` (with `-source screen` where
 * `calls status` says the backend captures one: desktop Linux, through the
 * portal), by what the call runs on -- a peer connection of the page's or
 * the backend's frame streams -- and not by platform.
 */

/**
 * The sender the call's video goes out on: a live transceiver that may send
 * video, whether or not it carries a track right now (the peer's video
 * accepted with ours still off has one with no track). Null when the call
 * has no video content to send on: adding one is a renegotiation.
 */
export function videoSender(pc: RTCPeerConnection): RTCRtpSender | null {
    if (typeof pc.getTransceivers === 'function') {
        for (const tr of pc.getTransceivers()) {
            if (tr.currentDirection === 'stopped' || tr.direction === 'stopped' || tr.direction === 'inactive' || tr.direction === 'recvonly') continue;
            if (tr.sender.track?.kind === 'video' || tr.receiver.track?.kind === 'video') return tr.sender;
        }
        return null;
    }
    return pc.getSenders?.().find((s) => s.track?.kind === 'video') ?? null;
}

/**
 * The video transceivers the peer's renegotiating offer just made: never
 * negotiated yet, ready only to receive. The page accepts them as
 * `sendrecv` with no track, so the camera can go on later by a
 * `replaceTrack` and no second round.
 */
export function newVideoTransceivers(pc: RTCPeerConnection): RTCRtpTransceiver[] {
    if (typeof pc.getTransceivers !== 'function') return [];
    return pc
        .getTransceivers()
        .filter((tr) => tr.currentDirection == null && tr.direction === 'recvonly' && tr.receiver.track?.kind === 'video');
}

/**
 * Whether the screen can be captured here: `getDisplayMedia`, which
 * desktop browsers and WebView2 have and phones' browsers do not. Only
 * asked where the page holds the media.
 */
export function canCaptureScreen(): boolean {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    return typeof md?.getDisplayMedia === 'function';
}

/** The screen (or a window, or a tab: the browser's picker), picture only. */
export function browserDisplayMedia(options: DisplayMediaStreamOptions): Promise<MediaStream> {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (typeof md?.getDisplayMedia !== 'function') {
        return Promise.reject(Object.assign(new Error('no getDisplayMedia'), { name: 'NoMediaDevices' }));
    }
    return md.getDisplayMedia(options);
}
