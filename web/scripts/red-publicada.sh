#!/usr/bin/env bash
# Puerta de internet de Linky en una máquina compartida con otras aplicaciones. Lo usa ./servidor.sh publicar; necesita root.
#
# Lo que llega de internet al puerto 443 pasa a Linky; lo que llega de redes privadas sigue su camino de siempre. Los puertos
# que publican otros contenedores no responden a internet. No cambia reglas ni contenedores ajenos: usa una cadena propia
# (LINKY-PUBLICO) en las tablas nat y filter, y un salto hacia ella al comienzo de PREROUTING y de DOCKER-USER.
#
#   red-publicada.sh plan       muestra las reglas, sin cambiar nada
#   red-publicada.sh instalar   las aplica y las deja puestas tras cada arranque
#   red-publicada.sh aplicar    las repone si faltan (lo corre systemd al arrancar y cada minuto)
#   red-publicada.sh comprobar  dice si están completas y en su lugar
#   red-publicada.sh quitar     borra todo lo anterior
#
# instalar y plan leen del entorno: DESTINO (IP fija del proxy de Linky), PUERTO_DESTINO, PUERTO y PRIVADAS.
set -Eeuo pipefail

CONF=/etc/linky/red-publicada.conf
COPIA=/usr/local/lib/linky/red-publicada.sh
UNIDAD=linky-red-publicada
CADENA=LINKY-PUBLICO
# Conexiones a la vez desde una misma dirección: una oficina entera sale por una sola.
MAX_CONEXIONES=400

ipt() { iptables -w 10 "$@"; }
fin() { printf '%s\n' "$*" >&2; exit 1; }

leer() {
  if [ -z "${DESTINO:-}" ] && [ -f "$CONF" ]; then . "$CONF"; fi
  [[ "${DESTINO:-}" =~ ^[0-9.]+$ ]] || fin "Falta la IP del proxy de Linky (DESTINO)."
  PUERTO="${PUERTO:-443}"; PUERTO_DESTINO="${PUERTO_DESTINO:-8443}"
  [[ "$PUERTO$PUERTO_DESTINO" =~ ^[0-9]+$ ]] || fin "Puerto inválido."
  local r
  for r in ${PRIVADAS:?falta PRIVADAS}; do [[ "$r" =~ ^[0-9.]+(/[0-9]+)?$ ]] || fin "Red inválida: $r"; done
}

# Las reglas completas de las dos cadenas, en el formato de iptables-restore. $1: con límite de conexiones o sin él.
reglas() {
  local r
  printf '*nat\n:%s - [0:0]\n' "$CADENA"
  for r in $PRIVADAS; do printf -- '-A %s -s %s -j RETURN\n' "$CADENA" "$r"; done
  printf -- '-A %s -p tcp -j DNAT --to-destination %s:%s\nCOMMIT\n' "$CADENA" "$DESTINO" "$PUERTO_DESTINO"
  printf '*filter\n:%s - [0:0]\n' "$CADENA"
  printf -- '-A %s -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN\n' "$CADENA"
  for r in $PRIVADAS; do printf -- '-A %s -s %s -j RETURN\n' "$CADENA" "$r"; done
  [ "$1" != limite ] || printf -- '-A %s -d %s/32 -p tcp -m tcp --syn -m connlimit --connlimit-above %s --connlimit-mask 32 -j DROP\n' "$CADENA" "$DESTINO" "$MAX_CONEXIONES"
  printf -- '-A %s -d %s/32 -p tcp -m tcp --dport %s -m conntrack --ctstate DNAT --ctorigdstport %s -j RETURN\n' "$CADENA" "$DESTINO" "$PUERTO_DESTINO" "$PUERTO"
  printf -- '-A %s -m conntrack --ctstate DNAT -j DROP\nCOMMIT\n' "$CADENA"
}

SALTO_NAT() { printf '%s\n' -p tcp -m tcp --dport "$PUERTO" -m addrtype --dst-type LOCAL -j "$CADENA"; }
SALTO_FILTRO() { printf '%s\n' -j "$CADENA"; }

# El salto queda de primero (antes del de Docker) y una sola vez. Se pone el nuevo antes de quitar el corrido: sin huecos.
saltar() {
  local tabla="$1" cadena="$2" primera n; shift 2
  primera="$(ipt -t "$tabla" -S "$cadena" | grep -m1 '^-A' || true)"
  if [[ "$primera" != *" -j $CADENA" ]]; then ipt -t "$tabla" -I "$cadena" 1 "$@"; fi
  while n="$(ipt -t "$tabla" -S "$cadena" | grep '^-A' | grep -n -- " -j $CADENA\$" | sed -n '2s/:.*//p')" && [ -n "$n" ]; do ipt -t "$tabla" -D "$cadena" "$n"; done
}

