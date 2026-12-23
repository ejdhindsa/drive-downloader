import {
  buildJobsRequest,
  callApi,
  connectToApp,
  getSettings,
  originPattern,
  sessionHeaders,
} from './api.js';

const CATCH_TIMEOUT_MS = 10 * 60_000;

const MENUS = [
  { id: 'link', title: 'Send link to Drive Downloader', contexts: ['link'] },
  { id: 'media', title: 'Send this media to Drive Downloader', contexts: ['video', 'audio', 'image'] },
  { id: 'page', title: 'Send this page to Drive Downloader', contexts: ['page'] },
];

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const menu of MENUS) chrome.contextMenus.create(menu);
  });
  // Browsers drop registered scripts when an extension updates.
  getSettings().then(({ url }) => url && connectToApp(url).catch(() => {}));
});

function notify(title, message) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-192.png'),
    title,
    message,
  });
}

async function send(urls, extra, path) {
  const settings = await getSettings();
  const target = path || settings.target;
  if (!target) throw new Error('Choose a default destination in the popup first.');
  const { jobs } = await callApi(
    settings,
    'POST',
    '/jobs',
    buildJobsRequest(urls, target, extra),
  );
  return jobs;
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  const url = info.linkUrl ?? info.srcUrl ?? info.pageUrl;
  try {
    const [job] = await send([url]);
    notify('Queued', job.resolvedFilename ?? url);
  } catch (err) {
    notify('Not queued', err.message);
  }
});

/** `request` is the destination and options chosen in the app; the popup uses its own instead. */
async function setCatching(until, request = {}) {
  await chrome.storage.session.set({ catchUntil: until, catchRequest: request });
  await chrome.action.setBadgeText({ text: until ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#CC7832' });
}

async function isCatching() {
  const { catchUntil = 0 } = await chrome.storage.session.get('catchUntil');
  if (catchUntil > Date.now()) return true;
  if (catchUntil) await setCatching(0);
  return false;
}

async function openAndCatch({ url, path, options }) {
  if (!/^https?:/.test(url)) return;
  await setCatching(Date.now() + CATCH_TIMEOUT_MS, { path, options });
  await chrome.tabs.create({ url });
  if (!(await chrome.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }))) {
    notify(
      'Give the extension site access',
      'Open its popup and choose Catch the next download. Without access, files that need a login will fail.',
    );
  }
}

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  if (message.type === 'open-and-catch') {
    void openAndCatch(message);
    return undefined;
  }
  if (message.type !== 'set-catching') return undefined;
  setCatching(message.on ? Date.now() + CATCH_TIMEOUT_MS : 0).then(() => respond(true));
  return true;
});

async function readCookies(url) {
  const allowed = await chrome.permissions.contains({ origins: [originPattern(url)] });
  return allowed ? chrome.cookies.getAll({ url }) : [];
}

// The browser has already passed any human check by the time a download starts, so its final
// address and session are enough for the server to fetch the same file.
chrome.downloads.onCreated.addListener(async (item) => {
  const url = item.finalUrl || item.url;
  if (!/^https?:/.test(url) || !(await isCatching())) return;
  const { catchRequest = {} } = await chrome.storage.session.get('catchRequest');
  await setCatching(0);
  await chrome.downloads.pause(item.id).catch(() => {});

  try {
    const headers = sessionHeaders({
      cookies: await readCookies(url),
      userAgent: navigator.userAgent,
      referrer: item.referrer,
    });
    const [job] = await send(
      [url],
      { ...catchRequest.options, mode: 'staged', headers },
      catchRequest.path,
    );
    await chrome.downloads.cancel(item.id).catch(() => {});
    await chrome.downloads.erase({ id: item.id }).catch(() => {});
    notify('Caught the download', job.resolvedFilename ?? url);
  } catch (err) {
    await chrome.downloads.resume(item.id).catch(() => {});
    notify('Not caught, downloading here instead', err.message);
  }
});
