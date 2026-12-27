#!/usr/bin/env python3
"""emushot.py OUT.png [N GAP]: the emulator's own display by its gRPC, outside Android: what the screen shows, also of a window kept out of screencap."""
import sys, time; sys.path.insert(0, "/opt/emupy")
import grpc, emulator_controller_pb2 as pb, emulator_controller_pb2_grpc as rpc
s = rpc.EmulatorControllerStub(grpc.insecure_channel("127.0.0.1:8554", options=[("grpc.max_receive_message_length", 1 << 26)])); n = int(sys.argv[2]) if len(sys.argv) > 2 else 1
for i in range(n):
    im = s.getScreenshot(pb.ImageFormat(format=pb.ImageFormat.PNG)); open(sys.argv[1] if n == 1 else sys.argv[1].replace(".png", f"-{i}.png"), "wb").write(im.image)
    if i < n - 1: time.sleep(float(sys.argv[3]))
