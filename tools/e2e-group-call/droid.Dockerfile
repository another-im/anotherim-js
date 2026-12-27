# the emulator image of docker/android-emulator.Dockerfile (anotherim-js-build:emulator), with the emulator's gRPC for Python and a firewall
ARG BASE=989f24606501
FROM ${BASE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils python3-numpy python3-pil python3-grpcio python3-grpc-tools python3-protobuf iptables iproute2 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/emupy /tmp/p && sed -E "s/^( *)optional /\1/" /opt/android-sdk/emulator/lib/emulator_controller.proto > /tmp/p/emulator_controller.proto \
 && python3 -m grpc_tools.protoc -I/tmp/p -I/usr/include --python_out=/opt/emupy --grpc_python_out=/opt/emupy /tmp/p/emulator_controller.proto
