import { defineConfig, type Plugin } from 'vitest/config';
import { build as esbuild } from 'esbuild';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { extname, join, resolve, sep } from 'node:path';

/**
 * The service worker (`src/push/sw.ts`), bundled on its own into `sw.js` at
 * the root of the output.
 *
 * Not a rollup entry: rollup would hash its name (a worker's URL must stay
 * the same from one release to the next, or the old worker is never
 * replaced), and would split what it shares with the page into a chunk it
 * imports, which a classic worker cannot. esbuild -- the one vite already
 * brings -- makes one self-contained script. The build id goes in as
 * `__BUILD_ID__`, so each release names its own cache and drops the last.
 *
 * In `make dev` the same bundle is served at /sw.js from memory.
 */
function serviceWorkerPlugin(): Plugin {
    const entry = resolve(__dirname, 'src/push/sw.ts');
    const bundle = async (id: string) => {
        const out = await esbuild({
            entryPoints: [entry],
            bundle: true,
            write: false,
            format: 'iife',
            target: 'es2022',
            minify: id !== 'dev',
            sourcemap: id === 'dev' ? 'inline' : false,
            define: { __BUILD_ID__: JSON.stringify(id) },
            logLevel: 'silent',
        });
        return out.outputFiles[0]!.text;
    };
    let outDir = 'dist';
    return {
        name: 'anotherim-service-worker',
        configResolved(config) {
            outDir = resolve(config.root, config.build.outDir);
        },
        configureServer(server) {
            server.middlewares.use('/sw.js', (_req, res) => {
                bundle('dev')
                    .then((code) => {
                        res.setHeader('Content-Type', 'text/javascript');
                        res.setHeader('Service-Worker-Allowed', '/');
                        res.end(code);
                    })
                    .catch((err: unknown) => {
                        res.statusCode = 500;
                        res.end(String(err));
                    });
            });
        },
        async closeBundle() {
            if (this.meta.watchMode) return;
            // The cache-bust is the build's moment, or SOURCE_DATE_EPOCH when a
            // packaged build sets it, so one commit gives one sw.js.
            const sde = Number(process.env.SOURCE_DATE_EPOCH);
            const stamp = Number.isFinite(sde) && sde > 0 ? sde * 1000 : Date.now();
            await writeFile(join(outDir, 'sw.js'), await bundle(stamp.toString(36)));
        },
    };
}

/**
 * An upload host for `make dev`, and nothing else.
 *
 * The browser does its own XEP-0363 PUT (see `state/uploads.ts`), so the mock
 * *backend* cannot stand in for it: the upload component is not the backend,
 * and `MockTransport` answering a PUT would be a stand-in pretending to be a
 * part of the system it is not standing in for. What it can do is point its
 * slot somewhere, and in dev that is here -- twenty lines that keep what was
 * PUT in memory and serve it back, so attaching a file in `make dev` behaves
 * the way it does against a real server.
 *
 * Dev only. `apply: 'serve'` keeps it out of every build.
 */
function mockUploadHost(): Plugin {
    const files = new Map<string, { type: string; body: Buffer }>();
    return {
        name: 'anotherim-mock-upload',
        apply: 'serve',
        configureServer(server) {
            server.middlewares.use('/mock-upload/', (req, res, next) => {
                const key = (req.url ?? '').split('?')[0] ?? '';
                if (req.method === 'PUT') {
                    const chunks: Buffer[] = [];
                    req.on('data', (c: Buffer) => chunks.push(c));
                    req.on('end', () => {
                        files.set(key, {
                            type: String(req.headers['content-type'] ?? 'application/octet-stream'),
                            body: Buffer.concat(chunks),
                        });
                        res.statusCode = 201;
                        res.end();
                    });
                    return;
                }
                const hit = req.method === 'GET' ? files.get(key) : undefined;
                if (!hit) {
                    next();
                    return;
                }
                res.setHeader('Content-Type', hit.type);
                res.setHeader('Content-Length', String(hit.body.length));
                res.end(hit.body);
            });
        },
    };
}

