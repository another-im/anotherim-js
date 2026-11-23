import { css, html, nothing } from 'lit';
import type { Store } from '../state/store.js';
import { gatewaySeen } from '../state/last-activity.js';
import { deviceSeen, gatewayDeviceSeen } from '../state/idle.js';
import { byLastInteraction, deviceTag, formIcon, type Show } from '../state/peer-presence.js';
import { gateways, networkName } from '../state/gateways.js';
import { icon } from './icon.js';

/**
 * A person's devices, one line each, as the chat header's devices popover
 * and the contact page's "Devices" draw them alike (the user, 2026-11-01:
 * "in 'Online on' we should display devices in the same style as while
 * hovering: no traffic lights, same styling etc."): the device glyph its
 * caps name (pc, phone, tablet, web), the client's name or the resource,
 * with the resource's own part tinted after a name so that two devices of
 * one client differ, and when it was last used ("was seen 1 minute ago",
 * state/idle.ts wasSeen; a gateway's contact, Telegram's last seen). No dot
 * and no state or status line ("remove this traffic lights ... remove the
 * status line itself"): the line under the person's name says theirs.
 */
export interface DeviceRow {
    resource: string;
    /** The client identity's type from its caps: pc, phone, tablet, web, ''. */
    form: string;
    /** The client's name from its caps, '' until resolved. */
    client: string;
    /** Its show; '' reads as available. */
    show: string;
    status: string;
    /** XEP-0319: idle since, microseconds; 0 (or absent) for in use now. */
    idleSince?: number;
}

const SHOWS = new Set(['available', 'chat', 'away', 'xa', 'dnd']);

/**
 * The devices' order, the header's (peer-presence.ts byLastInteraction):
 * the one used last first. No show is available, as the header reads it;
 * one it does not know goes last, as the header's offline.
 */
export function byDeviceUse(a: DeviceRow, b: DeviceRow): number {
    const key = (d: DeviceRow) => {
        const show = d.show || 'available';
        return { show: (SHOWS.has(show) ? show : 'offline') as Show, idleSince: d.idleSince ?? 0, resource: d.resource };
    };
    return byLastInteraction(key(a), key(b));
}

/**
 * What a device's line is called: its client's name from its caps, else its
 * resource. A presence from a bare JID has neither -- a gateway's own, as
 * tackygram's transport sends from tg.<domain> -- and is then the gateway's
 * disco name or its network's ("Telegram"), else the name the caller gives
 * (the chat's), else the JID: never an empty line.
 */
export function deviceName(store: Store | null | undefined, acc: string, jid: string, d: Pick<DeviceRow, 'client' | 'resource'>, fallback = ''): string {
    if (d.client || d.resource) return d.client || d.resource;
    const g = store && acc && jid ? gateways(store).find(acc, jid) : undefined;
    return (g && (g.name || networkName(g.kind))) || fallback || jid;
}

/**
 * One device's line, its glyph, name and when seen, for a `.res` box of the
 * caller's (a span in the header's button, a list item on the contact page);
 * `fallback` names a presence with no resource (deviceName).
 */
export function deviceRow(store: Store | null | undefined, acc: string, jid: string, d: DeviceRow, fallback = '') {
    const show = d.show || 'available';
    const gone = store ? gatewaySeen(store, acc, jid, show, d.status, d.idleSince ?? 0) : null;
    const seen = gone ? gatewayDeviceSeen(gone) : deviceSeen(show, d.status, d.idleSince);
    return deviceLine(d.form, deviceName(store, acc, jid, d, fallback), deviceTag(d.client, d.resource), seen.seen);
}

/**
 * A device line's cells, for a `.res` box: the glyph of its `form`, the
 * name with its `tag` tinted after it, and `time` at the end when there is
 * one. My profile's sessions (own-sessions.ts) draw theirs with it too,
 * the glyph then saying its form in words (`label`) as its tooltip, never
 * as text beside it (the user, 2026-11-23).
 */
export function deviceLine(form: string, name: string, tag: string, time: unknown, label = '') {
    const glyph = icon(formIcon(form), 16);
    return html`${label ? html`<span class="res-glyph" role="img" title=${label} aria-label=${label}>${glyph}</span>` : glyph}
        <span class="res-name" title=${tag ? `${name} ${tag}` : name}>${name}${tag ? html` <span class="res-tag">${tag}</span>` : nothing}</span>
        ${time ? html`<span class="res-time">${time}</span>` : nothing}`;
}

/** The lines' look, one stylesheet for both places. */
export const deviceRowStyles = css`
    /* One line a device: the glyph, the name, and when it was seen, which a
       long name can never push out (a name box at least 3em wide). */
    .res {
        display: grid;
        grid-template-columns: 16px minmax(3em, 1fr) auto;
        align-items: center;
        column-gap: 6px;
        font-size: var(--font-size-small);
    }

    .res-glyph {
        display: grid;
    }

    .res--none {
        display: block;
        color: var(--text-dim);
    }

    /* Block boxes: an inline span cannot ellipsise (the smoke's rule). */
    .res-name {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .res-tag {
        color: var(--text-dim);
        font-size: 0.85em;
    }

    .res-time {
        max-width: 14em;
        color: var(--text-dim);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
`;
