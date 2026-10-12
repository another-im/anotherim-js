# The browser client as a service: nginx serving dist/web on port 8080
# (`make web-image`, `make web-up`). dist/web is built beforehand in this
# clone's build image (docker/run.sh make web), so this image is only nginx and
# the static tree; TLS and the public name belong to the host's front proxy,
# which forwards web.another.im to 127.0.0.1:8080.
# The tag says which nginx; the digest (the multi-arch index's) is what is
# built on, so a re-pushed tag changes nothing here until it is bumped.
FROM docker.io/library/nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236
COPY docker/web-image.nginx.conf /etc/nginx/nginx.conf
COPY docker/web-image.headers.conf /etc/nginx/web-headers.conf
COPY dist/web /usr/share/nginx/web
EXPOSE 8080
USER nginx
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]