/**
 * A broker for `make dev`, and nothing else: the two endpoints of the SSO
 * contract at `/mock-sso/`, which the dev default of `src/edition.ts` points
 * at. The organisation sign-in is a page round trip -- the tab
 * leaves for the broker and comes back to itself -- so the stand-in has to be
 * an HTTP server the tab can leave for, not a handler in the mock backend;
 * `src/protocol/mock/sso-broker.ts` says why at more length. Dev only, like
 * the upload host.
 */
function mockSsoBroker(): Plugin {
    return {
        name: 'anotherim-mock-sso',
        apply: 'serve',
        async configureServer(server) {
            // Loaded here rather than imported at the top, so a build never
            // evaluates the mock's fixtures.
            const { MockBroker } = await import('./src/protocol/mock/sso-broker.js');
            const broker = new MockBroker();
            server.middlewares.use('/mock-sso', (req, res, next) => {
                const url = new URL(req.url ?? '/', 'http://dev.invalid');
                const chunks: Buffer[] = [];
                req.on('data', (c: Buffer) => chunks.push(c));
                req.on('end', () => {
                    broker
                        .handle(req.method ?? 'GET', url.pathname, url.searchParams, Buffer.concat(chunks).toString('utf8'))
                        .then((reply) => {
                            if (!reply) {
                                next();
                                return;
                            }
                            res.statusCode = reply.status;
                            res.setHeader('Content-Type', reply.type);
                            res.setHeader('Cache-Control', 'no-store');
                            res.end(reply.body);
                        })
                        .catch((err: unknown) => {
                            res.statusCode = 500;
                            res.end(String(err));
                        });
                });
            });
        },
    };
}

// No framework plugin: lit is plain web components and esbuild compiles the
// decorators straight from tsconfig.
/*
 * MODULES= (VITE_MODULES): the optional feature areas this build carries, a
 * comma list out of ALL_MODULES (src/edition.ts keeps the same list). Unset,
 * empty or `all` is every module. Each becomes a literal `__MODULE_<NAME>__`
 * boolean, so `if (__MODULE_LOCK__) await import('./app-lock.js')` is either
 * the import or nothing, and the bundle has no app lock in it when it is off.
 * The tests run with every module unless VITE_MODULES says otherwise.
 */
const ALL_MODULES = ['calls', 'transports', 'threads', 'stickers', 'backup', 'lock'];
const DEFAULT_MODULES = ALL_MODULES;
function moduleDefines(value: string | undefined): Record<string, string> {
    const text = (value ?? (process.env.VITEST ? 'all' : '')).trim();
    const wanted = !text
        ? DEFAULT_MODULES
        : text.toLowerCase() === 'all'
          ? ALL_MODULES
          : text
                .split(',')
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean);
    const out: Record<string, string> = {};
    for (const name of ALL_MODULES) out[`__MODULE_${name.toUpperCase()}__`] = wanted.includes(name) ? 'true' : 'false';
    return out;
}

/**
 * `make dev` with the real backend (VITE_BACKEND=worker): the wasm worker
 * served beside the page, and rebuilt when its sources change. Nothing but
 * what vite already is -- its server, its file watcher, its reload -- and
 * node; every path and the rebuild command come from the Makefile's
 * environment, so the config names none of them:
 *
 *   DEV_WORKER_DIRS  the directories `/tacky/<file>` is served from, in
 *                    order (the worker's web/ scripts, then its build/ output)
 *   DEV_WATCH        what the backend is built from (libtacky's sources, the
 *                    worker's own); a change there runs
 *   DEV_REBUILD      (`make worker-host`, incremental) and reloads the page
 *                    once it succeeds. A change under the first of
 *                    DEV_WORKER_DIRS only reloads: those scripts are served
 *                    as they are.
 *   DEV_POLL=1       polling instead of inotify, for a bind mount that drops
 *                    events (a container engine in a VM).
 *
 * A change to the UI is vite's own business (hot update, or a reload), and a
 * change to this file restarts the server.
 */
