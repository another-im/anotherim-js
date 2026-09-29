/*
 * The spike, in a real Web Worker.
 *
 * Node proves the mechanism; this proves it where it has to work. The one
 * thing a Worker adds is the thing that matters: if Asyncify did not really
 * hand the thread back, this worker could not answer a `postMessage` while
 * `vwait` was running -- and answering one is the last check below.
 */
import createSpike from '../build/spike.mjs';

const say = (line) => postMessage({ type: 'log', line });
const result = (name, ok, detail = '') => postMessage({ type: 'check', name, ok, detail });

// The C side reports through this, and drains messages from this queue. It
// cannot be a postMessage handler calling into wasm: the interpreter is
// suspended mid-Asyncify while it waits, and a call into it never arrives.
globalThis.spikeReport = say;
globalThis.spikeQueue = [];

self.onmessage = (ev) => {
    globalThis.spikeQueue.push(String(ev.data));
};

const Module = await createSpike();
const call = (fn, types = [], args = []) => Module.ccall(fn, 'number', types, args);
const callAsync = (fn, types = [], args = []) =>
    Module.ccall(fn, 'number', types, args, { async: true });

result('interpreter created', call('spike_init') === 0);

call('spike_eval', ['string'], ['expr {6*7}']);

// A heartbeat on the worker's own event loop. If the thread were blocked by
// `vwait`, none of these would run.
let beats = 0;
const beat = setInterval(() => beats++, 10);

const t0 = Date.now();
const rc = await callAsync('spike_after_vwait', ['number'], [300]);
const elapsed = Date.now() - t0;

result('after + vwait', rc === 0, `${elapsed}ms`);
result('worker event loop kept running', beats >= 10, `${beats} interval ticks during vwait`);

// Now the shape the daemon's `main` ends in, stopped by a message from the page.
beats = 0;
postMessage({ type: 'ready-for-stop' });
const foreverRc = await callAsync('spike_forever');
clearInterval(beat);

result('vwait forever left by a postMessage', foreverRc === 0, `${beats} ticks while waiting`);
postMessage({ type: 'done' });
