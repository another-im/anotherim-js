// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    EMPTY_PROFILE,
    fieldsOf,
    hasProfile,
    jobLine,
    isNightThere,
    localTime,
    minutesAhead,
    minutesThere,
    msUntilNightThere,
    zoneName,
    mailHref,
    orgLine,
    placeLine,
    profileFrom,
    telHref,
    tzOffsetMinutes,
    utcOffsetThere,
    vcardProfiles,
    webHref,
} from '../src/state/vcard-profiles.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import type { AimProfileEditor } from '../src/views/profile-editor.js';
import '../src/views/contact-info.js';
import '../src/views/profile-editor.js';
import { calls, overlaysFor, rig, sheetEl, type, until } from './views2-cov-helpers.js';
import { accountsState } from '../src/state/accounts.js';
import { profileVisibility } from '../src/state/profile-visibility.js';
import { setHourCycle } from '../src/views/format.js';

/*
 * Profile cards (state/vcard-profiles.ts): a reply read into a Profile, the
 * lines and links a page draws from one, the cache and its refresh on
 * `vcard <Changed>`; a contact's page showing every field there is, and
 * our own page's card and its editor (views/profile-editor.ts) writing
 * `vcard set` with who may see it.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    setHourCycle(undefined);
});

describe('a reply read into a Profile', () => {
    it('takes every field, lists as lists, and leaves out what it does not know', () => {
        const p = profileFrom({
            fn: ' Pavel Tamm ',
            email: ['pavel@example.org', '', 7],
            tel: '+372 5555 0101',
            url: ['https://pavel.example.org'],
            tz: 'Europe/Tallinn',
            pronouns: 'he/him',
            source: 'vcard4',
            updated: 1761550000,
            access: 'public',
            x_unknown: 'kept by libtacky, not drawn',
        });
        expect(p.fn).toBe('Pavel Tamm');
        expect(p.email).toEqual(['pavel@example.org', '7']);
        expect(p.tel).toEqual(['+372 5555 0101']);
        expect(p.url).toEqual(['https://pavel.example.org']);
        expect(p.pronouns).toBe('he/him');
        expect([p.source, p.updated, p.access]).toEqual(['vcard4', 1761550000, 'public']);
        expect('x_unknown' in p).toBe(false);
    });

    it("reads libtacky's desc and urls (url being the first), an older card's one url, and anything else as empty", () => {
        const p = profileFrom({ desc: 'About me', urls: ['https://a.example', 'https://b.example'], url: 'https://a.example', access: '' });
        expect([p.note, p.url, p.access]).toEqual(['About me', ['https://a.example', 'https://b.example'], 'contacts']);
        expect(profileFrom({ url: 'https://a.example' }).url).toEqual(['https://a.example']);
        expect(placeLine(profileFrom({ street: 'Rüütli 1', postcode: '51007', locality: 'Tartu', country: 'Estonia' }))).toBe('Rüütli 1, 51007 Tartu, Estonia');
        expect(profileFrom(null)).toEqual({ ...EMPTY_PROFILE });
        expect(profileFrom(['not', 'a', 'card'])).toEqual({ ...EMPTY_PROFILE });
        expect(hasProfile(profileFrom({}))).toBe(false);
        expect(hasProfile(profileFrom({ tel: ['1'] }))).toBe(true);
        expect(hasProfile(null)).toBe(false);
    });

    it('gives the editable fields with copies of the lists', () => {
        const p = profileFrom({ fn: 'Ann', email: ['a@b.c'], source: 'vcard4' });
        const f = fieldsOf(p);
        f.email.push('x@y.z');
        expect(p.email).toEqual(['a@b.c']);
        expect('source' in f).toBe(false);
    });
});

describe('the lines and links of a card', () => {
    it('joins the place, the organisation and the job', () => {
        const p = profileFrom({ locality: 'Tartu', country: 'Estonia', org: 'another.im', orgunit: 'Apps', title: 'Developer', role: 'Developer' });
        expect(placeLine(p)).toBe('Tartu, Estonia');
        expect(orgLine(p)).toBe('another.im · Apps');
        expect(jobLine(p)).toBe('Developer');
        expect(jobLine(profileFrom({ title: 'Developer', role: 'Maintainer' }))).toBe('Developer · Maintainer');
    });

    it('reads a time zone as an offset or a zone name, and the time it is there', () => {
        expect(tzOffsetMinutes('+02:00')).toBe(120);
        expect(tzOffsetMinutes('-0530')).toBe(-330);
        expect(tzOffsetMinutes('UTC+3')).toBe(180);
        expect(tzOffsetMinutes('GMT−03:30')).toBe(-210);
        expect(tzOffsetMinutes('Z')).toBe(0);
        expect(tzOffsetMinutes('+15:00')).toBeNull();
        expect(tzOffsetMinutes('Europe/Tallinn')).toBeNull();
        const noon = Date.UTC(2026, 9, 27, 12, 5);
        expect(localTime('+02:00', noon, 'en-GB')).toBe('14:05');
        expect(localTime('Europe/Tallinn', noon, 'en-GB')).toBe('14:05');
        expect(localTime('UTC', noon, 'en-GB')).toBe('12:05');
        expect(localTime('Not/AZone', noon, 'en-GB')).toBe('');
        expect(localTime('', noon)).toBe('');
    });

    it("writes their time in the system's clock where the shell says it", () => {
        const evening = Date.UTC(2026, 9, 27, 19, 5);
        expect(localTime('Europe/Tallinn', evening, 'en-US')).toBe('09:05 PM');
        setHourCycle('h23');
        expect(localTime('Europe/Tallinn', evening, 'en-US')).toBe('21:05');
        expect(localTime('+02:00', evening, 'en-US')).toBe('21:05');
        setHourCycle('h12');
        expect(localTime('Europe/Tallinn', evening, 'en-GB')).toMatch(/^09:05\s?pm$/i);
    });

    it('tells night (21:00-06:59 their time) from day, by zone or offset, through DST', () => {
        // 18:30 UTC on 1 July: 21:30 EEST in Tallinn (UTC+3), 20:30 CEST in Berlin, 14:30 EDT in New York.
        const july = Date.UTC(2026, 6, 1, 18, 30);
        expect(minutesThere('Europe/Tallinn', july)).toBe(21 * 60 + 30);
        expect(isNightThere('Europe/Tallinn', july)).toBe(true);
        expect(isNightThere('Europe/Berlin', july)).toBe(false);
        expect(isNightThere('America/New_York', july)).toBe(false);
        // The same UTC hour in January: 20:30 EET in Tallinn (UTC+2), no longer night.
        const january = Date.UTC(2026, 0, 15, 18, 30);
        expect(minutesThere('Europe/Tallinn', january)).toBe(20 * 60 + 30);
        expect(isNightThere('Europe/Tallinn', january)).toBe(false);
        // Offsets, half hours among them: 00:00 UTC is 05:30 in Kolkata (night), 07:00 at +07:00 (day).
        const midnight = Date.UTC(2026, 10, 18, 0, 0);
        expect(isNightThere('Asia/Kolkata', midnight)).toBe(true);
        expect(minutesThere('+05:30', midnight)).toBe(5 * 60 + 30);
        expect(isNightThere('+07:00', midnight)).toBe(false);
        expect(isNightThere('UTC-03', midnight)).toBe(true);
        // The edges: 20:59 day, 21:00 night, 06:59 night, 07:00 day.
        expect(isNightThere('UTC', Date.UTC(2026, 10, 18, 20, 59))).toBe(false);
        expect(isNightThere('UTC', Date.UTC(2026, 10, 18, 21, 0))).toBe(true);
        expect(isNightThere('UTC', Date.UTC(2026, 10, 18, 6, 59))).toBe(true);
        expect(isNightThere('UTC', Date.UTC(2026, 10, 18, 7, 0))).toBe(false);
        // A spring-forward night in New York: 01:30 EST, then 03:30 EDT an hour later, night both.
        expect(isNightThere('America/New_York', Date.UTC(2026, 2, 8, 6, 30))).toBe(true);
        expect(minutesThere('America/New_York', Date.UTC(2026, 2, 8, 7, 30))).toBe(3 * 60 + 30);
        // No zone, no night.
        expect(isNightThere('', july)).toBe(false);
        expect(isNightThere('Not/AZone', july)).toBe(false);
        expect(minutesThere('Not/AZone', july)).toBeNull();
    });

    it('counts the time until their nightfall', () => {
        expect(msUntilNightThere('UTC', Date.UTC(2026, 10, 18, 20, 0, 30))).toBe(59 * 60_000 + 30_000);
        expect(msUntilNightThere('+02:00', Date.UTC(2026, 10, 18, 12, 0))).toBe(7 * 3_600_000);
        expect(msUntilNightThere('UTC', Date.UTC(2026, 10, 18, 22, 0))).toBe(0);
        expect(msUntilNightThere('', Date.UTC(2026, 10, 18, 22, 0))).toBeNull();
    });

    it('names the zone as English abbreviates it, else by its offset from UTC (r14: "01:08 (EEST)")', () => {
        const summer = Date.UTC(2026, 6, 1, 22, 8);
        const winter = Date.UTC(2026, 0, 15, 12, 0);
        expect(zoneName('Europe/Tallinn', summer)).toBe('EEST');
        expect(zoneName('Europe/Tallinn', winter)).toBe('EET');
        expect(zoneName('Europe/Lisbon', summer)).toBe('WEST');
        expect(zoneName('America/New_York', summer)).toBe('EDT');
        expect(zoneName('Asia/Kolkata', summer)).toBe('UTC+5:30');
        expect(zoneName('Asia/Tokyo', summer)).toBe('UTC+9');
        expect(zoneName('UTC', summer)).toBe('UTC');
        expect(zoneName('+02:00', summer)).toBe('UTC+2');
        expect(zoneName('-03:30', summer)).toBe('UTC\u22123:30');
        expect(zoneName('Not/AZone', summer)).toBe('');
        expect(zoneName('', summer)).toBe('');
    });

    it("reads a zone's offset from UTC at that moment, and how far it is ahead of the reader", () => {
        const summer = Date.UTC(2026, 6, 1, 22, 8);
        const winter = Date.UTC(2026, 0, 15, 12, 0);
        expect(utcOffsetThere('Europe/Tallinn', summer)).toBe(180);
        expect(utcOffsetThere('Europe/Tallinn', winter)).toBe(120);
        expect(utcOffsetThere('America/New_York', summer)).toBe(-240);
        expect(utcOffsetThere('Asia/Kolkata', winter)).toBe(330);
        expect(utcOffsetThere('-03:30', winter)).toBe(-210);
        expect(utcOffsetThere('Not/AZone', winter)).toBeNull();
        expect(utcOffsetThere('', winter)).toBeNull();
        // A reader in UTC+1 (getTimezoneOffset -60).
        const spy = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-60);
        try {
            expect(minutesAhead('Europe/Tallinn', winter)).toBe(60);
            expect(minutesAhead('America/New_York', winter)).toBe(-360);
            expect(minutesAhead('+01:00', winter)).toBe(0);
            expect(minutesAhead('Not/AZone', winter)).toBeNull();
        } finally {
            spy.mockRestore();
        }
    });

    it('makes tel:, mailto: and web links only of what looks like one', () => {
        expect(telHref('+372 5555-0101')).toBe('tel:+37255550101');
        expect(telHref('(01) 234')).toBe('tel:01234');
        expect(telHref('ask me')).toBe('');
        expect(telHref('1'.repeat(33))).toBe('');
        expect(mailHref('ann@example.org')).toBe('mailto:ann@example.org');
        expect(mailHref('mailto:ann@example.org')).toBe('mailto:ann@example.org');
        expect(mailHref('not an address')).toBe('');
        expect(webHref('example.org/me')).toBe('https://example.org/me');
        expect(webHref('http://example.org')).toBe('http://example.org');
        expect(webHref('javascript:alert(1)')).toBe('');
        expect(webHref(' ')).toBe('');
    });
});

describe('the cache', () => {
    it('reads a card once, says it is loading until then, and again on vcard <Changed>', async () => {
        const r = await rig();
        const v = vcardProfiles(r.store);
        expect(v.loading(r.acc, 'pavel@another.im')).toBe(true);
        v.ensure(r.acc, 'pavel@another.im');
        v.ensure(r.acc, 'pavel@another.im');
        await until(() => !!v.get(r.acc, 'pavel@another.im'));
        expect(v.get(r.acc, 'pavel@another.im')!.fn).toBe('Pavel Tamm');
        expect(v.loading(r.acc, 'pavel@another.im')).toBe(false);
        expect(calls(r, 'vcard', 'get').map((c) => c.a)).toEqual([{ acc: r.acc, jid: 'pavel@another.im' }]);
        v.ensure(r.acc, 'pavel@another.im');
        expect(calls(r, 'vcard', 'get')).toHaveLength(1);
        r.backend.notify('mock', 'vcardChanged', { jid: 'pavel@another.im' });
        await until(() => calls(r, 'vcard', 'get').length === 2);
        // Read back from libtacky's store, nothing asked of the network.
        expect(calls(r, 'vcard', 'get')[1]!.a).toEqual({ acc: r.acc, jid: 'pavel@another.im', cached: 1 });
        // Nobody looked at Mira's: her change reads nothing.
        r.backend.notify('mock', 'vcardChanged', { jid: 'mira@example.org' });
        await new Promise((res) => setTimeout(res, 20));
        expect(calls(r, 'vcard', 'get')).toHaveLength(2);
        await r.stop();
    });

    it('a card that cannot be read is not loading and not asked again until it changes', async () => {
        const r = await rig();
        r.answer('vcard', 'get', () => {
            throw new Error('service-unavailable');
        });
        const v = vcardProfiles(r.store);
        v.ensure(r.acc, 'reed@example.net');
        await until(() => !v.loading(r.acc, 'reed@example.net'));
        expect(v.get(r.acc, 'reed@example.net')).toBeNull();
        v.ensure(r.acc, 'reed@example.net');
        expect(calls(r, 'vcard', 'get')).toHaveLength(1);
        v.ensure(r.acc, 'reed@example.net', true);
        await until(() => calls(r, 'vcard', 'get').length === 2);
        expect(calls(r, 'vcard', 'get')).toHaveLength(2);
        await r.stop();
    });

    it('saves our card with vcard set and keeps the answer; a refusal is said', async () => {
        const r = await rig();
        const v = vcardProfiles(r.store);
        v.ensure(r.acc, r.acc);
        await until(() => !v.loading(r.acc, r.acc));
        const f = fieldsOf(profileFrom({ fn: 'Ann Kask', tel: ['+372 5555 0303'] }));
        await expect(v.save(r.acc, f, 'public')).resolves.toBe(true);
        const sent = calls(r, 'vcard', 'set')[0]!.a;
        expect(sent).toMatchObject({ acc: r.acc, fn: 'Ann Kask', desc: '', tel: ['+372 5555 0303'], email: [], urls: [], street: '', access: 'public' });
        // The other chat addresses are not the editor's: not sent, so kept.
        expect('impp' in sent || 'note' in sent || 'url' in sent).toBe(false);
        expect(v.get(r.acc, r.acc)).toMatchObject({ fn: 'Ann Kask', access: 'public' });
        r.answer('vcard', 'set', () => {
            throw new Error('forbidden');
        });
        await expect(v.save(r.acc, f, 'contacts')).resolves.toBe(false);
        expect(v.error).toContain('Not allowed');
        expect(v.saving).toBe(false);
        await r.stop();
    });
});

async function page(jid: string) {
    const r = await rig();
    const el = document.createElement('aim-contact-info') as AimContactInfo;
    el.store = r.store;
    el.acc = r.acc;
    el.jid = jid;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = <T extends Element = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<T>(sel);
    const qa = (sel: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>(sel)];
    return { r, el, q, qa };
}

describe("a contact's page", () => {
    it('says it is loading, then every field there is, each linked where it can be', async () => {
        let answer: (v: unknown) => void = () => undefined;
        const { r, el, q, qa } = await page('pavel@another.im');
        r.answer('vcard', 'get', () => new Promise((res) => (answer = res)));
        vcardProfiles(r.store).ensure(r.acc, 'pavel@another.im', true);
        await el.updateComplete;
        r.answer('vcard', 'get', null);
        await until(() => !q('.vcard-loading'));
        const value = (cls: string) => q(`.vcard-${cls} .value`)?.textContent?.trim();
        expect(value('fn')).toBe('Pavel Tamm');
        expect(value('pronouns')).toBe('he/him');
        expect(value('desc')).toBe('Duck pond regular. Writes Tcl since 8.0.');
        expect(q<HTMLAnchorElement>('.vcard-tel a.tel')!.getAttribute('href')).toBe('tel:+37255550101');
        expect(q<HTMLAnchorElement>('.vcard-tel a.tel')!.hasAttribute('data-ask')).toBe(true);
        expect(q<HTMLAnchorElement>('.vcard-email a')!.getAttribute('href')).toBe('mailto:pavel@example.org');
        expect(q<HTMLAnchorElement>('.vcard-email a')!.hasAttribute('data-ask')).toBe(true);
        expect(q<HTMLAnchorElement>('.vcard-url a')!.getAttribute('href')).toBe('https://pavel.example.org');
        expect(value('org')).toBe('another.im · Apps');
        expect(value('title')).toBe('Developer');
        expect(value('place')).toBe('Tartu, Estonia');
        expect(value('bday')).toMatch(/1990/);
        // One plain row, as Mattermost's: "Local time (EEST)" over "10:51 PM (2 hr ahead)" (the user, 2026-11-19).
        expect(q('.vcard-tz .caption')!.textContent).toMatch(/^Local time \((?:EET|EEST)\)$/);
        const ahead = minutesAhead('Europe/Tallinn')!;
        const hours = `${Math.abs(ahead) / 60} hr`;
        expect(value('tz')).toMatch(new RegExp(`^\\d{1,2}[:.]\\d{2}(?:\\s?[AP]M)?${ahead ? ` \\(${hours} ${ahead > 0 ? 'ahead' : 'behind'}\\)` : ''}$`));
        expect(q('.vcard-tz .diff')?.textContent ?? '').toBe(ahead ? `(${hours} ${ahead > 0 ? 'ahead' : 'behind'})` : '');
        // No icon, no tooltip: nothing marks it out from the other rows.
        expect(q('.vcard-tz svg')).toBeNull();
        expect(q('.vcard-tz [title]')).toBeNull();
        expect(qa('.vcard-impp')).toEqual([]);
        answer(null);
        await r.stop();
    });

    it('says their time as Mattermost does: "Local time (UTC+2)" over the time and "(2 hr ahead)", and nothing while it is unknown', async () => {
        const spy = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(0);
        try {
            for (const [tz, caption, diff] of [
                ['+02:00', 'Local time (UTC+2)', '(2 hr ahead)'],
                ['-05:30', 'Local time (UTC\u22125:30)', '(5.5 hr behind)'],
                ['UTC', 'Local time (UTC)', ''],
            ] as const) {
                const { r, el, q } = await page('pavel@another.im');
                r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz }));
                vcardProfiles(r.store).ensure(r.acc, 'pavel@another.im', true);
                await until(() => vcardProfiles(r.store).get(r.acc, 'pavel@another.im')?.tz === tz);
                await el.updateComplete;
                expect(q('.vcard-tz .caption')!.textContent).toBe(caption);
                expect(q('.vcard-tz .diff')?.textContent ?? '').toBe(diff);
                expect(q('.vcard-tz .value')!.textContent!.trim()).toBe(`${localTime(tz)}${diff ? ` ${diff}` : ''}`);
                el.remove();
                await r.stop();
            }
            for (const tz of ['', 'Not/AZone']) {
                const { r, el, q } = await page('pavel@another.im');
                r.answer('vcard', 'get', () => ({ fn: 'Pavel Tamm', tz }));
                vcardProfiles(r.store).ensure(r.acc, 'pavel@another.im', true);
                await until(() => vcardProfiles(r.store).get(r.acc, 'pavel@another.im')?.tz === tz);
                await el.updateComplete;
                // No row, no placeholder.
                expect(q('.vcard-tz')).toBeNull();
                expect(el.shadowRoot!.textContent).not.toMatch(/Local time/);
                el.remove();
                await r.stop();
            }
        } finally {
            spy.mockRestore();
        }
    });

    it("a gateway contact's card: the @username, the bio, the phone and a birthday with no year", async () => {
        const { r, q } = await page('100200300@telegram.example.org');
        await until(() => !!q('.vcard-username'));
        expect(q('.vcard-username .caption')!.textContent).toBe('Username');
        expect(q('.vcard-username .value')!.textContent).toBe('@marikask');
        expect(q('.vcard-desc .value')!.textContent!.trim()).toBe('Photographer in Tallinn.');
        expect(q('.vcard-bday .value')!.textContent).not.toMatch(/\d{4}/);
        await r.stop();
    });
});

describe('our own page', () => {
    it('shows our card and Edit profile opens the editor', async () => {
        const { r, el, q } = await page('');
        el.jid = r.acc;
        await el.updateComplete;
        await until(() => !!q('.profile-empty'));
        expect(q('.card.profile .edit-profile')).not.toBeNull();
        await vcardProfiles(r.store).save(r.acc, fieldsOf(profileFrom({ fn: 'Ann Kask', locality: 'Tallinn' })));
        await el.updateComplete;
        expect(q('.card.profile .vcard-place .value')!.textContent).toBe('Tallinn');
        q<HTMLButtonElement>('.edit-profile')!.click();
        expect(r.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'profile-edit', props: { acc: r.acc } });
        await r.stop();
    });

    it('reads who sees the profile on open, sends a choice at once, and keeps a refusal under it', async () => {
        const { r, el, q, qa } = await page('');
        el.jid = r.acc;
        await el.updateComplete;
        const picked = () => q('[data-group=profile-visibility] [aria-checked=true]')?.getAttribute('data-value');
        await until(() => picked() === 'contacts');
        expect(calls(r, 'vcard', 'visibility')[0]!.a).toEqual({ acc: r.acc });
        expect(qa('[data-group=profile-visibility] button').map((b) => b.textContent!.trim())).toEqual([
            'Contacts only',
            'Picture and nickname public',
            'Everyone',
        ]);
        expect(q('.profile-access')!.textContent).toContain('Only your contacts see your picture, nickname and profile.');
        q<HTMLButtonElement>('[data-group=profile-visibility] [data-value=basic]')!.click();
        await el.updateComplete;
        expect(calls(r, 'vcard', 'set_visibility')[0]!.a).toEqual({ acc: r.acc, level: 'basic' });
        const vis = profileVisibility(r.store, r.acc);
        // Taken, and drawn: the page's redraw after the answer may be a turn behind the controller.
        await until(() => !vis.busy && picked() === 'basic' && !q<HTMLButtonElement>('[data-group=profile-visibility] button')!.disabled);
        expect(vis.level).toBe('basic');
        expect(picked()).toBe('basic');
        expect(q<HTMLButtonElement>('[data-group=profile-visibility] button')!.disabled).toBe(false);
        expect(q('.profile-access')!.textContent).toContain('sees your picture and nickname; only contacts see the rest');
        // A refusal: the choice goes back, the reason under it.
        r.answer('vcard', 'set_visibility', () => {
            throw new Error('forbidden');
        });
        q<HTMLButtonElement>('[data-group=profile-visibility] [data-value=public]')!.click();
        await until(() => !!q('.visibility-error'));
        expect(q('.visibility-error')!.textContent).toContain('Not allowed');
        expect(picked()).toBe('basic');
        await r.stop();
    });

    it('greys the choice while the account is offline', async () => {
        const { r, el, q, qa } = await page('');
        vi.spyOn(accountsState(r.store), 'connState').mockReturnValue('disconnected');
        el.jid = r.acc;
        await el.updateComplete;
        await until(() => qa('[data-group=profile-visibility] button').length === 3);
        expect(qa('[data-group=profile-visibility] button').every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
        expect(q('.profile-access')!.textContent).toContain('Connect the account to change who sees your profile.');
        await r.stop();
    });
});

async function editor() {
    const r = await rig();
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('profile-edit', { acc: r.acc });
    const el = await sheetEl<AimProfileEditor>(overlays, 'aim-profile-editor');
    await until(() => !!el.shadowRoot!.querySelector('#pf-fn'));
    await el.updateComplete;
    const q = <T extends Element = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<T>(sel);
    const qa = <T extends Element = HTMLElement>(sel: string) => [...el.shadowRoot!.querySelectorAll<T>(sel)];
    return { r, el, q, qa };
}

describe('a card that could not be read', () => {
    it('is no empty one: the editor says so with Try again and no Save, and nothing is written over it', async () => {
        const r = await rig();
        r.answer('vcard', 'get', () => {
            throw new Error('remote-server-timeout');
        });
        const p = vcardProfiles(r.store);
        p.ensure(r.acc, r.acc);
        await until(() => p.failed(r.acc, r.acc));
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('profile-edit', { acc: r.acc });
        const el = await sheetEl<AimProfileEditor>(overlays, 'aim-profile-editor');
        const q = <T extends Element = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<T>(sel);
        await until(() => !!q('.unread'));
        expect(q('.unread')!.textContent).toBe('Could not read your profile.');
        expect(q('#pf-fn')).toBeNull();
        expect(q('button.save')).toBeNull();
        expect(await p.save(r.acc, fieldsOf(profileFrom({ fn: 'Ann' })))).toBe(false);
        expect(calls(r, 'vcard', 'set')).toEqual([]);
        // Asked again, it comes with what is published.
        r.answer('vcard', 'get', () => ({ fn: 'Ann Kask', tel: ['+372 5555 0101'] }));
        q<HTMLButtonElement>('button.again')!.click();
        await until(() => !!q('#pf-fn'));
        expect(q<HTMLInputElement>('#pf-tel-0')!.value).toBe('+372 5555 0101');
        await r.stop();
    });

    it('is asked again once the account connects, and our page does not call it empty meanwhile', async () => {
        const r = await rig();
        r.answer('vcard', 'get', () => {
            throw new Error('offline');
        });
        const p = vcardProfiles(r.store);
        const el = document.createElement('aim-contact-info') as AimContactInfo;
        Object.assign(el, { store: r.store, acc: r.acc, jid: r.acc });
        document.body.append(el);
        await until(() => !!el.shadowRoot!.querySelector('.profile-unread'));
        expect(el.shadowRoot!.querySelector('.profile-unread')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.profile-empty')).toBeNull();
        el.remove();
        p.ensure(r.acc, 'pavel@another.im');
        await until(() => p.failed(r.acc, 'pavel@another.im'));
        r.answer('vcard', 'get', () => ({ fn: 'Pavel' }));
        r.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r.acc, state: 'waiting' } });
        r.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r.acc, state: 'connected' } });
        await until(() => !p.failed(r.acc, 'pavel@another.im'));
        p.ensure(r.acc, 'pavel@another.im');
        await until(() => p.get(r.acc, 'pavel@another.im')?.fn === 'Pavel');
        expect(p.get(r.acc, 'pavel@another.im')?.fn).toBe('Pavel');
        await r.stop();
    });
});

describe('the editor', () => {
    it('edits the fields, adds and removes entries, picks Everyone, and Save writes vcard set and closes', async () => {
        const { r, el, q, qa } = await editor();
        // Who sees it is the profile page's one choice; here a line says it.
        expect(q('[data-group=profile-access]')).toBeNull();
        await until(() => q('.access-note')!.textContent!.includes('Only your contacts'));
        type(q('#pf-fn'), 'Ann Kask');
        type(q('#pf-pronouns'), 'she/her');
        type(q('#pf-note'), 'Hikes.');
        type(q('#pf-email-0'), 'ann@example.org');
        q<HTMLButtonElement>('.add-email')!.click();
        await el.updateComplete;
        type(q('#pf-email-1'), 'old@example.org');
        await el.updateComplete;
        q<HTMLButtonElement>('.add-email')!.click();
        await el.updateComplete;
        // Taken out again, and an empty one left behind is not sent.
        qa<HTMLButtonElement>('.list-email .remove')[1]!.click();
        await el.updateComplete;
        type(q('#pf-tel-0'), '+372 5555 0303');
        type(q('#pf-locality'), 'Tallinn');
        type(q('#pf-tz'), '+02:00');
        await el.updateComplete;
        expect(q('.pf-tz .hint')!.textContent).toBe('So others see what time it is for you.');
        q<HTMLButtonElement>('button.save')!.click();
        await until(() => r.store.ui.state.sheets.length === 0);
        const sent = calls(r, 'vcard', 'set')[0]!.a;
        expect(sent).toMatchObject({
            acc: r.acc,
            fn: 'Ann Kask',
            pronouns: 'she/her',
            desc: 'Hikes.',
            email: ['ann@example.org'],
            tel: ['+372 5555 0303'],
            urls: [],
            locality: 'Tallinn',
            tz: '+02:00',
        });
        // No access: libtacky keeps the profile visibility's.
        expect('access' in sent).toBe(false);
        expect(vcardProfiles(r.store).get(r.acc, r.acc)).toMatchObject({ fn: 'Ann Kask', access: 'contacts' });
        await r.stop();
    });

    it("starts from our card, says a time zone it cannot read, takes this device's, and keeps a refusal on screen", async () => {
        const { r, el, q } = await editor();
        type(q('#pf-tz'), 'Mars/Olympus');
        await el.updateComplete;
        expect(q('.pf-tz .hint')!.textContent).toContain('Not a time zone');
        const here = q<HTMLButtonElement>('.use-here');
        if (here) {
            here.click();
            await el.updateComplete;
            expect((q<HTMLInputElement>('#pf-tz')!).value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
        }
        r.answer('vcard', 'set', () => {
            throw new Error('not-allowed');
        });
        q<HTMLButtonElement>('button.save')!.click();
        await until(() => !!q('.save-error'));
        expect(q('.save-error')!.textContent).toContain('Not allowed');
        expect(r.store.ui.state.sheets).toHaveLength(1);
        q<HTMLButtonElement>('button.cancel')!.click();
        expect(r.store.ui.state.sheets).toHaveLength(0);
        await r.stop();
    });

    it('fills in what our card already says', async () => {
        const r = await rig();
        vcardProfiles(r.store).ensure(r.acc, r.acc);
        await until(() => !vcardProfiles(r.store).loading(r.acc, r.acc));
        await vcardProfiles(r.store).save(r.acc, fieldsOf(profileFrom({ fn: 'Ann Kask', bday: '--03-12', url: ['https://ann.example.org'] })), 'public');
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('profile-edit', { acc: r.acc });
        const el = await sheetEl<AimProfileEditor>(overlays, 'aim-profile-editor');
        const q = <T extends Element = HTMLElement>(sel: string) => el.shadowRoot!.querySelector<T>(sel);
        expect(q<HTMLInputElement>('#pf-fn')!.value).toBe('Ann Kask');
        expect(q<HTMLInputElement>('#pf-url-0')!.value).toBe('https://ann.example.org');
        // A birthday with no year is not a date the picker takes: a text field keeps it.
        expect(q<HTMLInputElement>('#pf-bday')!.type).toBe('text');
        await until(() => q('.access-note')!.textContent!.includes('Anyone who knows your address sees your picture, nickname and profile.'));
        await r.stop();
    });
});
