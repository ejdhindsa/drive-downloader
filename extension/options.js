import { callApi, connectToApp, getSettings, originPattern } from './api.js';

const $ = (id) => document.getElementById(id);

function showStatus(text, tone) {
  $('status').textContent = text;
  $('status').dataset.tone = tone;
}

$('save').onclick = async () => {
  const url = $('url').value.trim().replace(/\/+$/, '');
  const token = $('token').value.trim();
  try {
    if (!/^https?:\/\//.test(url)) throw new Error('The address must start with https://');
    const granted = await chrome.permissions.request({ origins: [originPattern(url)] });
    if (!granted) throw new Error('The extension needs access to your server address.');
    await callApi({ url, token }, 'GET', '/presets');
    await chrome.storage.local.set({ url, token });
    await connectToApp(url);
    showStatus('Connected. Reload Drive Downloader if it is open.', 'good');
  } catch (err) {
    showStatus(err.message, 'bad');
  }
};

const settings = await getSettings();
$('url').value = settings.url;
$('token').value = settings.token;
