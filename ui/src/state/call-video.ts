/*
 * Video coming into and going out of a running call, where the page holds
 * the peer connection (the remote engine): the browser half of libtacky's
 * mid-call renegotiation.
 *
 * There is no method of its own. Adding video is the page's renegotiation
 * over the seam the call already speaks: a track added to the peer
 * connection, a new offer handed to `calls local_description`, which
 * libtacky turns into a Jingle content-add (XEP-0166 7.2.1), and its answer
 * back as `<MediaRemote>`; the peer's content-add arrives as a
 * `<MediaRemote>` offer the page answers as it answered the first one.
 * `<Renegotiated>` closes each round with what the call now carries, and
 * says when the peer refused our video (a Telegram contact through the
 * gateway does: it bridges sound only). Turning the camera off takes no
 * renegotiation: a Jingle <mute/>, as Conversations does, the camera's track
 * stopped and its sender left without one until it goes on again.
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
 *
 * Camera and screen at the same time (libtacky 1.5.0, docs/modules/calls.md
 * there; `Call.both`): where this device and the peer both take two videos
 * the screen is a video content of its own beside the camera's. libtacky
 * runs it: `set_screen_share` starts and ends the screen alone, and the
 * page is asked for the line by `<MediaAddScreen>` and `<MediaRemoveScreen>`
 * as an SFU call's publisher is. The peer's screen is the line
 * `<ScreenShare>` names by its mid, never the second one that came. Where
 * `both` is false everything above holds as it is.
 */

import type { Call } from './calls.js';

/**
 * Whether the backend is asked to take two videos of a peer's at once, its
 * camera and its screen (libtacky 1.5.0, `-media-sfu-caps twoVideos`): the
 * browser's worker is told by its URL (protocol/backend-choice.ts). In the
 * apps (`shell`) the backend holds the calls and the shell tells it
 * (src-tauri/src/app.rs `two_videos`): the desktop's yes, Android's unless
 * the phone is a small one. Not asked, a peer is never told so and every call is as before.
 *
 * Of the browsers those by name where offers that cross were seen to leave
 * every picture moving, Chromium's and Firefox. WebKit's (Safari, every browser on
 * an iPhone) takes the same steps without an error, but no picture was seen
 * there yet: not asked.
 */
export function takesTwoVideos(userAgent: string, shell: boolean): boolean {
    return !shell && /(Chrome|Chromium|Firefox)\//.test(userAgent);
}

export const TWO_VIDEOS: boolean = takesTwoVideos(typeof navigator === 'undefined' ? '' : (navigator.userAgent ?? ''), '__TAURI_INTERNALS__' in globalThis);

/**
 * The sender the call's video goes out on: a live transceiver that may send
 * video, whether or not it carries a track right now (the peer's video
 * accepted with ours still off has one with no track). Null when the call
 * has no video content to send on: adding one is a renegotiation. `screen`
 * is the sender of our screen beside the camera, never the camera's.
 */
export function videoSender(pc: RTCPeerConnection, screen: RTCRtpSender | null = null): RTCRtpSender | null {
    if (typeof pc.getTransceivers === 'function') {
        for (const tr of pc.getTransceivers()) {
            if (screen && tr.sender === screen) continue;
            if (tr.currentDirection === 'stopped' || tr.direction === 'stopped' || tr.direction === 'inactive' || tr.direction === 'recvonly') continue;
            if (tr.sender.track?.kind === 'video' || tr.receiver.track?.kind === 'video') return tr.sender;
        }
        return null;
    }
    return pc.getSenders?.().find((s) => s.track?.kind === 'video' && s !== screen) ?? null;
}

/**
 * The video transceivers the peer's renegotiating offer just made: never
 * negotiated yet, ready only to receive. The page accepts them as
 * `sendrecv` with no track, so the camera can go on later by a
 * `replaceTrack` and no second round. `screens`, the mids of the peer's
 * screens beside its camera, stay receive only: nothing of ours goes there.
 */
export function newVideoTransceivers(pc: RTCPeerConnection, screens: ReadonlySet<string> = new Set()): RTCRtpTransceiver[] {
    if (typeof pc.getTransceivers !== 'function') return [];
    return pc
        .getTransceivers()
        .filter((tr) => tr.currentDirection == null && tr.direction === 'recvonly' && tr.receiver.track?.kind === 'video' && !(tr.mid && screens.has(tr.mid)));
}

/**
 * The lines an offer of the peer's marks as a screen of its own beside its
 * camera: `a=content:slides`, and only the peer sends on them. Their
 * pictures wait for `<ScreenShare>` to name them, so a screen is never
 * taken for the camera meanwhile.
 */
