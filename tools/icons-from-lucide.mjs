#!/usr/bin/env node
/*
 * Regenerate ui/src/views/icons.ts from Lucide (https://lucide.dev, ISC):
 * the icons the app draws, each under the name the code calls it by, as the
 * SVG elements of Lucide's 24px outline grid. views/icon.ts strokes them.
 *
 *   node tools/icons-from-lucide.mjs [<lucide-static package dir>]
 *
 * With no directory it fetches the pinned release with `npm pack` into a
 * temporary directory, so run it where the npm registry is reachable (the
 * build container: `docker/run.sh node tools/icons-from-lucide.mjs`). The
 * output is committed; nothing in the build fetches it again. To add an icon:
 * a line in NAMES, run this, commit icons.ts. To move to a newer Lucide:
 * change VERSION, run this, look at the icons (the names below can be
 * renamed upstream; the script stops on one that is gone).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.55.0';

/*
 * Our name -> Lucide's. The names are the ones the code has always used (the
 * Qt client's Material set), so no call site changed when the set did.
 */
const NAMES = {
    // Messages and the composer.
    send: 'send-horizontal',
    reply: 'reply',
    forward: 'forward',
    forwardTo: 'send',
    schedule: 'clock',
    check: 'check',
    doneAll: 'check-check',
    edit: 'pencil',
    compose: 'square-pen',
    trash: 'trash',
    deleteForever: 'trash',
    // Clear history (a chat's rows off this device) and Delete from cache
    // (a file's bytes): not the trash of a delete (#147, #148).
    broom: 'broom',
    cacheClear: 'database-x',
    pushPin: 'pin',
    star: 'star',
    bookmark: 'bookmark',
    contentCopy: 'copy',
    share: 'share-2',
    forum: 'messages-square',
    chatBubble: 'message-square',
    attachFile: 'paperclip',
    image: 'image',
    insertDriveFile: 'file',
    download: 'download',
    save: 'save',
    link: 'link',
    openInNew: 'external-link',
    code: 'code',
    terminal: 'terminal',
    tag: 'hash',
    tags: 'tags',
    // Navigation and the window.
    close: 'x',
    add: 'plus',
    moreHoriz: 'ellipsis',
    search: 'search',
    find: 'search',
    sortLines: 'list-filter',
    chevronLeft: 'chevron-left',
    chevronRight: 'chevron-right',
    arrowBack: 'arrow-left',
    keyboardArrowUp: 'chevron-up',
    keyboardArrowDown: 'chevron-down',
    refresh: 'refresh-cw',
    fullscreen: 'maximize',
    fullscreenExit: 'minimize',
    zoomIn: 'zoom-in',
    zoomOut: 'zoom-out',
    windowMinimize: 'minus',
    windowMaximize: 'square',
    windowRestore: 'copy',
    backspace: 'delete',
    // People and accounts.
    tune: 'sliders-horizontal',
    personAdd: 'user-plus',
    personRemove: 'user-minus',
    group: 'users',
    person: 'user',
    crown: 'crown',
    atSign: 'at-sign',
    sticker: 'sticker',
    // The attach menu's place and contact (libtacky 1.1.5); a bot's commands.
    mapPin: 'map-pin',
    contactCard: 'contact',
    slashCommand: 'square-slash',
    eye: 'eye',
    eyeOff: 'eye-off',
    login: 'log-in',
    logout: 'log-out',
    power: 'power',
    block: 'ban',
    qrCode: 'qr-code',
    qrScan: 'scan-qr-code',
    // Devices.
    desktop: 'monitor',
    smartphone: 'smartphone',
    globe: 'globe',
    cloudOff: 'cloud-off',
    // Calls and media.
    call: 'phone',
    callEnd: 'phone-off',
    callMade: 'arrow-up-right',
    callReceived: 'arrow-down-left',
    mic: 'mic',
    micOff: 'mic-off',
    volumeUp: 'volume-2',
    bluetooth: 'bluetooth',
    headphones: 'headphones',
    volumeOff: 'volume-x',
    videoCam: 'video',
    videoCamOff: 'video-off',
    switchCamera: 'switch-camera',
    screenShare: 'screen-share',
    settings: 'settings',
    activity: 'activity',
    playArrow: 'play',
    pause: 'pause',
    sip: 'grip',
    // Notices, keys and the settings.
    notifications: 'bell',
    notificationsOff: 'bell-off',
    lock: 'lock',
    lockOpen: 'lock-open',
    fingerprint: 'fingerprint-pattern',
    shield: 'shield',
    shieldCheck: 'shield-check',
    shieldQuestion: 'shield-question-mark',
    shieldCross: 'shield-x',
    triangleAlert: 'triangle-alert',
    questionMark: 'circle-question-mark',
    info: 'info',
    palette: 'palette',
    hardDrive: 'hard-drive',
    moon: 'moon',
    sun: 'sun',
    wrench: 'wrench',
    // The whiteboard (views/whiteboard-view.ts): its menu entry and tools.
    whiteboard: 'presentation',
    wbPen: 'pen-line',
    wbLine: 'minus',
    wbRect: 'square',
    wbEllipse: 'circle',
    wbText: 'type',
    wbEraser: 'eraser',
    wbPan: 'hand',
    undo: 'undo-2',
    redo: 'redo-2',
    fitView: 'scan',
};

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'ui', 'src', 'views', 'icons.ts');

let dir = process.argv[2];
let tmp = '';
if (!dir) {
    tmp = mkdtempSync(join(tmpdir(), 'lucide-'));
    execFileSync('npm', ['pack', `lucide-static@${VERSION}`, '--silent', '--pack-destination', tmp], { stdio: ['ignore', 'ignore', 'inherit'] });
    execFileSync('tar', ['xzf', join(tmp, `lucide-static-${VERSION}.tgz`), '-C', tmp]);
    dir = join(tmp, 'package');
}
try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (pkg.version !== VERSION) throw new Error(`${dir} is lucide-static ${pkg.version}, not the pinned ${VERSION}`);
    const nodes = JSON.parse(readFileSync(join(dir, 'icon-nodes.json'), 'utf8'));
    const missing = Object.values(NAMES).filter((n) => !nodes[n]);
    if (missing.length) throw new Error(`not in Lucide ${VERSION}: ${missing.join(', ')}`);
    const q = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    const lines = [
        `// Generated by tools/icons-from-lucide.mjs from lucide-static ${VERSION} -- do not edit.`,
        '// Lucide icons (https://lucide.dev), ISC licence: ui/public/licenses/lucide.txt.',
        '// Each icon is its SVG elements on the 24x24 grid, drawn by views/icon.ts.',
        '',
        "import type { IconNode } from './icon-node.js';",
        '',
        'export const icons = {',
    ];
    for (const [ours, theirs] of Object.entries(NAMES)) {
        const els = nodes[theirs].map(([tag, attrs]) => {
            const a = Object.entries(attrs)
                .filter(([k]) => k !== 'key')
                .map(([k, v]) => `${/^[a-z]+$/.test(k) ? k : q(k)}: ${q(v)}`)
                .join(', ');
            return `[${q(tag)}, { ${a} }]`;
        });
        lines.push(`    ${ours}: [${els.join(', ')}], // ${theirs}`);
    }
    lines.push('} satisfies Record<string, IconNode>;', '');
    writeFileSync(out, lines.join('\n'));
    console.log(`${Object.keys(NAMES).length} icons from lucide-static ${VERSION}`);
} finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
}
