import { nothing } from 'lit';
import { AsyncDirective, directive, PartType, type ElementPart, type PartInfo } from 'lit/async-directive.js';

/**
 * The GIF-like clips of the timeline (message-row `#animation`: Telegram's
 * animations, MP4s with no sound), played only while they are on screen and
 * only a few at a time. Each was an `autoplay` `<video>` with its file
 * loaded from the moment its row was drawn, however far off-screen, and a
 * chat of GIFs kept dozens of decoders running; on an iPhone, whose tab
 * shares one memory budget with the backend's worker, that got the tab
 * killed ("A problem repeatedly occurred", the user, 2026-11-17).
 *
 * On screen a clip gets its file, and the first MAX_PLAYING to come on play;
 * the others hold their first frame, paused, and take a turn as one goes.
 * Off screen a clip is paused and its file let go (`src` removed and the
 * element reloaded, which frees its decoder); scrolled back, it gets it again
 * -- an object URL of bytes already here, so nothing is fetched. Without
 * IntersectionObserver every clip plays, as before.
 */
export const MAX_PLAYING = 3;

type Observer = Pick<IntersectionObserver, 'observe' | 'unobserve'>;
type ObserverCtor = new (cb: (entries: Array<Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>>) => void, opts?: IntersectionObserverInit) => Observer;

export class Clips {
    readonly #src = new Map<HTMLVideoElement, string>();
    /** On screen, in the order they came on. */
    #seen: HTMLVideoElement[] = [];
    readonly #io: Observer | null;

    constructor(IO: ObserverCtor | null | undefined = globalThis.IntersectionObserver as ObserverCtor | undefined) {
        this.#io =
            typeof IO === 'function'
                ? new IO((entries) => {
                      for (const e of entries) {
                          const el = e.target as HTMLVideoElement;
                          if (!this.#src.has(el)) continue;
                          const at = this.#seen.indexOf(el);
                          if (e.isIntersecting && at < 0) this.#seen.push(el);
                          else if (!e.isIntersecting && at >= 0) this.#seen.splice(at, 1);
                      }
                      this.#settle();
                  })
                : null;
    }

    add(el: HTMLVideoElement, src: string): void {
        this.#src.set(el, src);
        if (!this.#io) {
            el.src = src;
            play(el);
            return;
        }
        this.#io.observe(el);
    }

    /** The same element, another file (a re-render with a new object URL). */
    retarget(el: HTMLVideoElement, src: string): void {
        if (!this.#src.has(el)) return this.add(el, src);
        this.#src.set(el, src);
        if (el.hasAttribute('src') && el.getAttribute('src') !== src) {
            el.src = src;
            this.#settle();
        }
    }

    drop(el: HTMLVideoElement): void {
        if (!this.#src.delete(el)) return;
        this.#io?.unobserve(el);
        const at = this.#seen.indexOf(el);
        if (at >= 0) this.#seen.splice(at, 1);
        release(el);
        this.#settle();
    }

    /** What plays now, for tests. */
    get playing(): HTMLVideoElement[] {
        return this.#seen.slice(0, MAX_PLAYING);
    }

    #settle(): void {
        if (!this.#io) return;
        const playing = new Set(this.playing);
        for (const [el, src] of this.#src) {
            if (this.#seen.includes(el)) {
                if (el.getAttribute('src') !== src) el.src = src;
                if (playing.has(el)) play(el);
                else el.pause();
            } else if (el.hasAttribute('src')) {
                release(el);
            }
        }
    }
}

function play(el: HTMLVideoElement): void {
    if (!el.paused) return;
    try {
        void el.play()?.catch(() => undefined);
    } catch {
        /* a browser that refuses to play by itself: the first frame stays */
    }
}

function release(el: HTMLVideoElement): void {
    el.pause();
    el.removeAttribute('src');
    try {
        el.load();
    } catch {
        /* nothing loaded */
    }
}

let shared: Clips | null = null;
/** The page's one set of clips. */
export function clips(): Clips {
    return (shared ??= new Clips());
}

/** `<video ${clip(src)}>`: a GIF-like clip under `clips()`, in place of `src` and `autoplay`. */
class ClipDirective extends AsyncDirective {
    #el: HTMLVideoElement | null = null;
    #src = '';

    constructor(part: PartInfo) {
        super(part);
        if (part.type !== PartType.ELEMENT) throw new Error('clip() goes on a <video>');
    }

    render(_src: string) {
        return nothing;
    }

    override update(part: ElementPart, [src]: [string]) {
        const el = part.element as HTMLVideoElement;
        if (el !== this.#el) {
            if (this.#el) clips().drop(this.#el);
            this.#el = el;
            clips().add(el, src);
        } else if (src !== this.#src) {
            clips().retarget(el, src);
        }
        this.#src = src;
        return nothing;
    }

    protected override disconnected(): void {
        if (this.#el) clips().drop(this.#el);
    }

    protected override reconnected(): void {
        if (this.#el) clips().add(this.#el, this.#src);
    }
}

export const clip = directive(ClipDirective);
