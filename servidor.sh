#!/usr/bin/env bash
# Linky en el servidor del área (Linux): revisar la máquina, instalar, actualizar y volver a la versión anterior.
# Solo necesita Docker con Compose y git. Guía: docs/GUIA-DE-ADMINISTRACION.md
#
#   ./servidor.sh revisar
#   ./servidor.sh instalar [--servidor <nombre>] [--ip <ip>] [--correo <correo> --nombre "<nombre>"]
#   ./servidor.sh actualizar [--forzar]
#   ./servidor.sh volver --si
#   ./servidor.sh estado
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

ENV_FILE=.env.servidor
COPIAS="${LINKY_COPIAS_DIR:-.copias-servidor}"
SERVICIOS="proxy linky-web postgres"
# Debajo de esto la instalación falla o queda lenta: las imágenes y su compilación ocupan unos 8 GB.
MIN_DISCO_GB=12
MIN_RAM_MB=3500

if [ -t 1 ]; then V=$'\e[32m' R=$'\e[31m' A=$'\e[33m' N=$'\e[0m'; else V='' R='' A='' N=''; fi
FALLAS=0
bien() { printf '%s\n' "  ${V}✔${N} $*"; }
aviso() { printf '%s\n' "  ${A}!${N} $*"; }
mal() { printf '%s\n' "  ${R}✖${N} $*"; FALLAS=$((FALLAS + 1)); }
paso() { printf '\n%s\n' "$*"; }
fin() { printf '%s\n' "${R}$*${N}" >&2; exit 1; }

# Valor de una variable de .env.servidor (sin comillas).
valor() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | sed 's/^"\(.*\)"$/\1/' | tr -d '\r' || true; }
poner() {
  if grep -q "^$1=" "$ENV_FILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"; else printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"; fi
}
compose() { docker compose --env-file "$ENV_FILE" -f compose.servidor.yml "$@"; }
secretos() { realpath -m "${LINKY_SECRETS_DIR:-$(v="$(valor LINKY_SECRETS_DIR)"; echo "${v:-.secrets}")}"; }
puerto() { local v; v="$(valor LINKY_HTTPS_PORT)"; echo "${v:-443}"; }

ip_local() { ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1; }
# Las redes que el proxy atiende: cualquier otra recibe 403.
es_privada() { [[ "$1" =~ ^10\.|^192\.168\.|^172\.(1[6-9]|2[0-9]|3[01])\.|^127\. ]]; }

# ------------------------------------------------------------------------------------------------------- revisar

