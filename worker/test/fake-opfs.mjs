/*
 * The Origin Private File System, in memory, for node.
 *
 * Only what worker/js/opfsfs.js and worker/web/store.js use, with the
 * properties of the real one they depend on: every directory and handle
 * operation is a promise; a FileSystemSyncAccessHandle's read, write,
 * truncate, getSize, flush and close are synchronous; a file has one sync
 * handle at a time and a second createSyncAccessHandle is refused with
 * NoModificationAllowedError (what a second tab meets); and a write lands
 * in the file at once while `flush()` is what makes it durable -- `crash()`
 * throws away everything since each file's last flush, which is what a
 * power cut does to the real thing.
 *
 * Plus the knobs the tests turn: `quotaBytes` (a write past it throws
 * QuotaExceededError), `asyncHandles` (Safari before 16.4, whose handle
 * methods returned promises), `failFlush` (every flush throws), `opening`
 * (awaited before a file's handle is made) and the counters.
 */
class DOMExceptionLike extends Error {
    constructor(message, name) {
        super(message);
        this.name = name;
    }
}

class FakeFile {
    constructor(fs) {
        this.fs = fs;
        this.data = new Uint8Array(0);
        this.durable = new Uint8Array(0);
        this.handle = null;
    }
}

class FakeSyncHandle {
    constructor(file) {
        this.file = file;
        this.closed = false;
    }
    #check() {
        if (this.closed) throw new DOMExceptionLike('the handle is closed', 'InvalidStateError');
    }
    getSize() {
        this.#check();
        return this.file.fs.asyncHandles ? Promise.resolve(this.file.data.length) : this.file.data.length;
    }
    read(view, { at = 0 } = {}) {
        this.#check();
        const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        const n = Math.max(0, Math.min(bytes.length, this.file.data.length - at));
        bytes.set(this.file.data.subarray(at, at + n));
        this.file.fs.reads++;
        return n;
    }
    write(view, { at = 0 } = {}) {
        this.#check();
        const fs = this.file.fs;
        const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        const end = at + bytes.length;
        if (end > this.file.data.length) {
            if (fs.quotaBytes !== null && fs.used() - this.file.data.length + end > fs.quotaBytes) {
                throw new DOMExceptionLike('quota exceeded', 'QuotaExceededError');
            }
            const grown = new Uint8Array(end);
            grown.set(this.file.data);
            this.file.data = grown;
        }
        this.file.data.set(bytes, at);
        fs.writes++;
        fs.bytesWritten += bytes.length;
        return bytes.length;
    }
    truncate(size) {
        this.#check();
        const next = new Uint8Array(size);
        next.set(this.file.data.subarray(0, Math.min(size, this.file.data.length)));
        this.file.data = next;
    }
    flush() {
        this.#check();
        if (this.file.fs.failFlush) throw new DOMExceptionLike('the flush failed', 'UnknownError');
        this.file.durable = this.file.data.slice();
        this.file.fs.flushes++;
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        this.file.handle = null;
    }
}

class FakeFileHandle {
    kind = 'file';
    constructor(name, file) {
        this.name = name;
        this.file = file;
    }
    async createSyncAccessHandle() {
        await this.file.fs.opening?.(this.name);
        if (this.file.handle) {
            throw new DOMExceptionLike('Access Handles cannot be created if there is another open Access Handle', 'NoModificationAllowedError');
        }
        this.file.handle = new FakeSyncHandle(this.file);
        return this.file.handle;
    }
    async getFile() {
        const data = this.file.data.slice();
        return { size: data.length, arrayBuffer: async () => data.buffer, text: async () => new TextDecoder().decode(data) };
    }
}

