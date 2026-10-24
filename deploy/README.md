# Deployment on ucore

Implemented on 2026-10-24. Runtime image is `ghcr.io/safrano9999/owntracks-location-mcp-safrano9999:latest`; verified release `2026.10.2`, digest `sha256:55a5710dcc6d81da81ba4496a4c97ddecd1ea3abd26dd5c507cacff1f60f0b55`.

- Service: core's `owntracks-location-mcp.service`, rootless Podman, private `core` network, no published container port, `Pull=never`.
- Persistent named volume: `owntracks-location-data`, mounted at `/data`.
- Config SOT: `owntracks-location-mcp.env`, `owntracks-location-mcp_config.conf`, `owntracks-location-mcp_container.conf` in the local repository. These generated files are private and excluded from Git. Run `./setup.sh` to edit, or `./setup.sh --render-container` to regenerate the Quadlet.
- Quadlet: `~/.config/containers/systemd/owntracks-location-mcp.container` links to the generated repository file.
- Phone endpoint: `https://ucore.tailbab54f.ts.net:2001/owntracks/pub`. Caddy rewrites to the receiver's `/pub`. Existing LiteLLM routing on port 2001 remains the fallback. Route configuration: `~/.config/caddy/services/Caddyfile`; reusable fragment: `Caddyfile.snippet`.
- Phone import files: `~/.config/owntracks-location-mcp/phones/android.otrc` and `iphone.otrc`. Each contains only that phone's access credential. Import privately, enable required location permissions, verify manual send and then background reporting. The server's MCP bearer is not included.
- LiteLLM registry: `owntracks_location`, server ID `189df560-3423-4542-9225-f42183ff7eb9`, internal URL `http://owntracks-location-mcp:8000/mcp`, bearer authentication. Added to Rafael's dedicated team ceiling and active key selection, plus the existing Switcher management key's explicit server list. Other server/tool permissions were preserved.
- Address lookup: separate `google_maps_safrano9999` tool `places_geocode`, only when requested. `google_maps_cloud` remains a distinct MCP.

The full Smart1 update completed successfully. No local image build, separate image pull, Fedora pin change or Fedora cascade check was performed. GitHub Actions verified eight tests plus container startup, authenticated protocol calls and restart persistence. Deployment checks verified HTTPS authentication for both devices and actual tool calls through Rafael's LiteLLM key. No synthetic coordinates were written to the deployed service: both devices initially report `no_location` until the real phones publish.

For future image updates use the normal inventory/Smart1 workflow, then explicitly restart this service when rollout is requested. Before changing Caddy, validate its complete configuration. The currently deployed Caddy 2.8.4 has its admin API disabled, so route changes require a controlled service restart.