revisar() {
  FALLAS=0
  paso "Máquina"
  if command -v docker >/dev/null; then bien "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo 'instalado')"; else mal "Falta Docker: https://docs.docker.com/engine/install/"; return 1; fi
  if ! docker info >/dev/null 2>&1; then mal "Este usuario no puede usar Docker: súmalo al grupo docker o corre con sudo."; return 1; fi
  if docker compose version >/dev/null 2>&1; then bien "Compose $(docker compose version --short)"; else mal "Falta Docker Compose (paquete docker-compose-plugin)."; fi
  command -v git >/dev/null && bien "git" || mal "Falta git."
  local cpus ram disco raiz
  cpus="$(nproc)"; ram="$(awk '/MemTotal/ {print int($2 / 1024)}' /proc/meminfo)"
  [ "$cpus" -ge 2 ] && bien "$cpus núcleos" || aviso "$cpus núcleo: con varias personas a la vez irá lento (mejor 4)."
  [ "$ram" -ge "$MIN_RAM_MB" ] && bien "$((ram / 1024)) GB de memoria" || mal "Solo hay $ram MB de memoria: se necesitan 4 GB (8 GB para más de 15 personas)."
  raiz="$(docker info --format '{{.DockerRootDir}}')"; disco="$(df -BG --output=avail "$raiz" 2>/dev/null | tail -1 | tr -dc '0-9' || true)"
  if [ -z "$disco" ]; then aviso "No se pudo leer el espacio libre de $raiz."
  elif [ "$disco" -ge "$MIN_DISCO_GB" ] || [ -n "$(compose images -q 2>/dev/null || true)" ]; then bien "$disco GB libres"
  else mal "Quedan $disco GB libres en $raiz: se necesitan $MIN_DISCO_GB GB para instalar."; fi
  if command -v systemctl >/dev/null && systemctl list-unit-files docker.service >/dev/null 2>&1; then
    systemctl is-enabled docker >/dev/null 2>&1 && bien "Docker arranca con la máquina" || aviso "Docker no arranca con la máquina: sudo systemctl enable docker"
  fi
  if command -v timedatectl >/dev/null; then
    [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && bien "Reloj sincronizado" || aviso "El reloj no está sincronizado: sudo timedatectl set-ntp true"
  fi

  paso "Salida a internet"
  local sitio
  for sitio in https://dev.azure.com https://ripor.co https://calendar.google.com https://registry-1.docker.io https://registry.npmjs.org https://proxy.golang.org; do
    curl -sS -m 15 -o /dev/null "$sitio" 2>/dev/null && bien "${sitio#https://}" || mal "Sin salida a ${sitio#https://}: pide que la abran en el firewall."
  done

  paso "Configuración ($ENV_FILE)"
  if [ ! -f "$ENV_FILE" ]; then mal "Falta $ENV_FILE: lo crea ./servidor.sh instalar"; return 1; fi
  local nombre ip tls p
  nombre="$(valor LINKY_SERVER_NAME)"; ip="$(valor LINKY_SERVER_IP)"; tls="$(valor LINKY_TLS)"
  [ -n "$nombre" ] && bien "Nombre: $nombre" || mal "Falta LINKY_SERVER_NAME."
  if [ -z "$ip" ]; then mal "Falta LINKY_SERVER_IP."
  elif ! ip -o -4 addr show | grep -qw "$ip"; then mal "La IP $ip no es de esta máquina (tiene $(ip_local))."
  elif ! es_privada "$ip"; then mal "La IP $ip es pública: Linky solo atiende la red interna."
  else bien "IP: $ip"; fi
  local resuelve; resuelve="$(getent ahostsv4 "$nombre" 2>/dev/null | awk 'NR==1 {print $1}')"
  if [ -z "$resuelve" ]; then aviso "$nombre aún no existe en el DNS: pide un registro que apunte a $ip. Mientras tanto se entra por la IP."
  elif [ "$resuelve" = "$ip" ] || es_privada "$resuelve"; then bien "El DNS conoce $nombre"
  else aviso "El DNS lleva $nombre a $resuelve, no a $ip."; fi
  if [ -n "$(valor LINKY_GOOGLE_CLIENT_ID)" ]; then
    [[ "$nombre" =~ \.(local|lan|internal|intranet|home|corp)$ ]] || [[ "$nombre" != *.* ]] && mal "Google no acepta el nombre $nombre: usa un dominio real, por ejemplo linky.empresa.com." || bien "Google: registra como URI de redirección https://$nombre$([ "$(puerto)" = 443 ] || echo ":$(puerto)")/"
  fi
  for p in "$(puerto)" "$(v="$(valor LINKY_HTTP_PORT)"; echo "${v:-80}")"; do
    if [ -n "$(compose ps -q proxy 2>/dev/null || true)" ]; then bien "Puerto $p: lo usa Linky"
    elif command -v ss >/dev/null && ss -Hltn "sport = :$p" 2>/dev/null | grep -Eq "(^|[[:space:]])(0\.0\.0\.0|\*|\[::\]|$ip):$p"; then mal "El puerto $p ya lo usa otro programa."
    else bien "Puerto $p libre"; fi
  done
  if [ -n "$tls" ] && [ "$tls" != internal ]; then revisar_certificado "$nombre"; else bien "Certificado: CA propia (hay que instalar linky-ca.crt en los equipos)"; fi
  [ "$FALLAS" -eq 0 ]
}

revisar_certificado() {
  local dir="${LINKY_TLS_DIR:-$(secretos)/tls}" crt key
  crt="$dir/linky.crt"; key="$dir/linky.key"
  if [ ! -f "$crt" ] || [ ! -f "$key" ]; then mal "Falta el certificado del área: $crt y $key"; return; fi
  if ! command -v openssl >/dev/null; then aviso "Sin openssl no se puede revisar el certificado."; return; fi
  openssl x509 -in "$crt" -noout -checkhost "$1" 2>/dev/null | grep -q 'does match' && bien "El certificado es de $1" || mal "El certificado no es de $1."
  openssl x509 -in "$crt" -noout -checkend 2592000 >/dev/null 2>&1 && bien "Certificado vigente hasta $(openssl x509 -in "$crt" -noout -enddate | cut -d= -f2)" || mal "El certificado venció o vence en menos de 30 días."
  [ "$(openssl x509 -in "$crt" -noout -pubkey 2>/dev/null)" = "$(openssl pkey -in "$key" -pubout 2>/dev/null)" ] && bien "La llave corresponde al certificado" || mal "La llave no corresponde al certificado."
}

# ------------------------------------------------------------------------------------------------------ instalar

# Crea los secretos que falten (nunca cambia los que existen) y los deja legibles para el usuario de cada contenedor.
crear_secretos() {
  local dir imagen; dir="$(secretos)"; imagen="$(sed -n 's/^ARG NODE_IMAGE=//p' Dockerfile)"
  mkdir -p "$dir/tls"; chmod 700 "$dir"
  docker run --rm --network none -v "$dir:/s" -v "$PWD/web/scripts/docker-init.mjs:/docker-init.mjs:ro" -e LINKY_SECRETS_DIR=/s "$imagen" \
    sh -c 'node /docker-init.mjs >/dev/null && chown 1000:1000 /s/master.key /s/ai.key /s/google.secret && if [ -f /s/tls/linky.key ]; then chown 10001:10001 /s/tls /s/tls/linky.*; fi'
  bien "Secretos en $dir. Guarda aparte una copia de master.key: sin ella no se abren los datos ni los respaldos."
}

configurar() {
  local nombre="$1" ip="$2"
  if [ ! -f "$ENV_FILE" ]; then
    [ -n "$ip" ] || ip="$(ip_local)"
    if [ -z "$nombre" ] && [ -t 0 ]; then read -rp "Nombre con el que entrará el área (por ejemplo linky.empresa.local): " nombre; fi
    [ -n "$nombre" ] || fin "Indica el nombre del servidor: ./servidor.sh instalar --servidor linky.empresa.local"
    cp .env.servidor.example "$ENV_FILE"
  fi
  [ -z "$nombre" ] || poner LINKY_SERVER_NAME "$nombre"
  [ -z "$ip" ] || poner LINKY_SERVER_IP "$ip"
}

salud() { compose exec -T linky-web node -e "fetch('http://127.0.0.1:4780/api/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"; }
cuentas() { compose exec -T linky-web node /app/web/node_modules/tsx/dist/cli.mjs /app/web/server/cuentas.ts "$@"; }
respaldos() { compose exec -T linky-web node /app/web/node_modules/tsx/dist/cli.mjs /app/web/server/respaldos.ts "$@"; }

instalar() {
  local nombre='' ip='' correo='' persona=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --servidor) nombre="${2:?falta el nombre}"; shift 2 ;;
      --ip) ip="${2:?falta la IP}"; shift 2 ;;
      --correo) correo="${2:?falta el correo}"; shift 2 ;;
      --nombre) persona="${2:?falta el nombre}"; shift 2 ;;
      *) fin "Opción desconocida: $1" ;;
    esac
  done
  configurar "$nombre" "$ip"
  revisar || fin "Corrige lo marcado con ✖ y vuelve a correr ./servidor.sh instalar"
  paso "Instalación"
  crear_secretos
  compose build
  compose up -d --wait --wait-timeout 300 || { compose logs --tail 40; fin "Linky no arrancó: arriba están los últimos registros."; }
  salud || fin "Linky arrancó pero no responde: ./servidor.sh estado"
  bien "Los tres servicios están sanos"
  local tls; tls="$(valor LINKY_TLS)"
  if [ -z "$tls" ] || [ "$tls" = internal ]; then
    compose cp proxy:/data/caddy/pki/authorities/local/root.crt ./linky-ca.crt >/dev/null
    chmod 644 linky-ca.crt
    bien "Certificado raíz en linky-ca.crt: instálalo en los equipos del área"
  fi
  if [ -n "$correo" ]; then
    paso "Primera cuenta"
    if cuentas lista | grep -qiF " $correo "; then bien "La cuenta $correo ya existe"; else cuentas admin --correo "$correo" --nombre "${persona:-$correo}"; fi
  fi
  local p; p="$(puerto)"
  paso "${V}Listo:${N} https://$(valor LINKY_SERVER_NAME)$([ "$p" = 443 ] || echo ":$p")"
  [ -n "$correo" ] || echo "Crea la primera cuenta admin: ./servidor.sh instalar --correo persona@empresa.com --nombre \"Nombre Apellido\""
}

