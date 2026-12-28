import { defineConfig, type Plugin } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { build as esbuild } from 'esbuild';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { extname, join, resolve, sep } from 'node:path';
import { XDC_FRAME_CSP } from './src/protocol/webxdc.js';
import { XDC_BOOT_CSP, XDC_RELAY_CSP } from './src/protocol/xdc-origin.js';
import { mockWebFrameHtml, mockWebFrameJs } from './src/protocol/web-frame-mock.js';

/**
 * The syntax every bundle is built to -- the page's chunks, the worker
 * chunks and sw.js alike -- and the floor the page probes for before it
 * loads them (public/boot-probe.js is written in exactly this syntax, and
 * must be kept in step; test/boot-guard.test.ts checks the two agree).
 *
 * ES2020: optional chaining and nullish coalescing stay; class fields,
 * static blocks, private names and logical assignment are lowered. That is
 * Chromium 80, Firefox 74 and Safari 13.1 for the syntax, so Android 11's
 * stock System WebView (83) runs the app, where the ES2022 build (class
 * static blocks: Chromium 94) left it a white page (forge #2). The
 * lowering costs about 2% of the bundle.
 */
const BUILD_TARGET = 'es2020';

/**
 * `make dev` serves a browser tab's OAuth callback at /oauth/callback, as
 * the web image's nginx and tools/serve.py do: the file is
 * public/oauth/callback.html, and the redirect the servers allow names the
 * path without its extension (state/oauth-signin.ts POPUP_CALLBACK_PATH).
 */
function oauthCallback(): Plugin {
    return {
        name: 'anotherim-oauth-callback',
        apply: 'serve',
        configureServer(server) {
            server.middlewares.use((req, _res, next) => {
                const [path, query] = (req.url ?? '').split('?', 2);
                if (path === '/oauth/callback') req.url = `/oauth/callback.html${query ? `?${query}` : ''}`;
                next();
            });
        },
    };
}

/**
 * A conference link's path (src/state/guest-link.ts): `/m/ROOM/TOKEN` to the
 * root with `#xmpp:ROOM?join;password=TOKEN`, the landing pages `/m/` and
 * `/i/` (the link in their fragment, which the browser keeps across the
 * redirect) to the root, `/m/TOKEN` (no room in it) to `#m/TOKEN` for the app
 * to say so, anything else under them to the root; null for any other path. The same rule as the web
 * image's nginx and tools/serve.py.
 */
export function guestRedirect(path: string): string | null {
    // The room and the token by a strict class: nothing but these reaches the Location header.
    const short = /^(.*?)\/m\/([A-Za-z0-9._~-]+(?:@|%40)[A-Za-z0-9.-]+)\/([A-Za-z0-9._~-]+)\/?$/.exec(path);
    if (short) return `${short[1]}/#xmpp:${short[2]!.replace('%40', '@')}?join;password=${short[3]}`;
    const bare = /^(.*?)\/m\/([A-Za-z0-9._~-]+)\/?$/.exec(path);
    if (bare) return `${bare[1]}/#m/${bare[2]}`;
    const landing = /^(.*?)\/[mi](?:\/.*)?$/.exec(path);
    return landing ? `${landing[1]}/` : null;
}

/** `make dev` sends a conference link's path where the web servers do (`guestRedirect`). */
function guestLinks(): Plugin {
    return {
        name: 'anotherim-guest-links',
        apply: 'serve',
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const to = guestRedirect((req.url ?? '').split('?', 1)[0]!);
                if (to === null) return next();
                res.statusCode = 302;
                res.setHeader('Location', to);
                res.end();
            });
        },
    };
}

/**
 * A webxdc app's frame in a browser tab (public/xdc-frame.html,
 * docs/webxdc.md): `make dev` serves it with the policy of its own the web
 * image's nginx and tools/serve.py give it (protocol/webxdc.ts XDC_FRAME_CSP);
 * so too an app's own origin, http://<name>.apps.localhost, and its relay page.
 */
