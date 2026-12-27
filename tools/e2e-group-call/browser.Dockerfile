# Chromium of the stand's own browser image, with a sound system whose output can be recorded and a firewall to cut its network
ARG BASE=2d314d563c7b
FROM ${BASE}
RUN apt-get update && apt-get install -y --no-install-recommends pulseaudio pulseaudio-utils ffmpeg python3-numpy python3-pil iptables iproute2 libnss3-tools && rm -rf /var/lib/apt/lists/*