# ---------------------------------------------------------------------------------------------------- actualizar

bd() { compose exec -T postgres psql -v ON_ERROR_STOP=1 --no-psqlrc -q -U linky_admin -d postgres -c "$1"; }

# Copia de la base e imágenes de ahora, para poder volver.
guardar_version() {
  mkdir -p "$COPIAS"; chmod 700 "$COPIAS"
  local copia s
  copia="$COPIAS/base-$(date -u +%Y%m%d-%H%M%S).dump"
  (umask 077; compose exec -T postgres pg_dump -U linky_admin --format=custom --dbname=linky >"$copia")
  compose exec -T postgres pg_restore --list <"$copia" >/dev/null || fin "La copia de la base no se puede leer: no se actualiza nada."
  for s in $SERVICIOS; do docker tag "linky-servidor-$s:latest" "linky-servidor-$s:anterior"; done
  printf '%s\n%s\n' "$(git rev-parse HEAD)" "$copia" >"$COPIAS/anterior"
  ls -1t "$COPIAS"/base-*.dump | tail -n +4 | xargs -r rm -f --
  bien "Copia de la base y de la versión actual"
}

# Vuelve al código, las imágenes y la base guardados. La base descartada queda como linky_descartada, sin borrarse.
restaurar_version() {
  [ -f "$COPIAS/anterior" ] || fin "No hay una versión anterior guardada."
  local commit copia s
  commit="$(sed -n 1p "$COPIAS/anterior")"; copia="$(sed -n 2p "$COPIAS/anterior")"
  [ -s "$copia" ] || fin "Falta la copia de la base: $copia"
  compose stop proxy linky-web >/dev/null 2>&1 || true
  for s in $SERVICIOS; do docker tag "linky-servidor-$s:anterior" "linky-servidor-$s:latest"; done
  git reset --quiet --keep "$commit"
  compose up -d --no-build --wait postgres
  bd 'DROP DATABASE IF EXISTS linky_descartada WITH (FORCE)'
  bd "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'linky'" >/dev/null
  bd 'ALTER DATABASE linky RENAME TO linky_descartada'
  bd 'CREATE DATABASE linky OWNER linky'
  bd 'REVOKE ALL ON DATABASE linky FROM PUBLIC'
  compose exec -T postgres pg_restore -U linky_admin --exit-on-error --dbname=linky <"$copia"
  compose up -d --no-build --wait --wait-timeout 300
  salud
}

