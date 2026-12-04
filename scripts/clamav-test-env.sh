#!/usr/bin/env bash
# Local upload malware scanner for tests: ClamAV clamd (GPL-2.0, run as a separate container, never bundled) on 127.0.0.1:13310.
# The Debian image has arm64 and amd64 builds and ships a signature database. Usage: scripts/clamav-test-env.sh up | down
set -euo pipefail
IMG="${KX_CLAMAV_IMAGE:-clamav/clamav-debian:1.4}"
case "${1:-}" in
  up) docker rm -f kx-clamav-test >/dev/null 2>&1 || true
      docker run -d --name kx-clamav-test -p 127.0.0.1:13310:3310 "$IMG" >/dev/null
      for i in $(seq 1 180); do [ "$(docker inspect -f '{{.State.Health.Status}}' kx-clamav-test 2>/dev/null)" = "healthy" ] && { echo "clamav up"; exit 0; }; sleep 2; done
      echo "clamav did not become healthy" >&2; exit 1 ;;
  down) docker rm -f kx-clamav-test >/dev/null 2>&1 || true; echo stopped ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
