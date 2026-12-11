#!/usr/bin/env bash
# Installs Battlechess as a hardened systemd service.
#
# Usage: sudo scripts/install.sh [-b BINARY] [-p PORT]
#        sudo scripts/install.sh --uninstall
#   -b BINARY  server binary          (default: ./bin/battlechess, see 'make build')
#   -p PORT    port for a new config  (default: 8080)
#
# What it does:
#   * creates the system user "battlechess"
#   * installs the binary to /usr/local/bin/battlechess (root owned)
#   * creates /etc/battlechess/config.json (if absent) with
#     dataDir=/var/lib/battlechess
#   * installs deploy/systemd/* (service + certificate reload path unit)
#   * loads the SELinux module (SELinux enabled and devel files present) or
#     the AppArmor profile (AppArmor enabled)
#   * enables and starts battlechess.service
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
units=(battlechess.service battlechess-certs-reload.path battlechess-certs-reload.service)

if [ "${1:-}" = "--uninstall" ]; then
  systemctl disable --now battlechess.service battlechess-certs-reload.path 2>/dev/null || true
  for u in "${units[@]}"; do rm -f "/etc/systemd/system/$u"; done
  systemctl daemon-reload
  rm -f /usr/local/bin/battlechess
  if [ -d /usr/local/share/doc/battlechess ]; then rm -r /usr/local/share/doc/battlechess; fi
  command -v semodule >/dev/null && semodule -r battlechess 2>/dev/null || true
  if [ -f /etc/apparmor.d/usr.local.bin.battlechess ]; then
    apparmor_parser -R /etc/apparmor.d/usr.local.bin.battlechess 2>/dev/null || true
    rm -f /etc/apparmor.d/usr.local.bin.battlechess
  fi
  echo "Uninstalled. Configuration (/etc/battlechess) and scores (/var/lib/battlechess) were kept."
  exit 0
fi

bin=$root/bin/battlechess port=8080
while getopts "b:p:h" o; do
  case "$o" in
    b) bin=$OPTARG ;;
    p) port=$OPTARG ;;
    *) sed -n '2,17p' "$0"; exit 1 ;;
  esac
done
[ -x "$bin" ] || { echo "binary $bin not found; run 'make build' first" >&2; exit 1; }
[[ "$port" =~ ^[0-9]+$ ]] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || { echo "invalid port" >&2; exit 1; }

if ! id battlechess >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir /var/lib/battlechess \
    --shell "$(command -v nologin || echo /bin/false)" --comment "Battlechess server" battlechess
  echo "created system user battlechess"
fi

install -o root -g root -m 0755 "$bin" /usr/local/bin/battlechess.new
mv -f /usr/local/bin/battlechess.new /usr/local/bin/battlechess

install -d -o root -g root -m 0755 /usr/local/share/doc/battlechess
install -m 0644 "$root"/docs/*.md /usr/local/share/doc/battlechess/

install -d -o root -g battlechess -m 0750 /etc/battlechess
install -d -o root -g battlechess -m 0750 /etc/battlechess/tls
install -d -o battlechess -g battlechess -m 0700 /var/lib/battlechess
for f in /etc/battlechess/tls/*.pem; do [ -e "$f" ] && chown root:battlechess "$f" && chmod 0640 "$f"; done
if [ ! -f /etc/battlechess/config.json ]; then
  sed -e 's#"dataDir": "data",#"dataDir": "/var/lib/battlechess",#' \
      -e "s#\"port\": 8080,#\"port\": $port,#" \
      "$root/configs/battlechess.json" > /etc/battlechess/config.json
  chown root:battlechess /etc/battlechess/config.json
  chmod 0640 /etc/battlechess/config.json
  echo "created /etc/battlechess/config.json"
fi
setpriv=()
command -v setpriv >/dev/null && setpriv=(setpriv --reuid=battlechess --regid=battlechess --init-groups --)
"${setpriv[@]}" /usr/local/bin/battlechess -config /etc/battlechess/config.json -check-config

for u in "${units[@]}"; do install -m 0644 "$root/deploy/systemd/$u" "/etc/systemd/system/$u"; done
if [ "$port" != 8080 ]; then
  sed -i "s/^SocketBindAllow=tcp:8080$/SocketBindAllow=tcp:$port/" /etc/systemd/system/battlechess.service
fi

if command -v selinuxenabled >/dev/null && selinuxenabled; then
  if [ -f /usr/share/selinux/devel/Makefile ]; then
    "$root/deploy/selinux/build.sh" "$port"
  else
    echo "SELinux is enabled but selinux-policy-devel is missing; Battlechess runs unconfined by SELinux." >&2
  fi
elif [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null; then
  install -m 0644 "$root/deploy/apparmor/usr.local.bin.battlechess" /etc/apparmor.d/usr.local.bin.battlechess
  apparmor_parser -r /etc/apparmor.d/usr.local.bin.battlechess
  echo "AppArmor profile loaded (battlechess)"
fi

systemctl daemon-reload
systemctl enable battlechess.service
systemctl restart battlechess.service
[ -f /etc/battlechess/tls/fullchain.pem ] && systemctl enable --now battlechess-certs-reload.path || true
systemctl --no-pager status battlechess.service | head -5 || true
cat <<MSG

Installed. Next steps:
  * edit /etc/battlechess/config.json (port, TLS, defaults) and: systemctl restart battlechess
  * security exposure report: systemd-analyze security battlechess.service
  * logs: journalctl -u battlechess -f
MSG