export function markedScreens(sdp: string): string[] {
    const out: string[] = [];
    for (const section of sdp.split(/\r?\n(?=m=)/).slice(1)) {
        const lines = section.split(/\r?\n/);
        const mid = lines.find((l) => l.startsWith('a=mid:'))?.slice(6).trim();
        if (!mid || !lines[0]!.startsWith('m=video ') || !lines.includes('a=sendonly')) continue;
        const content = lines.find((l) => l.startsWith('a=content:'))?.slice(10).trim().split(',') ?? [];
        if (content.includes('slides')) out.push(mid);
    }
    return out;
}

/** One section's direction as an answer may say it to an offer's `offered`: nothing sent that the offer does not take, or taken that it does not send. */
function answerDirection(theirs: string, offered: string): string {
    const sends = /^send/.test(theirs) && /recv/.test(offered);
    const takes = /recv/.test(theirs) && /^send/.test(offered);
    return sends ? (takes ? 'sendrecv' : 'sendonly') : takes ? 'recvonly' : 'inactive';
}

/** An SDP's head and its sections, lines ending in \n. */
const split = (sdp: string) => sdp.trimEnd().split(/\r?\n(?=m=)/).map((x) => x.replace(/\r?\n/g, '\n'));
const joined = (parts: string[]) => `${parts.join('\n').replace(/\n/g, '\r\n')}\r\n`;
const midOf = (section: string) => /^a=mid:(\S+)$/m.exec(section)?.[1] ?? '';
/** A section rejected (port 0), its mid kept. */
const rejected = (section: string) => `${section.split('\n')[0]!.replace(/^(m=\S+) \d+/, '$1 0')}\nc=IN IP4 0.0.0.0\na=mid:${midOf(section)}\na=inactive`;

/** A section not rejected: port 0 is, but for one that waits for its bundle. */
const isLive = (section: string) => !/^m=\S+ 0 /.test(section) || /^a=bundle-only$/m.test(section);

const DIRECTION = /^a=(sendrecv|sendonly|recvonly|inactive)$/m;

/**
 * An answer to our own offer (`offer`, pending on the pc) in the peer's name
 * that takes nothing new: every line the call has stays as it stands
 * (`remote` and `local`, the descriptions in force), every new one is
 * rejected. By it the pc is free for the peer's offer that came over ours.
 * Not by a rollback: Chromium (libwebrtc) decodes the pictures it receives
 * on after one but never shows them again.
 */
export function refusal(offer: string, remote: string, local: string): string {
    const direction = (section: string) => DIRECTION.exec(section)?.[1] ?? 'sendrecv';
    const [head = '', ...theirs] = split(remote);
    // The side of DTLS the peer is on: its own word, or, its description being an offer, the other of ours.
    const role = /^a=setup:(active|passive)$/m.exec(theirs.join('\n'))?.[1] ?? (/^a=setup:active$/m.test(local.replace(/\r/g, '')) ? 'passive' : 'active');
    const kept: string[] = [];
    const sections = split(offer).slice(1).map((ours) => {
        const mid = midOf(ours);
        const had = theirs.find((x) => midOf(x) === mid && isLive(x));
        if (!had || !isLive(ours)) return rejected(ours);
        kept.push(mid);
        const said = `a=${answerDirection(direction(had), direction(ours))}`;
        return (DIRECTION.test(had) ? had.replace(DIRECTION, said) : `${had}\n${said}`)
            .replace(/^(m=\S+) 0 /, '$1 9 ')
            .replace(/^a=setup:\S+$/m, `a=setup:${role}`)
            .replace(/\na=bundle-only$/m, '');
    });
    const group = `a=group:BUNDLE ${kept.join(' ')}`;
    const top = /^a=group:BUNDLE.*$/m.test(head) ? head.replace(/^a=group:BUNDLE.*$/m, group) : head;
    return joined([top, ...sections]);
}

/**
 * The peer's offer with its lines as a pc takes them whose own offer gave way
 * (`refusal`), `local` being our description in force. The peer made it
 * before the lines of ours, so what it lacks of them comes at its end,
 * rejected: a browser refuses an offer with fewer lines than the pc has. And
 * where our offer had put a new line in the place of one long over, the
 * peer's still says the old one there: that place takes the peer's line of
 * the same name (both sides count alike), else ours, rejected, since a
 * browser refuses a rejected line under another name too.
 */
export function withOurLines(offer: string, local: string): string {
    const parts = split(offer);
    const ours = split(local);
    let same = true;
    for (let i = 1; i < ours.length; i++) {
        const theirs = parts[i];
        const mid = midOf(ours[i]!);
        if (theirs !== undefined && (midOf(theirs) === mid || isLive(theirs))) continue;
        same = false;
        const at = parts.findIndex((x, k) => k > i && midOf(x) === mid);
        parts[i] = at > 0 ? parts.splice(at, 1)[0]! : rejected(ours[i]!);
    }
    return same ? offer : joined(parts);
}

/**
 * An answer without the header extensions `offer`, ours, does not have on
 * that line. Such an answer is made of the peer's own offer, which may name
 * more than we then offer; Firefox refuses all of it for one (RFC 8285 6),
 * Chromium does not mind.
 */
