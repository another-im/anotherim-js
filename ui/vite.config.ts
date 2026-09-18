import { defineConfig, type Plugin } from 'vitest/config';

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

// No framework plugin: lit is plain web components and esbuild compiles the
// decorators straight from tsconfig.
export default defineConfig({
    plugins: [mockUploadHost()],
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