aplicar() {
  leer
  reglas limite | iptables-restore -w 10 --noflush 2>/dev/null || reglas '' | iptables-restore -w 10 --noflush
  # Antes de que Docker arranque, su cadena aún no existe: al arrancar la conserva con lo que tenga.
  ipt -N DOCKER-USER 2>/dev/null || true
  local nat filtro
  mapfile -t nat < <(SALTO_NAT); mapfile -t filtro < <(SALTO_FILTRO)
  saltar filter DOCKER-USER "${filtro[@]}"
  saltar nat PREROUTING "${nat[@]}"
}

comprobar() {
  leer
  local falla=0
  [[ "$(ipt -t nat -S PREROUTING 2>/dev/null | grep -m1 '^-A' || true)" == *"--dport $PUERTO "*" -j $CADENA" ]] || { echo "Falta la regla que lleva internet a Linky."; falla=1; }
  ipt -t nat -S "$CADENA" 2>/dev/null | grep -q -- "--to-destination $DESTINO:$PUERTO_DESTINO\$" || { echo "La regla no apunta a Linky ($DESTINO:$PUERTO_DESTINO)."; falla=1; }
  [[ "$(ipt -S DOCKER-USER 2>/dev/null | grep -m1 '^-A' || true)" == *" -j $CADENA" ]] && ipt -S "$CADENA" 2>/dev/null | grep -q -- '--ctstate DNAT -j DROP' || { echo "Falta la regla que cierra los demás contenedores a internet."; falla=1; }
  if ipt -S FORWARD 2>/dev/null | grep -q -- '-j DOCKER' && ! ipt -S FORWARD | grep -q -- '-j DOCKER-USER'; then echo "Docker no está usando su cadena DOCKER-USER."; falla=1; fi
  return "$falla"
}

instalar() {
  leer
  install -d -m 755 /etc/linky "$(dirname "$COPIA")"
  # La copia es de root: systemd nunca ejecuta un archivo que otra cuenta pueda cambiar.
  [ "$(realpath "$0")" = "$COPIA" ] || install -m 755 -o root -g root "$0" "$COPIA"
  printf 'DESTINO=%s\nPUERTO_DESTINO=%s\nPUERTO=%s\nPRIVADAS="%s"\n' "$DESTINO" "$PUERTO_DESTINO" "$PUERTO" "$PRIVADAS" >"$CONF"
  chmod 644 "$CONF"
  aplicar
  command -v systemctl >/dev/null && [ -d /run/systemd/system ] || { echo "Sin systemd: las reglas no vuelven solas tras reiniciar la máquina."; return; }
  cat >"/etc/systemd/system/$UNIDAD.service" <<EOF
[Unit]
Description=Linky: lo que llega de internet al $PUERTO pasa a Linky
Wants=network-pre.target
After=network-pre.target
Before=docker.service

[Service]
Type=oneshot
ExecStart=$COPIA aplicar
LogLevelMax=notice

[Install]
WantedBy=multi-user.target
EOF
  cat >"/etc/systemd/system/$UNIDAD.timer" <<EOF
[Unit]
Description=Linky: repone su regla de red si algo la borra

[Timer]
OnBootSec=30s
OnUnitInactiveSec=60s
AccuracySec=5s

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --quiet "$UNIDAD.service" "$UNIDAD.timer"
  systemctl restart "$UNIDAD.service" "$UNIDAD.timer"
}

quitar() {
  if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then
    systemctl disable --now --quiet "$UNIDAD.timer" "$UNIDAD.service" 2>/dev/null || true
    rm -f "/etc/systemd/system/$UNIDAD.service" "/etc/systemd/system/$UNIDAD.timer"
    systemctl daemon-reload
  fi
  local par tabla cadena n
  for par in nat:PREROUTING filter:DOCKER-USER; do
    tabla="${par%%:*}"; cadena="${par#*:}"
    while n="$(ipt -t "$tabla" -S "$cadena" 2>/dev/null | grep '^-A' | grep -n -- " -j $CADENA\$" | sed -n '1s/:.*//p')" && [ -n "$n" ]; do ipt -t "$tabla" -D "$cadena" "$n"; done
    ipt -t "$tabla" -F "$CADENA" 2>/dev/null || true
    ipt -t "$tabla" -X "$CADENA" 2>/dev/null || true
  done
  rm -f "$CONF" "$COPIA"
  rmdir /etc/linky "$(dirname "$COPIA")" 2>/dev/null || true
}

plan() {
  leer
  printf 'iptables -t nat -I PREROUTING 1 %s\n' "$(SALTO_NAT | paste -sd' ')"
  printf 'iptables -I DOCKER-USER 1 %s\n' "$(SALTO_FILTRO | paste -sd' ')"
  reglas limite
}

case "${1:-}" in
  plan) plan ;;
  instalar | aplicar | comprobar | quitar)
    [ "$(id -u)" = 0 ] || fin "Necesita root: córrelo con sudo."
    command -v iptables >/dev/null && command -v iptables-restore >/dev/null || fin "Falta iptables."
    "$1" ;;
  *) sed -n '2,16s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; exit 1 ;;
esac
