import type { Call } from '../state/calls.js';
import type { CallStats, MediaLeg } from '../state/call-stats.js';
import type { MediaEngine } from '../protocol/model.js';
import type { CallRow, MediaStatus } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';

/**
 * The call screen's debug overlay as rows of label and value: what the
 * engine reports about the call (`call-stats.ts` says what each one can),
 * and, where something is not reported, a note that says so rather than a
 * row of dashes. The same rows are the text the overlay's Copy puts on the
 * clipboard, so a report pasted into an issue says what the screen said.
 */

export interface DebugRow {
    label: string;
    value: string;
}

export interface DebugInput {
    call: Call;
    engine: MediaEngine | '';
    /** From the page's `getStats()`; null with the native engine or before the first report. */
    stats: CallStats | null;
    /** `media status`, where it has been read (the native engine). */
    media: MediaStatus | null;
    /** The call's row in `calls list`, where it has been read; an older backend may leave fields out. */
    row: Partial<CallRow> | null;
}

export interface DebugView {
    rows: DebugRow[];
    /** What the engine does not report, in a sentence; '' when nothing is missing. */
    missing: string;
}

export function debugRows(input: DebugInput): DebugView {
    const { call: c, engine, stats, media, row } = input;
    const rows: DebugRow[] = [];
    const add = (label: string, value: string | number | null | undefined) => {
        if (value === null || value === undefined || value === '') return;
        rows.push({ label, value: String(value) });
    };
    add(t('Engine'), engine === 'remote' ? t('browser (WebRTC)') : engine === 'native' ? nativeEngine(media) : '');
    add(t('Session'), c.sid);
    add(t('State'), c.reconnecting ? `${c.state} (${t('reconnecting')})` : c.state);
    add(t('Direction'), c.direction === 'incoming' ? t('incoming') : t('outgoing'));
    add(t('Media'), c.video ? t('audio and video') : t('audio'));

    if (stats) {
        if (stats.path) {
            add(t('Path'), stats.path.kind === 'relay' ? t('Relayed (TURN)') : t('Direct (peer to peer)'));
            add(t('Local candidate'), `${stats.path.localType} ${stats.path.local}`.trim());
            add(t('Remote candidate'), `${stats.path.remoteType} ${stats.path.remote}`.trim());
            add(t('Protocol'), stats.path.protocol);
        }
        add(t('Round trip'), stats.rttMs === null ? '' : `${stats.rttMs} ms`);
        add(t('Packet loss'), stats.lossPct === null ? '' : `${stats.lossPct} %`);
        leg(add, stats.audio, {
            codec: t('Audio codec'),
            bitrate: t('Audio bitrate in / out'),
            received: '',
            sent: '',
            jitter: t('Audio jitter'),
            lost: t('Audio packets lost'),
        });
        leg(add, stats.video, {
            codec: t('Video codec'),
            bitrate: t('Video bitrate in / out'),
            received: t('Video received'),
            sent: t('Video sent'),
            jitter: t('Video jitter'),
            lost: t('Video packets lost'),
        });
        add(t('DTLS'), [stats.dtlsState, stats.tlsVersion && `TLS ${stats.tlsVersion}`, stats.dtlsCipher].filter(Boolean).join(', '));
        add(t('SRTP'), stats.srtpCipher);
    }

    add(t('Our DTLS fingerprint'), c.dtlsLocal || stats?.localFingerprint);
    add(t('Their DTLS fingerprint'), c.dtlsRemote || stats?.remoteFingerprint);
    add(
        t('Fingerprint sealed'),
        c.encryption === 'omemo' ? t('with OMEMO ({trust})', { trust: c.trust || t('of unknown trust') }) : t('no, sent in the clear'),
    );
    add(t('Key emoji'), c.keyEmoji.join(' '));
    add(t('Security emoji'), c.sas.map((e) => e.emoji).join(' '));

    if (row) {
        const yes = (b: boolean | undefined) => (b ? t('yes') : t('no'));
        add(t('On hold'), yes(row.held));
        add(t('Peer on hold'), yes(row.peer_held));
        add(t('Peer muted'), [row.peer_audio_muted && t('audio'), row.peer_video_muted && t('video')].filter(Boolean).join(', ') || t('no'));
        add(t('Video sent / received'), `${yes(row.video_local)} / ${yes(row.video_remote)}`);
    }

    let missing = '';
    if (engine === 'native') {
        missing = t(
            'The native engine reports no statistics: codecs, bitrates, resolution, round trip, packet loss, jitter and the ICE candidate pair are not available.',
        );
    } else if (!stats && c.state !== 'ended' && c.state !== 'failed') {
        missing = t('No statistics yet: they come once the media is connected.');
    }
    return { rows, missing };
}

/** The overlay as plain text, for Copy. */
export function debugText(view: DebugView): string {
    const lines = view.rows.map((r) => `${r.label}: ${r.value}`);
    if (view.missing) lines.push('', view.missing);
    return lines.join('\n');
}

/** The labels of one medium's rows; '' leaves the row out (audio has no picture). */
interface LegLabels {
    codec: string;
    bitrate: string;
    received: string;
    sent: string;
    jitter: string;
    lost: string;
}

function leg(add: (label: string, value: string) => void, m: MediaLeg | null, l: LegLabels) {
    if (!m) return;
    const codec = m.codecIn && m.codecOut && m.codecIn !== m.codecOut ? `${m.codecIn} / ${m.codecOut}` : m.codecIn || m.codecOut;
    add(l.codec, codec);
    const kbps = (v: number | null) => (v === null ? '–' : `${v}`);
    if (m.kbpsIn !== null || m.kbpsOut !== null) add(l.bitrate, `${kbps(m.kbpsIn)} / ${kbps(m.kbpsOut)} kbit/s`);
    const picture = (res: string, fps: number | null) => [res, fps === null ? '' : `${fps} fps`].filter(Boolean).join(' @ ');
    if (l.received) add(l.received, picture(m.resolutionIn, m.fpsIn));
    if (l.sent) add(l.sent, picture(m.resolutionOut, m.fpsOut));
    add(l.jitter, m.jitterMs === null ? '' : `${m.jitterMs} ms`);
    add(l.lost, m.packetsLost === null ? '' : String(m.packetsLost));
}

function nativeEngine(media: MediaStatus | null): string {
    if (!media) return t('native');
    if (!media.backend) return t('native, unavailable: {reason}', { reason: media.reason || '?' });
    return `${t('native')} (${media.backend === 'webrtc' ? 'libwebrtc' : media.backend})`;
}
