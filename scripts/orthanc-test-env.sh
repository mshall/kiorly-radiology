#!/usr/bin/env bash
# Local test PACS: Orthanc (free, GPL-3.0, run as a separate container, never bundled) with the DICOMweb plugin.
#   plain  http://127.0.0.1:18042  user kx / kx-test-pass          (basic auth)
#   tls    https://localhost:18043 mutual TLS with a throw-away CA (server cert + required client cert), same user
#   managed archive (ADR-105) on a private docker network kx-pacs-test:
#     s3       SeaweedFS S3 gateway (Apache-2.0)                  http://127.0.0.1:18333   bucket kx-images (stands in for AWS S3 / Huawei OBS)
#     archive  Orthanc + DICOMweb + AWS S3 storage plugin with client-side encryption (AES-256-GCM, master key in .tmp-orthanc/s3key)
#              http://127.0.0.1:18044 (REST/DICOMweb), DICOM 127.0.0.1:14244, same user
#     modality a second Orthanc acting as a modality: it knows the archive as DICOM peer "archive" and sends real C-STORE   http://127.0.0.1:18045
#              (host.docker.internal is mapped to the host gateway so it also reaches a test listener on the host under Linux CI)
# Synthetic data only. Usage: scripts/orthanc-test-env.sh up | down | status
set -euo pipefail
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
DIR="$(cd "$(dirname "$0")/.." && pwd)/.tmp-orthanc"
IMG="${KX_ORTHANC_IMAGE:-orthancteam/orthanc:latest}"
common=(-e ORTHANC__AUTHENTICATION_ENABLED=true -e 'ORTHANC__REGISTERED_USERS={"kx":"kx-test-pass"}' -e ORTHANC__DICOM_WEB__ENABLE=true -e ORTHANC__DICOM_WEB__ROOT=/dicom-web/ -e ORTHANC__OVERWRITE_INSTANCES=false)
certs() {
  mkdir -p "$DIR"; cd "$DIR"
  [ -f ca.pem ] && return
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -subj "/CN=kx-test-ca" -days 30 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=localhost" 2>/dev/null
  printf "subjectAltName=DNS:localhost,IP:127.0.0.1" > san.ext
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out server.crt -days 30 -extfile san.ext 2>/dev/null
  cat server.key server.crt > server.pem
  openssl req -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj "/CN=kx-client" 2>/dev/null
  openssl x509 -req -in client.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out client.crt -days 30 2>/dev/null
  # an unrelated CA, to prove an untrusted server is refused
  openssl req -x509 -newkey rsa:2048 -nodes -keyout other.key -out other-ca.pem -subj "/CN=kx-other-ca" -days 30 2>/dev/null
  chmod 644 *.pem *.crt *.key
}
S3_IMG="${KX_S3_IMAGE:-chrislusf/seaweedfs:3.80}"
managed() {
  mkdir -p "$DIR/s3key"; [ -f "$DIR/s3key/master.key" ] || { openssl rand -base64 -out "$DIR/s3key/master.key" 32; chmod 644 "$DIR/s3key/master.key"; }
  docker rm -f kx-orthanc-s3 kx-orthanc-modality kx-s3-test >/dev/null 2>&1 || true
  docker network create kx-pacs-test >/dev/null 2>&1 || true
  docker run -d --name kx-s3-test --network kx-pacs-test -p 127.0.0.1:18333:8333 "$S3_IMG" server -dir=/data -s3 -s3.port=8333 -master.volumeSizeLimitMB=64 >/dev/null
  for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:18333/ && break; sleep 1; done
  curl -s -X PUT http://127.0.0.1:18333/kx-images -o /dev/null
  docker run -d --name kx-orthanc-s3 --network kx-pacs-test -p 127.0.0.1:18044:8042 -p 127.0.0.1:14244:4242 -v "$DIR/s3key":/keys:ro "${common[@]}" \
    -e ORTHANC__AWS_S3_STORAGE__BUCKET_NAME=kx-images -e ORTHANC__AWS_S3_STORAGE__REGION=us-east-1 -e ORTHANC__AWS_S3_STORAGE__ENDPOINT=http://kx-s3-test:8333 \
    -e ORTHANC__AWS_S3_STORAGE__ACCESS_KEY=kxlocal -e ORTHANC__AWS_S3_STORAGE__SECRET_KEY=kxlocalsecret -e ORTHANC__AWS_S3_STORAGE__VIRTUAL_ADDRESSING=false \
    -e 'ORTHANC__AWS_S3_STORAGE__STORAGE_ENCRYPTION={"Enable":true,"MasterKey":[1,"/keys/master.key"],"MaxConcurrentInputSize":1024}' "$IMG" >/dev/null
  docker run -d --name kx-orthanc-modality --network kx-pacs-test --add-host=host.docker.internal:host-gateway -p 127.0.0.1:18045:8042 "${common[@]}" -e ORTHANC__DICOM_AET=KXMODALITY \
    -e 'ORTHANC__DICOM_MODALITIES={"archive":["ORTHANC","kx-orthanc-s3",4242]}' "$IMG" >/dev/null
  for p in 18044 18045; do for i in $(seq 1 60); do curl -fs -u kx:kx-test-pass "http://127.0.0.1:$p/system" >/dev/null 2>&1 && break; sleep 1; done; done
}
case "${1:-}" in
  up)
    certs
    docker rm -f kx-orthanc-test kx-orthanc-tls >/dev/null 2>&1 || true
    mkdir -p "$DIR/worklists"; chmod 777 "$DIR/worklists"
    # the plain instance also serves a DICOM modality worklist (C-FIND) from $DIR/worklists, and knows itself as modality "self" so a test can run a real C-FIND against it
    docker run -d --name kx-orthanc-test -p 127.0.0.1:18042:8042 -p 127.0.0.1:14242:4242 -v "$DIR/worklists":/worklists "${common[@]}" \
      -e WORKLISTS_PLUGIN_ENABLED=true -e OHIF_PLUGIN_ENABLED=true -e ORTHANC__WORKLISTS__ENABLE=true -e ORTHANC__WORKLISTS__DATABASE=/worklists -e ORTHANC__WORKLISTS__FILTER_ISSUER_AET=false -e 'ORTHANC__DICOM_MODALITIES={"self":["ORTHANC","127.0.0.1",4242]}' -e ORTHANC__DICOM_ALWAYS_ALLOW_FIND=true "$IMG" >/dev/null
    docker run -d --name kx-orthanc-tls -p 127.0.0.1:18043:8042 -v "$DIR":/certs:ro "${common[@]}" \
      -e ORTHANC__SSL_ENABLED=true -e ORTHANC__SSL_CERTIFICATE=/certs/server.pem -e ORTHANC__SSL_VERIFY_PEERS=true -e ORTHANC__SSL_TRUSTED_CLIENT_CERTIFICATES=/certs/ca.pem "$IMG" >/dev/null
    for i in $(seq 1 40); do curl -fs -u kx:kx-test-pass http://127.0.0.1:18042/system >/dev/null 2>&1 && break; sleep 1; done
    for i in $(seq 1 40); do curl -fs --cacert "$DIR/ca.pem" --cert "$DIR/client.crt" --key "$DIR/client.key" -u kx:kx-test-pass https://localhost:18043/system >/dev/null 2>&1 && break; sleep 1; done
    managed
    "$SELF" status ;;
  down) docker rm -f kx-orthanc-test kx-orthanc-tls kx-orthanc-s3 kx-orthanc-modality kx-s3-test >/dev/null 2>&1 || true; docker network rm kx-pacs-test >/dev/null 2>&1 || true; echo stopped ;;
  status)
    curl -fs -u kx:kx-test-pass http://127.0.0.1:18042/system | grep -E '"Version"|"Name"' || echo "plain: down"
    curl -fs --cacert "$DIR/ca.pem" --cert "$DIR/client.crt" --key "$DIR/client.key" -u kx:kx-test-pass https://localhost:18043/system | grep -E '"Version"' || echo "tls: down"
    curl -fs -u kx:kx-test-pass http://127.0.0.1:18044/plugins | grep -q "AWS S3 Storage" && echo "archive (S3, encrypted): up" || echo "archive: down"
    curl -fs -u kx:kx-test-pass http://127.0.0.1:18045/system >/dev/null && echo "modality: up" || echo "modality: down" ;;
  managed) managed; "$SELF" status ;;
  *) echo "usage: $0 up|down|status|managed"; exit 2 ;;
esac
