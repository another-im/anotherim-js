import { css, html, nothing } from 'lit';
import './avatar.js';

/**
 * A room's card at the top of a sheet (the MUX room's details, a room
 * previewed before joining): its picture beside its name and one line under
 * it, the description, then the chips. `infoHeadStyles` goes in the
 * owner's styles; the owner styles its own `.chips`.
 */
export function infoHead(o: {
    cls: string;
    acc: string;
    jid: string;
    name: string;
    /** The line under the name; `cls` is the line's own class beside `l2`. */
    line?: { text: string; cls?: string } | null;
    description?: string;
    chips: unknown;
}) {
    return html`<section class="card ${o.cls}">
        <div class="head">
            <aim-avatar .acc=${o.acc} .jid=${o.jid} .name=${o.name} ?room=${true}></aim-avatar>
            <div class="two">
                <span class="l1 room-name">${o.name}</span>
                ${o.line ? html`<span class=${o.line.cls ? `l2 ${o.line.cls}` : 'l2'}>${o.line.text}</span>` : nothing}
            </div>
        </div>
        ${o.description ? html`<p class="caption description">${o.description}</p>` : nothing}
        <div class="chips">${o.chips}</div>
    </section>`;
}

export const infoHeadStyles = css`
    .head {
        display: flex;
        align-items: center;
        gap: 12px;
    }

    .head aim-avatar {
        --size: 48px;
    }
`;
