import { t } from '../i18n/index.js';
import { roomOf } from '../protocol/model.js';
import { channelOfRow, shownLevel, type MuxChannel, type MuxLevel } from '../protocol/mux.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { mux } from '../state/mux.js';
import { muxVoice } from '../state/mux-voice.js';
import { contribute } from './menus.js';
import { levelLabel } from './mux-notify.js';
import { voiceChatToggle } from './mux-voice.js';

/*
 * A MUX room's channels and categories, managed where they are listed: the
 * room's page in the chat list (views/chat-list.ts; the user, 2026-12-01:
 * the room is a page, its channels no panel beside the chat). A category's
 * heading opens our level for all its text channels at once and, for those
 * who manage channels, Rename…; a channel's menu, for them, Category… and a
 * voice channel's chat, Stage, Cameras and Screen sharing.
 */

const low = (j: string) => roomOf(j).toLowerCase();

/** A category heading's menu: its channels' level (a member's), Rename… (manage-channels); [] for nothing to do. */
export function categoryMenuItems(store: Store, acc: string, room: string, cat: string): MenuItem[] {
    const m = mux(store);
    const chans = m.member(acc, room) ? m.categoryChannels(acc, room, cat) : [];
    const subs = m.subscriptions(acc, room);
    // The level all of them share, ticked; none ticked while they differ.
    const have = new Set(chans.map((c) => shownLevel(subs?.find((x) => x.channel === low(c.jid))?.level)));
    const same = have.size === 1 ? [...have][0] : '';
    const levels: MuxLevel[] = ['all', 'mentions', 'none'];
    const items: MenuItem[] = [];
    if (chans.length) {
        for (const l of levels)
            items.push({
                label: levelLabel(l),
                icon: l === 'none' ? 'notificationsOff' : l === 'mentions' ? 'atSign' : 'notifications',
                checked: same === l,
                run: () => void m.setCategoryLevel(acc, room, cat, l),
            });
        if (m.hasDefaults(acc, room)) items.push({ label: t('Reset to default'), icon: 'refresh', run: () => void m.setCategoryLevel(acc, room, cat, 'default') });
    }
    if (m.can(acc, room, 'manage-channels') === true)
        items.push({ label: t('Rename…'), icon: 'edit', separator: items.length > 0, run: () => void renameCategory(store, acc, room, cat) });
    return items;
}

/** A category renamed: every channel under it moves to the new name (manage-channels). */
async function renameCategory(store: Store, acc: string, room: string, cat: string): Promise<void> {
    const v = (await store.ui.prompt({ title: t('Category'), label: t('Name'), value: cat, confirm: t('Save') }))?.trim();
    if (!v || v === cat) return;
    const chans = (mux(store).channels(acc, room) ?? []).filter((c) => (c.category ?? '').trim() === cat);
    await mux(store).setCategory(acc, room, chans.map((c) => c.jid), v);
}

/**
 * A channel's management, for those who manage channels: Category…, to
 * move it under another (or a new) heading; a voice channel's chat on or
 * off (mux-voice-0 §12), and its Stage, Cameras and Screen sharing
 * (libtacky 1.3.0-rc9). [] for others, and for the lobby.
 */
export function channelManageItems(store: Store, acc: string, room: string, jid: string): MenuItem[] {
    const m = mux(store);
    const r = low(room);
    const j = low(jid);
    if (j === r || m.can(acc, r, 'manage-channels') !== true) return [];
    const c: MuxChannel | undefined = m.channels(acc, r)?.find((x) => low(x.jid) === j);
    if (!c) return [];
    const voice = (c.kind ?? 'text') === 'voice';
    const chat = voice ? voiceChatToggle(store, acc, r, c.jid) : null;
    const items: MenuItem[] = [{ label: t('Category…'), icon: 'folder', run: () => void moveChannel(store, acc, r, c) }, ...(chat ? [chat] : [])];
    // A voice channel's options, as its #info says them now.
    const info = voice ? muxVoice(store).info(acc, c.jid) : null;
    if (info) {
        const flip = (label: string, on: boolean, o: Parameters<ReturnType<typeof mux>['setVoiceOptions']>[3]): MenuItem => ({
            label,
            toggle: true,
            checked: on,
            run: () =>
                void m.setVoiceOptions(acc, r, c.jid, o).then((why) => why && store.ui.toast(why, 5000)),
        });
        items.push(
            { ...flip(t('Stage'), !!info.stage, { stage: !info.stage }), separator: true },
            flip(t('Cameras'), info.video !== false, { video: info.video === false }),
            flip(t('Screen sharing'), info.screen !== false, { screen: info.screen === false }),
        );
    }
    return items;
}

async function moveChannel(store: Store, acc: string, room: string, c: MuxChannel): Promise<void> {
    const was = (c.category ?? '').trim();
    const v = await store.ui.prompt({ title: t('Category'), label: t('Name'), value: was, confirm: t('Save') });
    if (v === null || v === undefined || v.trim() === was) return;
    await mux(store).setCategory(acc, room, [c.jid], v);
}

/* A channel's chat row (on its room's page, or a row of its own): its management, for those who manage channels. */
contribute(
    'chat-row',
    257,
    ({ acc, chat }, store) => {
        if (!chat.mux_room) return [];
        return channelManageItems(store, acc, chat.mux_room, channelOfRow(chat));
    },
    'organize',
);
