# Helix

Helix is a self-hosted music player and discovery platform inspired by Spotify and Pandora, built to work alongside your existing music library.

Discover music beyond your collection, create and tune continuous radio stations, listen with friends, and add music you discover to your own library. Helix integrates with Subsonic-compatible servers such as Navidrome, but can also operate without one.

[![Join the Helix Discord](https://img.shields.io/badge/Discord-Join%20the%20Helix%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/jK6F9mmC7f)

[![Support Helix on Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Helix-FF5E5B?logo=kofi&logoColor=white)](https://ko-fi.com/unifiedkings)

![Helix desktop interface with a station playing and the queue open](docs/screenshots/desktop-home.png)

Helix is still early software. It is usable, but expect rough edges, breaking changes, and setup work. Feedback and bug reports are welcome.

**Jump to:** [Quick start](#quick-start) · [Stations](#stations) · [Mobile PWA](#mobile-pwa) · [Full deployment](#full-deployment-example) · [Integrations](#optional-integrations)

## Features

- **Music discovery:** Search and play music from your library and supported external sources.
- **Personalized radio:** Generate continuous stations from artists, artist collections, and tracks. Tune station behavior without starting over.
- **Custom station providers:** Extend Helix with Python plugins that define their own discovery logic and settings.
- **Library integration:** Add requested music to your Subsonic library with metadata repair before finalization.
- **Background quality upgrades:** Optionally use slskd/Soulseek to replace Helix-added tracks with verified higher-quality copies.
- **Mobile and desktop:** Responsive web interface and installable Progressive Web App (PWA).
- **Big Picture mode and lyrics:** Full-screen listening with artwork, playback controls, and synchronized lyrics when available.
- **Shared listening:** Synchronized lobbies with guest permissions, join codes, and optional Discord voice integration through [HelixBot](https://github.com/UnifiedKings/helixbot).
- **Share links:** Create and manage links for tracks, albums, and playlists.
- **Playlist importing:** Import from Helix, YouTube Music, Spotify, and Pandora with a review step before tracks are added.
- **Multi-user access:** Individual accounts and permissions, with optional [authentik](docs/authentik.md) OpenID Connect sign-in.
- **Standalone operation:** Subsonic is optional; library-dependent features are hidden or disabled when it is not configured.

## Quick start

The easiest way to run Helix is with Docker Compose. Start with this configuration to try Helix without setting up every optional integration.

Create a `docker-compose.yml`:

```yaml
services:
  helix:
    image: ghcr.io/unifiedkings/helix:latest
    container_name: helix
    ports:
      - "10011:8000"
    restart: unless-stopped
    volumes:
      - ./data:/data
      - ./inbound_yt:/inbound_yt
    environment:
      # For local HTTP testing only. Use true behind HTTPS.
      HELIX_COOKIE_SECURE: "false"
      HELIX_ENABLE_API_DOCS: "false"
      HELIX_ALLOW_NON_ADMIN_IMPORT: "false"
      HELIX_ENABLE_CUSTOM_STATION_TYPES: "false"
```

Start Helix:

```bash
docker compose up -d
```

Open `http://localhost:10011` and create your administrator account on first launch. If Docker runs on another machine, use that server's address instead of localhost.

For remote access and PWA installation, configure HTTPS through your reverse proxy and set `HELIX_COOKIE_SECURE` to `true`.

### Connect your music library

Helix can connect to Navidrome or another compatible server through Admin Settings → Library & Subsonic, or through the `SUBSONIC_BASE_URL`, `SUBSONIC_USERNAME`, and `SUBSONIC_PASSWORD` environment variables.

If you want to import music into your library, configure the shared music directory and Beets as described in the [full deployment example](#full-deployment-example).

- [Full deployment example](#full-deployment-example)
- [Subsonic / Navidrome](#subsonic--navidrome)
- [slskd quality upgrades](#slskd-quality-upgrades)
- [Custom station providers](#custom-station-providers)
- [Security notes](#security-notes)

## Stations

Helix includes built-in station providers for several styles of radio:

- Similar artist radio
- Artist collection radio
- Song/Track radio

Stations can be tuned with provider-specific settings. Depending on the provider, this may include artist variety, discovery level, source mode, tag strictness, or repeat avoidance. Stations automatically fill the queue ahead of playback.

## Mobile PWA

Helix can be installed directly from your browser as a Progressive Web App, without an app store. The mobile layout provides access to the player, queue, stations, and other listening features.

<p align="center">

  <img src="docs/screenshots/mobile-home.png" alt="Helix mobile player" width="30%" />

  &nbsp;

  <img src="docs/screenshots/mobile-queue.png" alt="Helix mobile queue" width="30%" />

</p>

- **Android:** Open your Helix instance in Chrome and use the browser menu to install the app or add it to your home screen.
- **iOS:** Open your Helix instance in Safari, tap Share, and choose Add to Home Screen.

Use HTTPS for installation from a remote server. Background playback and media controls depend on the browser and operating system.

The optional [native Android client](https://github.com/UnifiedKings/helix-android) is also available.

## Big Picture mode

Big Picture mode provides a full-screen listening experience with prominent album artwork and playback controls, suitable for larger displays.

![Helix Big Picture mode](docs/screenshots/big-picture.png)

## Lyrics

Follow along with synchronized lyrics when available, including in Big Picture mode.

![Synchronized lyrics in Big Picture mode](docs/screenshots/big-picture-lyrics.png)

<details>

<summary>Watch the lyrics demonstration</summary>

![Synchronized lyrics demonstration](docs/screenshots/synced-lyrics.gif)

</details>

## Sharing

Create share links for tracks, albums, and playlists, and manage existing links from the Shares page.

![Helix sharing interface](docs/screenshots/sharing.png)

## Lobbies

Lobbies are shared listening sessions where multiple people can join the same queue and playback state.

Each lobby has a simple 5-letter join code and can optionally be password-protected. Hosts can share the code or a direct invite link with other listeners.

Depending on permissions, guests can:

- add tracks to the queue
- remove their own queued tracks
- control playback
- skip tracks
- seek within the current track
- paste supported music links into the lobby queue

Lobby playback state is synchronized between connected clients so everyone can listen along from the same position.

## Playlist importing

Helix can bring an existing playlist into a Helix playlist without blindly copying whatever metadata the source happens to provide. Imports are previewed first, matched against playable music, and only the tracks you approve are added.

The current import sources are:

- **Helix** — export a playlist from another Helix instance as JSON and upload the file.
- **YouTube Music** — paste a normal playlist Share link. For **Liked Music**, save the Liked Music page from your browser as an HTML file and upload it.
- **Spotify** — export a playlist or Liked Songs with [Exportify](https://exportify.net/) and upload the resulting CSV.
- **Pandora** — open a playlist or **My Thumbs Up**, choose Share, and paste the public Pandora playlist link. Public Pandora playlists are imported using Pandora's anonymous web session flow; a Pandora login is not required.

### Matching and cleanup

For sources that do not already contain a clean playable Helix track reference, Helix tries to resolve each entry to a YouTube Music song before import. This is especially useful for ordinary YouTube-backed playlists, where the original item may be a lyric video, soundtrack upload, fan upload, or another video with messy title/channel metadata.

Helix prefers canonical song metadata where it can find it, including the song title, artist, album information, duration, and proper square artwork. It also tries cleaned title/artist search variants rather than automatically trusting the original YouTube video metadata.

Every previewed track is classified as one of the following:

- **Matched** — Helix found a strong candidate and selects it by default.
- **Review** — Helix found a possible match, but confidence is low enough that it should be checked before import.
- **Unmatched** — no usable candidate was found automatically.
- **Already here** — the destination playlist already contains the track.

The review screen lets you choose exactly which tracks will be imported. You can also filter down to tracks that need attention and leave **Skip songs already in this playlist** enabled to avoid duplicates.

Playlist importing does **not** automatically add every imported song to Subsonic. Imported playlist entries can play from their resolved source, and individual tracks can still be sent to **Add to Subsonic** separately when fulfillment is enabled.

## Demo

<details>

<summary>Search</summary>

Search across your configured music sources and jump directly into playback, albums, artists, or queue actions.

![Search demo](docs/gifs/search.gif)

</details>

<details>

<summary>Station creation, playback and tuning</summary>

Create a generated station from the music you want to build around.

![Station creation demo](docs/gifs/station_creation.gif)

Start a station and let Helix begin filling the queue.

![Station playback demo](docs/gifs/station_play.gif)

Tune supported stations without rebuilding them from scratch.

![Station tuning demo](docs/gifs/station_tune.gif)

Stations continue filling ahead of playback automatically.

![Station queue autofill demo](docs/gifs/queue_station_autofill.gif)

</details>

<details>

<summary>Queue control</summary>

Add a result to the end of the current queue:

![Add to end of queue demo](docs/gifs/add_to_queue_end.gif)

Or insert it as the next track to play:

![Play next demo](docs/gifs/add_to_queue_next.gif)

Queue items can also be reordered directly:

![Queue reordering demo](docs/gifs/queue_order_changing.gif)

</details>

<details>

<summary>Add to Subsonic</summary>

If fulfillment is enabled, missing music can be requested from Helix and added back into the configured Subsonic library.

![Add to Subsonic demo](docs/gifs/add_to_subsonic.gif)

After fulfillment and metadata repair, the imported music appears in the library:

![Imported album proof](docs/gifs/add_to_subsonic_proof.gif)

Additional library views:

![Imported album library view](docs/gifs/add_to_subsonic_proof_2.png)

![Imported album track view](docs/gifs/add_to_subsonic_proof_3.png)

</details>

<details>

<summary>Shared lobbies</summary>

Create a lobby and share its 5-letter join code with other listeners.

![Lobby creation demo](docs/gifs/lobby_creation.gif)

Lobby hosts can configure guest permissions and other lobby behavior.

![Lobby settings](docs/gifs/lobby_settings.png)

Stations can be started directly inside a lobby and will populate its shared queue.

![Lobby station demo](docs/gifs/lobby_stations.gif)

Lobbies maintain synchronized playback state across connected clients.

</details>

## Full deployment example

This Docker Compose example includes library fulfillment, custom station configuration, and the optional slskd quality-upgrade service. You do not need all these integrations to use Helix.

If you do not want Soulseek-based quality upgrades, remove the `slskd` service, the `depends_on` entry, the shared `./slskd-downloads` volume, and the `SLSKD_*` variables from the Helix service.

```yaml
services:
  helix:
    image: ghcr.io/unifiedkings/helix:latest
    container_name: helix
    ports:
      - "10011:8000"
    restart: unless-stopped
    volumes:
      # Helix persisted data: database, logs, stream cache, station covers, etc.
      - ./data:/data
      # Fulfillment staging
      - ./inbound_yt:/inbound_yt
      # Optional: music library root used by Navidrome/Subsonic/beets.
      # Change this to your real music path, or remove it if you are not using
      # Helix fulfillment/import features.
      - /path/to/music:/data/music
      # Beets config used by Helix fulfillment/import.
      - ./beets_config:/data/helix/beets
      # Optional custom station providers. Disabled by default.
      - ./custom_stations:/data/plugins/stations
      # Optional slskd completed downloads.
      # This MUST be the same host directory slskd uses for completed downloads.
      - ./slskd-downloads:/slskd-downloads
    environment:
      # Optional Subsonic/Navidrome connection.
      # You can also configure these inside the Helix settings UI if supported.
      SUBSONIC_BASE_URL: ""
      SUBSONIC_USERNAME: ""
      SUBSONIC_PASSWORD: ""
      # Keep yt-dlp current independently of the Helix image.
      # Stable is the default; use "nightly" only if you need fixes not yet
      # available in the stable yt-dlp release.
      HELIX_YTDLP_AUTO_UPDATE: "true"
      HELIX_YTDLP_CHANNEL: "stable"
      # Station / queue prefetch
      HELIX_PREFETCH_AHEAD: "3"
      # Max tracks added when someone pastes a playlist/album link into a lobby
      HELIX_LOBBY_YT_LINK_MAX_ITEMS: "100"
      # Public-safe defaults
      HELIX_ENABLE_API_DOCS: "false"
      HELIX_ALLOW_NON_ADMIN_IMPORT: "false"
      # Custom station providers are trusted Python code.
      # Only enable this if you trust every .py file in ./custom_stations.
      HELIX_ENABLE_CUSTOM_STATION_TYPES: "false"
      HELIX_CUSTOM_STATION_TYPES_DIR: "/data/plugins/stations"
      # Optional slskd quality upgrades.
      # These values are authoritative when set here and will lock the
      # corresponding fields in Helix Admin Settings.
      SLSKD_ENABLED: "true"
      SLSKD_URL: "http://slskd:5030"
      SLSKD_API_KEY: "replace-with-a-slskd-api-key"
      SLSKD_DOWNLOADS_PATH: "/slskd-downloads"
      # Optional DB watchdog tuning
      HELIX_DB_WATCHDOG_WARN_S: "2"
      HELIX_DB_WATCHDOG_ERROR_S: "10"
      # Set false only for local HTTP testing; keep true behind HTTPS.
      HELIX_COOKIE_SECURE: "${HELIX_COOKIE_SECURE:-true}"
    depends_on:
      - slskd
  slskd:
    image: slskd/slskd:latest
    container_name: slskd
    restart: unless-stopped
    ports:
      # slskd web UI / API
      - "5030:5030"
      # Soulseek incoming connections.
      # Forward this port through your router if you want inbound connectivity.
      - "50300:50300"
    volumes:
      # slskd application data and slskd.yml
      - ./slskd:/app
      # Completed downloads shared with Helix.
      - ./slskd-downloads:/downloads
      # Optional: expose your library to slskd if you choose to share it.
      # Sharing is controlled by slskd and is not required by Helix.
      # - /path/to/music:/music:ro
    environment:
      # Soulseek account used by slskd.
      SLSKD_SLSK_USERNAME: "your-soulseek-username"
      SLSKD_SLSK_PASSWORD: "your-soulseek-password"
      # Store completed downloads in the directory shared with Helix.
      SLSKD_DOWNLOADS_DIR: "/downloads"
      # Soulseek listening port exposed above.
      SLSKD_SLSK_LISTEN_PORT: "50300"
```

Start the stack with `docker compose up -d`. Helix is available on port `10011` and, if included, the slskd web interface is available on port `5030`. Complete the slskd setup described in [slskd quality upgrades](#slskd-quality-upgrades) before enabling quality upgrades in Helix.

For local HTTP testing with the full example, set `HELIX_COOKIE_SECURE=false` in your Compose `.env` file; use the secure default for HTTPS.

## Subsonic / Navidrome

Helix is built around the Subsonic API. Navidrome is the main target, but other Subsonic-compatible servers should work.

If Subsonic is configured, Helix can:

- search your library
- stream library tracks
- detect whether a track already exists
- add fulfilled tracks back into the library
- support library-only station behavior

If Subsonic is not configured, Helix should disable library-dependent features instead of failing outright.

### Library additions

- Tracks are handled individually.
- Metadata is repaired before finalization.
- Library imports are controlled by your Beets configuration.
- Only what is requested is added to the Subsonic library.
- slskd quality upgrades run asynchronously after the initial track is available and do not block playback or initial fulfillment.
- Automatic slskd replacement is currently limited to tracks originally added by Helix.

## slskd quality upgrades

Helix can optionally use [slskd](https://github.com/slskd/slskd) as a background quality-upgrade source.

slskd is **not** used as Helix's primary playback or initial fulfillment source. Helix still uses its normal YTMusic/yt-dlp path to make a requested track available immediately. When quality upgrades are enabled, Helix can then search Soulseek asynchronously for a better copy and replace the Helix-added library file after the candidate has been downloaded and verified.

This keeps Soulseek availability, queue times, and peer reliability out of the critical playback path.

### What Helix needs from slskd

Helix requires:

1. A reachable slskd HTTP API.
2. An slskd API key.
3. Access to the directory where slskd places **completed** downloads.
4. A working Soulseek account configured in slskd.

The important part for Docker is the completed-download directory. Both containers need access to the **same host directory**.

For example:

```yaml
services:
  helix:
    volumes:
      - ./slskd-downloads:/slskd-downloads
    environment:
      SLSKD_DOWNLOADS_PATH: "/slskd-downloads"
  slskd:
    volumes:
      - ./slskd-downloads:/downloads
    environment:
      SLSKD_DOWNLOADS_DIR: "/downloads"
```

The paths inside the two containers do not have to be identical. They only need to point to the same host folder.

### Create an API key

Helix authenticates to slskd with an API key.

Create a key in slskd and give it permission to perform the searches and downloads Helix requests. The key is a secret and should not be exposed publicly.

A corresponding `slskd.yml` configuration can look like:

```yaml
web:
  authentication:
    api_keys:
      helix:
        key: replace-with-a-long-random-secret
        role: administrator
```

Then give the same key to Helix:

```env
SLSKD_API_KEY=replace-with-a-long-random-secret
```

If slskd and Helix are in the same Docker Compose project, Helix can reach slskd by service name:

```env
SLSKD_URL=http://slskd:5030
```

Otherwise provide an internal IP address.

### Configure Helix

The complete Helix-side environment configuration is:

```env
SLSKD_ENABLED=true
SLSKD_URL=http://slskd:5030
SLSKD_API_KEY=replace-with-a-slskd-api-key
SLSKD_DOWNLOADS_PATH=/slskd-downloads
```

These values can also be configured from **Admin Settings → Quality Upgrades**.

When `SLSKD_URL`, `SLSKD_API_KEY`, or `SLSKD_DOWNLOADS_PATH` are provided as environment variables, Helix treats them as authoritative and locks those corresponding fields in the Admin UI.

The Admin Settings page also provides a **Test connection** button.

### Quality policy

Helix's default upgrade policy is intentionally conservative:

- quality upgrades are disabled until explicitly enabled
- minimum sample rate: **44.1 kHz**
- minimum bit depth: **16-bit**
- automatic replacement currently applies only to tracks originally added by Helix
- Soulseek candidates must meet Helix's identity/match-confidence checks before they are considered eligible
- downloaded files are validated before replacing the existing library copy

The Admin Settings page exposes controls for:

- enabling/disabling quality upgrades
- concurrent Soulseek searches
- minimum match confidence
- lossless-only upgrades
- minimum sample rate
- minimum bit depth
- whether an existing lossless Helix-added track may be replaced by a strictly better lossless candidate

Because this work is asynchronous, a failed or unavailable Soulseek search does not prevent the original track from playing.

### slskd troubleshooting

If **Test connection** fails:

- Make sure `SLSKD_URL` is reachable from the Helix container. `localhost` inside the Helix container refers to Helix itself, not the slskd container.
- Verify the API key is the same key configured in slskd.
- If both containers are in the same Compose project, prefer `http://slskd:5030`.
- Confirm the slskd container is running and logged into Soulseek.

If Helix finds and starts a download but cannot locate the completed file:

- Confirm slskd's completed downloads directory is mounted into Helix.
- Confirm `SLSKD_DOWNLOADS_PATH` is the **Helix-container path**, not the host path or the path as seen inside slskd.
- Confirm both volume mappings point to the same host folder.
- Make sure the download has actually completed; Helix does not treat slskd's incomplete directory as a finished upgrade.

If searches return few or no results, check slskd itself first. Soulseek search availability depends on the network and connected peers, and an unreachable listening port may reduce connectivity.

## Custom station providers

Helix supports custom station providers as Python plugins. Plugin files can be placed in:

```text
/data/plugins/stations
```

Then enable plugin loading:

```env
HELIX_ENABLE_CUSTOM_STATION_TYPES=true
HELIX_CUSTOM_STATION_TYPES_DIR=/data/plugins/stations
```

Custom station providers are trusted code. They run inside the Helix container. Only enable plugins you wrote yourself or fully trust.

## Optional integrations

### authentik

Helix can use authentik as an OpenID Connect identity provider for browser sign-in. Local Helix accounts remain available as a fallback, and new OIDC users can optionally be created automatically. See the [authentik setup guide](docs/authentik.md) for provider configuration, redirect URI, environment variables, account linking, and optional role synchronization.

### Unsplash login backgrounds

Helix can use the Unsplash API to pull a small pool of relevant landscape music images and randomly select one for the login screen. Search results are cached server-side so normal page views do not consume an API request each time, and the browser loads the selected image directly from Unsplash. See the [Unsplash setup guide](docs/unsplash.md) for API-key setup, caching, search terms, attribution, and rate-limit notes.

### HelixBot

[HelixBot](https://github.com/UnifiedKings/helixbot) is an optional companion project that connects a Helix lobby to a Discord voice channel.

HelixBot links a Discord server to a Helix lobby using its 5-letter join code, joins Discord voice, and mirrors the lobby's current playback. The bot follows track changes, pause/resume, seeks, and queue advancement rather than exposing separate Discord playback controls.

HelixBot runs in its own Docker container and can be configured to connect to any reachable Helix instance.

## yt-dlp updates

Helix relies on `yt-dlp` for source playback and fulfillment. Source behavior can change frequently, and an outdated `yt-dlp` can cause those features to fail even when the rest of Helix is working normally.

To reduce that failure mode, the Docker image includes a bundled version of `yt-dlp` **and Helix checks for an updated version each time the container starts**. This happens before the Helix application starts, so users do not need to rebuild or pull a new Helix image solely to receive a newer `yt-dlp`.

The default settings are:

```env
HELIX_YTDLP_AUTO_UPDATE=true
HELIX_YTDLP_CHANNEL=stable
```

`HELIX_YTDLP_CHANNEL` supports:

- `stable` — the latest stable `yt-dlp` release. This is the default.
- `nightly` — allows pre-release/nightly builds when a source fix has not reached stable yet.

Set `HELIX_YTDLP_AUTO_UPDATE=false` if you specifically want to use only the version bundled into the Helix image.

### If the yt-dlp update fails

A failed update **does not prevent Helix from starting**. Helix logs a warning and continues with the version already bundled in the container. This keeps temporary package-index or network outages from taking the entire service down.

However, if that bundled version has become too old for the current source behavior, source playback and fulfillment may fail until `yt-dlp` can be updated. If those features suddenly stop working, check the container startup logs for an entry beginning with `[helix-entrypoint]` before assuming the Helix application itself is broken. Restarting the container when network/package access is available will retry the update; pulling a current Helix image also refreshes the bundled fallback version.

Because the update check runs at container startup, restarts may take slightly longer while `pip` checks for or installs a newer `yt-dlp`.

## Security notes

Before exposing Helix outside your LAN, put it behind HTTPS and review your deployment. Enable secure cookies when serving Helix over HTTPS.

Custom station providers can execute Python code inside the Helix container. Keep them disabled unless you need them and trust their source.

The slskd API key grants Helix access to the slskd API and should be treated as a secret. Unless you intentionally expose slskd, it is generally best to keep its web/API port accessible only on your trusted network.

Recommended public defaults:

```env
HELIX_COOKIE_SECURE=true
HELIX_ENABLE_API_DOCS=false
HELIX_ALLOW_NON_ADMIN_IMPORT=false
HELIX_ENABLE_CUSTOM_STATION_TYPES=false
```

Only enable custom stations if you trust the plugins. Use external playback and fulfillment features only for content you are authorized to access and retain.

## AI involvement

AI has been used extensively in the development of Helix, particularly for implementation and troubleshooting. I direct the project's development, make its design decisions, and review and test changes.

## License

Helix is licensed under the [GNU Affero General Public License v3.0](LICENSE) (**AGPL-3.0-only**).

You may use, modify, and redistribute Helix under the terms of the AGPL. If you modify Helix and make that modified version available to users over a network, the corresponding source code must also be made available as required by the license.
