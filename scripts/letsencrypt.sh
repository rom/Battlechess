#!/usr/bin/env bash
# Obtains and renews a Let's Encrypt certificate for Battlechess with certbot
# (or acme.sh when certbot is missing), installs it into /etc/battlechess/tls
# and reloads the server (SIGHUP re-reads the files without dropping players).
#
# Usage:
#   sudo scripts/letsencrypt.sh -d chess.example.com [-m admin@example.com] [options]
# Options:
#   -d DOMAIN   host name (repeatable; the first one names the certificate)
#   -m EMAIL    account e-mail for expiry notices
#   -w DIR      webroot for http-01 challenges. Configure Battlechess with
#               "tls": {"redirectHttpPort": 80, "acmeWebroot": DIR} so the
#               running server answers the challenges (no downtime).
#               Without -w, certbot's standalone mode is used (port 80 must be free).
#   -p PLUGIN   dns-01 plugin instead (certbot: dns-<provider>; acme.sh: dns_<provider>)
#   -P FILE     certbot DNS plugin credentials file
#   -t DIR      target directory           (default /etc/battlechess/tls)
#   -s          Let's Encrypt staging environment (for testing)
#   -r          only install the renewal deploy hook, do not request
set -euo pipefail

domains=() email="" webroot="" staging=0 hook_only=0 plugin="" creds="" target=/etc/battlechess/tls
while getopts "d:m:w:p:P:t:srh" o; do
  case "$o" in
    d) domains+=("$OPTARG") ;;
    m) email=$OPTARG ;;
    w) webroot=$OPTARG ;;
    p) plugin=$OPTARG ;;
    P) creds=$OPTARG ;;
    t) target=$OPTARG ;;
    s) staging=1 ;;
    r) hook_only=1 ;;
    *) sed -n '2,19p' "$0"; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "run as root" >&2; exit 1; }
[ ${#domains[@]} -gt 0 ] || { echo "at least one -d DOMAIN is required" >&2; exit 1; }
name_re='^(\*\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
for d in "${domains[@]}"; do [[ "$d" =~ $name_re ]] || { echo "invalid domain: $d" >&2; exit 1; }; done
name=${domains[0]#\*.}

install -d -m 0750 "$target"
getent group battlechess >/dev/null 2>&1 && chgrp battlechess "$target"

# deploy hook: copies the renewed certificate atomically and reloads the server
hook=/etc/letsencrypt/renewal-hooks/deploy/battlechess.sh
install -d /etc/letsencrypt/renewal-hooks/deploy
cat > "$hook" <<HOOK
#!/bin/sh
# Installed by battlechess scripts/letsencrypt.sh
set -e
live=/etc/letsencrypt/live/$name
[ -n "\${RENEWED_LINEAGE:-}" ] && [ "\$RENEWED_LINEAGE" != "\$live" ] && exit 0
umask 077
grp=root; getent group battlechess >/dev/null 2>&1 && grp=battlechess
install -m 0644 "\$live/fullchain.pem" "$target/fullchain.pem.new"
install -m 0640 -g "\$grp" "\$live/privkey.pem" "$target/privkey.pem.new"
mv -f "$target/privkey.pem.new" "$target/privkey.pem"
mv -f "$target/fullchain.pem.new" "$target/fullchain.pem"
command -v restorecon >/dev/null 2>&1 && restorecon -R "$target" || true
systemctl reload battlechess.service 2>/dev/null || pkill -HUP -x battlechess || true
HOOK
chmod 0755 "$hook"
echo "deploy hook installed: $hook"
[ "$hook_only" -eq 1 ] && exit 0

dargs=()
for d in "${domains[@]}"; do dargs+=(-d "$d"); done
echo "requesting a certificate for: ${domains[*]}"

if command -v certbot >/dev/null; then
  args=(certonly --non-interactive --agree-tos --keep-until-expiring --expand --cert-name "$name"
        --key-type ecdsa "${dargs[@]}")
  if [ -n "$email" ]; then args+=(-m "$email"); else args+=(--register-unsafely-without-email); fi
  [ "$staging" -eq 1 ] && args+=(--staging)
  if [ -n "$plugin" ]; then
    args+=("--$plugin")
    [ -n "$creds" ] && args+=("--$plugin-credentials" "$creds")
  elif [ -n "$webroot" ]; then
    install -d "$webroot/.well-known/acme-challenge"
    args+=(--webroot -w "$webroot")
  else
    args+=(--standalone --preferred-challenges http)
  fi
  certbot "${args[@]}"
  RENEWED_LINEAGE=/etc/letsencrypt/live/$name "$hook"
  echo "Renewal runs from certbot's systemd timer or cron job; the deploy hook reloads Battlechess."
elif command -v acme.sh >/dev/null || [ -x "$HOME/.acme.sh/acme.sh" ]; then
  acme=$(command -v acme.sh || echo "$HOME/.acme.sh/acme.sh")
  args=(--issue "${dargs[@]}" --keylength ec-256 --server letsencrypt)
  [ "$staging" -eq 1 ] && args+=(--staging)
  if [ -n "$plugin" ]; then args+=(--dns "$plugin")
  elif [ -n "$webroot" ]; then args+=(-w "$webroot")
  else args+=(--standalone); fi
  if [ -n "$email" ]; then "$acme" --register-account -m "$email" --server letsencrypt || true; fi
  "$acme" "${args[@]}" || [ $? -eq 2 ]   # 2 = not due for renewal
  "$acme" --install-cert -d "${domains[0]}" --ecc \
    --fullchain-file "$target/fullchain.pem" --key-file "$target/privkey.pem" \
    --reloadcmd "chgrp battlechess $target/privkey.pem 2>/dev/null; chmod 0640 $target/privkey.pem; systemctl reload battlechess.service || pkill -HUP -x battlechess"
else
  echo "neither certbot nor acme.sh found; install one of them (e.g. apt install certbot)" >&2
  exit 1
fi

cat <<MSG

Certificate installed in $target. In /etc/battlechess/config.json set:
  "port": 443,
  "tls": { "enabled": true, "certFile": "$target/fullchain.pem", "keyFile": "$target/privkey.pem",
           "redirectHttpPort": 80, "hstsMaxAge": 31536000${webroot:+, "acmeWebroot": "$webroot"} }
then allow CAP_NET_BIND_SERVICE in battlechess.service (docs/INSTALL.md) or
keep port 8080 behind a reverse proxy.
MSG
