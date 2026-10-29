/**
 * The media viewer's controls fading away (the user, 2026-10-29: "controls
 * should fade within 5 seconds or similar, because when we view
 * screenshots in the phone the info pane overlaps the screenshot and it is
 * not viewable at full"): the file's lines, the close button, the arrows
 * and the tools show as the viewer opens and go after `CONTROLS_IDLE_MS`
 * with nothing done. Anything done while they show (a zoom, a pan, a
 * button, a key, the mouse moving) starts the wait again; a tap on the
 * picture toggles them; while `held` says so (the focus or the mouse on a
 * control) they stay, so a keyboard or screen-reader user never has the
 * control they are on vanish under them.
 *
 * No DOM here: the viewer draws `shown`, this keeps the clock.
 */

/** How long the controls stay with nothing done. */
export const CONTROLS_IDLE_MS = 4500;

export interface FadeClock {
    set(fn: () => void, ms: number): unknown;
    clear(handle: unknown): void;
}

const realClock: FadeClock = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class ControlsFade {
    #shown = true;
    #timer: unknown = null;
    #stopped = false;

    constructor(
        private readonly onChange: (shown: boolean) => void,
        /** Whether the controls must stay for now: a control has the focus or the mouse. */
        private readonly held: () => boolean = () => false,
        private readonly ms = CONTROLS_IDLE_MS,
        private readonly clock: FadeClock = realClock,
    ) {}

    get shown(): boolean {
        return this.#shown;
    }

    /** The controls show, and the wait starts again. */
    show(): void {
        if (this.#stopped) return;
        this.#set(true);
        this.#arm();
    }

    /** Something was done: the wait starts again if they show; hidden ones stay hidden (a pan of a screenshot does not bring them back over it). */
    poke(): void {
        if (this.#stopped || !this.#shown) return;
        this.#arm();
    }

    /** They go now. */
    hide(): void {
        if (this.#stopped) return;
        this.#disarm();
        this.#set(false);
    }

    /** A tap on the picture. */
    toggle(): void {
        if (this.#shown) this.hide();
        else this.show();
    }

    /** The viewer is gone: no more timers, no more changes. */
    stop(): void {
        this.#disarm();
        this.#stopped = true;
    }

    #arm() {
        this.#disarm();
        this.#timer = this.clock.set(() => {
            this.#timer = null;
            if (this.#stopped) return;
            // Held: wait another round rather than hide what the reader is on.
            if (this.held()) this.#arm();
            else this.#set(false);
        }, this.ms);
    }

    #disarm() {
        if (this.#timer !== null) this.clock.clear(this.#timer);
        this.#timer = null;
    }

    #set(shown: boolean) {
        if (this.#shown === shown) return;
        this.#shown = shown;
        this.onChange(shown);
    }
}
