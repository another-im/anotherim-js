# anotherim-js — stage 1: the Prosody sandbox. Later stages add targets here.
# Driven with rootless podman (docker works the same; set PODMAN=docker).
PODMAN  ?= podman
IMAGE   := anotherim-prosody
NAME    := anotherim-prosody
PYTHON  ?= python3

.PHONY: server server-run server-stop server-logs server-check server-shell

## server: build the Prosody image (Debian trixie package, users alice/bob)
server:
	$(PODMAN) build -t $(IMAGE) server

## server-run: start it detached on 5222 (c2s), 5280 (http/ws), 5281 (https/wss)
server-run:
	-$(PODMAN) rm -f $(NAME) >/dev/null 2>&1
	$(PODMAN) run -d --name $(NAME) -p 5222:5222 -p 5280:5280 -p 5281:5281 $(IMAGE)
	@echo "alice@localhost / bob@localhost, password: password"

## server-stop: stop and remove the container (data is not kept)
server-stop:
	-$(PODMAN) rm -f $(NAME)

## server-logs: follow Prosody's log
server-logs:
	$(PODMAN) logs -f $(NAME)

## server-check: stage-1 exit test — RFC 7395 <open/> over ws://, c2s header, wss port
server-check:
	$(PYTHON) server/check.py

## server-shell: prosodyctl inside the running container
server-shell:
	$(PODMAN) exec -it $(NAME) prosodyctl shell
