import { nothing } from 'lit';
import { AsyncDirective, directive, PartType, type ElementPart, type PartInfo } from 'lit/async-directive.js';

/**
 * The GIF-like clips of the timeline (message-row `#animation`: Telegram's
 * animations, MP4s with no sound; image/gif pictures through gif-player.ts)
 * and the Media sheet's GIF grid, played only while they are on screen and
 * only a few at a time. Each was an `autoplay` `<video>` with its file
 * loaded from the moment its row was drawn, however far off-screen, and a
 * chat of GIFs kept dozens of decoders running; on an iPhone, whose tab
 * shares one memory budget with the backend's worker, that got the tab
 * killed ("A problem repeatedly occurred", the user, 2026-11-17).
 *
 * On screen a clip gets its file, and the first MAX_PLAYING to come on that
 * may play do; the others hold their first frame, paused, and take a turn as
 * one goes. A clip may play when it autoplays (Settings' "Play GIFs
 * automatically", off by default since 2026-11-18: "bad for battery", and
 * never under prefers-reduced-motion) or when the user started it (`start`,
 * a tap); one the user started goes before the rest. Off screen a clip is
 * paused and its file let go (`src` removed and the element reloaded, which
 * frees its decoder); scrolled back, it gets it again -- an object URL of
 * bytes already here, so nothing is fetched -- and plays again only if it
 * may. A hidden page (`document.hidden`) plays none; `reset` (another chat,
 * the chat list) forgets every start. Without IntersectionObserver every
 * clip counts as on screen.
 */
export const MAX_PLAYING = 3;

type Observer = Pick<IntersectionObserver, 'observe' | 'unobserve'>;
type ObserverCtor = new (cb: (entries: Array<Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>>) => void, opts?: IntersectionObserverInit) => Observer;

/** What Clips plays: a `<video>`, or gif-player.ts's `<aim-gif-frame>`, which acts as one. */
export type ClipElement = Pick<HTMLVideoElement, 'paused' | 'play' | 'pause' | 'load' | 'getAttribute' | 'hasAttribute' | 'removeAttribute'> & Element & { src: string };

