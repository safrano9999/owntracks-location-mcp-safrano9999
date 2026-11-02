# OwnTracks Location MCP

Private location receiver for the official OwnTracks Android/iOS apps and an authenticated Streamable HTTP MCP server. Select HTTP or the bundled Mosquitto broker. SQLite keeps one latest measured fix per device; MCP remains available over HTTP on port 8000 in either mode. Image: `ghcr.io/safrano9999/owntracks-location-mcp-safrano9999:latest`.

## Interfaces

| Endpoint | Authentication | Purpose |
| --- | --- | --- |
| `POST /pub` | Separate HTTP Basic credentials per device | Receive OwnTracks messages; retain only latest measured location |
| `POST /mcp` | Separate bearer per client, explicit device allowlist | MCP initialize, discovery and tool calls |
| `GET /health` | None | Generic readiness; no device information |

Tools: `list_devices`, `get_location(device?)`, `request_location(device?, timeout_seconds=15)`. Timeout is 1–30 seconds. Return fields include `latitude`, `longitude`, `accuracy_m`, measured Unix `timestamp`, `source`, `received_at`, `age_seconds` and `freshness_status`. Missing accuracy is null. A slightly future timestamp is marked `clock_skew`; an implausibly future timestamp is rejected. Older/duplicate fixes never replace newer measurements. No fix returns `no_location`; denied and unknown device IDs both return `device_not_authorized`.

**HTTP cannot wake a phone.** `request_location` temporarily queues `reportLocation`, delivered on the phone's next POST. It waits for a newer measurement taken since the request. A timeout includes the explicitly labelled last known location and never pretends a refresh succeeded. A command already delivered cannot be recalled; undelivered commands expire. OS background restrictions, battery saving and GPS availability still apply. In MQTT mode, `request_location` publishes `reportLocation` immediately to the connected broker. Commands use QoS 1, are never retained, and carry a request-lifetime expiry. A broker acknowledgement is not a phone acknowledgement: only a newly measured fix completes the request successfully. No promise of a live fix is made.

## Configuration

Run `./setup.sh` for the shared `SCRIPTS/safrano9999/config/config.sh` workflow. `env.example` contains application settings; `container.example` contains image, published host/port, persistence and repeatable `ADDITIONAL_LINE` Quadlet settings. Existing values can be rendered with `./setup.sh --render-container`. Setup does not build, pull or start an image. Keep generated credential/config files private (0600); they are ignored by Git.

Each device needs `DEVICE_ID`, `DEVICE_USERNAME`, `DEVICE_PASSWORD` (24+ characters). Repeat groups use `_02` through `_32`; no unpadded suffixes. IDs/usernames use lowercase letters, digits, underscores or hyphens and begin with a letter. Device credential pairs must be unique. Generate independent random passwords, e.g. with `openssl rand -hex 32`.

Each MCP client needs `CLIENT_ID`, `CLIENT_TOKEN` (32+ base64url characters), and `CLIENT_DEVICES` (comma-separated configured IDs). Repeat client groups with `_02`, etc. A bearer grants access to every device in its explicit allowlist. When several agents share a LiteLLM upstream bearer, they share that device scope. For narrower agent rights, provision separate upstream clients/server registrations and assign corresponding LiteLLM permissions. Never expose a broad upstream credential to an agent that should have a narrower scope.

`OWNTRACKS_DEFAULT_DEVICE` is optional. Otherwise a single allowed device is selected automatically; with several devices the caller supplies `device`. `OWNTRACKS_FRESH_SECONDS=300` controls freshness. Default persistent directory is `/data`, internal port 8000. Persist `/data` on a named volume; the image runs as the unprivileged `node` user. Device removal from configuration deletes its retained row on restart. Rotation requires updating the phone/client and restarting this service.

## Select HTTP or MQTT

Set **one** listener URL:

```dotenv
# Default: OwnTracks HTTP ingress shares port 8000 with /mcp.
OWNTRACKS_LISTEN_URL=http://0.0.0.0:8000

# Alternative: bundled Mosquitto; /mcp still listens on HTTP port 8000.
# OWNTRACKS_LISTEN_URL=mqtt://0.0.0.0:1883
```

The scheme selects the mode, and the host/port select the OwnTracks listener. The old `OWNTRACKS_PORT` and `OWNTRACKS_LISTEN_HOST` variables are replaced by this URL. An HTTP listener on another address/port exposes only OwnTracks ingress there; MCP stays on port 8000. The URL describes the local bind address, not the phone's public URL or a remote MQTT broker.

