#!/bin/bash
# Installiert oder aktualisiert die API auf dem Hauptserver. Dort im entpackten Paket als root ausfuehren.
# Node liegt eigenstaendig in /opt/steinabi/node (offizielles Paket, 22.x).
# Fasst Daten (/var/lib/steinabi) und Einstellungen (/etc/steinabi) nicht an.
set -euo pipefail
cd "$(dirname "$0")/.."
id steinabi >/dev/null 2>&1 || useradd --system --home-dir /var/lib/steinabi --shell /usr/sbin/nologin steinabi
install -d -m 755 /opt/steinabi; install -d -m 700 /etc/steinabi
rm -rf /opt/steinabi/dist.neu; cp -r dist /opt/steinabi/dist.neu
rm -rf /opt/steinabi/node_modules.neu; cp -r node_modules /opt/steinabi/node_modules.neu
cp package.json /opt/steinabi/
for d in dist node_modules; do rm -rf /opt/steinabi/$d.alt; [ -e /opt/steinabi/$d ] && mv /opt/steinabi/$d /opt/steinabi/$d.alt; mv /opt/steinabi/$d.neu /opt/steinabi/$d; done
install -m 755 deploy/steinabi-backup /usr/local/sbin/
install -m 644 deploy/*.service deploy/*.timer /etc/systemd/system/
chown -R root:root /opt/steinabi; chmod -R go-w,a+rX /opt/steinabi
systemctl daemon-reload
if systemctl is-active -q steinabi-api; then systemctl restart steinabi-api; fi
echo installiert
