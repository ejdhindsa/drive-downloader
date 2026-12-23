# Send to Drive Downloader

A browser extension for Chrome, Edge, Brave and Firefox 128 or newer.

- Right-click a link, a video or a page and send it to your server.
- Send several links from the toolbar popup, using your saved presets.
- **Catch the next download**: for sites with a captcha, a waiting page or a login. Turn it on, or choose **Open in browser** in Drive Downloader, then pass the check yourself and start the download as usual. The extension stops the browser download and gives your server the final link with this browser's cookies and user agent.

## Install

1. In Drive Downloader, open **Settings, API tokens** and create a token.
2. Chrome, Edge or Brave: open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick this folder.
   Firefox: open `about:debugging`, choose **This Firefox**, **Load Temporary Add-on** and pick `manifest.json`.
3. Enter your server address and the token on the page that opens. Reload Drive Downloader if it is already open.
4. Choose **Catch the next download** in the popup once, and allow access to sites. Without it, files that need a login fail.

If a reverse proxy asks for a password, let `/api/ext/*` through. The app checks a token on every request there. `Caddyfile.snippet` shows how.

## Limits

Links that work only once, and files a page builds inside the browser, usually cannot be handed over.

### Sites that tie the link to your IP address

Some sites accept a download only from the address that passed the check. Your server has a different one, so they refuse it. Send a separate browser window through your server, and both have the same address:

1. Keep this running on your computer:

   ```bash
   ssh -N -D 1080 you@your-server
   ```

2. Open a separate Chrome with its own profile, and install the extension there once. On Windows, run `chrome.exe` with the same two options:

   ```bash
   google-chrome --user-data-dir="$HOME/.drive-downloader-chrome" --proxy-server="socks5://127.0.0.1:1080"
   ```

3. Use **Open in browser** from Drive Downloader in that window.

If the server also has an IPv6 address, the site may see IPv6 from the tunnel and IPv4 from Docker, and still refuse. Setting `DOWNLOAD_PROXY` changes the server's address, so leave it empty for this.

Cookies are sent only to your own server, only for the download you caught. The server keeps them in memory and never writes them to disk.
