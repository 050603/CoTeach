#!/bin/sh
# Install host-wide sampling independently of the application release lifecycle.
set -eu

if [ "$#" -ne 1 ]; then
  echo "Usage: sudo $0 <existing log-reader user>" >&2
  exit 2
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "System-wide /proc/<pid>/io collection requires root; run this installer with sudo." >&2
  exit 1
fi
reader_group=$(id -gn -- "$1")
case "$reader_group" in
  ''|*[!a-zA-Z0-9_.-]*) echo "Unsupported log-reader group name" >&2; exit 2 ;;
esac
if [ ! -x /usr/bin/pidstat ]; then
  echo "Install the distribution's sysstat package before running this installer." >&2
  exit 1
fi
deploy_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
staging_dir=$(mktemp -d)
trap 'rm -rf -- "$staging_dir"' EXIT HUP INT TERM
sed "s/@READ_GROUP@/$reader_group/g" "$deploy_dir/systemd/openpbl-process-history.service" > "$staging_dir/openpbl-process-history.service"
systemd-analyze verify "$staging_dir/openpbl-process-history.service"
install -d -o root -g "$reader_group" -m 0750 /var/lib/openpbl-process-history
install -o root -g root -m 0644 "$staging_dir/openpbl-process-history.service" /etc/systemd/system/openpbl-process-history.service
systemctl daemon-reload
systemctl enable openpbl-process-history.service
# Apply a changed reader group or sampling command on subsequent installs too.
systemctl restart openpbl-process-history.service
systemctl is-active --quiet openpbl-process-history.service
echo "Host-wide pidstat enabled: /var/lib/openpbl-process-history (30-second samples, seven-day retention)."
