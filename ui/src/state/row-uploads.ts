import type { MsgKey } from '../protocol/message-key.js';
import type { UploadedAs } from './uploads.js';

/**
 * The uploads the page makes for rows libtacky already has (`message
 * <UploadNeeded>`): a direct transfer that failed, and a forward of an
 * encrypted file into a chat that is not, whose file is fetched, opened and
 * put up anew.
 *
 * What is written later in the row's chat waits for libtacky until the row is
 * answered (`message uploaded`, an empty url for a failure), so each of them
 * is answered once, whatever way it ends: `run` sees to it. One exception:
 * a row that is no more, or was asked for again, has nothing to answer.
 */
export interface RowUpload {
    acc: string;
    chat: string;
    key: MsgKey;
    /** The row's stamp, by which a row's ring may name it; 0 when not told. */
    ts: number;
}

/** "Send unencrypted?" answered with a no (forward.ts `plainForwardGoes`). */
export class PlainForwardRefused extends Error {
    override name = 'PlainForwardRefused';
}

/** A row's url, '' for a failure, and the size and hash of what went up. */
export type Answer = (url: string, as?: UploadedAs) => void;

interface Job extends RowUpload {
    abort: AbortController;
    /** Gives the row its answer, the first time it is called. */
    answer: Answer;
}

/** How many forwarded files are in the page's memory at once: each is held whole, sealed and open. */
const AT_ONCE = 2;

export class RowUploads {
    #jobs = new Set<Job>();
    #running = 0;
    #waiting: Array<() => void> = [];

    /**
     * `work` for the row, and its url to `answer`; '' when it failed or was
     * stopped. `work` hands the url over itself (state/link-guard.ts) through
     * the `answer` it is given. Rejects with `work`'s error, once the row has
     * its answer; a stop is no error.
     */
    async run(row: RowUpload, tell: Answer, work: (signal: AbortSignal, answer: Answer) => Promise<void>): Promise<void> {
        // Asked for again while the last is still going: this one answers for both.
        for (const j of this.#jobs) if (j.acc === row.acc && j.chat === row.chat && j.key === row.key) this.#end(j);
        let answered = false;
        const abort = new AbortController();
        const job: Job = {
            ...row,
            abort,
            answer: (url, as) => {
                if (answered || !this.#jobs.has(job)) return;
                answered = true;
                this.#jobs.delete(job);
                tell(url, as);
            },
        };
        this.#jobs.add(job);
        try {
            await work(abort.signal, job.answer);
        } catch (err) {
            if (!abort.signal.aborted) throw err;
        } finally {
            job.answer('');
        }
    }

    /** One of `AT_ONCE` turns, waited for; the way to give it back. */
    async turn(signal: AbortSignal): Promise<() => void> {
        const stopped = () => new DOMException('cancelled', 'AbortError');
        if (signal.aborted) throw stopped();
        if (this.#running < AT_ONCE) this.#running++;
        else {
            await new Promise<void>((go, stop) => {
                // The turn given back is this one's: `#running` stays as it is.
                const next = () => {
                    signal.removeEventListener('abort', off);
                    go();
                };
                const off = () => {
                    this.#waiting = this.#waiting.filter((w) => w !== next);
                    stop(stopped());
                };
                this.#waiting.push(next);
                signal.addEventListener('abort', off, { once: true });
            });
        }
        return () => {
            const next = this.#waiting.shift();
            if (next) next();
            else this.#running--;
        };
    }

    /** The user stopped a row's upload: it fails now, whatever step it is at. False when there is none. */
    cancel(acc: string, key: MsgKey, ts = 0): boolean {
        const job = [...this.#jobs].find((j) => j.acc === acc && (j.key === key || (ts > 0 && j.ts === ts)));
        if (!job) return false;
        job.answer('');
        job.abort.abort();
        return true;
    }

    /** Rows that are no more (deleted, their account logged out): stopped, and nothing said of them. */
    drop(acc: string, keys?: readonly MsgKey[]): void {
        for (const j of this.#jobs) if (j.acc === acc && (!keys || keys.includes(j.key))) this.#end(j);
    }

    #end(job: Job): void {
        this.#jobs.delete(job);
        job.abort.abort();
    }
}
