#!/bin/zsh
# Once per Mac: a certificate of your own for the apps built here, in a keychain of its own. With it macOS knows a new
# build as the same app and keeps what you allowed. It proves nothing to other Macs. `build.ts` uses it when it is there.
set -euo pipefail
umask 077
at="$HOME/.z7-code-signing/mac"
[ ! -e "$at" ] || { echo "There is one already, in $at. Nothing was changed."; exit 0; }
mkdir -p "${at:h}"
new="$(mktemp -d "${at:h}/.mac.XXXXXX")"
trap 'rm -rf "$new"' EXIT
/usr/bin/openssl rand -hex 24 > "$new/password.txt"
cat > "$new/about.cnf" <<'C'
[req]
distinguished_name = name
x509_extensions = use
prompt = no
[name]
CN = Z7 Code on this Mac
[use]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
C
/usr/bin/openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 7300 -config "$new/about.cnf" -keyout "$new/key.pem" -out "$new/certificate.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$new/key.pem" -in "$new/certificate.pem" -name "Z7 Code on this Mac" -passout "file:$new/password.txt" -out "$new/key.p12"
password="$(cat "$new/password.txt")"
# Given on the input, so the password stands in no list of running programs.
/usr/bin/security -i > /dev/null <<C
create-keychain -p $password "$new/z7.keychain-db"
set-keychain-settings "$new/z7.keychain-db"
unlock-keychain -p $password "$new/z7.keychain-db"
import "$new/key.p12" -k "$new/z7.keychain-db" -P $password -T /usr/bin/codesign
set-key-partition-list -S apple-tool:,apple: -s -k $password "$new/z7.keychain-db"
C
/usr/bin/security find-identity -p codesigning "$new/z7.keychain-db" | grep -q "Z7 Code on this Mac" || { echo "The certificate could not be made, so nothing was changed."; exit 1; }
rm -f "$new/key.pem" "$new/key.p12" "$new/about.cnf"
mv "$new" "$at"
trap 'rm -rf "$at"' EXIT
# Tried at once: locked and opened again as the build does it, without macOS asking anybody.
/usr/bin/security lock-keychain "$at/z7.keychain-db"
print -r -- "unlock-keychain -p $password \"$at/z7.keychain-db\"" | /usr/bin/security -i > /dev/null || { echo "The certificate can't be used, so nothing was changed. Run this again."; exit 1; }
trap - EXIT
echo "Done. The next app you build here is signed with it. macOS asks once more what it may open, and then not again."
