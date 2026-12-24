import { AsyncDirective, directive, PartType, type ChildPart, type PartInfo } from 'lit/async-directive.js';
import { noChange } from 'lit';
import type { StyledBlock } from '../protocol/model.js';
import type { CodePiece } from './code-tokens.js';
import { hasTextSelection } from './text-selection.js';

/**
 * The colours of a ``` block whose fence names a language we know (issue
 * #256), over the block as it is drawn without them: the words stand there
 * at once, and when the block first comes into view the rules are fetched
 * (code-tokens.ts, a chunk of its own) and the words replaced by the same
 * words in coloured spans, text nodes all, in an idle moment. Nothing moves:
 * a colour changes no width. A language not named or not known is never
 * guessed; a block past `MAX_TEXT` or `MAX_PIECES` stays plain.
 */

const LANGS = new Map<string, string>(
    Object.entries({
        bash: 'sh shell zsh',
        json: 'jsonc json5',
        python: 'py python3',
        js: 'javascript jsx mjs cjs',
        ts: 'typescript tsx mts cts',
        rust: 'rs',
        go: 'golang',
        sql: 'sqlite mysql postgresql postgres psql',
        xml: 'html xhtml svg',
        yaml: 'yml',
        diff: 'patch',
    }).flatMap(([lang, more]) => [lang, ...more.split(' ')].map((name) => [name, lang] as const)),
);

/** The language a fence names, one of code-tokens.ts's; null for none and one not known. */
export function codeLang(fence: string | undefined): string | null {
    return LANGS.get((fence ?? '').trim().split(/\s/, 1)[0]!.toLowerCase()) ?? null;
}

/** The longest text coloured, in UTF-16 units: a long file is read elsewhere, and each colour costs an element. */
const MAX_TEXT = 20_000;
/** The most pieces drawn. */
const MAX_PIECES = 4_000;

/** Each block's pieces, for as long as its message is held; null for one left plain. */
const known = new WeakMap<StyledBlock, CodePiece[] | null>();

const idle = (fn: () => void) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn));

/** What waits to come into view, by its `<code>`. */
const waiting = new WeakMap<Element, () => void>();
let observer: IntersectionObserver | null = null;

function whenSeen(el: Element, fn: () => void): void {
    if (typeof IntersectionObserver === 'undefined') return fn();
    observer ??= new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (!e.isIntersecting) continue;
            const seen = waiting.get(e.target);
            unwatch(e.target);
            seen?.();
        }
    });
    waiting.set(el, fn);
    observer.observe(el);
}

function unwatch(el: Element): void {
    waiting.delete(el);
    observer?.unobserve(el);
}

function drawn(pieces: CodePiece[]): DocumentFragment {
    const out = document.createDocumentFragment();
    for (const [kind, text] of pieces) {
        if (!kind) {
            out.append(text);
            continue;
        }
        const span = document.createElement('span');
        span.className = `c-${kind}`;
        span.textContent = text;
        out.append(span);
    }
    return out;
}

class CodeDirective extends AsyncDirective {
    #block: StyledBlock | null = null;
    #el: Element | null = null;
    /** Still to be coloured. */
    #due = false;

    constructor(part: PartInfo) {
        super(part);
        if (part.type !== PartType.CHILD) throw new Error('highlighted() goes inside a <code>');
    }

    render(block: StyledBlock): unknown {
        return block.text ?? '';
    }

    override update(part: ChildPart, [block]: [StyledBlock]): unknown {
        const was = this.#block;
        this.#block = block;
        // The row drew again with the same words: what is there stays, a selection in it too.
        if (was && was.text === block.text && codeLang(was.lang) === codeLang(block.lang)) return noChange;
        const text = block.text ?? '';
        const pieces = text.length > MAX_TEXT ? null : known.get(block);
        if (pieces) {
            this.#due = false;
            return drawn(pieces);
        }
        this.#el = part.parentNode as Element;
        this.#due = pieces === undefined;
        if (this.#due) whenSeen(this.#el, this.#seen);
        return text;
    }

    #seen = () => {
        void import('./code-tokens.js').then(
            ({ codePieces }) => idle(() => this.#color(codePieces)),
            // The chunk did not come (a page older than its server's files): the words stay as they are.
            () => {},
        );
    };

    #color(codePieces: (lang: string, text: string) => CodePiece[]): void {
        const block = this.#block;
        const lang = codeLang(block?.lang);
        if (!this.#due || !this.isConnected || !block || !lang) return;
        // Words picked out would be let go of with the text they are in: later, then.
        if (hasTextSelection()) {
            setTimeout(() => this.#color(codePieces), 1000);
            return;
        }
        this.#due = false;
        let pieces = known.get(block);
        if (pieces === undefined) {
            pieces = codePieces(lang, block.text ?? '');
            if (pieces.length > MAX_PIECES) pieces = null;
            known.set(block, pieces);
        }
        if (pieces) this.setValue(drawn(pieces));
    }

    protected override disconnected(): void {
        if (this.#el) unwatch(this.#el);
    }

    protected override reconnected(): void {
        if (this.#due && this.#el) whenSeen(this.#el, this.#seen);
    }
}

/** `<code>${highlighted(block)}</code>`: the block's text, coloured once it is in view; for a block `codeLang` knows. */
export const highlighted = directive(CodeDirective);
