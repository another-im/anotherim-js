/*
 * The showcase world's pictures (showcase.ts, the README's screenshots):
 * avatars drawn as small flat SVG illustrations -- animals, landscapes,
 * still lifes and two made-up faces, nobody's likeness and nobody's art --
 * and one "photo" of a lake painted on a canvas. All made here, in code.
 */

const SVG = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">${body}</svg>`;

function grad(id: string, a: string, b: string, vertical = false): string {
    const to = vertical ? 'x2="0" y2="1"' : 'x2="1" y2="1"';
    return `<linearGradient id="${id}" x1="0" y1="0" ${to}><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
}

/** A woman with long dark hair on a warm sunset (Ann, our own account). */
const ANN = SVG(
    `<defs>${grad('g', '#ffd3a5', '#fd6585')}</defs><rect width="96" height="96" fill="url(#g)"/>` +
        `<path d="M27 58c-5-26 6-42 22-42s27 14 22 42c-1 8-2 14 0 22H27c2-8 1-14 0-22z" fill="#3b2420"/>` +
        `<rect x="43" y="58" width="12" height="14" fill="#e8b48f"/>` +
        `<path d="M18 96c2-17 14-26 31-26s29 9 31 26z" fill="#2a6f6b"/>` +
        `<ellipse cx="49" cy="45" rx="15" ry="18" fill="#f2c4a2"/>` +
        `<path d="M33 42c1-15 11-22 22-20 9 2 13 9 13 18-9-2-17-8-21-15-3 8-8 14-14 17z" fill="#3b2420"/>` +
        `<circle cx="43" cy="47" r="1.8" fill="#3b2420"/><circle cx="55" cy="47" r="1.8" fill="#3b2420"/>` +
        `<path d="M45 55q4 3 8 0" stroke="#b55a4a" stroke-width="2" fill="none" stroke-linecap="round"/>`,
);

/** A fox's face on teal (Lena). */
const FOX = SVG(
    `<defs>${grad('g', '#3cc6b4', '#1d6f8a')}</defs><rect width="96" height="96" fill="url(#g)"/>` +
        `<path d="M20 20 38 40h20l18-20-3 33-25 27-25-27z" fill="#f28a2e"/>` +
        `<path d="M26 29l9 11-5 4zM70 29l-9 11 5 4z" fill="#7a3b12"/>` +
        `<path d="M23 53 48 80 44 60 33 55zM73 53 48 80 52 60 63 55z" fill="#fff4e6"/>` +
        `<circle cx="38" cy="52" r="3.2" fill="#2b1a10"/><circle cx="58" cy="52" r="3.2" fill="#2b1a10"/>` +
        `<circle cx="48" cy="76" r="3.6" fill="#2b1a10"/>`,
);

/** Mountains at dawn (the Saturday hike room). */
const MOUNTAINS = SVG(
    `<defs>${grad('g', '#8ec5fc', '#e0c3fc', true)}</defs><rect width="96" height="96" fill="url(#g)"/>` +
        `<circle cx="66" cy="30" r="11" fill="#fff3b0"/>` +
        `<path d="M0 66 22 38l14 16 18-26 20 24 22-12v56H0z" fill="#7d8fe0"/>` +
        `<path d="M0 74 30 46l18 20 16-14 32 26v18H0z" fill="#3d4f9f"/>` +
        `<path d="M30 46l7 8-5-1-4 4-3-5zM64 52l8 7-5-1-3 3-4-5z" fill="#fff"/>` +
        `<path d="M0 82c18-6 34-6 52 0s30 4 44 0v14H0z" fill="#2f8f6b"/>`,
);

/** A face with glasses and a beard on blue (Tomás). */
const TOMAS = SVG(
    `<defs>${grad('g', '#a1c4fd', '#4f6fd8')}</defs><rect width="96" height="96" fill="url(#g)"/>` +
        `<path d="M16 96c3-18 15-27 32-27s29 9 32 27z" fill="#f4f1ea"/>` +
        `<rect x="42" y="58" width="12" height="13" fill="#c98f6a"/>` +
        `<ellipse cx="48" cy="44" rx="16" ry="18" fill="#d9a07a"/>` +
        `<path d="M32 40c0-14 8-20 16-20 10 0 17 6 16 20-4-6-10-9-16-9s-12 3-16 9z" fill="#1f1b2e"/>` +
        `<path d="M33 48c2 14 8 20 15 20s13-6 15-20c-3 5-8 7-15 7s-12-2-15-7z" fill="#1f1b2e"/>` +
        `<circle cx="41" cy="45" r="5.5" fill="none" stroke="#1f1b2e" stroke-width="2"/>` +
        `<circle cx="55" cy="45" r="5.5" fill="none" stroke="#1f1b2e" stroke-width="2"/>` +
        `<path d="M46.5 45h3" stroke="#1f1b2e" stroke-width="2"/>`,
);

/** The sun setting over the sea (Mari, on Telegram). */
const SEA = SVG(
    `<defs>${grad('g', '#ff9a8b', '#ff6a88', true)}${grad('s', '#3a3f8f', '#1c1f4a', true)}</defs>` +
        `<rect width="96" height="96" fill="url(#g)"/><circle cx="48" cy="58" r="20" fill="#ffe29f"/>` +
        `<rect y="58" width="96" height="38" fill="url(#s)"/>` +
        `<path d="M34 64h28M38 70h20M42 76h12M45 82h6" stroke="#ffd18a" stroke-width="2.5" stroke-linecap="round"/>`,
);

/** A stack of books (the book club). */
const BOOKS = SVG(
    `<rect width="96" height="96" fill="#f6e7c1"/>` +
        `<rect x="18" y="64" width="62" height="14" rx="2" fill="#c0392b"/><rect x="18" y="68" width="62" height="2" fill="#f6e7c1" opacity=".5"/>` +
        `<rect x="22" y="50" width="54" height="14" rx="2" fill="#2e86ab"/><rect x="66" y="50" width="3" height="14" fill="#f6e7c1" opacity=".6"/>` +
        `<rect x="16" y="36" width="58" height="14" rx="2" fill="#3c8d5a"/><rect x="24" y="36" width="3" height="14" fill="#f6e7c1" opacity=".6"/>` +
        `<path d="M58 22c6-6 14-4 16 2-6 0-10 3-12 8-2-4-3-7-4-10z" fill="#3c8d5a"/><path d="M60 36c0-6 2-10 4-12" stroke="#3c8d5a" stroke-width="2" fill="none"/>`,
);

/** An owl (Noor). */
const OWL = SVG(
    `<rect width="96" height="96" fill="#ffd166"/>` +
        `<path d="M24 26l10 10h28l10-10v44c0 12-11 20-24 20S24 82 24 70z" fill="#8d5a3b"/>` +
        `<ellipse cx="48" cy="72" rx="15" ry="14" fill="#d9b48f"/>` +
        `<path d="M40 66l3 3 3-3 3 3 3-3 3 3M40 74l3 3 3-3 3 3 3-3 3 3" stroke="#8d5a3b" stroke-width="1.6" fill="none"/>` +
        `<circle cx="37" cy="46" r="10" fill="#fff"/><circle cx="59" cy="46" r="10" fill="#fff"/>` +
        `<circle cx="38" cy="47" r="5" fill="#222"/><circle cx="58" cy="47" r="5" fill="#222"/>` +
        `<circle cx="39.5" cy="45.5" r="1.5" fill="#fff"/><circle cx="59.5" cy="45.5" r="1.5" fill="#fff"/>` +
        `<path d="M44 55h8l-4 7z" fill="#f28a2e"/>`,
);

/** A grey cat (Kaito). */
const CAT = SVG(
    `<rect width="96" height="96" fill="#a0e7e5"/>` +
        `<path d="M22 22l18 16h16l18-16v34c0 16-12 26-26 26S22 72 22 56z" fill="#7b8794"/>` +
        `<path d="M27 30l8 8-7 3zM69 30l-8 8 7 3z" fill="#f4a6b8"/>` +
        `<ellipse cx="38" cy="54" rx="5" ry="6" fill="#c4f07a"/><ellipse cx="58" cy="54" rx="5" ry="6" fill="#c4f07a"/>` +
        `<ellipse cx="38" cy="54" rx="1.6" ry="5" fill="#1b1b1b"/><ellipse cx="58" cy="54" rx="1.6" ry="5" fill="#1b1b1b"/>` +
        `<path d="M45 64h6l-3 3z" fill="#f4a6b8"/>` +
        `<path d="M48 67v3m0 0q-4 3-7 1m7-1q4 3 7 1M30 64l-12-2M30 68l-12 2M66 64l12-2M66 68l12 2" stroke="#2d333a" stroke-width="1.4" fill="none" stroke-linecap="round"/>`,
);

/** Circles and a triangle, Bauhaus-like (the climbing room). */
const SHAPES = SVG(
    `<rect width="96" height="96" fill="#1f2a44"/>` +
        `<circle cx="34" cy="36" r="20" fill="#f4a259"/>` +
        `<path d="M50 80 72 32l22 48z" fill="#5b8e7d"/>` +
        `<path d="M6 82a22 22 0 0 1 44 0z" fill="#bc4b51"/>` +
        `<path d="M60 14h26" stroke="#f4e285" stroke-width="5" stroke-linecap="round"/>`,
);

/** A monstera leaf (Priya, on Telegram). */
const LEAF = SVG(
    `<rect width="96" height="96" fill="#e9f5db"/>` +
        `<path d="M48 84C22 80 14 56 20 38 26 20 44 12 60 16c16 4 24 20 20 38-4 18-16 30-32 30z" fill="#3a7d44"/>` +
        `<path d="M48 84C46 60 50 36 62 18" stroke="#e9f5db" stroke-width="2.4" fill="none"/>` +
        `<path d="M22 44l22 6M20 60l26 0M30 76l18-10M74 34l-22 10M80 50l-30 6M72 68l-24 2" stroke="#e9f5db" stroke-width="3.4" stroke-linecap="round"/>`,
);

/** Pines under the moon (the family room). */
const FOREST = SVG(
    `<defs>${grad('g', '#0f2027', '#2c5364', true)}</defs><rect width="96" height="96" fill="url(#g)"/>` +
        `<circle cx="70" cy="24" r="9" fill="#f7f3d7"/><circle cx="74" cy="21" r="8" fill="#16303b"/>` +
        `<circle cx="20" cy="16" r="1.2" fill="#fff"/><circle cx="40" cy="10" r="1" fill="#fff"/><circle cx="52" cy="26" r="1.1" fill="#fff"/><circle cx="12" cy="36" r=".9" fill="#fff"/>` +
        `<path d="M14 90 30 44l16 46zM38 90l18-56 18 56zM64 90l14-38 14 38z" fill="#1d6b4f"/>` +
        `<path d="M0 88h96v8H0z" fill="#0d3b2c"/>`,
);

/** A penguin on ice blue (Maja). */
const PENGUIN = SVG(
    `<rect width="96" height="96" fill="#bde0fe"/>` +
        `<ellipse cx="48" cy="60" rx="24" ry="30" fill="#22303c"/>` +
        `<ellipse cx="48" cy="66" rx="16" ry="22" fill="#fdfdfd"/>` +
        `<ellipse cx="48" cy="40" rx="15" ry="13" fill="#fdfdfd"/>` +
        `<path d="M30 34c4-12 32-12 36 0-6-4-12-4-18 2-6-6-12-6-18-2z" fill="#22303c"/>` +
        `<circle cx="42" cy="40" r="2.6" fill="#22303c"/><circle cx="54" cy="40" r="2.6" fill="#22303c"/>` +
        `<path d="M44 46h8l-4 5z" fill="#f4a259"/>` +
        `<path d="M36 90h10l-5-4zM50 90h10l-5-4z" fill="#f4a259"/>`,
);

function b64(svg: string): string {
    return btoa(svg);
}

/** The avatars by key, base64 SVG as `avatar data` answers (state/avatars.ts sniffs the type). */
export const ART = {
    ann: b64(ANN),
    fox: b64(FOX),
    mountains: b64(MOUNTAINS),
    tomas: b64(TOMAS),
    sea: b64(SEA),
    books: b64(BOOKS),
    owl: b64(OWL),
    cat: b64(CAT),
    shapes: b64(SHAPES),
    leaf: b64(LEAF),
    forest: b64(FOREST),
    penguin: b64(PENGUIN),
};

/**
 * A lake in autumn, the far shore wooded and a mill on it, as a JPEG's
 * bytes: painted on a canvas, so the bubble shows a picture as one fetched
 * before. Null where there is no canvas (the unit tests).
 */
export function lakePhoto(width = 640, height = 420): Uint8Array | null {
    try {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const g = c.getContext('2d');
        if (!g) return null;
        const W = width;
        const H = height;
        const horizon = H * 0.55;
        const sky = g.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#6fa3d8');
        sky.addColorStop(1, '#f6d5b1');
        g.fillStyle = sky;
        g.fillRect(0, 0, W, horizon);
        // Clouds.
        g.fillStyle = 'rgba(255,255,255,0.7)';
        for (const [x, y, r] of [
            [0.18, 0.12, 26],
            [0.24, 0.1, 32],
            [0.3, 0.13, 22],
            [0.7, 0.2, 20],
            [0.75, 0.18, 28],
        ] as const) {
            g.beginPath();
            g.ellipse(x * W, y * H, r * 1.6, r * 0.7, 0, 0, Math.PI * 2);
            g.fill();
        }
        // Far hills.
        g.fillStyle = '#8a9bb8';
        g.beginPath();
        g.moveTo(0, horizon);
        for (let x = 0; x <= W; x += 8) g.lineTo(x, horizon - 40 - 26 * Math.sin(x / 70) - 14 * Math.sin(x / 23));
        g.lineTo(W, horizon);
        g.fill();
        // The wooded shore: autumn trees.
        const trees = ['#d35400', '#e67e22', '#f1c40f', '#c0392b', '#a04000', '#7d8c3a'];
        for (let i = 0; i < 70; i++) {
            const x = (i * 97) % W;
            const r = 10 + ((i * 13) % 12);
            g.fillStyle = trees[i % trees.length]!;
            g.beginPath();
            g.ellipse(x, horizon - r * 0.6, r, r * 1.1, 0, 0, Math.PI * 2);
            g.fill();
        }
        // The mill: a red house with a dark roof and a wheel.
        const mx = W * 0.62;
        g.fillStyle = '#8e2b1f';
        g.fillRect(mx, horizon - 34, 46, 30);
        g.fillStyle = '#3b2b2b';
        g.beginPath();
        g.moveTo(mx - 6, horizon - 34);
        g.lineTo(mx + 23, horizon - 56);
        g.lineTo(mx + 52, horizon - 34);
        g.fill();
        g.fillStyle = '#f7e3b5';
        g.fillRect(mx + 8, horizon - 26, 8, 8);
        g.fillRect(mx + 28, horizon - 26, 8, 8);
        g.strokeStyle = '#3b2b2b';
        g.lineWidth = 3;
        g.beginPath();
        g.arc(mx - 4, horizon - 12, 12, 0, Math.PI * 2);
        g.stroke();
        // The shore line.
        g.fillStyle = '#4e5d2e';
        g.fillRect(0, horizon - 4, W, 6);
        // The lake, the sky and the trees mirrored and dimmed.
        const water = g.createLinearGradient(0, horizon, 0, H);
        water.addColorStop(0, '#9fb7cf');
        water.addColorStop(1, '#2f4f6f');
        g.fillStyle = water;
        g.fillRect(0, horizon + 2, W, H - horizon);
        g.save();
        g.globalAlpha = 0.35;
        g.translate(0, horizon * 2);
        g.scale(1, -1);
        g.drawImage(c, 0, horizon * 0.55, W, horizon * 0.45, 0, horizon * 0.55, W, horizon * 0.45);
        g.restore();
        // Ripples.
        g.strokeStyle = 'rgba(255,255,255,0.35)';
        g.lineWidth = 2;
        for (let i = 0; i < 26; i++) {
            const y = horizon + 14 + ((i * 37) % (H - horizon - 20));
            const x = (i * 151) % W;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + 30 + (i % 4) * 12, y);
            g.stroke();
        }
        // A jetty in the front.
        g.fillStyle = '#6b4a2e';
        g.beginPath();
        g.moveTo(W * 0.08, H);
        g.lineTo(W * 0.3, H * 0.74);
        g.lineTo(W * 0.36, H * 0.74);
        g.lineTo(W * 0.24, H);
        g.fill();
        const data = c.toDataURL('image/jpeg', 0.9);
        if (!data.startsWith('data:image/jpeg;base64,')) return null;
        return Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (ch) => ch.charCodeAt(0));
    } catch {
        return null;
    }
}