class FakeDirHandle {
    kind = 'directory';
    constructor(fs, name) {
        this.fs = fs;
        this.name = name;
        this.children = new Map(); // name -> FakeFile | FakeDirHandle
    }
    async getDirectoryHandle(name, { create = false } = {}) {
        let c = this.children.get(name);
        if (!c) {
            if (!create) throw new DOMExceptionLike(`${name} not found`, 'NotFoundError');
            c = new FakeDirHandle(this.fs, name);
            this.children.set(name, c);
        }
        if (!(c instanceof FakeDirHandle)) throw new DOMExceptionLike(`${name} is a file`, 'TypeMismatchError');
        return c;
    }
    async getFileHandle(name, { create = false } = {}) {
        let c = this.children.get(name);
        if (!c) {
            if (!create) throw new DOMExceptionLike(`${name} not found`, 'NotFoundError');
            c = new FakeFile(this.fs);
            this.children.set(name, c);
        }
        if (!(c instanceof FakeFile)) throw new DOMExceptionLike(`${name} is a directory`, 'TypeMismatchError');
        return new FakeFileHandle(name, c);
    }
    async removeEntry(name) {
        const c = this.children.get(name);
        if (!c) throw new DOMExceptionLike(`${name} not found`, 'NotFoundError');
        if (c instanceof FakeFile && c.handle) throw new DOMExceptionLike(`${name} is open`, 'NoModificationAllowedError');
        this.children.delete(name);
    }
    async *entries() {
        for (const [name, c] of [...this.children]) {
            yield [name, c instanceof FakeFile ? new FakeFileHandle(name, c) : c];
        }
    }
}

export class FakeOPFS {
    constructor() {
        this.root = new FakeDirHandle(this, '');
        this.quotaBytes = null;
        this.asyncHandles = false;
        this.failFlush = false;
        this.opening = null;
        this.reads = 0;
        this.writes = 0;
        this.bytesWritten = 0;
        this.flushes = 0;
    }
    /** What `navigator.storage` would be. */
    get storage() {
        return { getDirectory: async () => this.root };
    }
    used() {
        let n = 0;
        const walk = (d) => {
            for (const c of d.children.values()) {
                if (c instanceof FakeDirHandle) walk(c);
                else n += c.data.length;
            }
        };
        walk(this.root);
        return n;
    }
    /** Every open handle closed, as the end of a worker closes them. */
    closeAll() {
        const walk = (d) => {
            for (const c of d.children.values()) {
                if (c instanceof FakeDirHandle) walk(c);
                else if (c.handle) c.handle.close();
            }
        };
        walk(this.root);
    }
    /** A power cut: every file back to what its last flush made durable, every handle gone. */
    crash() {
        const walk = (d) => {
            for (const c of d.children.values()) {
                if (c instanceof FakeDirHandle) walk(c);
                else {
                    c.data = c.durable.slice();
                    if (c.handle) c.handle.closed = true;
                    c.handle = null;
                }
            }
        };
        walk(this.root);
    }
    /** A file's bytes, by path under the root (for looking at the slots). */
    file(path) {
        let d = this.root;
        const parts = path.split('/');
        for (const p of parts.slice(0, -1)) d = d.children.get(p);
        return d?.children.get(parts.at(-1));
    }
    dir(path) {
        let d = this.root;
        for (const p of path.split('/')) d = d?.children.get(p);
        return d;
    }
}

/* navigator.locks, for one process: exclusive, with the AbortSignal the store's wait uses. */
export class FakeLocks {
    constructor() {
        this.held = new Map(); // name -> release()
        this.waiting = new Map(); // name -> [grant()]
    }
    request(name, opts, cb) {
        return new Promise((resolve, reject) => {
            const grant = () => {
                let release;
                const done = new Promise((r) => (release = r));
                this.held.set(name, release);
                Promise.resolve(cb({ name })).then(resolve, reject).finally(() => {});
                done.then(() => {
                    this.held.delete(name);
                    const next = this.waiting.get(name)?.shift();
                    if (next) next();
                });
            };
            if (!this.held.has(name)) return grant();
            const q = this.waiting.get(name) ?? [];
            this.waiting.set(name, q);
            const entry = () => grant();
            q.push(entry);
            opts?.signal?.addEventListener('abort', () => {
                const i = q.indexOf(entry);
                if (i >= 0) q.splice(i, 1);
                reject(new DOMExceptionLike('aborted', 'AbortError'));
            });
        });
    }
    /** The holder goes away (its worker ended). */
    release(name) {
        this.held.get(name)?.();
    }
}