For MQTT, use a **different `DEVICE_USERNAME` for each device**. Reuse that device's existing ID and password in the phone app. The broker grants each phone write access only to its own `owntracks/USERNAME/DEVICE_ID` and telemetry subtopics, and read access to its own `/cmd` topic. It cannot read another device's positions or publish commands. The service's internal broker credential is generated at startup; no extra broker-login variables are needed. HTTP deployments may continue using the same username with distinct passwords per device.

In `container.example`, expose MQTT when needed through the existing additional-line mechanism, for example `ADDITIONAL_LINE_06=PublishPort=YOUR_TAILNET_IP:1883:1883`. Keep port 8000 reachable by your MCP gateway. Never expose unencrypted MQTT or HTTP credentials on a public network; use a private encrypted network or a TLS proxy. Only the selected OwnTracks transport is enabled.

Mosquitto is supervised by the Node process. Broker loss fails readiness; a broker exit stops the container. Retained location messages survive under `/data/mosquitto`, while the latest validated fix lives in `/data/locations.sqlite`. Replayed older or duplicate measurements cannot replace the latest fix or trigger another webhook. Retained fixes may be stale; MCP always reports their measurement time and age.

## Optional coordinate webhook

```dotenv
OWNTRACKS_WEBHOOK_URL=https://your-gateway.example/mcp/direct
OWNTRACKS_WEBHOOK_BEARER=<that-agent-bridge-bearer>
```

Leave the URL blank to disable delivery. Every accepted **newer measurement** queues one JSON POST containing `text`, a stable `event_id`, and a `payload` object with device, coordinates, accuracy, measurement timestamp and age. Both HTTP and MQTT ingress use this path. Optional reverse geocoding can enrich the webhook before delivery, as described below.

For the OpenClaw bridge, enable `OPENCLAW_MCP_BRIDGE_DIRECT=true`. Set `OPENCLAW_MCP_BRIDGE_DIRECT_FIFO=true` as well to make coordinates available through the agent's `new_message` tool. The bridge sends text to its saved latest channel destination and separately queues webhook data when enabled. The hook does not replace the saved channel route; FIFO acceptance also works before the first channel message establishes a route.

Webhook delivery is best effort: a bounded queue holds up to 64 waiting events, requests time out after 10 seconds, and uncertain failures are not retried. An HTTP 202 from the bridge means FIFO acceptance, not confirmed channel delivery. A failed hook does not discard the stored location or block the phone's upload. Repeated fixes are not resent, and pending webhook events are not persisted across restarts. Logs contain status codes, never coordinates or bearers. TLS verification stays enabled; for a private CA, mount its PEM bundle read-only and set Node's standard `NODE_EXTRA_CA_CERTS` variable. Redirects are rejected.

## Phone setup

1. Install the official OwnTracks app and connect the phone to the same Tailscale network.
2. Choose HTTP mode, endpoint `https://YOUR-PRIVATE-HOST/pub` through your TLS proxy, or `http://YOUR-TAILSCALE-IP:PORT/pub` strictly inside the encrypted tailnet.
3. Under Identification, set the exact configured username, device ID and its unique password. Do not place credentials in the URL. Default topic is `owntracks/USERNAME/DEVICE_ID`.
4. Allow location access appropriate for background reporting, enable precise location, and choose the desired monitoring mode. Verify manual publish first, then background updates under normal OS battery restrictions.
5. Call `list_devices`, then `get_location` for that device. Check timestamp and accuracy before relying on the result.

For MQTT instead select MQTT mode, the reachable broker host/port, and the device credentials. Enable remote location commands and retained publication of the latest fix. Phone background restrictions still apply, especially to disconnected iOS apps.

Generate private import files with `node --env-file=owntracks-location-mcp.env scripts/phone-config.mjs https://YOUR-HOST/owntracks/pub /PRIVATE/OUTPUT/DIRECTORY`. For MQTT use `mqtt://YOUR-TAILNET-IP:1883` or a `mqtts://` TLS proxy address. The export transport must match `OWNTRACKS_LISTEN_URL`; HTTP is also accepted for private encrypted-network deployments. Existing files are never overwritten. Imports enable significant-change reporting and location commands while disabling remote configuration changes. Review these settings when importing. Recent OwnTracks versions require enabling external configuration import in the app first; disable it again after import. Files contain device passwords and must be transferred privately.

The receiver validates identification headers, URL selectors and supplied topics against authenticated identity. Configure payload encryption **off**: this receiver does not decrypt OwnTracks application-level encrypted payloads. Protect transport using HTTPS or the encrypted Tailscale connection; never expose Basic credentials on an unencrypted public/LAN route. No friend locations or configuration dumps are returned. iOS/Android application behaviour and background permissions must be validated on the actual phones; CI covers simulated protocol clients only.

