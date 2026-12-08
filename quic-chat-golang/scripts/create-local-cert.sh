#!/usr/bin/env sh
set -eu

mkdir -p certs

if ! command -v openssl >/dev/null 2>&1; then
  echo "Install openssl to create local TLS certificates." >&2
  exit 1
fi

cat > certs/localhost-openssl.cnf <<'EOF'
[req]
distinguished_name = dn
x509_extensions = v3_req
prompt = no

[dn]
CN = localhost

[v3_req]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = localhost
IP.1 = 127.0.0.1
IP.2 = ::1
EOF

openssl ecparam -name prime256v1 -genkey -noout -out certs/localhost-key.pem
openssl req \
  -x509 \
  -new \
  -key certs/localhost-key.pem \
  -out certs/localhost.pem \
  -days 13 \
  -config certs/localhost-openssl.cnf \
  -sha256

echo "Created WebTransport-compatible dev certificate:"
echo "  certs/localhost.pem"
echo "  certs/localhost-key.pem"
