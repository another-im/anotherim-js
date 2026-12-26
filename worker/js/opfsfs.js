/*
 * OPFSFS: the store's filesystem, kept in the Origin Private File System and
 * used in place.
 *
 * IDBFS (what the store was on before) is MEMFS with a copy: the whole tree
 * is read out of IndexedDB into memory at boot, and every file that changed
 * is written back *whole* on each `FS.syncfs` -- with a 50 MB account store
 * that was 56 MB to IndexedDB every 5 seconds once a checkpoint touched the
 * database (tools/bench-store.mjs). Here a file's bytes live in an OPFS file
 * and every read and write goes straight to it through a
 * FileSystemSyncAccessHandle, which a dedicated worker may call
 * synchronously -- exactly what Emscripten's synchronous FS needs. Nothing
 * is loaded at boot but the tree's names, and nothing is copied after.
 *
 * The one thing OPFS cannot do synchronously is anything about *names*:
 * opening a file, creating one, listing, renaming and deleting are all
 * promises. So the tree is not OPFS's directories. It is a pool of slot
 * files with opaque names (`s0`, `s1`, ... in one OPFS directory), all
 * opened once when the store is mounted, each one beginning with a
 * HEADER-byte record that says what it is: free, a file or a directory,
 * its mode and mtime, the slot of the directory it is in and its name
 * there. A file's bytes follow its header. Creating a file takes a free
 * slot and writes its header; a rename rewrites one header; an unlink marks
 * the slot free again -- all synchronous writes through handles that are
 * already open. Free slots are made ahead, in the background, whenever the
 * spare count runs low (the same idea as SQLite's own "opfs-sahpool" VFS,
 * at the level of Emscripten's FS so the sqlite3 Tcl package, the keyring
 * and Tcl's own file commands all keep their ordinary file calls).
 *
 * Durability: `fsync` (SQLite's xSync, with `PRAGMA synchronous = FULL` on
 * every commit) flushes that file's handle -- js/fsync.js routes fd_sync to
 * the stream's `fsync` -- and `FS.syncfs` (the worker's 5 s persistence
 * pass, which releases the server acks) flushes whatever is unflushed. A
 * header is one write of the first HEADER bytes and goes before the data it
 * describes is needed, so a crash leaves either the old name or the new.
 * When a rename replaces a file, the moved file's header is written first,
 * with a higher generation, and the replaced one is freed after it; a crash
 * between leaves two entries with one name, and mounting keeps the newer.
 *
 * Locking: sync access handles are exclusive, so a second tab cannot open
 * this pool at all (createSyncAccessHandle fails with
 * NoModificationAllowedError); the worker turns that into a clear refusal
 * (worker/web/store.js), and holds a Web Lock as well so the refusal comes
 * before anything is opened. Within the one worker SQLite's own locks are
 * Emscripten's no-ops, as they were on MEMFS: one process, one connection
 * per file.
 *
 * The parts that are not POSIX, and need not be for what runs here: no
 * symlinks, no hard links, and a full pool is ENOSPC for a create made
 * before the background refill has caught up (MIN_FREE files in one
 * synchronous burst; the store makes a handful).
 */
