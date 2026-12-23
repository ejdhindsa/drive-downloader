import { buildJobsRequest, callApi, getSettings } from './api.js';

const $ = (id) => document.getElementById(id);
const FOLDER_OPTION = 'folder';

function showStatus(text, tone = '') {
  $('status').textContent = text;
  $('status').dataset.tone = tone;
}

function currentTarget() {
  return $('target').value === FOLDER_OPTION ? $('folder').value.trim() : $('target').value;
}

async function rememberTarget() {
  $('folder-field').hidden = $('target').value !== FOLDER_OPTION;
  await chrome.storage.local.set({ target: currentTarget() });
}

async function loadTargets(settings) {
  const { presets } = await callApi(settings, 'GET', '/presets');
  const options = presets.map((p) => new Option(`${p.name} (${p.path}/)`, `preset:${p.id}`));
  options.push(new Option('Another folder...', FOLDER_OPTION));
  $('target').replaceChildren(...options);

  const known = options.some((option) => option.value === settings.target);
  if (known) $('target').value = settings.target;
  else if (settings.target && !settings.target.startsWith('preset:')) {
    $('target').value = FOLDER_OPTION;
    $('folder').value = settings.target;
  }
  await rememberTarget();
}

async function send(allowDuplicates = false) {
  const urls = $('urls').value.split(/\s+/).filter((url) => /^https?:\/\//.test(url));
  if (urls.length === 0) return showStatus('Add at least one http(s) link.', 'bad');
  if (!currentTarget()) return showStatus('Choose a destination.', 'bad');

  $('send').disabled = true;
  showStatus('Sending...');
  try {
    const { jobs } = await callApi(
      await getSettings(),
      'POST',
      '/jobs',
      buildJobsRequest(urls, currentTarget(), { allowDuplicates }),
    );
    showStatus(`Queued ${jobs.length} transfer${jobs.length === 1 ? '' : 's'}.`, 'good');
    $('send').textContent = 'Send';
    $('send').onclick = () => send();
  } catch (err) {
    showStatus(err.message, 'bad');
    if (err.duplicates) {
      $('send').textContent = 'Download again';
      $('send').onclick = () => send(true);
    }
  } finally {
    $('send').disabled = false;
  }
}

function showCatching(on) {
  $('catch').setAttribute('aria-pressed', String(on));
  $('catch').textContent = on ? 'Waiting for a download. Click to stop' : 'Catch the next download';
}

async function toggleCatching() {
  const on = $('catch').getAttribute('aria-pressed') !== 'true';
  if (on && !currentTarget()) return showStatus('Choose a destination first.', 'bad');
  if (on) {
    // Needed to read the session cookies of whichever host serves the file.
    const granted = await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
    if (!granted) showStatus('Without site access, only links that need no login will work.');
  }
  await chrome.runtime.sendMessage({ type: 'set-catching', on });
  showCatching(on);
}

$('target').onchange = rememberTarget;
$('folder').onchange = rememberTarget;
$('send').onclick = () => send();
$('catch').onclick = toggleCatching;

const settings = await getSettings();
if (!settings.url || !settings.token) {
  await chrome.runtime.openOptionsPage();
  window.close();
}
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
if (/^https?:/.test(tab?.url ?? '')) $('urls').value = tab.url;
const { catchUntil = 0 } = await chrome.storage.session.get('catchUntil');
showCatching(catchUntil > Date.now());
await loadTargets(settings).catch((err) => showStatus(err.message, 'bad'));
