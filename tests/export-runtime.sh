#!/bin/sh
set -eu
out=/work/target/linux/asb-dist
root=/work/target/linux/asb-runtime
mkdir -p "$out" "$root/etc/ssl/certs" "$root/tmp" "$root/workspace" "$root/var/lib/agentsandbox"
chmod 1777 "$root/tmp" "$root/workspace"
for p in agentsandbox-server agentsandbox-runner agentsandboxctl; do strip -o "$out/$p" "/work/target/linux/debug/$p"; done
arch=$(rustc -vV | sed -n 's/^host: //p')
strip -o "$out/agentsandbox-guest" "/work/target/linux/$arch/debug/agentsandbox-guest"
for bin in "$out/agentsandbox-server" /bin/sh /bin/bash /bin/cat /bin/sleep /usr/bin/id /usr/bin/env; do
 case "$bin" in /bin/*|/usr/bin/*) cp -L --parents "$bin" "$root";; esac
 ldd "$bin" | awk '/=> \//{print $3} /^[[:space:]]*\//{print $1}' | while read -r lib; do cp -L --parents "$lib" "$root"; done
done
cp /etc/ssl/certs/ca-certificates.crt "$root/etc/ssl/certs/"
cp /etc/passwd /etc/group /etc/nsswitch.conf "$root/etc/"
