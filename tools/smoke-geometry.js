/*
 * The geometry check of tools/smoke-webkit.py: run on every screen once it
 * is still, it looks at the finished layout the way an eye does and returns
 * the faults it sees, one line each:
 *
 *   text over text   two words drawn on each other, nothing opaque between
 *   text under       a line partly hidden under something drawn over it
 *   control under    a button, link or field whose middle something covers
 *   text cut         words clipped by their box with no ellipsis; a picker's value
 *   word broken      a word of 4 to 18 letters on two lines
 *   control cut      a button or field the box around it cuts in two sideways
 *   text spills      words out of the button, pill or card they belong to
 *   off the window   words or a control past the window's left or right edge
 *
 * It reads painted boxes only: every text line's own rectangle, clipped by
 * the boxes that clip it. What lies on what is asked of the engine
 * (elementsFromPoint through every shadow root), so a sheet over the chat,
 * a sticky header or a row scrolled half out of its list are no faults.
 *
 * ALLOW names the overlays that are meant, each with its reason. A line there
 * matches on the two parts' paths; keep it narrow.
 */
(() => {
    const ALLOW = __ALLOW__;
    const W = innerWidth, H = innerHeight;
    // The interface scale (zoom on <html>): rectangles are in the window's pixels, clientWidth in the page's.
    const Z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const faults = [];

    // -- the tree as it is drawn (slots and shadow roots) ------------------
    const up = (n) => n.assignedSlot || (n.parentElement ?? (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null));
    const inside = (n, a) => { for (let e = n; e; e = up(e)) if (e === a) return true; return false; };
    const css = new Map();
    const style = (el) => { let c = css.get(el); if (!c) css.set(el, c = getComputedStyle(el)); return c; };
    const path = (el) => {
        const own = (e) => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '');
        const parts = [own(el)];
        for (let e = up(el), n = 0; e && n < 40; e = up(e), n++) if (e.tagName.includes('-') || (parts.length < 3 && e.className)) parts.unshift(own(e));
        return parts.slice(-5).join(' > ');
    };
    const alpha = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return c === 'transparent' ? 0 : 1; const p = m[1].split(/[,/\s]+/).filter(Boolean); return p.length > 3 ? parseFloat(p[3]) : 1; };
    // Something nothing shows through: a filled box, a picture, a blur.
    const opaque = (el) => {
        if (/^(img|canvas|video|iframe)$/i.test(el.tagName)) return true;
        const c = style(el);
        return alpha(c.backgroundColor) >= 0.8 || c.backgroundImage !== 'none' || (c.backdropFilter ?? c.webkitBackdropFilter ?? 'none') !== 'none';
    };
    const MASKED = (c) => (c.maskImage && c.maskImage !== 'none') || (c.webkitMaskImage && c.webkitMaskImage !== 'none');

    /** What is left of a rectangle after every box around it has clipped it, and what clipped it. */
    function clip(r, el) {
        const out = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, hard: null, faded: false, scrolled: false, scrolledX: false, seen: 1 };
        let abs = false, fixed = false;
        for (let e = el; e; e = up(e)) {
            const c = style(e);
            if (c.visibility === 'hidden' || c.visibility === 'collapse') { if (e === el) return null; }
            out.seen *= parseFloat(c.opacity);
            if (MASKED(c)) out.faded = true;
            const positioned = c.position !== 'static' || c.transform !== 'none';
            // A box clips what is laid out in it, not what is positioned past it.
            const applies = !fixed && (!abs || positioned);
            const ox = c.overflowX, oy = c.overflowY;
            if (applies && e !== document.documentElement && e !== document.body && !c.display.startsWith('inline') || (applies && c.display.startsWith('inline-') )) {
                const b = e.getBoundingClientRect();
                const l = b.left + e.clientLeft * Z, t = b.top + e.clientTop * Z;
                if (ox !== 'visible' && ox !== '') {
                    const right = l + e.clientWidth * Z;
                    // A box that scrolls down gets its sideways scroll with it, unasked: words past its edge there are cut.
                    const asked = !/auto|scroll/.test(oy) || e.scrollHeight <= e.clientHeight + 1;
                    if ((/auto|scroll/.test(ox) && asked) || e.scrollLeft !== 0) { if (e.scrollWidth > e.clientWidth + 1) out.scrolledX = true; }
                    else if ((out.right > right + 1.5 || out.left < l - 1.5) && !out.hard && !out.scrolledX) out.hard = { el: e, x: Math.max(out.right - right, l - out.left), y: 0 };
                    out.left = Math.max(out.left, l); out.right = Math.min(out.right, right);
                }
                if (oy !== 'visible' && oy !== '') {
                    const bottom = t + e.clientHeight * Z;
                    if (/auto|scroll/.test(oy) || e.scrollTop !== 0) { if (e.scrollHeight > e.clientHeight + 1) out.scrolled = true; }
                    else if ((out.bottom > bottom + 1.5 || out.top < t - 1.5) && !out.hard && !out.scrolled) out.hard = { el: e, x: 0, y: Math.max(out.bottom - bottom, t - out.top) };
                    out.top = Math.max(out.top, t); out.bottom = Math.min(out.bottom, bottom);
                }
            }
            if (c.position === 'fixed') fixed = true;
            else if (c.position === 'absolute') abs = true;
            else if (positioned) abs = false;
        }
        out.left = Math.max(out.left, 0); out.top = Math.max(out.top, 0);
        out.right = Math.min(out.right, W); out.bottom = Math.min(out.bottom, H);
        return out.right - out.left < 3 || out.bottom - out.top < 3 || out.seen < 0.15 ? null : out;
    }

    // -- everything there is ----------------------------------------------
    const lines = [], controls = [], roots = [];
    const CONTROL = 'button, a[href], input:not([type=hidden]), textarea, select, [role=button], [role=switch], [role=tab], [role=checkbox], [role=radio], [role=menuitem]';
    const range = document.createRange();
    const broken = [], piece = document.createRange();
    // Hyphens and slashes are places to break at; so is any letter of a very long word.
    const breaks = (el, n) => {
        for (const m of n.data.slice(0, 600).matchAll(/(?<![^\s"'(«„“])\p{L}{4,18}(?=[\s.,:;!?…"')»“”]|$)/gu)) {
            piece.setStart(n, m.index); piece.setEnd(n, m.index + m[0].length);
            const at = piece.getClientRects();
            if (at.length > 1 && at[at.length - 1].top > at[0].top + 4 && clip(at[0], el)) broken.push([el, m[0]]);
        }
    };
    (function walk(root) {
        roots.push(root);
        for (const el of root.querySelectorAll('*')) {
            if (/^(style|script|title|template|defs|option)$/i.test(el.tagName) || el.closest('svg')) continue;
            if (el.shadowRoot) walk(el.shadowRoot);
            if (!el.getClientRects().length && style(el).display !== 'contents') continue;
            // A folded <details> keeps boxes for what it does not draw.
            const fold = el.closest('details:not([open])');
            if (fold && fold !== el && !el.closest('summary')) continue;
            if (el.matches(CONTROL)) controls.push(el);
            for (const n of el.childNodes) {
                if (n.nodeType !== 3 || !n.data.trim() || lines.length > 1500) continue;
                range.selectNodeContents(n);
                const words = n.data.trim().replace(/\s+/g, ' ');
                const boxes = range.getClientRects();
                if (boxes.length > 1 && lines.length < 1500) breaks(el, n);
                for (const r of boxes) if (r.width >= 2 && r.height >= 4) lines.push({ el, n, words, r, at: clip(r, el) });
            }
        }
    })(document);

    // What a screen builds beside the app for itself is no page of ours.
    const app = document.querySelector('aim-app-shell');
    const say = (kind, a, words, b, more = '') => {
        if (app && (!inside(a, app) || (b && !inside(b, app)))) return;
        const pa = path(a), pb = b ? path(b) : '';
        for (const x of ALLOW) if ((!x.kind || x.kind === kind) && (!x.a || new RegExp(x.a).test(pa)) && (!x.b || new RegExp(x.b).test(pb))) return;
        const line = `${kind}: "${words.slice(0, 40)}" ${pa}${b ? ' | ' + pb : ''}${more ? ' (' + more + ')' : ''}`;
        if (!faults.includes(line)) faults.push(line);
    };
    const px = (n) => Math.round(n) + 'px';

    // Under something that floats over its list, with room left to scroll it clear: no fault.
    const clears = (el, over, y) => {
        for (let e = up(el); e; e = up(e)) {
            const stuck = (() => { for (let o = over; o && o !== e; o = up(o)) if (style(o).position === 'sticky') return true; return false; })();
            if (inside(over, e) && !stuck) return false;
            if (/auto|scroll/.test(style(e).overflowY) && e.scrollHeight > e.clientHeight + 1) {
                const b = e.getBoundingClientRect();
                return y < (b.top + b.bottom) / 2 ? e.scrollTop > 1 : e.scrollTop + e.clientHeight < e.scrollHeight - 1;
            }
        }
        return false;
    };

    // -- a control something covers (as a press would find it) -------------
    const top = (x, y) => { let e = document.elementFromPoint(x, y); while (e && e.shadowRoot) { const n = e.shadowRoot.elementFromPoint(x, y); if (!n || n === e) break; e = n; } return e; };
    // An open menu, popup, sheet or dialog is over the page, and so is its scrim: what lies under it is no fault.
    const layer = (el) => { for (let e = el; e; e = up(e)) { const c = style(e); if ((c.position === 'fixed' || c.position === 'absolute') && e.tagName !== 'BUTTON') { const b = e.getBoundingClientRect(); if (/sheet|menu|dialog|scrim|pop|picker|\btip\b|panel|drawer|backdrop|veil|overlay|viewer|thread-pane/i.test(path(e).split(' > ').pop()) || (b.width >= W * 0.9 && b.height >= H * 0.6)) return e; } } return null; };
    for (const el of controls) {
        if (style(el).pointerEvents === 'none' || el.disabled) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const at = clip(r, el);
        if (!at || (at.right - at.left) * (at.bottom - at.top) < r.width * r.height * 0.5) continue;
        const hit = top((at.left + at.right) / 2, (at.top + at.bottom) / 2);
        if (!hit || inside(hit, el) || inside(el, hit)) continue;
        // A label's own field, a switch drawn over its hidden checkbox.
        if (hit.closest('label')?.contains(el) || el.closest('label')?.contains(hit)) continue;
        const over = layer(hit);
        if (over && !inside(el, over)) continue;
        if (clears(el, hit, (at.top + at.bottom) / 2)) continue;
        say('control under', el, (el.getAttribute('aria-label') || el.title || el.textContent || el.value || '').trim().replace(/\s+/g, ' '), hit);
    }

    // Under an open menu or sheet: not what the person looks at.
    const layered = (el) => { const r = el.getBoundingClientRect(); const hit = top(Math.min(Math.max((r.left + r.right) / 2, 1), W - 1), Math.min(Math.max((r.top + r.bottom) / 2, 1), H - 1)); const over = hit && layer(hit); return !!over && !inside(el, over); };

    // -- words: over one another, partly hidden, cut, out of their box ------
    // From here every element answers elementsFromPoint, a decoration too.
    const all = new CSSStyleSheet();
    all.replaceSync('*, *::before, *::after { pointer-events: auto !important; }');
    for (const root of roots) root.adoptedStyleSheets = [...root.adoptedStyleSheets, all];
    const stack = (x, y) => {
        const out = [], seen = new Set();
        const go = (root) => {
            for (const e of root.elementsFromPoint(x, y)) {
                if (seen.has(e) || e.getRootNode() !== root) continue;
                seen.add(e);
                if (e.shadowRoot) go(e.shadowRoot);
                out.push(e);
            }
        };
        go(document);
        return out;
    };
    const has = (l, x, y) => l.at && x > l.at.left && x < l.at.right && y > l.at.top && y < l.at.bottom;
    const shown = lines.filter((l) => l.at);
    // In pre-wrap the spaces a line breaks at hang past the box, drawn by nobody: the words tell whether any is cut.
    const hang = new Map();
    const spaces = ({ el, n }, box) => {
        if (style(el).whiteSpace !== 'pre-wrap') return false;
        if (!hang.has(n)) {
            const b = box.getBoundingClientRect(), l = b.left + box.clientLeft * Z;
            hang.set(n, [...n.data.matchAll(/\S+/g)].every((m) => {
                piece.setStart(n, m.index); piece.setEnd(n, m.index + m[0].length);
                return [...piece.getClientRects()].every((q) => q.right <= l + box.clientWidth * Z + 1.5 && q.left >= l - 1.5);
            }));
        }
        return hang.get(n);
    };
    try {
        for (const l of shown) {
            const { at, r, el } = l;
            const y = (at.top + at.bottom) / 2;
            const spots = [at.left + 2, (at.left + at.right) / 2, at.right - 2];
            let hidden = 0, by = null;
            for (const x of spots) {
                const s = stack(x, y);
                const mine = s.indexOf(el);
                if (mine < 0) continue;
                for (let i = 0; i < mine; i++) {
                    const e = s[i];
                    if (inside(e, el) || inside(el, e)) continue;
                    if (opaque(e)) { hidden++; by = e; break; }
                }
            }
            l.hidden = hidden === spots.length;
            // Rows run under a header or a bar as a list scrolls: the middle of the line alone tells a line there.
            const over = by && layer(by);
            if (hidden && !l.hidden && !(over && !inside(el, over)) && !clears(el, by, y)) say('text under', el, l.words, by);
            if (l.hidden) continue;

            if (at.hard && !at.faded) {
                const h = at.hard;
                // An ellipsis is drawn by the block that holds the line: not by one further out, not by a flex box.
                const dots = (() => { for (let e = el; e; e = up(e)) { const k = style(e); if (k.webkitLineClamp && k.webkitLineClamp !== 'none') return true; if (!/^(inline|contents)$/.test(k.display)) return /^(block|inline-block|list-item|flow-root|table-cell)$/.test(k.display) && k.textOverflow === 'ellipsis' && k.overflowX !== 'visible'; } return false; })();
                const tall = at.bottom - at.top;
                if (h.x > 1.5 && !dots && !spaces(l, h.el)) say('text cut', el, l.words, h.el, px(h.x) + ' of it');
                if (h.y > r.height * 0.3 && tall < r.height * 0.75 && !dots) say('text cut', el, l.words, h.el, px(h.y) + ' of its height');
            }
            if ((r.left < -1.5 || r.right > W + 1.5) && !at.hard && !at.scrolledX) say('off the window', el, l.words, null, px(Math.max(-r.left, r.right - W)));

            // The nearest box that is drawn: a fill of its own, or a border all round.
            for (let e = el, n = 0; e && n < 12; e = up(e), n++) {
                const c = style(e);
                if (e !== el && (style(el).position === 'absolute' || style(el).position === 'fixed')) break;
                if (/auto|scroll|hidden|clip/.test(c.overflowX + c.overflowY)) break;
                const boxed = (alpha(c.backgroundColor) > 0.02 || c.backgroundImage !== 'none' || (parseFloat(c.borderLeftWidth) > 0 && parseFloat(c.borderTopWidth) > 0 && c.borderLeftStyle !== 'none' && alpha(c.borderLeftColor) > 0.05));
                if (boxed && !c.display.match(/^(inline|contents)$/)) {
                    const b = e.getBoundingClientRect();
                    const x = Math.max(b.left - r.left, r.right - b.right), v = Math.max(b.top - r.top, r.bottom - b.bottom);
                    if (x > 1.5) say('text spills', el, l.words, e, px(x) + ' sideways');
                    else if (v > r.height * 0.35) say('text spills', el, l.words, e, px(v) + ' up or down');
                    break;
                }
                if (c.position === 'absolute' || c.position === 'fixed') break;
            }
        }
        // Two lines on each other, and nothing opaque between them.
        const open = shown.filter((l) => !l.hidden).sort((a, b) => a.at.top - b.at.top);
        for (let i = 0; i < open.length; i++) {
            const a = open[i];
            for (let j = i + 1; j < open.length && open[j].at.top < a.at.bottom; j++) {
                const b = open[j];
                if (a.el === b.el) continue;
                const w = Math.min(a.at.right, b.at.right) - Math.max(a.at.left, b.at.left);
                const h = Math.min(a.at.bottom, b.at.bottom) - Math.max(a.at.top, b.at.top);
                if (w < 2.5 || h < 0.3 * Math.min(a.r.height, b.r.height)) continue;
                const s = stack(Math.max(a.at.left, b.at.left) + w / 2, Math.max(a.at.top, b.at.top) + h / 2);
                const ia = s.indexOf(a.el), ib = s.indexOf(b.el);
                if (ia < 0 || ib < 0) continue;
                const [over, under] = ia < ib ? [a, b] : [b, a];
                let covered = false;
                for (let k = 0; k < Math.max(ia, ib); k++) if (!inside(under.el, s[k]) && opaque(s[k])) covered = true;
                if (!covered) say('text over text', over.el, over.words, under.el, '"' + under.words.slice(0, 30) + '", ' + px(w) + ' by ' + px(h));
            }
        }
        for (const [el, word] of broken) if (!layered(el)) say('word broken', el, word);
        const pen = document.createElement('canvas').getContext('2d');
        for (const el of controls) {
            const r = el.getBoundingClientRect(), at = clip(r, el);
            if (!at || layered(el)) continue;
            // A list slid aside under the finger, the next tab's page beside it (chat-list.ts): its rows leave by the edge on purpose.
            if (at.hard && at.hard.el === el.getRootNode().host && at.hard.el.hasAttribute('data-tab-slide')) continue;
            const words = (el.getAttribute('aria-label') || el.title || el.textContent || '').trim().replace(/\s+/g, ' ');
            if (at.hard && at.hard.x > 4 && !at.faded && !at.scrolledX && r.width > 8) say('control cut', el, words, at.hard.el, px(at.hard.x) + ' of it');
            if (el.tagName === 'SELECT') {
                const c = style(el), value = el.selectedOptions[0]?.textContent.trim() ?? '';
                pen.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
                const over = pen.measureText(value).width - (el.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight));
                if (over > 1.5) say('text cut', el, value, el, px(over) + ' of it');
            }
        }
        for (const el of controls) {
            const r = el.getBoundingClientRect();
            if (r.width < 4 || (r.left >= -1.5 && r.right <= W + 1.5)) continue;
            const at = clip(r, el);
            if (at && !at.scrolledX && !at.hard) say('off the window', el, (el.getAttribute('aria-label') || el.title || el.textContent || '').trim().replace(/\s+/g, ' '), null, px(Math.max(-r.left, r.right - W)));
        }
    } finally {
        for (const root of roots) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((x) => x !== all);
    }
    return faults;
})()