/** Whether the reader asked for less motion (prefers-reduced-motion): no clip plays by itself. */
export function reducedMotion(): boolean {
    try {
        return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}

export class Clips {
    readonly #src = new Map<ClipElement, string>();
    /** The clips that play by themselves (the setting on). */
    readonly #auto = new Set<ClipElement>();
    /** The clips the user started. */
    readonly #started = new Set<ClipElement>();
    /** On screen, in the order they came on. */
    #seen: ClipElement[] = [];
    readonly #io: Observer | null;
    readonly #fns = new Set<() => void>();

    constructor(IO: ObserverCtor | null | undefined = globalThis.IntersectionObserver as ObserverCtor | undefined) {
        this.#io =
            typeof IO === 'function'
                ? new IO((entries) => {
                      for (const e of entries) {
                          const el = e.target as unknown as ClipElement;
                          if (!this.#src.has(el)) continue;
                          const at = this.#seen.indexOf(el);
                          if (e.isIntersecting && at < 0) this.#seen.push(el);
                          else if (!e.isIntersecting && at >= 0) this.#seen.splice(at, 1);
                      }
                      this.#settle();
                  })
                : null;
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => this.#settle());
        try {
            if (typeof matchMedia === 'function') matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => this.#settle());
        } catch {
            /* no media queries: the setting alone decides */
        }
    }

    /** `auto`: whether it plays by itself while on screen (true: as before the setting). */
    add(el: ClipElement, src: string, auto = true): void {
        this.#src.set(el, src);
        if (auto) this.#auto.add(el);
        else this.#auto.delete(el);
        if (this.#io) this.#io.observe(el);
        this.#settle();
    }

    /** The same element, another file (a re-render with a new object URL). */
    retarget(el: ClipElement, src: string): void {
        if (!this.#src.has(el)) return this.add(el, src, this.#auto.has(el));
        this.#src.set(el, src);
        if (el.hasAttribute('src') && el.getAttribute('src') !== src) {
            el.src = src;
            this.#settle();
        }
    }

    /** The setting turned, for this clip. */
    setAuto(el: ClipElement, auto: boolean): void {
        if (this.#auto.has(el) === auto) return;
        if (auto) this.#auto.add(el);
        else this.#auto.delete(el);
        this.#settle();
    }

    drop(el: ClipElement): void {
        if (!this.#src.delete(el)) return;
        this.#io?.unobserve(el);
        this.#auto.delete(el);
        this.#started.delete(el);
        const at = this.#seen.indexOf(el);
        if (at >= 0) this.#seen.splice(at, 1);
        release(el);
        this.#settle();
    }

    /** The user plays it (a tap, a hover over the grid). */
    start(el: ClipElement): void {
        if (!this.#src.has(el) || this.#started.has(el)) return;
        this.#started.add(el);
        this.#settle();
        this.#tell();
    }

    /** The user stops it: it plays on only if it plays by itself. */
    stop(el: ClipElement): void {
        if (!this.#started.delete(el)) return;
        this.#settle();
        this.#tell();
    }

    /** A tap on a clip that does not play by itself: started, or stopped again. Whether it is started now. */
    toggle(el: ClipElement): boolean {
        if (this.#started.has(el)) this.stop(el);
        else this.start(el);
        return this.#started.has(el);
    }

    started(el: ClipElement): boolean {
        return this.#started.has(el);
    }

    /** Whether it plays by itself: its setting on and no reduced motion. */
    autoplays(el: ClipElement): boolean {
        return this.#auto.has(el) && !reducedMotion();
    }

    /** Another chat, or the chat list: every start forgotten, every clip looked at again. */
    reset(): void {
        this.#started.clear();
        this.#settle();
        this.#tell();
    }

    /** Told when a start comes or goes (a play mark to draw again). */
    subscribe(fn: () => void): () => void {
        this.#fns.add(fn);
        return () => this.#fns.delete(fn);
    }

    /** What plays now, for tests. */
    get playing(): ClipElement[] {
        if (typeof document !== 'undefined' && document.hidden) return [];
        const may = this.#onScreen().filter((el) => this.#started.has(el) || this.autoplays(el));
        // The user's own go first; else in the order they came on.
        const mine = may.filter((el) => this.#started.has(el));
        return [...mine, ...may.filter((el) => !this.#started.has(el))].slice(0, this.#io ? MAX_PLAYING : Infinity);
    }

    #onScreen(): ClipElement[] {
        return this.#io ? this.#seen : [...this.#src.keys()];
    }

    #tell(): void {
        for (const fn of this.#fns) fn();
    }

    #settle(): void {
        const playing = new Set(this.playing);
        const seen = new Set(this.#onScreen());
        for (const [el, src] of this.#src) {
            if (seen.has(el)) {
                if (el.getAttribute('src') !== src) el.src = src;
                if (playing.has(el)) play(el);
                else el.pause();
            } else if (el.hasAttribute('src')) {
                release(el);
            }
        }
    }
}

function play(el: ClipElement): void {
    if (!el.paused) return;
    try {
        void el.play()?.catch(() => undefined);
    } catch {
        /* a browser that refuses to play by itself: the first frame stays */
    }
}

function release(el: ClipElement): void {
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

/**
 * `<video ${clip(src, auto)}>`: a GIF-like clip under `clips()`, in place of
 * `src` and `autoplay`; `auto` whether it plays by itself (true unless given).
 */
class ClipDirective extends AsyncDirective {
    #el: ClipElement | null = null;
    #src = '';
    #auto = true;

    constructor(part: PartInfo) {
        super(part);
        if (part.type !== PartType.ELEMENT) throw new Error('clip() goes on a <video>');
    }

    render(_src: string, _auto?: boolean) {
        return nothing;
    }

    override update(part: ElementPart, [src, auto = true]: [string, boolean?]) {
        const el = part.element as unknown as ClipElement;
        if (el !== this.#el) {
            if (this.#el) clips().drop(this.#el);
            this.#el = el;
            clips().add(el, src, auto);
        } else {
            if (src !== this.#src) clips().retarget(el, src);
            if (auto !== this.#auto) clips().setAuto(el, auto);
        }
        this.#src = src;
        this.#auto = auto;
        return nothing;
    }

    protected override disconnected(): void {
        if (this.#el) clips().drop(this.#el);
    }

    protected override reconnected(): void {
        if (this.#el) clips().add(this.#el, this.#src, this.#auto);
    }
}

export const clip = directive(ClipDirective);
