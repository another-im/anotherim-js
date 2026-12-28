// boot.html's script. Framed by our site alone (the server's frame-ancestors),
// so what its parent says is ours. src/state/xdc-origin.ts is the other end.
(function () {
    'use strict';
    if (parent === window) return;
    var say = function (m) {
        parent.postMessage(m, '*');
    };
    var worker = function () {
        return navigator.serviceWorker.register('sw.js', { scope: '/', updateViaCache: 'none' }).then(function () {
            return navigator.serviceWorker.ready;
        });
    };
    var key = function (name) {
        return '/' + name.split('/').map(encodeURIComponent).join('/');
    };
    // Cookies are of the host all apps share: none is left of one opening for the next, as far as this page sees them.
    var noCookies = function () {
        var names = document.cookie.split(';').map(function (c) {
            return c.split('=')[0].trim();
        });
        var host = location.hostname.split('.');
        var domains = host.map(function (_, i) {
            return '; domain=' + host.slice(i).join('.');
        });
        names.forEach(function (n) {
            domains.concat('').forEach(function (d) {
                ['/', '/xdc-app', '/xdc-app/', location.pathname].forEach(function (p) {
                    ['', '; SameSite=None; Secure', '; SameSite=None; Secure; Partitioned'].forEach(function (a) {
                        document.cookie = n + '=; max-age=0; path=' + p + d + a;
                    });
                });
            });
        });
    };
    // The app's files and nothing else in the cache. Whether what the page kept is here now.
    var install = function (d, site) {
        noCookies();
        return worker()
            .then(function () {
                return caches.open('xdc');
            })
            .then(function (cache) {
                var names = {};
                var puts = d.files.map(function (f) {
                    names[key(f.name)] = true;
                    return cache.put(key(f.name), new Response(f.bytes, { headers: { 'Content-Type': f.mime } }));
                });
                names['/xdc-app/site'] = true;
                puts.push(cache.put('/xdc-app/site', new Response(site)));
                return Promise.all(puts)
                    .then(function () {
                        return cache.keys();
                    })
                    .then(function (all) {
                        return Promise.all(
                            all.map(function (r) {
                                return names[new URL(r.url).pathname] ? null : cache.delete(r);
                            }),
                        );
                    });
            })
            .then(function () {
                // What the app kept while the page stood in for its storage, once.
                if (!d.storage || localStorage.length !== 0) return false;
                Object.keys(d.storage).forEach(function (k) {
                    localStorage.setItem(k, d.storage[k]);
                });
                return true;
            });
    };
    var forget = function () {
        noCookies();
        localStorage.clear();
        sessionStorage.clear();
        var dbs = indexedDB.databases ? indexedDB.databases() : Promise.resolve([]);
        return dbs
            .then(function (list) {
                return Promise.all(
                    list.map(function (db) {
                        return new Promise(function (resolve, reject) {
                            var r = indexedDB.deleteDatabase(db.name);
                            r.onsuccess = resolve;
                            // Still open in the app's frame: it goes once that is closed.
                            r.onerror = function () {
                                reject(new Error('a database was not deleted'));
                            };
                        });
                    }),
                );
            })
            .then(function () {
                return caches.keys();
            })
            .then(function (names) {
                return Promise.all(
                    names.map(function (n) {
                        return caches.delete(n);
                    }),
                );
            })
            .then(function () {
                return navigator.serviceWorker.getRegistrations();
            })
            .then(function (regs) {
                return Promise.all(
                    regs.map(function (r) {
                        return r.unregister();
                    }),
                );
            });
    };
    addEventListener('message', function (ev) {
        var d = ev.data;
        if (ev.source !== parent || !d || typeof d !== 'object') return;
        var work = { check: worker, install: install, forget: forget }[d.xdcBoot];
        if (!work) return;
        Promise.resolve()
            .then(function () {
                return work(d, ev.origin);
            })
            .then(
                function (moved) {
                    say({ xdcBoot: 'done', moved: moved === true });
                },
                function (e) {
                    say({ xdcBoot: 'failed', error: String((e && e.message) || e) });
                },
            );
    });
    say({ xdcBoot: 'ready' });
})();
