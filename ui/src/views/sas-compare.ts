import { css, html, nothing } from 'lit';
import { icon } from './icon.js';

/**
 * The parts of an emoji comparison (SAS) both verification sheets draw:
 * the lead line with its shield and the seven emoji with their names.
 * `sasStyles` goes in the owner's styles.
 */
export type SasLeadState = 'ask' | 'done' | 'cancelled' | 'failed';

const SHIELD = { ask: 'shieldQuestion', done: 'shieldCheck', cancelled: 'shieldCross', failed: 'shieldCross' } as const;

/** The lead line: a shield for the state, then the words (in a span of class `cls`). */
export function sasLead(state: SasLeadState, words: unknown, cls?: string) {
    return html`<p class=${state === 'ask' ? 'lead' : `lead ${state}`}>
        <span class="glyph">${icon(SHIELD[state], 20)}</span>
        <span class=${cls ?? nothing}>${words}</span>
    </p>`;
}

/** The emoji to compare, each over its name. */
export function sasEmoji(list: ReadonlyArray<{ emoji: string; name: string }>, aria: string, role?: 'img') {
    return html`<ul class="emoji" role=${role ?? nothing} aria-label=${aria}>
        ${list.map((e) => html`<li><span class="glyph" aria-hidden="true">${e.emoji}</span><span class="name">${e.name}</span></li>`)}
    </ul>`;
}

export const sasStyles = css`
    .lead {
        display: flex;
        gap: 10px;
        align-items: flex-start;
    }

    .lead .glyph {
        flex: none;
        color: var(--accent);
    }

    /*
     * Seven emoji in one row where they fit, else wrapped between
     * emoji, never inside a name ("Strawberry", not "Strawberr y"):
     * each takes its name's width.
     */
    .emoji {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 10px 8px;
        margin: 4px 0 14px;
        padding: 0;
        list-style: none;
    }

    .emoji li {
        display: grid;
        justify-items: center;
        gap: 4px;
        flex: 0 0 auto;
        min-width: 48px;
        max-width: 100%;
        text-align: center;
    }

    .emoji .glyph {
        font-size: 34px;
        line-height: 1.1;
    }

    .emoji .name {
        font-size: var(--font-size-tiny);
        color: var(--text-dim);
        /* Whole words; a name wider than the whole row (a long translation) breaks only then. */
        word-break: normal;
        overflow-wrap: break-word;
    }

    .done .glyph {
        color: var(--positive);
    }

    .cancelled .glyph,
    .failed .glyph {
        color: var(--negative);
    }
`;
