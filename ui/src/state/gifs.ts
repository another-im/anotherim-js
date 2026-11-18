// stub: lane GF replaces this
import type { Store } from './store.js';

/** A GIF the user saved on this device (lane GF's contract). */
export interface SavedGif {
    id: string;
    name: string;
    mime: string;
    width?: number;
    height?: number;
    bytes: number;
    added: number;
    /** An object URL or data URL for the grid. */
    src: string;
}

export interface GifStore {
    list(): SavedGif[];
    subscribe(fn: () => void): () => void;
    sendGif(acc: string, chat: string, id: string): Promise<void>;
    sendFileAsGif(acc: string, chat: string, file: File): Promise<void>;
    remove(id: string): Promise<void>;
}

class StubGifs implements GifStore {
    list(): SavedGif[] {
        return [];
    }
    subscribe(_fn: () => void): () => void {
        return () => {};
    }
    async sendGif(_acc: string, _chat: string, _id: string): Promise<void> {}
    async sendFileAsGif(_acc: string, _chat: string, _file: File): Promise<void> {}
    async remove(_id: string): Promise<void> {}
}

export function gifs(store: Store): GifStore {
    return store.feature('gifs', () => new StubGifs());
}