## Optional address lookup

```dotenv
# Blank disables address lookup. Enable the Geocoding API for this Google Maps key.
GOOGLE_MAPS_API_KEY=
# Default: en; use de for German place/address names where available.
OWNTRACKS_GEOCODING_LANGUAGE=en
```

With a key configured, the webhook worker sends accepted coordinates to Google's Geocoding API before forwarding them. The phone upload and SQLite location update do not wait for the lookup. This is a direct API request, without an LLM call. The first geocoding match supplies a nearby address, not proof of a particular building or driving lane.

Telegram receives a `Nearby address` line alongside the original coordinates, measurement time, age and GPS accuracy. The MCP FIFO receives the same text plus `payload.geocoding`: provider, lookup status, result precision, lookup time and structured address fields for country/code, region, county, locality, district, postal code, road and house number. Missing components remain null. An autobahn name can appear in `road` when returned by Google; a single GPS fix does not independently establish which carriageway the phone occupies.

The lookup has a five-second timeout. A missing result or API failure still forwards the original position, with `geocoding.status` set to `no_result` or `unavailable`. Identical coordinates reuse an in-memory result for up to five minutes, with at most 256 entries. Address results are not written to SQLite; `get_location` continues returning the measured fix, while enriched data goes through the webhook to Telegram and the bridge FIFO. Keys and API responses are not logged. Google API usage follows the configured project's quota and billing.

Without automatic enrichment, clients can still read `get_location` and explicitly reverse-geocode through `google_maps_safrano9999` → `places_geocode` using `latlng="LATITUDE,LONGITUDE"` and `language="de"`. `google_maps_cloud` is a separate MCP service.

## LiteLLM and operation

Register as `owntracks_location`, transport `http`, URL `http://owntracks-location-mcp:8000/mcp` on the private Podman network, with the configured MCP bearer. Assign only the intended user/team/key through Switcher. Preserve existing selections and the always-on Switcher server. Each request is authenticated independently; no MCP sessions are used. Browser Origin requests are refused. There is no public CORS UI.

SQLite stores only one validated fix per configured device, with secure deletion enabled; in MQTT mode the broker also persists retained messages; no request bodies, coordinates, passwords or tokens are logged. Disk/backups/snapshots remain the operator's responsibility. A service restart preserves the last fix but cancels temporary refresh requests. Runtime config changes require a service restart.

Build, unit/protocol tests, container health tests and restart tests run exclusively on GitHub-hosted Actions. Workflow and Containerfile source of truth: `SCRIPTS/githubactions/owntracks-location-mcp-safrano9999`; `.github` contains matching deployed copies. Dispatch with an unused `YYYY.M.N` image tag. Only a passing candidate is pushed as that version and `latest`. No local image builds or test containers.

Infrastructure image installation must use the inventory helper and the full Smart1 `sudo ./podman-smart1.sh --update` workflow. Never pull manually; keep runtime `Pull=never`. Generated Compose is a convenience artifact, not an alternative image acquisition path. Fedora cascade pins are unrelated and must remain unchanged.

## Bare-metal installation

Install Node.js 26.12.1 or newer. For MQTT also install Mosquitto and `mosquitto_passwd` using your distribution's packages and ensure both are on `PATH`. HTTP mode does not start Mosquitto. From the repository run `npm ci --omit=dev --ignore-scripts`, generate your private environment file through `./setup.sh`, and start `node --env-file=owntracks-location-mcp.env src/main.js`. The same code and variables run in the image; no container-specific application wrapper is required. Use a writable `OWNTRACKS_DATA_DIR` owned by the service account. Stop a separate broker if it already occupies the selected listener.

## References

- [OwnTracks HTTP transport, identification and response commands](https://owntracks.org/booklet/tech/http/)
- [OwnTracks JSON schema](https://owntracks.org/booklet/tech/json/)
- [Google reverse geocoding](https://developers.google.com/maps/documentation/geocoding/guides-v3/requests-reverse-geocoding)
- [Public Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/)

## OpenClaw MCP notifications

Set `OWNTRACKS_WEBHOOK_URL` to the bridge `/mcp/direct` endpoint. `OWNTRACKS_WEBHOOK_BEARER` is optional and must match the bridge's shared bearer when authentication is configured. Set `OWNTRACKS_WEBHOOK_AGENT=carassistant` to select that agent; leave `OWNTRACKS_WEBHOOK_SESSION` empty for its main session. Empty selectors or `default` use the bridge defaults. The caller chooses the agent; the bridge contains no OwnTracks-specific routing.