function xdcFrame(): Plugin {
    return {
        name: 'anotherim-xdc-frame',
        apply: 'serve',
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const path = (req.url ?? '').split(/[?#]/, 1)[0]!;
                if (/^[^:]+\.apps\.localhost(:|$)/.test(req.headers.host ?? '')) {
                    // An app's own origin (tools/serve.py): the loader's three files.
                    const type = { '/xdc-app/boot.html': 'text/html', '/xdc-app/boot.js': 'text/javascript', '/xdc-app/sw.js': 'text/javascript' }[path];
                    res.setHeader('Content-Security-Policy', `${XDC_BOOT_CSP}http://localhost:* http://127.0.0.1:*`);
                    res.setHeader('Service-Worker-Allowed', '/');
                    if (type) res.setHeader('Content-Type', type);
                    else res.statusCode = 404;
                    res.end(type ? readFileSync(resolve(__dirname, `public${path}`)) : '');
                    return;
                }
                const csp = path.endsWith('/xdc-frame.html') ? XDC_FRAME_CSP : path.endsWith('/xdc-relay.html') ? XDC_RELAY_CSP.replace('https:', 'https: http://*.localhost:*') : '';
                if (csp) {
                    res.setHeader('Content-Security-Policy', csp);
                    res.setHeader('Referrer-Policy', 'no-referrer');
                }
                next();
            });
        },
    };
}

/**
 * The mock's demo web app (src/protocol/mock/webapps.ts, docs/webapps.md):
 * `make dev` serves test/fixtures/mock-miniapp.html at /mock-miniapp.html,
 * and the mock build (VITE_MOCK=1) carries it there; the mock answers it on
 * the server's other loopback name, an origin of its own. public/web-frame.html
 * and .js frame https alone; these two builds get the copy that also frames
 * loopback http (src/protocol/web-frame-mock.ts). A release build carries
 * neither the demo nor that copy.
 */
