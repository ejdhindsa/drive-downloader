# Drive Downloader

Paste a link, pick a folder, and the file lands in Google Drive. Self-hosted, built with TypeScript, Fastify, Svelte 5, `aria2c`, `yt-dlp`, `7zip` and `rclone`.

## How it works

- **Staged mode (default)** downloads with `aria2c` over 16 connections, optionally extracts archives, then moves the result to Drive with `rclone move`.
- **Direct mode** streams into Drive with `rclone copyurl` and uses no disk on the server.

## Features

### Links

- **Hoster links without API keys:** Pixeldrain, public Google Drive files, Gofile, MediaFire, Dropbox, GitHub Releases, Hugging Face, Archive.org, Buzzheavier and, on a best-effort basis, 1fichier.
- **Folder links:** a Gofile folder, a GitHub release or a YouTube playlist becomes one transfer per file. Archive parts stay together. Use Inspect to pick files instead.
- **Any page with a video:** links no other rule knows go to `yt-dlp`, which supports well over a thousand sites. Some need cookies.
- **Your own files:** choose or drop files from your computer or phone. They get the same extraction and renaming, and a dropped connection continues where it stopped.
- **Inspect and pick:** scans a page or folder, then lets you filter, rename and choose.
- **Duplicate check:** warns about links you already queued or downloaded, and checks Drive before downloading instead of after.
- **Checksums:** checks a hash you paste, and the hashes that GitHub, Archive.org and Pixeldrain publish.
- **Headers:** paste a DevTools "Copy as cURL" command. Credentials are dropped when a link redirects to another host.

### Video and audio

- `yt-dlp` presets up to 4K, plus MP3, M4A and Opus.
- Subtitles, chapters, cover art and sponsor removal.
- **Settings, yt-dlp** updates `yt-dlp` without rebuilding the image, and takes a `cookies.txt` for sites that turn servers away.

### Queue

- Pause, resume, reorder, schedule a start time, and undo a removal.
- **Pause all** stops downloads and continues them later. **Finish current, then stop** only holds back new ones. Both last through a restart.
- Waiting links are checked early, so a dead one shows before its turn, and the queue says about when it will be done.
- Temporary failures retry up to five times: after 10s, 30s, 2m, 5m and 15m.
- Transfers continue where they stopped after a restart. Jobs that used a login header or archive password are the exception, because those are never saved.
- Downloads and uploads have separate limits.
- Failures are explained in plain language, with a next step.
- When a step after the download fails, the files stay on the server for a day. Enter the right archive password, rename or overwrite, without downloading again. They are deleted early if another transfer needs the disk.
- Uploads use smaller chunks when memory is short.

### Library

- **Rename for Jellyfin:** `Dune.2021.2160p.mkv` becomes `Dune (2021)/Dune (2021).mkv`. With a TMDB key, titles and episode names come from TMDB.
- Refreshes Jellyfin, Audiobookshelf and the `rclone` VFS cache, and can call a webhook.
- **Open in Drive** on every finished transfer. It never changes who can see the file.

### Safety checks

- Stops web pages and error messages that a site sent instead of the file.
- Stops videos that are damaged, cut off, or far too short for the film they claim to be.
- Asks first when a film, music or book download contains programs.

Every check has a button to upload the files anyway.

### Interface

- Destination presets, a phone layout with swipes, and an installable web app.
- Three themes, Unmown, Unburnt and Unlit, each with a light, dark and automatic mode.
- **History** searches every finished transfer, and queues one again with the same settings.
- **Health check** tests Drive, the disk, the tools, `yt-dlp`, alerts, Jellyfin and Audiobookshelf once a day, and alerts you when something new breaks.
- **Traffic** estimates the data used this month, and warns at 80% and 100% of a limit you set.
- Lifetime stats, a yearly review, optional sounds and confetti, narrated logs, and a fox that earns outfits.
- Discord, ntfy and Telegram alerts, grouped when transfers end together. Browser pop-ups stay quiet while you are active.

## Command line

`cli/drivedl.mjs` needs only Node 22. Create a token under **Settings, API tokens**, then:

```bash
npm install --global .
```

```bash
drivedl login
```

```bash
drivedl add https://example.com/film.mkv --preset Movies --watch
```

`drivedl help` lists everything else.

## Browser extension

`extension/` works in Chrome, Edge, Brave and Firefox. It sends links from the right-click menu, and handles links behind a captcha, a login or a countdown:

1. Choose **Open in browser** on a link, or on a transfer the site refused. The page opens in your own browser.
2. Pass the check and start the download as usual.
3. The extension stops that download, and your server fetches the file with your session, into the folder you picked.

Installation, and what to do when a site ties links to your IP address, are in [extension/README.md](extension/README.md).

## iPhone

**Settings, iPhone share button** shows how to build a shortcut that sends links from the share sheet of any app. It needs an API token and a destination preset. The shortcut posts to `/api/ext/share`, which finds the links in any text and answers with a sentence:

```bash
curl https://downloader.example.com/api/ext/share -H 'Authorization: Bearer dd_...' --json '{"text":"https://example.com/film.mkv","preset":"Movies"}'
```

## Deploy

1. Clone the repository on your server.
2. Copy `.env.example` to `.env`. Set `PUID`, `PGID` and `RCLONE_HOST_CONFIG_DIR`.
3. Create `data/` and `staging/`, then run `docker compose up -d --build`.
4. Put a reverse proxy with a login in front of port 3000. `Caddyfile.snippet` is a working example.

The app has no login of its own, so never expose it directly. The one exception is `/api/ext/*`, used by the command line tool, the extension and the iPhone shortcut: the app requires an API token on every request there, so the proxy can let it through.

`data/` holds the queue, history, presets and token hashes in SQLite. An existing `jobs.json` is imported on first start and kept as `jobs.json.migrated`.

## Develop

Needs Node 22.13 or newer.

```bash
npm install && npm --prefix web install
```

```bash
npm run dev
```

```bash
npm test
```

## Security

- Private, loopback and link-local addresses are blocked for every link and redirect the app follows. DNS is checked before each request, not pinned, so do not treat this as a defence against a hostile DNS server. `aria2c`, `yt-dlp` and `rclone` do their own lookups.
- Archives are checked for path traversal, symlinks and compression bombs before anything is uploaded.
- Login headers and archive passwords stay in memory. API tokens are stored as hashes.
- The container runs as a normal user.

## Credits

Built by Ekamjot Singh with [Claude](https://claude.com/claude-code), Anthropic's AI assistant, which helped write and test the code.

This product uses the TMDB API but is not endorsed or certified by TMDB.