function devBackend(): Plugin {
    const dirs = (process.env.DEV_WORKER_DIRS ?? '').split(/\s+/).filter(Boolean);
    const watch = (process.env.DEV_WATCH ?? '').split(/\s+/).filter(Boolean);
    const rebuild = process.env.DEV_REBUILD ?? '';
    const types: Record<string, string> = {
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.wasm': 'application/wasm',
        '.data': 'application/octet-stream',
    };
    return {
        name: 'anotherim-dev-backend',
        apply: 'serve',
        configureServer(server) {
            if (!dirs.length) return;
            const prefix = `${server.config.base.replace(/\/?$/, '/')}tacky/`;
            server.middlewares.use((req, res, next) => {
                const path = (req.url ?? '').split('?')[0]!;
                if (!path.startsWith(prefix)) return next();
                const name = path.slice(prefix.length);
                if (!name || name.includes('/') || name.includes('..')) return next();
                const file = dirs.map((d) => join(d, name)).find((f) => existsSync(f) && statSync(f).isFile());
                if (!file) return next();
                res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
                // A wasm module cached across a rebuild is the classic way to
                // debug yesterday's backend.
                res.setHeader('Cache-Control', 'no-store');
                createReadStream(file).pipe(res);
            });
            if (!watch.length) return;
            const scriptsDir = dirs[0]!;
            const under = (file: string, dir: string) => file === dir || file.startsWith(dir.endsWith(sep) ? dir : dir + sep);
            let running = false;
            let again = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const reload = () => server.ws.send({ type: 'full-reload', path: '*' });
            const build = () => {
                if (running) {
                    again = true;
                    return;
                }
                running = true;
                server.config.logger.info('backend sources changed: rebuilding the worker', { timestamp: true });
                const child = spawn('sh', ['-c', rebuild], { stdio: 'inherit' });
                child.on('exit', (code) => {
                    running = false;
                    if (again) {
                        again = false;
                        build();
                        return;
                    }
                    if (code === 0) {
                        server.config.logger.info('worker rebuilt: reloading', { timestamp: true });
                        reload();
                    } else {
                        server.config.logger.error(`worker rebuild failed (exit ${code}); the page keeps the last build`, {
                            timestamp: true,
                        });
                    }
                });
            };
            let needsBuild = false;
            server.watcher.add([...watch, scriptsDir]);
            // What a build writes is not a source: objects, archives, the wasm
            // and whatever lands in a build tree.
            const output = /(^|[\\/])(_?build|target|node_modules)[\\/]|\.(o|a|so|d|wasm|data|mjs|stamp)$/;
            server.watcher.on('all', (_event, file) => {
                const changed = resolve(file);
                if (output.test(changed) && !under(changed, scriptsDir)) return;
                if (under(changed, scriptsDir)) {
                    // Served as they are; a rebuild would change nothing.
                } else if (watch.some((w) => under(changed, resolve(w)))) {
                    if (!rebuild) return;
                    needsBuild = true;
                } else {
                    return;
                }
                clearTimeout(timer);
                timer = setTimeout(() => {
                    if (needsBuild) {
                        needsBuild = false;
                        build();
                    } else {
                        server.config.logger.info('worker scripts changed: reloading', { timestamp: true });
                        reload();
                    }
                }, 300);
            });
        },
    };
}

export default defineConfig({
    // Relative, so the same build serves at the root of a host and under a
    // path such as the rig's /app (index.html, the manifest and the worker
    // URL are all written relative to the page already).
    base: './',
    // The About card's version is package.json's, read here rather than
    // imported, so the page carries the number without bundling the file.
    define: {
        __APP_VERSION__: JSON.stringify(
            (JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }).version,
        ),
        ...moduleDefines(process.env.VITE_MODULES),
    },
    plugins: [mockUploadHost(), mockSsoBroker(), serviceWorkerPlugin(), devBackend()],
    server: {
        watch: process.env.DEV_POLL ? { usePolling: true, interval: 300 } : {},
    },
    build: {
        target: 'es2022',
        // The Tcl-under-Emscripten worker (plan stage 5) is loaded with
        // `new Worker(url, {type: 'module'})`, so worker chunks must stay ESM.
        sourcemap: true,
    },
    worker: {
        format: 'es',
    },
    test: {
        // Node for the protocol tests, a DOM for anything that renders; the
        // per-file `@vitest-environment` comment picks the second.
        environment: 'node',
        include: ['test/**/*.test.ts'],
    },
});
