# Send to Drive Downloader

A browser extension for Chrome, Edge, Brave and Firefox 128 or newer.

- Right-click a link, a video or a page and send it to your server.
- Send several links from the toolbar popup, using your saved presets.
- **Catch the next download**: for sites with a captcha, a waiting page or a login. Turn it on, pass the check yourself, and start the download as usual. The extension stops the browser download and gives your server the final link with this browser's cookies and user agent.

## Install

1. In Drive Downloader, open **Settings, API tokens** and create a token.
2. Chrome, Edge or Brave: open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick this folder.
   Firefox: open `about:debugging`, choose **This Firefox**, **Load Temporary Add-on** and pick `manifest.json`.
3. Enter your server address and the token on the page that opens.

If a reverse proxy asks for a password, let `/api/ext/*` through. The app checks a token on every request there. `Caddyfile.snippet` shows how.

## Limits

Some sites tie a download link to the address that passed the check. Your server has a different address, so those sites refuse it. Setting `DOWNLOAD_PROXY` on the server to a proxy that shares your browser's address works around this.

Cookies are sent only to your own server, only for the download you caught. The server keeps them in memory and never writes them to disk.
