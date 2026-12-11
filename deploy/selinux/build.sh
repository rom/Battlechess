#!/usr/bin/env bash
# Builds and installs the Battlechess SELinux policy module, labels the port
# and the installed files. Requires selinux-policy-devel (Fedora/RHEL) or
# selinux-policy-dev (Debian).
#
# Usage: sudo deploy/selinux/build.sh [PORTS]
#   PORTS  the server's port or range (default 8080). 80/443 are already
#          http_port_t, which the module allows as well.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v make >/dev/null || [ ! -f /usr/share/selinux/devel/Makefile ]; then
  echo "error: SELinux policy development files not found (install selinux-policy-devel)" >&2
  exit 1
fi
ports=${1:-8080}
[[ "$ports" =~ ^[0-9]+(-[0-9]+)?$ ]] || { echo "invalid port or range: $ports" >&2; exit 1; }

make -f /usr/share/selinux/devel/Makefile battlechess.pp
semodule -i battlechess.pp

# 8080 is http_cache_port_t on most policies; only label ports that are free
if ! semanage port -l | grep -qw "$ports"; then
  semanage port -a -t battlechess_port_t -p tcp "$ports" 2>/dev/null || semanage port -m -t battlechess_port_t -p tcp "$ports"
fi

for path in /usr/local/bin/battlechess /etc/battlechess /var/lib/battlechess /var/lib/private/battlechess; do
  [ -e "$path" ] && restorecon -RF "$path"
done
echo "SELinux module installed. Check with:"
echo "  semodule -l | grep battlechess"
echo "  ps -eZ | grep battlechess_t"
