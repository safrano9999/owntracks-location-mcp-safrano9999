# OwnTracks Location MCP

Private HTTP receiver for the official OwnTracks Android/iOS apps and an authenticated Streamable HTTP MCP server. One service, no MQTT broker, one SQLite row per device. Image: `ghcr.io/safrano9999/owntracks-location-mcp-safrano9999:latest`.

## Interfaces

| Endpoint | Authentication | Purpose |
| --- | --- | --- |
| `POST /pub` | Separate HTTP Basic credentials per device | Receive OwnTracks messages; retain only latest measured location |
| `POST /mcp` | Separate bearer per client, explicit device allowlist | MCP initialize, discovery and tool calls |
| `GET /health` | None | Generic readiness; no device information |

Tools: `list_devices`, `get_location(device?)`, `request_location(device?, timeout_seconds=15)`. Timeout is 1–30 seconds. Return fields include `latitude`, `longitude`, `accuracy_m`, measured Unix `timestamp`, `source`, `received_at`, `age_seconds` and `freshness_status`. Missing accuracy is null. A slightly future timestamp is marked `clock_skew`; an implausibly future timestamp is rejected. Older/duplicate fixes never replace newer measurements. No fix returns `no_location`; denied and unknown device IDs both return `device_not_authorized`.

**HTTP cannot wake a phone.** `request_location` temporarily queues `reportLocation`, delivered on the phone's next POST. It waits for a newer measurement taken since the request. A timeout includes the explicitly labelled last known location and never pretends a refresh succeeded. A command already delivered cannot be recalled; undelivered commands expire. OS background restrictions, battery saving and GPS availability still apply. For immediate server push, a future MQTT transport would be needed. No promise of a live fix is made.

## Configuration

Run `./setup.sh` for the shared `SCRIPTS/safrano9999/config/config.sh` workflow. `env.example` contains application settings; `container.example` contains image, published host/port, persistence and repeatable `ADDITIONAL_LINE` Quadlet settings. Existing values can be rendered with `./setup.sh --render-container`. Setup does not build, pull or start an image. Keep generated credential/config files private (0600); they are ignored by Git.

Each device needs `DEVICE_ID`, `DEVICE_USERNAME`, `DEVICE_PASSWORD` (24+ characters). Repeat groups use `_02` through `_32`; no unpadded suffixes. IDs/usernames use lowercase letters, digits, underscores or hyphens and begin with a letter. Device credential pairs must be unique. Generate independent random passwords, e.g. with `openssl rand -hex 32`.

Each MCP client needs `CLIENT_ID`, `CLIENT_TOKEN` (32+ base64url characters), and `CLIENT_DEVICES` (comma-separated configured IDs). Repeat client groups with `_02`, etc. A bearer grants access to every device in its explicit allowlist. When several agents share a LiteLLM upstream bearer, they share that device scope. For narrower agent rights, provision separate upstream clients/server registrations and assign corresponding LiteLLM permissions. Never expose a broad upstream credential to an agent that should have a narrower scope.

`OWNTRACKS_DEFAULT_DEVICE` is optional. Otherwise a single allowed device is selected automatically; with several devices the caller supplies `device`. `OWNTRACKS_FRESH_SECONDS=300` controls freshness. Default persistent directory is `/data`, internal port 8000. Persist `/data` on a named volume; the image runs as the unprivileged `node` user. Device removal from configuration deletes its retained row on restart. Rotation requires updating the phone/client and restarting this service.

## Phone setup

1. Install the official OwnTracks app and connect the phone to the same Tailscale network.
2. Choose HTTP mode, endpoint `https://YOUR-PRIVATE-HOST/pub` through your TLS proxy, or `http://YOUR-TAILSCALE-IP:PORT/pub` strictly inside the encrypted tailnet.
3. Under Identification, set the exact configured username, device ID and its unique password. Do not place credentials in the URL. Default topic is `owntracks/USERNAME/DEVICE_ID`.
4. Allow location access appropriate for background reporting, enable precise location, and choose the desired monitoring mode. Verify manual publish first, then background updates under normal OS battery restrictions.
5. Call `list_devices`, then `get_location` for that device. Check timestamp and accuracy before relying on the result.

Generate private import files with `node --env-file=owntracks-location-mcp.env scripts/phone-config.mjs https://YOUR-HOST/owntracks/pub /PRIVATE/OUTPUT/DIRECTORY`. Existing files are never overwritten. Imports enable significant-change reporting and location commands while disabling remote configuration changes. Review these settings when importing. Recent OwnTracks versions require enabling external configuration import in the app first; disable it again after import. Files contain device passwords and must be transferred privately.

The receiver validates identification headers, URL selectors and supplied topics against authenticated identity. Configure payload encryption **off**: this receiver does not decrypt OwnTracks application-level encrypted payloads. Protect transport using HTTPS or the encrypted Tailscale connection; never expose Basic credentials on an unencrypted public/LAN route. No friend locations or configuration dumps are returned. iOS/Android application behaviour and background permissions must be validated on the actual phones; CI covers simulated protocol clients only.

## Street, city and address on request

Read coordinates with `owntracks_location.get_location`, then explicitly request reverse geocoding from **`google_maps_safrano9999` → `places_geocode`** using `latlng="LATITUDE,LONGITUDE"` and `language="de"`. **`google_maps_cloud` is a separate MCP service.** Do not confuse the two. This receiver has no Google key and performs no automatic external lookup. Calling the Google tool sends the requested coordinates to Google. Report the returned address as the approximate location of the fix, considering accuracy and age; a street name does not prove the person is at a particular house.

An OSM provider or self-hosted Nominatim can be integrated later. The public Nominatim service is not a default tracking backend; its usage policy and provider limits must be respected.

## LiteLLM and operation

Register as `owntracks_location`, transport `http`, URL `http://owntracks-location-mcp:8000/mcp` on the private Podman network, with the configured MCP bearer. Assign only the intended user/team/key through Switcher. Preserve existing selections and the always-on Switcher server. Each request is authenticated independently; no MCP sessions are used. Browser Origin requests are refused. There is no public CORS UI.

Only one fix per configured device is stored, with SQLite secure deletion enabled; no request bodies, coordinates, passwords or tokens are logged. Disk/backups/snapshots remain the operator's responsibility. A service restart preserves the last fix but cancels temporary refresh requests. Runtime config changes require a service restart.

Build, unit/protocol tests, container health tests and restart tests run exclusively on GitHub-hosted Actions. Workflow and Containerfile source of truth: `SCRIPTS/githubactions/owntracks-location-mcp-safrano9999`; `.github` contains matching deployed copies. Dispatch with an unused `YYYY.M.N` image tag. Only a passing candidate is pushed as that version and `latest`. No local image builds or test containers.

Infrastructure image installation must use the inventory helper and the full Smart1 `sudo ./podman-smart1.sh --update` workflow. Never pull manually; keep runtime `Pull=never`. Generated Compose is a convenience artifact, not an alternative image acquisition path. Fedora cascade pins are unrelated and must remain unchanged.

## References

- [OwnTracks HTTP transport, identification and response commands](https://owntracks.org/booklet/tech/http/)
- [OwnTracks JSON schema](https://owntracks.org/booklet/tech/json/)
- [Google reverse geocoding](https://developers.google.com/maps/documentation/geocoding/guides-v3/requests-reverse-geocoding)
- [Public Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/)
