#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
if ! command -v sshd >/dev/null; then
apt-get -o Acquire::Retries=2 update -qq
apt-get -o Acquire::Retries=2 install -y -qq --no-install-recommends openssh-server openssh-client >/dev/null
fi
mkdir -p /run/sshd /state
cp /certs/fixture_host /state/host
cp /certs/fixture_client /state/client
chmod 600 /state/host /state/client
id fixture >/dev/null 2>&1 || useradd -m -s /bin/sh fixture
mkdir -p /home/fixture/.ssh
cp /certs/fixture_client.pub /home/fixture/.ssh/authorized_keys
chown -R fixture:fixture /home/fixture/.ssh
chmod 700 /home/fixture/.ssh
chmod 600 /home/fixture/.ssh/authorized_keys
# The account can authenticate only by the supplied fixture public key.
passwd -d fixture >/dev/null
/usr/sbin/sshd -p 2222 -h /state/host -o AllowUsers=fixture -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o PermitRootLogin=no
exec /target/debug/agentsandbox-runner /certs/ssh.json
