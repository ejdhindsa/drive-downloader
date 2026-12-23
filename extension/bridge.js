document.documentElement.dataset.downloadCatcher = 'ready';

window.addEventListener('message', (event) => {
  if (event.source !== window || event.data?.type !== 'drive-downloader:catch') return;
  const { url, path, options } = event.data;
  chrome.runtime.sendMessage({ type: 'open-and-catch', url, path, options });
});
