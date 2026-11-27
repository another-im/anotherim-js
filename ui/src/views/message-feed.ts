import type { MessageReader } from '../protocol/generated/api.js';
import type { Message } from '../protocol/model.js';
import { namesWithSelf } from '../state/authors.js';
import { gifAutoplay, linkPreviewMode, SHOW_STICKERS } from '../state/preferences.js';
import { directReadCount, readEyes, roomReadCount } from '../state/read-eyes.js';
import { readers } from '../state/readers.js';
import { selfName } from '../state/self-chat.js';
import type { Store } from '../state/store.js';

/**
 * What every row of a chat's feed is drawn with, worked out once per render
 * (the chat's and a thread's alike): the reader's display settings, read
 * receipts on (`counting`) and the chat's eyes with the readers list they
 * count from, our own name and a 1:1 chat's reactor names (none in a room).
 */
export interface FeedContext {
    plain: boolean;
    noStickers: boolean;
    autoplayGifs: boolean;
    noLinkPreviews: boolean;
    counting: boolean;
    eyes: boolean;
    readerList: readonly MessageReader[];
    seenOf: (m: Message) => number;
    ownName: string;
    reactorNames: Readonly<Record<string, string>>;
}

export function feedContext(store: Store | null, acc: string, jid: string, groupchat: boolean, names: Record<string, string>): FeedContext {
    const counting = !store || readers(store).counting;
    const eyes = counting && (!store || readEyes(store).shown(acc, jid));
    const readerList = eyes && store ? readers(store).list(acc, jid) : NO_READER_ROWS;
    const ownName = selfName(store, acc);
    return {
        plain: store ? store.settings.get('message_styling', '1') === '0' : false,
        noStickers: store ? store.settings.get(SHOW_STICKERS, '1') === '0' : false,
        autoplayGifs: gifAutoplay(store?.settings),
        noLinkPreviews: linkPreviewMode(store?.settings) === 'never',
        counting,
        eyes,
        readerList,
        seenOf: (m) => (!eyes ? 0 : groupchat ? roomReadCount(readerList, m) : directReadCount(m)),
        ownName,
        reactorNames: groupchat ? NO_NAME_MAP : namesWithSelf(names, acc, ownName),
    };
}

const NO_READER_ROWS: readonly MessageReader[] = [];
const NO_NAME_MAP: Readonly<Record<string, string>> = {};
