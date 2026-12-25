// The apk's version code by the app's version (docs/building.md).
//
//   node tools/android-version-code.mjs 1.5.0-beta1   prints 105000301
//   node tools/android-version-code.mjs --check       fails unless src-tauri/tauri.conf.json
//                                                     names the code of its version (make check, docker/apk.sh)
//
// From 1.0 on: major 000 000 000 + minor 000 000 + patch 000 + the build,
// alphaN 100 + N, betaN 300 + N, rcN 600 + N, a release 900. Android installs
// no code below the one it has, and none above 2100000000: major ends at 20.
// 0.11 and 0.10 keep what they had (0.10's is counted by hand).
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const STAGE = { alpha: [100, 199], beta: [300, 299], rc: [600, 299] };

/** The code of `version`; for 0.10 the range its hand-counted one is in; null for a version with none. */
export function versionCode(version) {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)([1-9]\d*))?$/.exec(version);
    if (!m) return null;
    const [major, minor, patch, n] = [m[1], m[2], m[3], m[5] ?? 0].map(Number);
    const pre = m[4];
    if (major === 0) {
        // Past the last one 0.10.6 used, below 0.11's first.
        if (minor === 10) return pre ? null : [9130, 10900];
        if (minor !== 11 || (pre && (patch || n > 49 || pre === 'alpha'))) return null;
        return pre ? 10900 + (pre === 'rc' ? 50 : 0) + n : 11000 + patch;
    }
    if (major > 20 || minor > 99 || patch > 999 || (pre && n > STAGE[pre][1])) return null;
    return major * 100_000_000 + minor * 1_000_000 + patch * 1000 + (pre ? STAGE[pre][0] + n : 900);
}

/** What is wrong with a tauri.conf.json's version code; '' for nothing. */
export function codeFault(conf) {
    const { version } = conf;
    const has = conf.bundle?.android?.versionCode;
    const want = versionCode(version);
    if (want === null) return `no Android version code for ${version}`;
    // Tauri counts one of its own when none is named, below ours.
    if (Array.isArray(want)) return has >= want[0] && has < want[1] ? '' : `${version} needs a bundle.android.versionCode from ${want[0]} to ${want[1] - 1}, not ${has}`;
    return has === want ? '' : `${version} needs "versionCode": ${want} in bundle.android, not ${has}`;
}

// By its real path: called through a link it would check nothing and say nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const arg = process.argv[2] ?? '--check';
    if (arg === '--check') {
        const fault = codeFault(JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')));
        if (fault) {
            console.error(`android-version-code: ${fault}`);
            process.exit(1);
        }
    } else {
        const code = versionCode(arg);
        if (code === null) {
            console.error(`android-version-code: none for ${arg}`);
            process.exit(1);
        }
        console.log(Array.isArray(code) ? `counted by hand, above ${code[0]} and below ${code[1]}` : code);
    }
}