actualizar() {
  local forzar='' antes despues
  [ "${1:-}" != --forzar ] || forzar=1
  [ -f "$ENV_FILE" ] || fin "Linky no está instalado aquí: ./servidor.sh instalar"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fin "Hay cambios sin guardar en el código de esta carpeta: revísalos con git status."
  paso "Actualización"
  salud || fin "Linky no está sano ahora: revísalo antes de actualizar (./servidor.sh estado)."
  git fetch --quiet
  antes="$(git rev-parse HEAD)"; despues="$(git rev-parse '@{u}')"
  if [ "$antes" = "$despues" ] && [ -z "$forzar" ]; then bien "Ya está al día"; return; fi
  respaldos ahora || fin "El respaldo falló: no se actualiza nada."
  guardar_version
  git merge --ff-only --quiet "$despues" || fin "El código de esta carpeta se separó del repositorio: no se actualiza nada."
  # Se compila con la versión actual en marcha: si no compila, nadie se entera.
  if ! (crear_secretos && compose build); then
    git reset --quiet --keep "$antes"
    fin "La versión nueva no compila: sigue funcionando la anterior."
  fi
  if compose up -d --wait --wait-timeout 180 && salud; then
    bd 'DROP DATABASE IF EXISTS linky_descartada WITH (FORCE)'
    bien "Actualizado: $(git log -1 --format='%h %s')"
    return
  fi
  compose logs --tail 40 linky-web || true
  aviso "La versión nueva no quedó sana: vuelvo a la anterior."
  restaurar_version || fin "No se pudo volver solo. Respaldos: ./servidor.sh estado; pasos en web/README.md#restaurar-paso-a-paso"
  fin "Se volvió a la versión anterior, que está funcionando con sus datos."
}

volver() {
  [ "${1:-}" = --si ] || fin "Volver a la versión anterior descarta lo registrado en Linky desde la última actualización. Confírmalo con: ./servidor.sh volver --si"
  paso "Vuelta a la versión anterior"
  restaurar_version || fin "No se pudo volver."
  bien "Funciona la versión $(git log -1 --format='%h %s')"
}

estado() {
  compose ps
  paso "Versión: $(git log -1 --format='%h %s')"
  salud && bien "Linky y su base responden" || mal "Linky no responde: docker compose --env-file $ENV_FILE -f compose.servidor.yml logs --tail 100 linky-web"
  respaldos lista || true
  [ "$FALLAS" -eq 0 ]
}

orden="${1:-}"
[ $# -eq 0 ] || shift
case "$orden" in
  revisar) revisar || exit 1; paso "${V}La máquina está lista.${N}" ;;
  instalar) instalar "$@" ;;
  actualizar) actualizar "$@" ;;
  volver) volver "$@" ;;
  estado) estado ;;
  *) sed -n '2,9s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; [ -z "$orden" ] || exit 1 ;;
esac
