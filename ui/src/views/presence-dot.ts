import { html, nothing } from 'lit';
import type { PresenceDot } from '../state/presence-dot.js';
import { showText } from '../state/peer-presence.js';

/**
 * The presence dot on a picture's corner (state/presence-dot.ts), one
 * element for every row that draws one; its look is chat-row-styles.ts
 * `presenceDotStyles`, inside a `.face` holding the <aim-avatar>.
 */
export function presenceDotMark(d: PresenceDot | null) {
    if (!d) return nothing;
    return html`<span class="dot dot--${d.tone} ${d.stale ? 'dot--stale' : ''}" data-presence=${d.presence} ?data-stale=${d.stale} title=${showText(d.presence)}></span>`;
}
