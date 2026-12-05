/**
 * The account's upload service's limit, its advertised XEP-0363
 * max-file-size, as `account server_info` reports what libtacky learned
 * (`http_upload`), so a file over it is refused the moment it is chosen
 * -- "Too large: 200 MB, the server allows 100 MB" on its row, with Remove
 * and Retry -- rather than after it was copied where the backend reads it
 * (the owner's report of 2026-12-05: a 200 MB video sat at "Uploading 0%"
 * on a server that takes 100 MB). libtacky checks the same before any slot
 * is asked (file.tcl OnServiceForUpload, SlotAt), so a file this did not
 * catch (the limit not learned yet) still fails at once there.
 *
 * Not for a chat behind a gateway: its file goes to the gateway's own
 * service when it has one, whose limit is its own (Telegram's 2000 MiB),
 * and libtacky checks that one.
 */

/** What `account server_info` says of the upload service (`ServerUpload`). */
interface UploadInfo {
    http_upload?: { service?: string; max_file_size?: number | string | null } | null;
}

export class UploadLimits {
    #ask: (acc: string) => Promise<UploadInfo>;
    /** The account's limit in bytes, 0 for none said; absent while not learned. */
    #max = new Map<string, number>();
    #asking = new Set<string>();

    constructor(ask: (acc: string) => Promise<UploadInfo>) {
        this.#ask = ask;
    }

    /** Learn the account's limit, once it is to be had: asked again until a service is known. */
    warm(acc: string): void {
        if (!acc || this.#max.has(acc) || this.#asking.has(acc)) return;
        this.#asking.add(acc);
        this.#ask(acc)
            .then((info) => {
                const up = info?.http_upload;
                if (!up?.service) return;
                const n = Number(up.max_file_size);
                this.#max.set(acc, Number.isFinite(n) && n > 0 ? n : 0);
            })
            .catch(() => undefined)
            .finally(() => this.#asking.delete(acc));
    }

    /** The limit learned for the account: bytes, 0 for none said or not known yet. */
    max(acc: string): number {
        return this.#max.get(acc) ?? 0;
    }

    /**
     * Why a file of `size` bytes cannot go up for the account, in
     * libtacky's own words (`file exceeds server limit (SIZE > MAX)`, which
     * the row turns into "Too large: ..."); '' when it can, or nothing is
     * known.
     */
    refusal(acc: string, size: number): string {
        const max = this.max(acc);
        return max > 0 && size > max ? `file exceeds server limit (${size} > ${max})` : '';
    }

    /** Forget an account's: it was removed, or its server may have changed. */
    forget(acc: string): void {
        this.#max.delete(acc);
    }
}
