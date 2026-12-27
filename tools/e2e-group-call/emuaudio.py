#!/usr/bin/env python3
"""emuaudio.py mic FILE.wav | rec SECONDS OUT.wav: the emulator's microphone fed from a file, for ever; what Android plays, recorded outside it.
Both by the emulator's own gRPC (port 8554), so neither the app nor Android knows of it."""
import sys, time, wave; sys.path.insert(0, "/opt/emupy")
import grpc, emulator_controller_pb2 as pb, emulator_controller_pb2_grpc as rpc
s = rpc.EmulatorControllerStub(grpc.insecure_channel("127.0.0.1:8554"))
F = pb.AudioFormat(samplingRate=48000, channels=pb.AudioFormat.Mono, format=pb.AudioFormat.AUD_FMT_S16)
if sys.argv[1] == "mic":
    w = wave.open(sys.argv[2]); a = w.readframes(w.getnframes()); k = 960 * 2
    def feed():
        i = 0
        while True:
            yield pb.AudioPacket(format=F, timestamp=int(time.time() * 1e6), audio=a[i:i + k]); i = (i + k) % len(a)
    while True:
        try: s.injectAudio(feed())
        except grpc.RpcError as e: print(time.strftime("%T"), e.code(), e.details(), flush=True)
        time.sleep(1)
else:
    T = float(sys.argv[2]); out = bytearray(); t0 = time.time()
    try:
        for p in s.streamAudio(F, timeout=T + .5):
            if time.time() - t0 > T: break
            out += p.audio
    except grpc.RpcError as e:
        if e.code() != grpc.StatusCode.DEADLINE_EXCEEDED: print(e.code(), e.details())
    with wave.open(sys.argv[3], "wb") as f: f.setnchannels(1); f.setsampwidth(2); f.setframerate(48000); f.writeframes(bytes(out))
