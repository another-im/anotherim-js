#!/usr/bin/env python3
"""A link of a given speed and delay in front of a TCP service, for
tools/perf/first-picture: every connection through it shares one downlink
of RATE bytes a second (what the server sends, chunk by chunk, in the order
it came, as one access link carries it) and each byte arrives DELAY ms late,
both ways. The uplink is not limited, only late.

    throttle.py LISTEN_PORT TARGET_PORT RATE DELAY_MS

On 127.0.0.1 both. Ends on SIGTERM.
"""
import asyncio, signal, sys, time

listen, target, rate, delay = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]) / 1000
link_free = 0.0


async def pump(reader, writer, limited):
    global link_free
    queue: asyncio.Queue = asyncio.Queue()

    async def deliver():
        while True:
            due, data = await queue.get()
            if data is None:
                break
            wait = due - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            writer.write(data)
            await writer.drain()
        try:
            writer.close()
        except Exception:  # noqa: BLE001
            pass

    out = asyncio.create_task(deliver())
    try:
        while True:
            data = await reader.read(16384)
            if not data:
                break
            now = time.monotonic()
            if limited and rate > 0:
                start = max(now, link_free)
                link_free = start + len(data) / rate
                due = link_free + delay
            else:
                due = now + delay
            queue.put_nowait((due, data))
    except (ConnectionError, OSError):
        pass
    queue.put_nowait((0, None))
    await out


async def serve(creader, cwriter):
    try:
        sreader, swriter = await asyncio.open_connection('127.0.0.1', target)
    except OSError:
        cwriter.close()
        return
    await asyncio.gather(pump(creader, swriter, False), pump(sreader, cwriter, True), return_exceptions=True)


async def main():
    server = await asyncio.start_server(serve, '127.0.0.1', listen)
    stop = asyncio.Event()
    for s in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(s, stop.set)
    print(f'throttle: 127.0.0.1:{listen} -> {target}, {rate / 1e6:.2f} MB/s down, {delay * 1000:.0f} ms each way', flush=True)
    async with server:
        await stop.wait()


asyncio.run(main())