function mockMiniApp(): Plugin {
    const page = resolve(__dirname, 'test/fixtures/mock-miniapp.html');
    const mock = process.env.VITE_MOCK === '1';
    const relayHtml = resolve(__dirname, 'public/web-frame.html');
    const relayJs = resolve(__dirname, 'public/web-frame.js');
    let outDir = '';
    return {
        name: 'anotherim-mock-miniapp',
        configResolved(c) {
            outDir = resolve(c.root, c.build.outDir);
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const path = (req.url ?? '').split(/[?#]/, 1)[0];
                // The relay page as the mock build has it: its demo app on loopback http too.
                if (path === '/web-frame.html' || path === '/web-frame.js') {
                    const html = path.endsWith('.html');
                    res.setHeader('Content-Type', html ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8');
                    res.end(html ? mockWebFrameHtml(readFileSync(relayHtml, 'utf8')) : mockWebFrameJs(readFileSync(relayJs, 'utf8')));
                    return;
                }
                if (path !== '/mock-miniapp.html') return next();
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(readFileSync(page));
            });
        },
        generateBundle() {
            if (mock) this.emitFile({ type: 'asset', fileName: 'mock-miniapp.html', source: readFileSync(page, 'utf8') });
        },
        // After public/ is copied: the mock build's relay page replaces the release's.
        closeBundle() {
            if (!mock || !outDir) return;
            writeFileSync(join(outDir, 'web-frame.html'), mockWebFrameHtml(readFileSync(relayHtml, 'utf8')));
            writeFileSync(join(outDir, 'web-frame.js'), mockWebFrameJs(readFileSync(relayJs, 'utf8')));
        },
    };
}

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
            target: BUILD_TARGET,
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
 * contract at `/mock-sso/`, which the dev default of `src/build-config.ts` points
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

/**
 * The source maps beside the build, not in it: `<outDir>.maps/` (ui/dist.maps
 * for ui/dist), the same tree of names, emptied by each build as the output
 * is. Tauri embeds every file under its frontendDist in the binary
 * (tauri-codegen's embedded_assets.rs walks the whole directory), so the
 * maps in ui/dist were 1.7 MB of each apk, AppImage, Flatpak and exe that
 * nothing ever reads -- 60 % of the embedded UI (tools/perf/bundle-size.mjs,
 * the performance pass of 2026-11-02: "please all the attention on
 * optimization and speed") -- and dist/web served them to anyone who asked.
 * A reported stack trace is read against the copy beside the build, as
 * before. The mock build keeps its maps in place: it is never shipped, and
 * tools/bench-catchup-webkit.py reads them there.
 */
function mapsBeside(): Plugin {
    let outDir = 'dist';
    return {
        name: 'anotherim-maps-beside',
        apply: 'build',
        configResolved(config) {
            outDir = resolve(config.root, config.build.outDir);
        },
        async writeBundle() {
            if (process.env.VITE_MOCK || this.meta.watchMode) return;
            const maps = `${outDir}.maps`;
            await rm(maps, { recursive: true, force: true });
            const move = async (dir: string): Promise<void> => {
                for (const entry of await readdir(join(outDir, dir), { withFileTypes: true })) {
                    const rel = join(dir, entry.name);
                    if (entry.isDirectory()) {
                        await move(rel);
                    } else if (entry.name.endsWith('.map')) {
                        await mkdir(join(maps, dir), { recursive: true });
                        await rename(join(outDir, rel), join(maps, rel));
                    }
                }
            };
            await move('');
        },
    };
}

// No framework plugin: lit is plain web components and esbuild compiles the
// decorators straight from tsconfig.
/*
 * MODULES= (VITE_MODULES): the optional feature areas this build carries, a
 * comma list out of OPTIONAL_MODULES, the one list of them (src/build-config.ts's
 * `modules` mirrors the defines for the views). Unset, empty or `all` is
 * every module. Each becomes a literal `__MODULE_<NAME>__` boolean, so `if
 * (__MODULE_CALLS__) ...` is either the code or nothing, and the bundle has
 * no calls in it when it is off; and each module that is on is one
 * static import in the two virtual modules below. The tests run with every
 * module unless VITE_MODULES says otherwise.
 *
 * In the order the modules register (menu entries, sheet kinds, shortcuts),
 * which is the order views/features.ts imported them in: `views` is the
 * module's file under src/ where it has one of its own, `mock` its handlers
 * for the in-page mock backend where it has any.
 */
const OPTIONAL_MODULES: ReadonlyArray<{ name: string; views?: string; mock?: string }> = [
    { name: 'backup', views: 'views/backup-sheet.ts' },
    // Add contact's and Service discovery's gateways (`modules.transports`): no file of its own.
    { name: 'transports' },
    { name: 'calls', views: 'views/calls.ts', mock: 'protocol/mock/calls.ts' },
    { name: 'threads', views: 'views/threads.ts' },
];
const ALL_MODULES = OPTIONAL_MODULES.map((m) => m.name);
function wantedModules(value: string | undefined): string[] {
    const text = (value ?? (process.env.VITEST ? 'all' : '')).trim();
    return !text || text.toLowerCase() === 'all'
        ? ALL_MODULES
        : text
              .split(',')
              .map((s) => s.trim().toLowerCase())
              .filter(Boolean);
}
function moduleDefines(value: string | undefined): Record<string, string> {
    const wanted = wantedModules(value);
    const out: Record<string, string> = {};
    for (const name of ALL_MODULES) out[`__MODULE_${name.toUpperCase()}__`] = wanted.includes(name) ? 'true' : 'false';
    return out;
}

/**
 * The optional modules' imports: `virtual:optional-modules`, a static
 * side-effect import of each module that is on, which views/features.ts
 * imports where it had one `if (__MODULE_<NAME>__) await import(...)` line
 * per module; and `virtual:optional-mocks`, the same for their mock
 * handlers (protocol/mock/features.ts). Static imports, so the graph is
 * complete before anything that imports features.ts goes on, exactly as the
 * awaited dynamic imports gave -- and no top-level await, which is ES2022
 * syntax (Chromium 89) that esbuild cannot lower and the ES2020 build
 * (BUILD_TARGET) refuses. A module that is off is not named at all, so the
 * bundle carries nothing of it, as the dead branch gave. The tests get every
 * module, as the defines do.
 */
function optionalModules(value: string | undefined): Plugin {
    const wanted = wantedModules(value);
    const bodies: Record<string, string> = {
        'virtual:optional-modules': OPTIONAL_MODULES.filter((m) => m.views && wanted.includes(m.name))
            .map((m) => `import ${JSON.stringify(resolve(__dirname, 'src', m.views!))};`)
            .join('\n'),
        'virtual:optional-mocks': OPTIONAL_MODULES.filter((m) => m.mock && wanted.includes(m.name))
            .map((m) => `import ${JSON.stringify(resolve(__dirname, 'src', m.mock!))};`)
            .join('\n'),
    };
    return {
        name: 'anotherim-optional-modules',
        resolveId(id) {
            return id in bodies ? '\0' + id : null;
        },
        load(id) {
            const name = id.startsWith('\0') ? id.slice(1) : '';
            return name in bodies ? bodies[name] : null;
        },
    };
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

/**
 * What the About page says this build is, besides package.json's version:
 * the commit it was built from, the libtacky it embeds and when. Each comes
 * from the first of
 *
 *   - the environment: ANOTHER_IM_COMMIT, ANOTHER_IM_TACKY_VERSION and
 *     ANOTHER_IM_BUILD_DATE, which docker/run.sh works out on the host (git
 *     in the container cannot always see a worktree's or a submodule's git
 *     directory) and the Makefile for a build on the host, from the TACKY
 *     it builds;
 *   - ui/build-info.json, which flatpak/build.sh writes beside the tree it
 *     hands to flatpak-builder, whose sandbox has no .git;
 *   - git here, for a plain `npm run build`: this checkout, and the nested
 *     libtacky/ or TACKY_ROOT, whose own LibraryVersion and commit name it
 *     (`tackyVersion`, as tools/tacky-version.sh says it for the others);
 *
 * and "unknown" when none says. The date is SOURCE_DATE_EPOCH's where a
 * build sets it (every container build does, to the commit's time, so one
 * commit gives one bundle), else now.
 */
function buildInfo(): { commit: string; tacky: string; date: string } {
    let file: Record<string, string> = {};
    try {
        file = JSON.parse(readFileSync(resolve(__dirname, 'build-info.json'), 'utf8')) as Record<string, string>;
    } catch {
        // Only flatpak/build.sh writes one.
    }
    // Only a tree with its own .git: git -C in a libtacky/ that is not
    // checked out would describe this checkout instead.
    const git = (dir: string, ...args: string[]) => {
        if (!existsSync(join(dir, '.git'))) return '';
        try {
            return execFileSync('git', ['-C', dir, 'describe', ...args, '--long', '--always', '--dirty'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        } catch {
            return '';
        }
    };
    const root = resolve(__dirname, '..');
    const tackyDir = process.env.TACKY_ROOT ? resolve(root, process.env.TACKY_ROOT) : resolve(root, 'libtacky');
    const sde = Number(process.env.SOURCE_DATE_EPOCH);
    const when = new Date(Number.isFinite(sde) && sde > 0 ? sde * 1000 : Date.now());
    return {
        commit: process.env.ANOTHER_IM_COMMIT || file.commit || git(root) || 'unknown',
        tacky: process.env.ANOTHER_IM_TACKY_VERSION || file.tacky || tackyVersion(tackyDir, git(tackyDir, '--tags')),
        date: process.env.ANOTHER_IM_BUILD_DATE || file.date || when.toISOString().replace(/:\d\d\.\d+Z$/, 'Z').replace('T', ' '),
    };
}

/**
 * The libtacky line's value, as tools/tacky-version.sh gives it to every
 * other build path: the tree's own LibraryVersion (disco.tcl; the last
 * release until the next release commit) and the commit from its describe,
 * `-dirty` with it -- "1.2.14 (5b201e0b)". Without LibraryVersion, the
 * tag describe names; without git, the version alone.
 */
function tackyVersion(dir: string, describe: string): string {
    let version = '';
    // xmpp/discovery/ since 1.5-rc3, xmpp/modules/ before; in neither, no libtacky tree here: the describe alone.
    for (const at of ['discovery', 'modules']) {
        const file = join(dir, 'tacky/xmpp', at, 'disco.tcl');
        if (!version && existsSync(file)) version = /^namespace eval ::tacky \{ variable LibraryVersion ([^\s}]+) \}/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
    }
    const m = /^v?(.+)-\d+-g([0-9a-f]{7,}(?:-dirty)?)$/.exec(describe);
    const hash = m ? m[2]! : /^[0-9a-f]{7,}(-dirty)?$/.test(describe) ? describe : '';
    version ||= m?.[1] ?? '';
    if (version && hash) return `${version} (${hash})`;
    return version || (hash ? `(${hash})` : 'unknown');
}

const BUILD = buildInfo();

/**
 * The UI's own libraries as the build bundles them, `name version` each
 * (package.json's dependencies, the installed versions): the version foot's
 * app details.
 */
function uiLibraries(): string[] {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    return Object.keys(pkg.dependencies ?? {})
        .sort()
        .map((name) => {
            try {
                return `${name} ${(JSON.parse(readFileSync(resolve(__dirname, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version}`;
            } catch {
                return name;
            }
        });
}

export default defineConfig({
    // Relative, so the same build serves at the root of a host and under a
    // path such as the rig's /app (index.html, the manifest and the worker
    // URL are all written relative to the page already).
    base: './',
    // The About card's version is package.json's, read here rather than
    // imported, so the page carries the number without bundling the file --
    // whole, as the release, its files and its tag name it (since 1.5.0-beta1).
    define: {
        __APP_VERSION__: JSON.stringify((JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }).version),
        __APP_COMMIT__: JSON.stringify(BUILD.commit),
        __TACKY_VERSION__: JSON.stringify(BUILD.tacky),
        __BUILD_DATE__: JSON.stringify(BUILD.date),
        __UI_LIBRARIES__: JSON.stringify(uiLibraries()),
        ...moduleDefines(process.env.VITE_MODULES),
    },
    plugins: [optionalModules(process.env.VITE_MODULES), xdcFrame(), mockMiniApp(), mockUploadHost(), mockSsoBroker(), serviceWorkerPlugin(), devBackend(), oauthCallback(), guestLinks(), mapsBeside()],
    server: {
        watch: process.env.DEV_POLL ? { usePolling: true, interval: 300 } : {},
    },
    build: {
        target: BUILD_TARGET,
        // Maps to read a reported stack trace against, but no
        // sourceMappingURL in the chunks: the webview and a visitor's
        // browser never fetch them; mapsBeside() moves them out of the
        // output.
        sourcemap: 'hidden',
        // Two pages: the app, and the app host's chrome (apphost.html,
        // src/apphost/), which the shells open in an app's own window and
        // which shares nothing of the app's code but lit.
        rollupOptions: {
            input: {
                main: resolve(__dirname, 'index.html'),
                apphost: resolve(__dirname, 'apphost.html'),
            },
        },
    },
    // The Tcl-under-Emscripten worker is loaded with
    // `new Worker(url, {type: 'module'})`, so worker chunks must stay ESM.
    worker: {
        format: 'es',
    },
    test: {
        // Node for the protocol tests, a DOM for anything that renders; the
        // per-file `@vitest-environment` comment picks the second.
        environment: 'node',
        include: ['test/**/*.test.ts'],
        // The default theme is read as text (state/custom-theme.ts, `?raw`):
        // vitest gives every other stylesheet as nothing.
        css: { include: [/default-theme\.css/] },
        // A share of the machine, never all of it: other builds and timing tests run beside.
        maxWorkers: Math.min(8, Math.max(1, availableParallelism() - 1)),
        // A test's whole budget, not a race window: the tests wait for the
        // state they assert (vi.waitFor, bounded at 10 s) rather than for a
        // fixed time, and on a machine loaded several times over its cores a
        // test that takes 300 ms alone can take seconds. Five (vitest's
        // default) failed tests that were only slow; a hang still ends.
        testTimeout: 30_000,
        hookTimeout: 30_000,
    },
});
