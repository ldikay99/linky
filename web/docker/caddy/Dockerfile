# syntax=docker/dockerfile:1.7
# Proxy TLS de Linky para el servidor del área (compose.servidor.yml): Caddy sin root, con su configuración adentro.

# Imagen fijada por digest (índice multi-arquitectura). Etiqueta: caddy:2.11.9-alpine.
# Para actualizarla: https://hub.docker.com/v2/repositories/library/caddy/tags?name=alpine (campo digest).
ARG CADDY_IMAGE=caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
FROM ${CADDY_IMAGE}

# Sin capacidades de archivo en el binario (escucha en 8080/8443, no necesita puertos bajos) y con usuario propio
# dueño de /data (CA, certificados) y /config.
RUN apk upgrade --no-cache \
 && apk add --no-cache --virtual .setcap libcap-utils \
 && setcap -r /usr/bin/caddy \
 && apk del .setcap \
 && addgroup -S -g 10001 caddy \
 && adduser -S -D -H -u 10001 -G caddy -s /sbin/nologin caddy \
 && mkdir -p /data/caddy /config/caddy \
 && chown -R caddy:caddy /data /config
COPY --chown=root:root --chmod=0444 Caddyfile /etc/caddy/Caddyfile
USER caddy
EXPOSE 8080 8443
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/salud"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
