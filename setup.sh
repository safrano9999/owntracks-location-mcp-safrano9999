#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$(readlink -f -- "$0")")"
umask 077
sot=../SCRIPTS/safrano9999/config/config.sh
if [[ -f "$sot" && ! config.sh -ef "$sot" ]]; then ln -f -- "$sot" config.sh; fi
export CONFIG_CONTAINER_IMAGE=ghcr.io/safrano9999/owntracks-location-mcp-safrano9999:latest
./config.sh "$@"
printf '\nOwnTracks configuration generated. Build via GitHub Actions; pull only via Smart1.\n'
