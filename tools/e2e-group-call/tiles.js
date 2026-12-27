(() => { // the call's tiles on this page: whose, where (in parts of the page's width, so of its picture's)
    const all = (sel, root = document, o = []) => { o.push(...root.querySelectorAll(sel)); for (const e of root.querySelectorAll('*')) if (e.shadowRoot) all(sel, e.shadowRoot, o); return o; };
    const box = (e, dx = 0, dy = 0) => { const r = e.getBoundingClientRect(); return [r.x + dx, r.y + dy, r.width, r.height].map((v) => v / document.documentElement.getBoundingClientRect().width); };
    const f = document.querySelector('iframe[src*="element-call"]');
    if (f) { const at = f.getBoundingClientRect(), d = f.contentDocument, seen = [];
        for (const t of d.querySelectorAll('[data-testid=videoTile]')) seen.push({ who: (t.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 80), box: box(t, at.x, at.y), video: !!t.querySelector('video') }); return JSON.stringify(seen); }
    return JSON.stringify(all('aim-call-tile').map((t) => ({ who: (t.shadowRoot.querySelector('.name, .label, .tag') || t.shadowRoot).textContent.trim().replace(/\s+/g, ' ').slice(0, 80), box: box(t) })));
})()