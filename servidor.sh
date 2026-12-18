#!/usr/bin/env bash
# Linky en el servidor del área (Linux): revisar la máquina, instalar, actualizar y volver a la versión anterior.
# Solo necesita Docker con Compose y git. Guía: docs/GUIA-DE-ADMINISTRACION.md
#
#   ./servidor.sh revisar
#   ./servidor.sh instalar [--servidor <nombre>] [--ip <ip>] [--puerto <n>] [--puerto-http <n>] [--correo <correo> --nombre "<nombre>"] [--imagenes <archivo>]
#   ./servidor.sh actualizar [--forzar] [--imagenes <archivo>]
#   ./servidor.sh volver --si
#   ./servidor.sh estado
#   ./servidor.sh publicar --ip <pública> [--nombre <nombre>] [--si]
#   ./servidor.sh despublicar
#   ./servidor.sh empacar <archivo>      (en otro equipo: compila esta versión y la guarda para --imagenes)
#   ./servidor.sh ilegibles [--si]       (filas que no abren con la clave maestra; con --si, respaldo y las borra)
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
# Con --imagenes, el archivo que trae las imágenes ya compiladas: el servidor no compila ni baja nada de Docker Hub o npm.
IMAGENES=''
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
# Publicado en internet (./servidor.sh publicar). Una versión anterior a ese modo no trae su archivo: queda en la red interna.
publicado() { [ "$(valor LINKY_PUBLICADO)" = 1 ] && [ -f compose.publicado.yml ]; }
compose() {
  local archivos=(-f compose.servidor.yml)
  if publicado; then archivos+=(-f compose.publicado.yml); fi
  docker compose --env-file "$ENV_FILE" "${archivos[@]}" "$@"
}
secretos() { realpath -m "${LINKY_SECRETS_DIR:-$(v="$(valor LINKY_SECRETS_DIR)"; echo "${v:-.secrets}")}"; }
puerto() { local v; v="$(valor LINKY_HTTPS_PORT)"; echo "${v:-443}"; }
# La dirección que ve la persona.
direccion() { if publicado; then valor LINKY_PUBLICO_URL; else echo "https://$(valor LINKY_SERVER_NAME)$([ "$(puerto)" = 443 ] || echo ":$(puerto)")"; fi; }

ip_local() { ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1; }
# Las redes que el proxy atiende: cualquier otra recibe 403.
es_privada() { [[ "$1" =~ ^10\.|^192\.168\.|^172\.(1[6-9]|2[0-9]|3[01])\.|^127\. ]]; }

# ---------------------------------------------------------------------------------------------- publicar en internet

# Redes que siguen llegando a lo de siempre por el 443: las privadas (RFC 1918, loopback, enlace local y CGNAT) y el túnel IAP.
RED_PRIVADAS="10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 169.254.0.0/16 100.64.0.0/10 35.235.240.0/20"
RED_SCRIPT=web/scripts/red-publicada.sh
RED_COPIA=/usr/local/lib/linky/red-publicada.sh
RED_DOCKER=linky-servidor-publicado
ESPERA_CERTIFICADO="${LINKY_ESPERA_CERTIFICADO:-180}"

como_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
red_entorno() { printf '%s\n' "DESTINO=$(valor LINKY_PUBLICADO_PROXY)" PUERTO_DESTINO=8443 "PRIVADAS=$RED_PRIVADAS $(valor LINKY_PUBLICADO_RESPETAR | tr ',' ' ')"; }
red() { local e; mapfile -t e < <(red_entorno); como_root env "${e[@]}" bash "$RED_SCRIPT" "$1"; }

