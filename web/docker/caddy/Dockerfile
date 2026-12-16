# syntax=docker/dockerfile:1.7
# Proxy TLS de Linky para el servidor del área (compose.servidor.yml): Caddy sin root, con su configuración adentro.
# Dos etapas: compila Caddy 2.11.9 con Go y módulos con sus correcciones de seguridad; la imagen final es la oficial
# con ese binario.

# Imágenes fijadas por digest (índice multi-arquitectura). Etiquetas: golang:1.27.4-alpine3.24 y caddy:2.11.9-alpine.
# Para actualizarlas: https://hub.docker.com/v2/repositories/library/<golang|caddy>/tags?name=alpine (campo digest).
ARG GO_IMAGE=golang:1.27.4-alpine3.24@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280
ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

# ---------- Caddy compilado ----------
FROM ${GO_IMAGE} AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-trimpath
COPY <<'EOF' main.go
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"
	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() { caddycmd.Main() }
EOF
# Versiones de los módulos con vulnerabilidades corregidas sobre las que trae Caddy 2.11.9.
RUN go mod init linky/proxy \
 && go get github.com/caddyserver/caddy/v2@v2.11.9 \
 && go get golang.org/x/net@v0.63.0 \
           go.opentelemetry.io/otel@v1.47.0 \
           go.opentelemetry.io/otel/sdk@v1.47.0 \
           go.opentelemetry.io/otel/sdk/log@v1.47.0 \
           go.opentelemetry.io/otel/trace@v1.47.0 \
 && go mod tidy \
 && go build -ldflags "-s -w" -o /out/caddy . \
 && /out/caddy version

# ---------- imagen final ----------
FROM ${CADDY_IMAGE}
COPY --from=build --chown=root:root --chmod=0755 /out/caddy /usr/bin/caddy
# Sin capacidades de archivo en el binario (escucha en 8080/8443, no necesita puertos bajos) y con usuario propio
# dueño de /data (CA, certificados) y /config.
RUN apk upgrade --no-cache \
 && apk add --no-cache --virtual .setcap libcap-utils \
 && (setcap -r /usr/bin/caddy 2>/dev/null || true) \
 && test -z "$(getcap /usr/bin/caddy)" \
 && apk del .setcap \
 && addgroup -S -g 10001 caddy \
 && adduser -S -D -H -u 10001 -G caddy -s /sbin/nologin caddy \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R caddy:caddy /data /config
COPY --chown=root:root --chmod=0444 Caddyfile /etc/caddy/Caddyfile
COPY --chown=root:root --chmod=0444 modo-interno.caddy modo-nombre.caddy modo-ip.caddy /etc/caddy/
USER caddy
EXPOSE 8080 8443
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/salud"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
