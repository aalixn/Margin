#!/bin/bash
# One-time setup: makes a code-signing certificate that lives only in this Mac's login keychain,
# so `npm run install-app` signs Margin-solo the same way every time. macOS then keeps the permissions
# you gave it (Screen Recording, Files & Folders, Automation) across reinstalls instead of forgetting them.
# Run from the project folder:  npm run signing-cert
set -e
NAME="Margin Local Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

if security find-identity -v -p codesigning | grep -q "$NAME"; then
  echo "✓ \"$NAME\" is already set up. Run: npm run install-app"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cat > "$TMP/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF

echo "→ Making the certificate…"
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$TMP/cert.cnf" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
PASS="margin-$RANDOM$RANDOM"
/usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -name "$NAME" \
  -out "$TMP/cert.p12" -passout "pass:$PASS"

echo "→ Adding it to your login keychain…"
security import "$TMP/cert.p12" -k "$KEYCHAIN" -P "$PASS" -T /usr/bin/codesign >/dev/null

echo "→ macOS will ask for your Mac password to trust it for signing apps (on this Mac only)…"
security add-trusted-cert -r trustRoot -p codeSign -k "$KEYCHAIN" "$TMP/cert.pem"

if security find-identity -v -p codesigning | grep -q "$NAME"; then
  echo "✓ Done. Now run: npm run install-app"
  echo "  If macOS asks whether codesign may use the key, click Always Allow."
else
  echo "✗ The certificate was added but macOS doesn't list it for signing yet. Open Keychain Access,"
  echo "  find \"$NAME\", and under Trust set Code Signing to Always Trust."
  exit 1
fi