numero() { local a b c d; IFS=. read -r a b c d <<<"$1"; echo $(((a << 24) + (b << 16) + (c << 8) + d)); }
# ¿Dos redes (a.b.c.d/n) tienen direcciones en común?
se_cruzan() {
  local n1="${1#*/}" n2="${2#*/}" m; m=$((n1 < n2 ? n1 : n2))
  [ "$m" -eq 0 ] || [ $(($(numero "${1%/*}") >> (32 - m))) -eq $(($(numero "${2%/*}") >> (32 - m))) ]
}
# Una red pequeña que no use nadie en la máquina, para que el proxy de Linky tenga siempre la misma dirección.
elegir_red() {
  [ -z "$(valor LINKY_PUBLICADO_RED)" ] || return 0
  local base ruta libre
  for base in 172.31.255 172.30.255 192.168.255 10.255.255; do
    libre=1
    while read -r ruta; do
      [[ "$ruta" == */* ]] || ruta="$ruta/32"
      if se_cruzan "$base.240/28" "$ruta"; then libre=''; break; fi
    done < <(ip -4 route show | awk '$1 ~ /^[0-9]/ {print $1}')
    [ -n "$libre" ] || continue
    poner LINKY_PUBLICADO_RED "$base.240/28"; poner LINKY_PUBLICADO_RANGO "$base.240/29"; poner LINKY_PUBLICADO_PROXY "$base.250"
    return 0
  done
  fin "Todas las redes que Linky puede usar están ocupadas: pon una libre en LINKY_PUBLICADO_RED, LINKY_PUBLICADO_RANGO y LINKY_PUBLICADO_PROXY."
}

# Cómo responde lo que ya hay en los puertos 443 y 80: código, destino y certificado. $1: host (desde la máquina) o bridge
# (desde otro contenedor, que entra como una red privada).
huella() {
  docker run --rm -i --network "$1" --entrypoint node linky-servidor-linky-web:latest - "$(valor LINKY_SERVER_IP)" <<'JS'
const https = require("node:https"), http = require("node:http");
const ip = process.argv[2];
const pedir = (m, port) => new Promise((ok) => {
  let huella = "";
  const r = m.get({ host: ip, port, path: "/", rejectUnauthorized: false, timeout: 10_000, agent: false }, (res) => {
    res.resume();
    ok([port, res.statusCode, String(res.headers.location ?? "").split("?")[0], res.headers.server ?? "", huella].join(" "));
  });
  r.on("socket", (s) => s.on("secureConnect", () => (huella = s.getPeerCertificate().fingerprint256 ?? "")));
  r.on("timeout", () => r.destroy()).on("error", (e) => ok(`${port} ${e.code ?? "sin respuesta"}`));
});
(async () => console.log(`${await pedir(https, 443)} | ${await pedir(http, 80)}`))();
JS
}
huellas() { huella host; huella bridge; }

# Quién publica hoy un puerto, para decirlo en el plan.
quien_usa() { docker ps --filter "publish=$1" --format '{{.Names}}' | grep -v '^linky-servidor-' | paste -sd, | sed 's/,/, /g' || true; }

# Entra a Linky por dentro de la máquina, pero con el nombre y el certificado que verá la gente.
certificado_listo() {
  local sitio; sitio="$(valor LINKY_PUBLICO_SITIO)"
  curl -sS -m 10 -o /dev/null --connect-to "$sitio:443:$(valor LINKY_SERVER_IP):$(puerto)" "https://$sitio/" 2>/dev/null
}
certificado_vence() {
  local sitio; sitio="$(valor LINKY_PUBLICO_SITIO)"
  command -v openssl >/dev/null || return 0
  local sni=(-servername "$sitio"); [ "$(valor LINKY_PUBLICO_CERTIFICADO)" != ip ] || sni=(-noservername)
  openssl s_client -connect "$(valor LINKY_SERVER_IP):$(puerto)" "${sni[@]}" </dev/null 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2 || true
}
esperar_certificado() {
  local hasta=$((SECONDS + ESPERA_CERTIFICADO))
  while [ "$SECONDS" -lt "$hasta" ]; do
    if certificado_listo; then return 0; fi
    # Si la autoridad ya dijo que no a ese nombre, esperar no cambia nada.
    [ "$(motivo_certificado)" != negado ] || return 1
    sleep 3
  done
  return 1
}
# negado: la autoridad no da certificados para ese nombre (límite compartido, nombre no admitido). cerrado: no llegó a Linky.
motivo_certificado() {
  local registros; registros="$(compose logs --no-log-prefix --since 10m proxy 2>/dev/null | grep -F "$(valor LINKY_PUBLICO_SITIO)" | tail -50 || true)"
  if grep -Eq 'rateLimited|rejectedIdentifier|too many certificates' <<<"$registros"; then echo negado
  elif grep -Eq 'acme:error:(connection|unauthorized|tls|dns)|Timeout|timeout|refused' <<<"$registros"; then echo cerrado
  else echo otro; fi
}

# $1: nombre o ip. Con qué dirección y certificado se entra desde internet.
direccion_publica() {
  local sitio; [ "$1" = ip ] && sitio="$(valor LINKY_PUBLICO_IP)" || sitio="$(valor LINKY_PUBLICO_NOMBRE)"
  poner LINKY_PUBLICO_CERTIFICADO "$1"; poner LINKY_PUBLICO_SITIO "$sitio"; poner LINKY_PUBLICO_URL "https://$sitio"
  # Quien entra por la IP no dice a qué sitio va: recibe el certificado de la IP pública.
  if [ "$1" = ip ]; then poner LINKY_PUBLICO_SNI "$sitio"; else poner LINKY_PUBLICO_SNI "$(valor LINKY_SERVER_IP)"; fi
}

# Lo que hace falta en la máquina para publicar.
revisar_publicar() {
  FALLAS=0
  local ip="$1" nombre="$2" v resuelve
  if es_publica "$ip"; then bien "IP pública: $ip"; else mal "$ip no es una IP pública: usa la que le asignaron a la máquina en la nube."; fi
  resuelve="$(getent ahostsv4 "$nombre" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  if [ "$resuelve" = "$ip" ]; then bien "$nombre lleva a $ip"; else mal "$nombre lleva a ${resuelve:-ninguna parte}, no a $ip."; fi
  v="$(docker compose version --short | tr -d v)"
  [ "$(printf '%s\n' 2.24.0 "$v" | sort -V | head -1)" = 2.24.0 ] && bien "Compose $v" || mal "Compose $v es muy viejo: actualízalo (2.24 o más nuevo)."
  [ "$(docker info --format '{{if .FirewallBackend}}{{.FirewallBackend.Driver}}{{end}}' 2>/dev/null || true)" != nftables ] && command -v iptables >/dev/null && bien "Docker maneja la red con iptables" || mal "Docker debe manejar la red con iptables (es lo normal) para poder convivir con la otra aplicación."
  [ -d /run/systemd/system ] && bien "La regla de red vuelve sola tras un reinicio" || aviso "Sin systemd: tras reiniciar la máquina hay que volver a correr ./servidor.sh publicar."
  if [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; then bien "Permiso de administrador"; elif command -v sudo >/dev/null; then aviso "La regla de red pide tu contraseña de administrador (sudo)."; else mal "Hace falta sudo para poner la regla de red."; fi
  # Llega con conexión aunque responda un error: solo importa que la salida esté abierta.
  curl -sS -m 15 -o /dev/null "$(acme_directorio)" 2>/dev/null && bien "Salida a la autoridad del certificado" || mal "Sin salida a $(acme_directorio): pide que la abran en el firewall."
  [ -z "$(ip -6 -o addr show scope global 2>/dev/null | grep -E 'inet6 [23]' || true)" ] || aviso "La máquina tiene IPv6 pública: la regla solo cubre IPv4, así que deja cerrada la entrada por IPv6 en el firewall de la nube."
  [ "$FALLAS" -eq 0 ]
}
acme_directorio() { local v; v="$(valor LINKY_ACME_DIRECTORIO)"; echo "${v:-https://acme-v02.api.letsencrypt.org/directory}"; }
es_publica() {
  [[ "$1" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
  local n; for n in "${BASH_REMATCH[@]:1}"; do [ "$n" -le 255 ] || return 1; done
  local r; for r in 0.0.0.0/8 224.0.0.0/3 $RED_PRIVADAS; do if se_cruzan "$1/32" "$r"; then return 1; fi; done
}

# Con Linky ya publicado: dirección, certificado y regla de red.
revisar_publicado() {
  paso "Internet"
  local ip nombre resuelve vence
  ip="$(valor LINKY_PUBLICO_IP)"; nombre="$(valor LINKY_PUBLICO_SITIO)"
  bien "Dirección: $(valor LINKY_PUBLICO_URL)"
  if [ "$nombre" != "$ip" ]; then
    resuelve="$(getent ahostsv4 "$nombre" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
    [ "$resuelve" = "$ip" ] && bien "$nombre lleva a $ip" || mal "$nombre lleva a ${resuelve:-ninguna parte}, no a $ip."
  fi
  if systemctl is-active --quiet linky-red-publicada.timer 2>/dev/null && ! systemctl is-failed --quiet linky-red-publicada.service; then bien "La regla de red está puesta: lo de internet llega a Linky y lo de redes privadas, a donde siempre"
  elif { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; } && red comprobar; then bien "La regla de red está puesta"
  else mal "Falta la regla de red: ponla con ./servidor.sh publicar"; fi
  if [ -z "$(compose ps -q proxy 2>/dev/null || true)" ]; then aviso "El certificado se revisa con Linky en marcha."
  elif certificado_listo; then vence="$(certificado_vence)"; bien "Certificado vigente${vence:+ hasta $vence}; se renueva solo"
  else mal "El certificado aún no está: $(explicar_certificado)"; fi
}
explicar_certificado() {
  case "$(motivo_certificado)" in
    cerrado) echo "la autoridad no logró entrar a Linky. Revisa que la IP $(valor LINKY_PUBLICO_IP) sea la de esta máquina y que el firewall de la nube deje entrar al 443." ;;
    negado) echo "la autoridad no da más certificados para $(valor LINKY_PUBLICO_SITIO) por ahora. Corre de nuevo ./servidor.sh publicar para entrar por la IP." ;;
    *) echo "la autoridad no ha respondido. Linky lo sigue intentando; mira ./servidor.sh estado en unos minutos." ;;
  esac
}

publicar() {
  local ip='' nombre='' si='' antes despues usa tipo p
  while [ $# -gt 0 ]; do
    case "$1" in
      --ip) ip="${2:?falta la IP}"; shift 2 ;;
      --nombre) nombre="${2:?falta el nombre}"; shift 2 ;;
      --si) si=1; shift ;;
      *) fin "Opción desconocida: $1" ;;
    esac
  done
  [ -f "$ENV_FILE" ] && [ -n "$(compose ps -q proxy 2>/dev/null || true)" ] || fin "Primero instala Linky en la red interna: ./servidor.sh instalar"
  if [ -z "$ip" ]; then ip="$(valor LINKY_PUBLICO_IP)"; [ -n "$nombre" ] || nombre="$(valor LINKY_PUBLICO_NOMBRE)"; fi
  [ -n "$ip" ] || fin "Indica la IP pública de la máquina: ./servidor.sh publicar --ip <pública>"
  [ -n "$nombre" ] || nombre="linky.${ip//./-}.sslip.io"
  [[ "$nombre" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || fin "Nombre inválido: $nombre"

  paso "Revisión para publicar"
  revisar_publicar "$ip" "$nombre" || fin "Corrige lo marcado con ✖ y vuelve a intentarlo. No se cambió nada."
  docker run --rm --network none --entrypoint test linky-servidor-proxy:latest -f /etc/caddy/modo-nombre.caddy || fin "La versión instalada no sabe publicarse: primero ./servidor.sh actualizar"
  elegir_red
  p="$(puerto)"; usa="$(quien_usa 443)"
  paso "Qué va a pasar"
  cat <<EOF
  1. Quien entre desde internet a https://$nombre llega a Linky. Por dentro, Linky sigue en el puerto $p de $(valor LINKY_SERVER_IP).
  2. Quien entre al 443 desde una red privada sigue llegando a ${usa:-lo que hay hoy}. Su contenedor y sus reglas no se tocan.
  3. Desde internet no se llega a ningún otro contenedor de esta máquina.
  4. Linky saca y renueva solo su certificado. Se reinicia una vez: un minuto sin servicio.
  Reglas de red que se agregan (se quitan con ./servidor.sh despublicar):
EOF
  red_plan | sed 's/^/     /'
  if [ -z "$si" ]; then
    [ -t 0 ] || fin "No se cambió nada. Para hacerlo: ./servidor.sh publicar --ip $ip --si"
    local r; read -rp "¿Continuar? (s/n) " r; [[ "$r" =~ ^[sS] ]] || fin "No se cambió nada."
  fi

  paso "Publicación"
  antes="$(huellas)"
  poner LINKY_PUBLICO_IP "$ip"; poner LINKY_PUBLICO_NOMBRE "$nombre"; direccion_publica nombre
  poner LINKY_PUBLICADO 1
  # Primero la regla y luego Linky: así el primer intento del certificado ya encuentra el camino abierto.
  if ! { red instalar && red comprobar; }; then retirar_publicacion; fin "No se pudo poner la regla de red: todo quedó como estaba."; fi
  if ! compose up -d --no-build --wait --wait-timeout 300; then compose logs --tail 40; retirar_publicacion; fin "Linky no arrancó publicado: volvió a la red interna."; fi
  docker network rm linky-servidor_borde >/dev/null 2>&1 || true
  bien "La regla de red está puesta"
  despues="$(huellas)"
  [ "$antes" = "$despues" ] || { sleep 5; despues="$(huellas)"; }
  if [ "$antes" != "$despues" ]; then
    printf 'Antes:\n%s\nDespués:\n%s\n' "$antes" "$despues" >&2
    retirar_publicacion; fin "Lo que ya había en el 443 no responde igual: se quitó la regla y todo quedó como estaba."
  fi
  bien "${usa:-Lo que había en el 443} responde igual que antes desde la red privada"

  tipo=nombre
  if ! esperar_certificado; then
    [ "$(motivo_certificado)" = negado ] || fin "Linky está publicado, pero sin certificado: $(explicar_certificado)"
    aviso "La autoridad no da certificados para $nombre por ahora: Linky queda con la dirección IP."
    tipo=ip; direccion_publica ip
    compose up -d --no-build --wait --wait-timeout 300
    esperar_certificado || fin "Linky está publicado, pero sin certificado: $(explicar_certificado)"
  fi
  if [ "$tipo" = ip ]; then bien "Certificado de corta duración para la IP; se renueva solo cada pocos días"; else bien "Certificado para $nombre; se renueva solo"; fi
  paso "${V}Listo:${N} $(valor LINKY_PUBLICO_URL)"
}
red_plan() { local e; mapfile -t e < <(red_entorno); env "${e[@]}" bash "$RED_SCRIPT" plan; }

# Deja a Linky solo en la red interna. Primero la regla: internet deja de llegar de inmediato.
retirar_publicacion() {
  red quitar || aviso "No se pudo quitar la regla de red: sudo bash $RED_SCRIPT quitar"
  poner LINKY_PUBLICADO 0
  compose up -d --no-build --wait --wait-timeout 300
  docker network rm "$RED_DOCKER" >/dev/null 2>&1 || true
}
despublicar() {
  [ -f "$ENV_FILE" ] || fin "Linky no está instalado aquí."
  paso "Vuelta a la red interna"
  retirar_publicacion || fin "Linky no arrancó: ./servidor.sh estado"
  bien "Desde internet ya no se llega a Linky, y no quedan reglas suyas en la red"
  paso "${V}Listo:${N} $(direccion)"
}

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
  [ "$ram" -ge "$MIN_RAM_MB" ] && bien "$((ram / 1024)) GB de memoria" || mal "Solo hay $ram MB de memoria: se necesitan 4 GB (mejor 8)."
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
  local sitios=(https://dev.azure.com https://ripor.co https://calendar.google.com)
  [ -n "$IMAGENES" ] || sitios+=(https://registry-1.docker.io https://registry.npmjs.org https://proxy.golang.org)
  for sitio in "${sitios[@]}"; do
    curl -sS -m 15 -o /dev/null "$sitio" 2>/dev/null && bien "${sitio#https://}" || mal "Sin salida a ${sitio#https://}: pide que la abran en el firewall."
  done

  paso "Configuración ($ENV_FILE)"
  if [ ! -f "$ENV_FILE" ]; then mal "Falta $ENV_FILE: lo crea ./servidor.sh instalar"; return 1; fi
  local nombre ip tls p
  nombre="$(valor LINKY_SERVER_NAME)"; ip="$(valor LINKY_SERVER_IP)"; tls="$(valor LINKY_TLS)"
  [ -n "$nombre" ] && bien "Nombre: $nombre" || mal "Falta LINKY_SERVER_NAME."
  if [ -z "$ip" ]; then mal "Falta LINKY_SERVER_IP."
  elif ! ip -o -4 addr show | grep -qw "$ip"; then mal "La IP $ip no es de esta máquina (tiene $(ip_local))."
  elif ! es_privada "$ip"; then mal "La IP $ip es pública: aquí va la de la red interna. Para abrir Linky a internet: ./servidor.sh publicar --ip $ip"
  else bien "IP: $ip"; fi
  local resuelve; resuelve="$(getent ahostsv4 "$nombre" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
  if [ -z "$resuelve" ]; then aviso "$nombre aún no existe en el DNS: pide un registro que apunte a $ip. Mientras tanto se entra por la IP."
  elif [ "$resuelve" = "$ip" ] || es_privada "$resuelve"; then bien "El DNS conoce $nombre"
  else aviso "El DNS lleva $nombre a $resuelve, no a $ip."; fi
  if [ -n "$(valor LINKY_GOOGLE_CLIENT_ID)" ]; then
    local entrada; entrada="$(direccion)"; entrada="${entrada#https://}"; entrada="${entrada%%:*}"
    [[ "$entrada" =~ \.(local|lan|internal|intranet|home|corp|[0-9]+)$ ]] || [[ "$entrada" != *.* ]] && mal "Google no acepta el nombre $entrada: usa un dominio real, por ejemplo linky.empresa.com." || bien "Google: registra como URI de redirección $(direccion)/"
  fi
  for p in "$(puerto)" "$(v="$(valor LINKY_HTTP_PORT)"; echo "${v:-80}")"; do
    if [ -n "$(compose ps -q proxy 2>/dev/null || true)" ]; then bien "Puerto $p: lo usa Linky"
    elif command -v ss >/dev/null && ss -Hltn "sport = :$p" 2>/dev/null | grep -Eq "(^|[[:space:]])(0\.0\.0\.0|\*|\[::\]|$ip):$p"; then mal "El puerto $p ya lo usa otro programa. Elige otro: ./servidor.sh instalar $([ "$p" = "$(puerto)" ] && echo "--puerto 8443" || echo "--puerto-http 8080")"
    else bien "Puerto $p libre"; fi
  done
  if [ -n "$tls" ] && [ "$tls" != internal ]; then revisar_certificado "$nombre"
  elif publicado; then bien "Certificado de la red interna: CA propia"
  else bien "Certificado: CA propia (hay que instalar linky-ca.crt en los equipos)"; fi
  if publicado; then revisar_publicado; fi
  revisar_clave
  [ "$FALLAS" -eq 0 ]
}

# ¿$1 está dentro de $2 (o es la misma carpeta)?
dentro() { case "$(realpath -m "$1")/" in "$(realpath -m "$2")"/*) return 0 ;; *) return 1 ;; esac; }

# Dónde está la clave maestra, su huella (para comparar con la copia guardada aparte) y que no viaje con la base.
# $1=instalada: ya debería existir.
revisar_clave() {
  local dir clave huella d
  dir="$(secretos)"; clave="$dir/master.key"
  paso "Clave maestra"
  if [ ! -s "$clave" ]; then
    if [ "${1:-}" = instalada ]; then mal "Falta $clave: sin ella Linky no arranca. Ponla de nuevo desde la copia guardada aparte (una clave nueva no abre los datos)."
    else bien "Aún no hay: ./servidor.sh instalar la crea en $clave"; fi
    return 0
  fi
  huella="$(sha256sum "$clave" 2>/dev/null | cut -c1-16 || true)"
  bien "En $clave${huella:+ (huella sha256 $huella)}"
  printf '%s\n' "    Guarda una copia fuera de esta máquina y lejos de los respaldos: sin ella no se abren los datos ni los respaldos." \
    "    Para comprobar que tu copia es la misma: sha256sum <copia> empieza por la misma huella."
  for d in "$(valor LINKY_RESPALDOS_DIR)" "$COPIAS"; do
    [ -n "$d" ] || continue
    if dentro "$clave" "$d" || dentro "$d" "$dir"; then mal "La clave ($dir) y los respaldos o copias de la base ($d) quedan en la misma carpeta: quien copie una se lleva la otra. Sepáralas."; fi
  done
  if dentro "$dir" "$PWD" && [ -d "$COPIAS" ] && dentro "$COPIAS" "$PWD"; then
    aviso "Si respaldas la carpeta $PWD entera, excluye $dir: ahí está la clave, junto a las copias de la base de $COPIAS."
  fi
  return 0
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
  local dir imagen; dir="$(secretos)"; imagen=linky-servidor-linky-web:latest
  docker image inspect "$imagen" >/dev/null 2>&1 || imagen="$(sed -n 's/^ARG NODE_IMAGE=//p' Dockerfile)"
  mkdir -p "$dir/tls"; chmod 700 "$dir"
  docker run --rm --network none --user 0 --entrypoint sh -v "$dir:/s" -v "$PWD/web/scripts/docker-init.mjs:/docker-init.mjs:ro" -e LINKY_SECRETS_DIR=/s "$imagen" \
    -c 'node /docker-init.mjs >/dev/null && chown 1000:1000 /s/master.key /s/ai.key /s/google.secret && if [ -f /s/tls/linky.key ]; then chown 10001:10001 /s/tls /s/tls/linky.*; fi'
  bien "Secretos en $dir. Guarda aparte una copia de master.key: sin ella no se abren los datos ni los respaldos."
}

# Deja listas las imágenes de la versión $1 (un commit): las del archivo de --imagenes o, sin él, compiladas aquí.
preparar_imagenes() {
  if [ -z "$IMAGENES" ]; then compose build; return; fi
  local s v="${1:0:12}" arq
  docker load --quiet --input "$IMAGENES" || return 1
  arq="$(docker version --format '{{.Server.Arch}}')"
  for s in $SERVICIOS; do
    if [ -z "$(docker image inspect --format '{{.Id}}' "linky-servidor-$s:$v" 2>/dev/null || true)" ]; then mal "El archivo no trae la versión $v de $s: empácala de nuevo con ./servidor.sh empacar."; return 1; fi
    [ "$(docker image inspect --format '{{.Architecture}}' "linky-servidor-$s:$v")" = "$arq" ] || { mal "Las imágenes del archivo no son para esta máquina ($arq)."; return 1; }
    docker tag "linky-servidor-$s:$v" "linky-servidor-$s:latest" && docker rmi "linky-servidor-$s:$v" >/dev/null
  done
  bien "Imágenes de la versión $v cargadas"
}

empacar() {
  local archivo="${1:?falta el archivo, por ejemplo linky.tar.gz}" s v; v="$(git rev-parse HEAD | cut -c1-12)"
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fin "Hay cambios sin guardar en el código: solo se empaca una versión guardada en git."
  docker compose --env-file .env.servidor.example -f compose.servidor.yml build
  local lista=(); for s in $SERVICIOS; do docker tag "linky-servidor-$s:latest" "linky-servidor-$s:$v"; lista+=("linky-servidor-$s:$v"); done
  docker save "${lista[@]}" | gzip >"$archivo"
  bien "Versión $v en $archivo. En el servidor: ./servidor.sh actualizar --imagenes $(basename "$archivo")"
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
mantenimiento() { compose exec -T linky-web node /app/web/node_modules/tsx/dist/cli.mjs /app/web/server/mantenimiento.ts "$@"; }

instalar() {
  local nombre='' ip='' correo='' persona='' https='' http=''
  while [ $# -gt 0 ]; do
    case "$1" in
      --servidor) nombre="${2:?falta el nombre}"; shift 2 ;;
      --ip) ip="${2:?falta la IP}"; shift 2 ;;
      --puerto) https="${2:?falta el puerto}"; shift 2 ;;
      --puerto-http) http="${2:?falta el puerto}"; shift 2 ;;
      --correo) correo="${2:?falta el correo}"; shift 2 ;;
      --nombre) persona="${2:?falta el nombre}"; shift 2 ;;
      --imagenes) IMAGENES="${2:?falta el archivo}"; shift 2 ;;
      *) fin "Opción desconocida: $1" ;;
    esac
  done
  [ -z "$IMAGENES" ] || [ -f "$IMAGENES" ] || fin "No existe el archivo $IMAGENES"
  configurar "$nombre" "$ip"
  [ -z "$https" ] || poner LINKY_HTTPS_PORT "$https"
  [ -z "$http" ] || poner LINKY_HTTP_PORT "$http"
  revisar || fin "Corrige lo marcado con ✖ y vuelve a correr ./servidor.sh instalar"
  paso "Instalación"
  preparar_imagenes "$(git rev-parse HEAD)" || fin "No se pudieron preparar las imágenes."
  crear_secretos
  compose up -d --no-build --wait --wait-timeout 300 || { compose logs --tail 40; fin "Linky no arrancó: arriba están los últimos registros."; }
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
  paso "${V}Listo:${N} $(direccion)"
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

# La copia de la regla de red que corre la máquina queda igual a la de esta versión.
renovar_red() {
  if ! publicado || cmp -s "$RED_SCRIPT" "$RED_COPIA"; then return 0; fi
  red instalar || aviso "No se pudo poner al día la regla de red (la anterior sigue puesta): ./servidor.sh publicar"
}

actualizar() {
  local forzar='' antes despues s
  while [ $# -gt 0 ]; do
    case "$1" in
      --forzar) forzar=1; shift ;;
      --imagenes) IMAGENES="${2:?falta el archivo}"; shift 2 ;;
      *) fin "Opción desconocida: $1" ;;
    esac
  done
  [ -z "$IMAGENES" ] || [ -f "$IMAGENES" ] || fin "No existe el archivo $IMAGENES"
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
  # Las imágenes se preparan con la versión actual en marcha: si algo falla, nadie se entera.
  if ! (preparar_imagenes "$despues" && crear_secretos); then
    for s in $SERVICIOS; do docker tag "linky-servidor-$s:anterior" "linky-servidor-$s:latest"; done
    git reset --quiet --keep "$antes"
    fin "La versión nueva no se pudo preparar: sigue funcionando la anterior."
  fi
  if compose up -d --no-build --wait --wait-timeout 180 && salud; then
    bd 'DROP DATABASE IF EXISTS linky_descartada WITH (FORCE)'
    renovar_red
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
  if publicado; then renovar_red
  elif [ "$(valor LINKY_PUBLICADO)" = 1 ]; then aviso "Esta versión no sabe publicarse en internet: Linky quedó solo en la red interna."; fi
}

estado() {
  compose ps
  paso "Versión: $(git log -1 --format='%h %s')"
  salud && bien "Linky y su base responden" || mal "Linky no responde: docker compose --env-file $ENV_FILE -f compose.servidor.yml logs --tail 100 linky-web"
  if publicado; then revisar_publicado; fi
  revisar_clave instalada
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
  publicar) publicar "$@" ;;
  despublicar) despublicar ;;
  empacar) empacar "$@" ;;
  ilegibles) mantenimiento ilegibles "$@" ;;
  *) sed -n '2,13s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; [ -z "$orden" ] || exit 1 ;;
esac