export function withinOffer(answer: string, offer: string): string {
    const ours = new Map(split(offer).slice(1).map((x) => [midOf(x), x]));
    const uri = /^a=extmap:\d+(?:\/\w+)? (\S+)/;
    let same = true;
    const parts = split(answer).map((section, i) => {
        const mine = i ? ours.get(midOf(section)) : undefined;
        if (mine === undefined) return section;
        const known = new Set(mine.split('\n').map((l) => uri.exec(l)?.[1]));
        const kept = section.split('\n').filter((l) => !uri.test(l) || known.has(uri.exec(l)![1]));
        const out = kept.join('\n');
        if (out !== section) same = false;
        return out;
    });
    return same ? answer : joined(parts);
}

/**
 * The peer's offer over one of ours that gave way (`lost`), without the
 * header extensions Chromium would refuse it for. It holds an id to what our
 * offer used it for, given up or not; Firefox names again on a line that
 * stands what we had left out there, under such an id. So a line that stands
 * (`local`) has those we took, and no line one whose id is another's.
 */
export function knownExtensions(offer: string, local: string, lost: string | undefined): string {
    if (!lost) return offer;
    const ext = /^a=extmap:(\d+)(?:\/\w+)? (\S+)/;
    const all = (section: string) => section.split('\n').flatMap((l) => (ext.test(l) ? [ext.exec(l)!] : []));
    const held = new Map(split(lost).slice(1).flatMap((x) => all(x).map((m) => [m[1]!, m[2]!])));
    const ours = new Map(split(local).slice(1).filter(isLive).map((x) => [midOf(x), new Set(all(x).map((m) => m[2]))]));
    return joined(
        split(offer).map((section, i) => {
            if (!i) return section;
            const taken = ours.get(midOf(section));
            const keeps = (m: RegExpExecArray) => (held.get(m[1]!) ?? m[2]) === m[2] && (!taken || taken.has(m[2]));
            return section.split('\n').filter((l) => !ext.test(l) || keeps(ext.exec(l)!)).join('\n');
        }),
    );
}

const CODEC = /^a=(?:rtpmap|fmtp|rtcp-fb):/;

/**
 * Our next offer with the lines that stand numbering their codecs as they do
 * in force (`local`). Chromium gives a codec one number in all of an offer,
 * so a line the peer made with its own (Firefox's VP8 is 120) says another
 * then. In Jingle only what is new goes to the peer: it would send on by the
 * old number, and its picture stand still.
 */
export function sameNumbers(offer: string, local: string): string {
    const inForce = new Map(split(local).slice(1).filter(isLive).map((x) => [midOf(x), x]));
    const maps = (section: string) => section.split('\n').filter((l) => l.startsWith('a=rtpmap:'));
    let same = true;
    const parts = split(offer).map((section, i) => {
        const old = i && isLive(section) ? inForce.get(midOf(section)) : undefined;
        if (!old) return section;
        const now = new Set(maps(section));
        if (maps(old).every((l) => now.has(l))) return section;
        same = false;
        const numbers = old.split('\n')[0]!.split(' ').slice(3);
        const lines = section.split('\n').filter((l) => !CODEC.test(l));
        lines[0] = [...lines[0]!.split(' ').slice(0, 3), ...numbers].join(' ');
        return [...lines, ...old.split('\n').filter((l) => CODEC.test(l))].join('\n');
    });
    return same ? offer : joined(parts);
}

/** A call's own pictures, as the self-view and the feeds read them. */
type OwnVideo = Partial<Pick<Call, 'screen' | 'beside' | 'video' | 'cameraOff' | 'localStream' | 'selfVideoName' | 'screenStream' | 'selfScreenName'>>;

/**
 * What our self-view shows: the camera, or the screen that has its place
 * (`localStream` is the screen then); of a screen shared beside the camera
 * the camera while it is on, else the screen.
 */
export function ownPicture(c: OwnVideo): { stream: MediaStream | null; name: string; screen: boolean } {
    const camera = { stream: c.localStream ?? null, name: c.selfVideoName ?? '' };
    const screen = !!c.screen;
    if (!screen || !c.beside) return { ...camera, screen };
    if (c.video && !c.cameraOff && (camera.stream || camera.name)) return { ...camera, screen: false };
    return { stream: c.screenStream ?? null, name: c.selfScreenName ?? '', screen: true };
}

/** The frame stream the self-view's canvas plays (call-media.ts feedNative), '' for none. */
export function ownFrames(c: OwnVideo): string {
    const own = ownPicture(c);
    return c.cameraOff && !(own.screen && c.beside) ? '' : own.name;
}

/** Whether the peer's screen beside its camera has a picture to show. */
export function peerScreenVideo(c: Partial<Pick<Call, 'peerScreenMid' | 'peerScreenName' | 'peerScreenStream'>>): boolean {
    return !!c.peerScreenMid && (!!c.peerScreenName || !!c.peerScreenStream);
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
