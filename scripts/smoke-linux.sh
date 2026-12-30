#!/bin/bash
# Installs the package on this computer and drives it, then the AppImage. Only for a computer that is thrown away
# afterwards (GitHub's): it lets this user do everything without a password.
set -eu
[ -n "${CI:-}" ] || { echo 'only on CI'; exit 1; }
cd "$(dirname "$0")/.."
shots=${1:-dist/shots}
v=$(node -p "require('./package.json').version")
# The deb must ask with its own question, the AppImage with the general one, so only that is allowed each time.
allow() {
  sudo mkdir -p /etc/polkit-1/rules.d /etc/polkit-1/localauthority/50-local.d
  sudo tee /etc/polkit-1/rules.d/00-raha-test.rules >/dev/null <<R
polkit.addRule(function (action, subject) { if (subject.user === '$(id -un)' && action.id === '$1') return polkit.Result.YES; });
R
  # Ubuntu 22.04 knows only the older way of writing this.
  printf '[raha test]\nIdentity=unix-user:%s\nAction=%s\nResultAny=yes\nResultInactive=yes\nResultActive=yes\n' "$(id -un)" "$1" | sudo tee /etc/polkit-1/localauthority/50-local.d/raha-test.pkla >/dev/null
  sleep 3
}
run() { dbus-run-session -- xvfb-run -a -s '-screen 0 1400x1000x24' node scripts/smoke.js "$shots/$1" "$2"; }
fail=0

sudo apt-get install -y "./dist/Raha-Linux-$v.deb"
pkaction --action-id app.raha.tunnel | grep raha # older ones say 1 although all is well
[ "$(stat -c '%U %a' /opt/Raha/resources/raha-tunnel)" = 'root 755' ]
allow app.raha.tunnel
run deb /opt/Raha/raha || fail=1
sudo apt-get remove -y raha-vpn
[ ! -e /usr/share/polkit-1/actions/app.raha.policy ]

chmod +x "dist/Raha-Linux-$v.AppImage"
allow org.freedesktop.policykit.exec
run appimage "$PWD/dist/Raha-Linux-$v.AppImage" || fail=1
exit $fail