addToLibrary({
    $OPFSFS__deps: ['$FS', '$mmapAlloc'],
    $OPFSFS: {
        HEADER: 4096,
        MAGIC: 'AIMOPFS1',
        ROOT: 0xffffffff,
        // Free slots kept ready, and the count below which more are made.
        MIN_FREE: 48,
        LOW_WATER: 24,
        KIND_FREE: 0,
        KIND_FILE: 1,
        KIND_DIR: 2,

        /*
         * Open the pool in `dir` (an OPFS FileSystemDirectoryHandle): every
         * slot file's handle, and its header. Async, and done before the
         * mount -- the mount itself is then synchronous, as FS.mount is.
         *
         * Throws what OPFS throws: NoModificationAllowedError when another
         * tab holds the handles, and an Error with `code = 'unsupported'`
         * when the handle is the pre-16.4 Safari kind whose methods return
         * promises (no use to a synchronous filesystem).
         */
        openPool: async function (dir) {
            var pool = {
                dir,
                slots: new Map(),   // id -> slot
                free: [],           // free slots, ready to take
                bad: [],            // slots with a header we cannot read: kept, never reused
                nextId: 0,
                gen: 0,
                refilling: null,
                closed: false,
                root: null,         // the mount's root node, once mounted
            };
            var opened = [];
            try {
                var names = [];
                for await (var [name, handle] of dir.entries()) {
                    if (handle.kind === 'file' && /^s\d+$/.test(name)) names.push([name, handle]);
                }
                // In parallel: a store of a few hundred slots opens in one
                // round of OPFS's thread rather than a few hundred.
                var handles = await OPFSFS.allOpen(names.map(([name, fh]) => fh.createSyncAccessHandle().then((h) => {
                    opened.push(h);
                    return [name, h];
                })));
                for (var [name, h] of handles) {
                    var id = Number(name.slice(1));
                    if (typeof h.getSize() !== 'number') {
                        var e = new Error('this browser\'s sync access handles are asynchronous');
                        e.code = 'unsupported';
                        throw e;
                    }
                    var slot = OPFSFS.readSlot(id, name, h);
                    pool.slots.set(id, slot);
                    pool.nextId = Math.max(pool.nextId, id + 1);
                    pool.gen = Math.max(pool.gen, slot.gen);
                    if (slot.kind === OPFSFS.KIND_FREE) pool.free.push(slot);
                    else if (slot.kind < 0) {
                        pool.bad.push(slot);
                        // Left as it is; without a word a damaged store looks like a new install.
                        console.error('[tacky] store: ' + name + ' does not read and is left out');
                    }
                }
                // Lowest first: a store that shrank reuses its first slots.
                pool.free.sort((a, b) => a.id - b.id);
                await OPFSFS.trim(pool, opened);
                await OPFSFS.refill(pool);
            } catch (err) {
                for (var h of opened) {
                    try { h.close(); } catch (e) { /* closing what failed to open */ }
                }
                throw err;
            }
            return pool;
        },

        /*
         * Promise.all, but one that failed is thrown only once every other
         * has ended, `undo` run on those that did open: a handle opened
         * after its caller gave up would be closed by nobody, and refuse
         * this very worker's next try (worker/web/store.js).
         */
        async allOpen(opening, undo) {
            var all = await Promise.allSettled(opening);
            var failed = all.find((r) => r.status === 'rejected');
            if (!failed) return all.map((r) => r.value);
            if (undo) for (var r of all) if (r.status === 'fulfilled') undo(r.value);
            throw failed.reason;
        },

        /*
         * The free slots past MIN_FREE, closed and deleted, highest first.
         * Every slot keeps its sync access handle open for the pool's life
         * (they cannot be opened again synchronously, which the filesystem
         * is), and on WebKit each one is a file descriptor in the tab's
         * process, which an iPhone limits; without this the pool only ever
         * grew, to its peak -- a store migration's staging copies, an
         * attachment burst -- and kept that many open at every start. A
         * free slot holds nothing (it is empty, or all zeros), so a delete
         * that fails or is cut short leaves only a free slot behind.
         */
        async trim(pool, opened) {
            var extra = pool.free.splice(OPFSFS.MIN_FREE);
            for (var slot of extra) {
                pool.slots.delete(slot.id);
                try { slot.handle.close(); } catch (e) { /* closing anyway */ }
                var at = opened ? opened.indexOf(slot.handle) : -1;
                if (at >= 0) opened.splice(at, 1);
            }
            await Promise.all(extra.map((slot) => pool.dir.removeEntry(slot.name).catch((e) => {
                console.warn('anotherim: a spare OPFS slot is left for the next start to remove:', e);
            })));
        },

        /* Every handle closed, flushed first. The pool is unusable after. */
        closePool(pool) {
            if (pool.closed) return;
            pool.closed = true;
            for (var slot of pool.slots.values()) {
                try { slot.handle.flush(); } catch (e) { /* closing anyway */ }
                try { slot.handle.close(); } catch (e) { /* already closed */ }
            }
        },

        /* Whether the pool holds anything but free slots. */
        poolIsEmpty(pool) {
            for (var slot of pool.slots.values()) if (slot.kind !== OPFSFS.KIND_FREE) return false;
            return true;
        },

        /*
         * Mark every slot free: what an interrupted migration left
         * (worker/web/store.js says when that is safe -- never once a
         * session has run on the pool). Unreadable slots are freed too,
         * since nothing could have read them either.
         */
        resetPool(pool) {
            pool.free = [];
            pool.bad = [];
            for (var slot of pool.slots.values()) {
                slot.kind = OPFSFS.KIND_FREE;
                slot.handle.truncate(0);
                slot.size = 0;
                pool.free.push(slot);
            }
            for (var slot of pool.slots.values()) slot.handle.flush();
            pool.free.sort((a, b) => a.id - b.id);
        },

        /*
         * Make free slots until there are MIN_FREE. Single-flight: a call
         * while one runs waits for it. A new slot is an empty file, and an
         * empty file is a free slot, so nothing needs writing to it.
         */
        refill(pool) {
            if (pool.refilling) return pool.refilling;
            if (pool.free.length >= OPFSFS.MIN_FREE) return Promise.resolve();
            pool.refilling = (async () => {
                try {
                    while (!pool.closed && pool.free.length < OPFSFS.MIN_FREE) {
                        var want = OPFSFS.MIN_FREE - pool.free.length;
                        var made = await OPFSFS.allOpen(Array.from({ length: want }, async () => {
                            var id = pool.nextId++;
                            var name = 's' + id;
                            var fh = await pool.dir.getFileHandle(name, { create: true });
                            var h = await fh.createSyncAccessHandle();
                            if (typeof h.getSize() !== 'number') {
                                h.close();
                                var e = new Error('this browser\'s sync access handles are asynchronous');
                                e.code = 'unsupported';
                                throw e;
                            }
                            return { id, name, handle: h, kind: OPFSFS.KIND_FREE, mode: 0, parent: OPFSFS.ROOT, name_: '', mtime: 0, gen: 0, size: 0, dirty: false };
                        }), (slot) => slot.handle.close());
                        for (var slot of made) {
                            if (pool.closed) {
                                try { slot.handle.close(); } catch (e) { /* closing */ }
                                continue;
                            }
                            pool.slots.set(slot.id, slot);
                            pool.free.push(slot);
                        }
                    }
                } finally {
                    pool.refilling = null;
                }
            })();
            return pool.refilling;
        },

        /*
         * One slot's header. kind is -1 for a header that is there but not
         * ours or not whole (the slot is then kept aside, its bytes
         * untouched); a file shorter than HEADER is free.
         */
        readSlot(id, name, h) {
            var slot = { id, name, handle: h, kind: OPFSFS.KIND_FREE, mode: 0, parent: OPFSFS.ROOT, name_: '', mtime: 0, gen: 0, size: 0, dirty: false };
            var size = h.getSize();
            if (size < OPFSFS.HEADER) return slot;
            var buf = new Uint8Array(OPFSFS.HEADER);
            h.read(buf, { at: 0 });
            var dv = new DataView(buf.buffer);
            var magic = String.fromCharCode(...buf.subarray(0, 8));
            var kind = dv.getUint32(8, true);
            if (magic !== OPFSFS.MAGIC) {
                // All zeros is a slot freed by truncation that was then
                // extended, or never written: free. Anything else is not ours.
                if (buf.every((b) => b === 0)) return slot;
                slot.kind = -1;
                return slot;
            }
            if (kind === OPFSFS.KIND_FREE) return slot;
            var nameLen = dv.getUint32(20, true);
            if (nameLen > OPFSFS.HEADER - 44 || dv.getUint32(40, true) !== OPFSFS.checksum(buf, nameLen)) {
                slot.kind = -1;
                return slot;
            }
            slot.kind = kind;
            slot.mode = dv.getUint32(12, true);
            slot.parent = dv.getUint32(16, true);
            slot.mtime = dv.getFloat64(24, true);
            slot.gen = dv.getFloat64(32, true);
            slot.name_ = new TextDecoder().decode(buf.subarray(44, 44 + nameLen));
            slot.size = kind === OPFSFS.KIND_FILE ? size - OPFSFS.HEADER : 0;
            return slot;
        },

        // FNV-1a over the fixed fields and the name: a header torn by a
        // crash is told from a whole one.
        checksum(buf, nameLen) {
            var h = 0x811c9dc5;
            var end = 44 + nameLen;
            for (var i = 8; i < end; i++) {
                if (i === 40) { i = 43; continue; }
                h ^= buf[i];
                h = Math.imul(h, 0x01000193) >>> 0;
            }
            return h >>> 0;
        },

        writeHeader(pool, slot) {
            var buf = new Uint8Array(OPFSFS.HEADER);
            var dv = new DataView(buf.buffer);
            for (var i = 0; i < 8; i++) buf[i] = OPFSFS.MAGIC.charCodeAt(i);
            var name = new TextEncoder().encode(slot.name_);
            if (name.length > OPFSFS.HEADER - 44) throw new FS.ErrnoError({{{ cDefs.ENAMETOOLONG }}});
            slot.gen = ++pool.gen;
            dv.setUint32(8, slot.kind, true);
            dv.setUint32(12, slot.mode, true);
            dv.setUint32(16, slot.parent, true);
            dv.setUint32(20, name.length, true);
            dv.setFloat64(24, slot.mtime, true);
            dv.setFloat64(32, slot.gen, true);
            buf.set(name, 44);
            dv.setUint32(40, OPFSFS.checksum(buf, name.length), true);
            OPFSFS.io(() => slot.handle.write(buf, { at: 0 }));
            slot.dirty = true;
        },

        /* An OPFS call, its DOMException as an errno. */
        io(f) {
            try {
                return f();
            } catch (e) {
                if (e instanceof FS.ErrnoError) throw e;
                if (e && e.name === 'QuotaExceededError') throw new FS.ErrnoError({{{ cDefs.ENOSPC }}});
                console.error('anotherim: OPFS store I/O failed:', e);
                throw new FS.ErrnoError({{{ cDefs.EIO }}});
            }
        },

        // -- the mount ---------------------------------------------------

        /*
         * `FS.mount(OPFSFS, {pool}, '/store')`: the whole tree as FS nodes,
         * built from the headers. A duplicate name keeps the newer header
         * and frees the older (a rename that replaced a file, interrupted
         * between its two writes); an entry whose directory is gone is put
         * at the top as `.orphan-<slot>-<name>` rather than lost.
         */
        mount(mount) {
            var pool = mount.opts.pool;
            var root = OPFSFS.createNode(null, '/', {{{ cDefs.S_IFDIR }}} | 511, 0);
            root.slot = null;
            root.pool = pool;
            pool.root = root;
            var live = [...pool.slots.values()].filter((s) => s.kind === OPFSFS.KIND_FILE || s.kind === OPFSFS.KIND_DIR);
            var byId = new Map(live.map((s) => [s.id, s]));
            // Parents before children, whatever order the slots are in.
            var placed = new Map();
            var visiting = new Set();
            var place = (slot) => {
                if (placed.has(slot.id)) return placed.get(slot.id);
                var parentNode = root;
                if (slot.parent !== OPFSFS.ROOT) {
                    var ps = byId.get(slot.parent);
                    // A parent that is missing, not a directory, or (a
                    // damaged store only) our own descendant: no parent.
                    visiting.add(slot.id);
                    parentNode = ps && ps.kind === OPFSFS.KIND_DIR && !visiting.has(ps.id) ? place(ps) : null;
                    visiting.delete(slot.id);
                }
                var name = slot.name_;
                if (!parentNode) {
                    parentNode = root;
                    name = '.orphan-' + slot.id + '-' + name;
                }
                var clash = parentNode.contents[name];
                if (clash && (FS.isDir(clash.mode) || slot.kind === OPFSFS.KIND_DIR)) {
                    // Two directories by one name cannot come from a rename
                    // (it refuses a non-empty target): keep both, the later
                    // one beside under a name of its own.
                    name = '.orphan-' + slot.id + '-' + name;
                    clash = null;
                }
                if (clash) {
                    if (clash.slot.gen > slot.gen) {
                        OPFSFS.freeSlot(pool, slot);
                        placed.set(slot.id, null);
                        return null;
                    }
                    FS.hashRemoveNode(clash);
                    delete parentNode.contents[name];
                    OPFSFS.freeSlot(pool, clash.slot);
                }
                var node = OPFSFS.createNode(parentNode, name, slot.mode, 0);
                node.slot = slot;
                node.timestamp = slot.mtime;
                placed.set(slot.id, node);
                return node;
            };
            for (var slot of live) place(slot);
            return root;
        },

        /* FS.syncfs: flush what is unflushed; wait for a refill in flight. */
        syncfs(mount, populate, callback) {
            var pool = mount.opts.pool;
            try {
                OPFSFS.flushAll(pool);
            } catch (e) {
                return callback(e);
            }
            (pool.refilling || Promise.resolve()).then(() => callback(null), (e) => callback(e));
        },

        flushAll(pool) {
            for (var slot of pool.slots.values()) {
                if (!slot.dirty) continue;
                OPFSFS.io(() => slot.handle.flush());
                slot.dirty = false;
            }
        },

        createNode(parent, name, mode, dev) {
            if (!FS.isDir(mode) && !FS.isFile(mode)) {
                throw new FS.ErrnoError({{{ cDefs.EPERM }}});
            }
            var node = FS.createNode(parent, name, mode, dev);
            node.node_ops = OPFSFS.node_ops;
            if (FS.isDir(mode)) {
                node.stream_ops = OPFSFS.dir_stream_ops;
                node.contents = {};
            } else {
                node.stream_ops = OPFSFS.stream_ops;
                node.opened = 0;
            }
            node.timestamp = Date.now();
            if (parent) {
                parent.contents[name] = node;
                node.pool = parent.pool;
            }
            return node;
        },

        parentId(node) {
            return node.parent === node.pool.root ? OPFSFS.ROOT : node.parent.slot.id;
        },

        takeSlot(pool) {
            var slot = pool.free.shift();
            if (pool.free.length < OPFSFS.LOW_WATER) {
                OPFSFS.refill(pool).catch((e) => console.error('anotherim: could not grow the OPFS store:', e));
            }
            if (!slot) {
                console.error('anotherim: the OPFS store has no free slot left for a new file');
                throw new FS.ErrnoError({{{ cDefs.ENOSPC }}});
            }
            return slot;
        },

        freeSlot(pool, slot) {
            slot.kind = OPFSFS.KIND_FREE;
            OPFSFS.io(() => slot.handle.truncate(0));
            slot.size = 0;
            slot.dirty = true;
            pool.free.push(slot);
        },

        // The node's own header, as the node now is.
        saveNode(node) {
            var slot = node.slot;
            slot.mode = node.mode;
            slot.mtime = node.timestamp;
            slot.parent = OPFSFS.parentId(node);
            slot.name_ = node.name;
            OPFSFS.writeHeader(node.pool, slot);
        },

        node_ops: {
            getattr(node) {
                var size = FS.isDir(node.mode) ? 4096 : node.slot.size;
                var t = new Date(node.timestamp);
                return {
                    dev: 1, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 0, rdev: 0,
                    size, atime: t, mtime: t, ctime: t, blksize: 4096, blocks: Math.ceil(size / 4096),
                };
            },
            setattr(node, attr) {
                var header = false;
                if (attr.mode !== undefined) {
                    node.mode = attr.mode;
                    header = true;
                }
                if (attr.timestamp !== undefined) {
                    node.timestamp = attr.timestamp;
                    header = true;
                }
                if (attr.size !== undefined && FS.isFile(node.mode)) {
                    var slot = node.slot;
                    OPFSFS.io(() => slot.handle.truncate(OPFSFS.HEADER + attr.size));
                    slot.size = attr.size;
                    slot.dirty = true;
                }
                if (header && node.slot) OPFSFS.saveNode(node);
            },
            lookup(parent, name) {
                var node = parent.contents[name];
                if (!node) throw new FS.ErrnoError({{{ cDefs.ENOENT }}});
                return node;
            },
            mknod(parent, name, mode, dev) {
                var pool = parent.pool;
                if (!FS.isDir(mode) && !FS.isFile(mode)) throw new FS.ErrnoError({{{ cDefs.EPERM }}});
                var slot = OPFSFS.takeSlot(pool);
                slot.kind = FS.isDir(mode) ? OPFSFS.KIND_DIR : OPFSFS.KIND_FILE;
                var node;
                try {
                    node = OPFSFS.createNode(parent, name, mode, dev);
                    node.slot = slot;
                    slot.size = 0;
                    OPFSFS.io(() => slot.handle.truncate(OPFSFS.HEADER));
                    OPFSFS.saveNode(node);
                } catch (e) {
                    if (node) {
                        FS.hashRemoveNode(node);
                        delete parent.contents[name];
                    }
                    slot.kind = OPFSFS.KIND_FREE;
                    pool.free.unshift(slot);
                    throw e;
                }
                parent.timestamp = node.timestamp;
                return node;
            },
            rename(oldNode, newDir, newName) {
                var target = newDir.contents[newName];
                if (target === oldNode) return;
                if (target && FS.isDir(target.mode)) {
                    for (var k in target.contents) throw new FS.ErrnoError({{{ cDefs.ENOTEMPTY }}});
                }
                var oldParent = oldNode.parent;
                var oldName = oldNode.name;
                delete oldParent.contents[oldName];
                // FS.rename sets node.parent after this returns; the header
                // needs it now.
                oldNode.name = newName;
                oldNode.parent = newDir;
                try {
                    OPFSFS.saveNode(oldNode);
                } catch (e) {
                    oldNode.name = oldName;
                    oldNode.parent = oldParent;
                    oldParent.contents[oldName] = oldNode;
                    throw e;
                }
                if (target) {
                    FS.hashRemoveNode(target);
                    OPFSFS.release(target);
                }
                newDir.contents[newName] = oldNode;
                oldParent.timestamp = newDir.timestamp = Date.now();
            },
            unlink(parent, name) {
                var node = parent.contents[name];
                delete parent.contents[name];
                parent.timestamp = Date.now();
                OPFSFS.release(node);
            },
            rmdir(parent, name) {
                var node = parent.contents[name];
                for (var k in node.contents) throw new FS.ErrnoError({{{ cDefs.ENOTEMPTY }}});
                delete parent.contents[name];
                parent.timestamp = Date.now();
                OPFSFS.freeSlot(node.pool, node.slot);
                node.slot = null;
            },
            readdir(node) {
                return ['.', '..', ...Object.keys(node.contents)];
            },
            symlink(parent, newName, oldPath) {
                throw new FS.ErrnoError({{{ cDefs.EPERM }}});
            },
            readlink(node) {
                throw new FS.ErrnoError({{{ cDefs.EINVAL }}});
            },
        },

        /*
         * A file gone from its directory. Its slot is freed now, or -- while
         * a stream still has it open, as POSIX keeps an unlinked file's
         * bytes for whoever holds it -- at the last close.
         */
        release(node) {
            if (FS.isDir(node.mode)) {
                OPFSFS.freeSlot(node.pool, node.slot);
                node.slot = null;
            } else if (node.opened > 0) {
                // Free on disk now, so a crash before the close does not
                // bring the name back; the bytes stay until the close.
                node.unlinked = true;
                node.slot.kind = OPFSFS.KIND_FREE;
                OPFSFS.writeHeader(node.pool, node.slot);
            } else {
                OPFSFS.freeSlot(node.pool, node.slot);
            }
        },

        dir_stream_ops: {
            llseek(stream, offset, whence) {
                var position = offset;
                if (whence === {{{ cDefs.SEEK_CUR }}}) position += stream.position;
                if (position < 0) throw new FS.ErrnoError({{{ cDefs.EINVAL }}});
                return position;
            },
            // A directory's fsync makes its entries durable, and an entry
            // here is its slot's header: whatever is unflushed goes.
            fsync(stream) {
                OPFSFS.flushAll(stream.node.pool);
                return 0;
            },
        },

        stream_ops: {
            open(stream) {
                stream.node.opened++;
            },
            close(stream) {
                var node = stream.node;
                node.opened--;
                if (node.unlinked && node.opened === 0) {
                    node.unlinked = false;
                    OPFSFS.freeSlot(node.pool, node.slot);
                }
            },
            dup(stream) {
                stream.node.opened++;
            },
            read(stream, buffer, offset, length, position) {
                var slot = stream.node.slot;
                if (position >= slot.size || length === 0) return 0;
                var n = Math.min(length, slot.size - position);
                return OPFSFS.io(() => slot.handle.read(buffer.subarray(offset, offset + n), { at: OPFSFS.HEADER + position }));
            },
            write(stream, buffer, offset, length, position, canOwn) {
                if (!length) return 0;
                var node = stream.node;
                var slot = node.slot;
                var n = OPFSFS.io(() => slot.handle.write(buffer.subarray(offset, offset + length), { at: OPFSFS.HEADER + position }));
                if (position + n > slot.size) slot.size = position + n;
                slot.dirty = true;
                node.timestamp = Date.now();
                return n;
            },
            llseek(stream, offset, whence) {
                var position = offset;
                if (whence === {{{ cDefs.SEEK_CUR }}}) position += stream.position;
                else if (whence === {{{ cDefs.SEEK_END }}}) position += stream.node.slot.size;
                if (position < 0) throw new FS.ErrnoError({{{ cDefs.EINVAL }}});
                return position;
            },
            allocate(stream, offset, length) {
                var slot = stream.node.slot;
                if (offset + length > slot.size) {
                    OPFSFS.io(() => slot.handle.truncate(OPFSFS.HEADER + offset + length));
                    slot.size = offset + length;
                    slot.dirty = true;
                }
            },
            // A copy, as NODEFS maps: MAP_SHARED is written back by msync
            // and at munmap. SQLite maps its -shm this way, one mapping
            // per file within the process, which is all a copy has to hold.
            mmap(stream, length, position, prot, flags) {
                var ptr = mmapAlloc(length);
                if (!ptr) throw new FS.ErrnoError({{{ cDefs.ENOMEM }}});
                OPFSFS.stream_ops.read(stream, HEAP8, ptr, length, position);
                return { ptr, allocated: true };
            },
            msync(stream, buffer, offset, length, mmapFlags) {
                OPFSFS.stream_ops.write(stream, buffer, 0, length, offset, false);
                return 0;
            },
            /*
             * SQLite's xSync. The mtime goes into the header only here and
             * at a rename or a chmod, not on every write: it is a stat
             * nobody here depends on, and a header write per page would
             * double the writes.
             */
            fsync(stream) {
                var node = stream.node;
                var slot = node.slot;
                if (slot.mtime !== node.timestamp) OPFSFS.saveNode(node);
                OPFSFS.io(() => slot.handle.flush());
                slot.dirty = false;
                // And the directories it is in, if their headers are new:
                // a file whose directory is not on disk would come back as
                // an orphan.
                for (var p = node.parent; p !== node.pool.root; p = p.parent) {
                    if (p.slot && p.slot.dirty) {
                        OPFSFS.io(() => p.slot.handle.flush());
                        p.slot.dirty = false;
                    }
                }
                return 0;
            },
        },
    },
});
