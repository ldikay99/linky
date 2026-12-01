# syntax=docker/dockerfile:1.7
# PostgreSQL del servidor del área (compose.servidor.yml): imagen oficial con los paquetes del sistema al día y sin
# gosu (el contenedor corre como el usuario postgres, uid 999, desde el inicio; gosu solo se usa al arrancar como root).

# Imagen fijada por digest (índice multi-arquitectura). Etiqueta: postgres:18.7-trixie.
# Para actualizarla: https://hub.docker.com/v2/repositories/library/postgres/tags?name=18-trixie (campo digest).
ARG POSTGRES_IMAGE=postgres:18.7-trixie@sha256:c699303802144847d238196173655dbbecf7a96aeca1565f2b02eb671a1f0b6b
FROM ${POSTGRES_IMAGE}
RUN apt-get update \
 && apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /usr/local/bin/gosu
USER 999:999
