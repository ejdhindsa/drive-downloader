#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';

const HELP = `drivedl - send links to Drive Downloader

  drivedl login                        Save the server address and an API token
  drivedl add <url...> [options]       Queue links ("-" reads them from stdin)
  drivedl list                         Show the queue
  drivedl watch [id]                   Follow transfers until they finish
  drivedl presets                      List saved presets
  drivedl pause|resume|retry|cancel|top <id>

Options for add:
  -p, --preset <name>     Use a saved preset
  -t, --to <folder>       Destination, such as "Movies/4K"
  -n, --name <file>       Rename the file (one link only)
      --at <time>         Start later, such as "02:00" or "2027-01-31 02:00"
      --checksum <hash>   Verify the download (one link only)
      --format <preset>   yt-dlp quality, such as 1080p or audio-mp3
      --rename            Rename films and episodes for Jellyfin
      --direct            Stream to Drive without using the server's disk
      --force             Download again even if you already have it
  -w, --watch             Follow the transfers after queueing them

Job ids can be shortened to their first characters.
DRIVEDL_URL and DRIVEDL_TOKEN override the saved login.`;

const CONFIG_FILE = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
  'drivedl',
  'config.json',
);
const FINISHED = new Set(['completed', 'failed', 'cancelled']);
const ACTIONS = { pause: 'pause', resume: 'resume', retry: 'retry', cancel: 'cancel', top: 'prioritize' };

class CliError extends Error {}

async function loadConfig() {
  const saved = await fs
    .readFile(CONFIG_FILE, 'utf8')
    .then(JSON.parse)
    .catch(() => ({}));
  const url = process.env.DRIVEDL_URL || saved.url;
  const token = process.env.DRIVEDL_TOKEN || saved.token;
  if (!url || !token) throw new CliError('Not logged in. Run "drivedl login" first.');
  return { url: url.replace(/\/+$/, ''), token };
}

async function request(config, method, endpoint, body) {
  let res;
  try {
    res = await fetch(`${config.url}/api/ext${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new CliError(`Could not reach ${config.url}: ${err.cause?.message ?? err.message}`);
  }
  const data = await res.json().catch(() => null);
  if (res.ok && data) return data;
  if (!data) {
    throw new CliError(
      `${config.url} answered with a login or error page (HTTP ${res.status}). ` +
        'Let /api/ext/* through your proxy, as Caddyfile.snippet does.',
    );
  }
  const error = new CliError(data.error ?? `The server returned HTTP ${res.status}`);
  error.duplicates = data.duplicates;
  throw error;
}

async function login() {
  const rl = readline.createInterface({ input: process.stdin });
  // Reading lines in order, unlike rl.question(), also works when the answers are piped in.
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (prompt) => {
    process.stdout.write(prompt);
    return ((await lines.next()).value ?? '').trim();
  };
  try {
    const url = (await ask('Server address (https://...): ')).replace(/\/+$/, '');
    if (!/^https?:\/\//.test(url)) throw new CliError('The address must start with https://');
    const token = await ask('API token (Settings > API tokens): ');
    await request({ url, token }, 'GET', '/presets');
    await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true });
    await fs.writeFile(CONFIG_FILE, `${JSON.stringify({ url, token }, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(CONFIG_FILE, 0o600);
    console.log(`Logged in. Saved to ${CONFIG_FILE}`);
  } finally {
    rl.close();
  }
}

function parseStartTime(raw) {
  const clock = /^(\d{1,2}):(\d{2})$/.exec(raw);
  const date = clock ? new Date() : new Date(raw);
  if (clock) {
    date.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
    if (date <= new Date()) date.setDate(date.getDate() + 1);
  }
  if (Number.isNaN(date.getTime())) throw new CliError(`"${raw}" is not a time I understand`);
  return date.toISOString();
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text.split(/\s+/).filter(Boolean);
}

function describe(job) {
  const id = job.id.slice(0, 8);
  const { percent, speedBytesPerSec } = job.progress;
  const moving = job.status === 'downloading' || job.status === 'uploading';
  const detail = moving
    ? `${Math.round(percent)}% ${(speedBytesPerSec / 1024 ** 2).toFixed(1)} MB/s`
    : job.status === 'failed'
      ? (job.errorInfo?.title ?? job.error ?? '')
      : job.notBefore
        ? `starts ${new Date(job.notBefore).toLocaleString()}`
        : '';
  return `${id}  ${job.status.padEnd(11)} ${job.resolvedFilename ?? job.url}${detail ? `  (${detail})` : ''}`;
}

async function add(config, args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      preset: { type: 'string', short: 'p' },
      to: { type: 'string', short: 't' },
      name: { type: 'string', short: 'n' },
      at: { type: 'string' },
      checksum: { type: 'string' },
      format: { type: 'string' },
      rename: { type: 'boolean' },
      direct: { type: 'boolean' },
      force: { type: 'boolean' },
      watch: { type: 'boolean', short: 'w' },
    },
  });
  const urls = positionals.includes('-')
    ? [...positionals.filter((p) => p !== '-'), ...(await readStdin())]
    : positionals;
  if (urls.length === 0) throw new CliError('Give at least one link');

  const { jobs } = await request(config, 'POST', '/jobs', {
    urls,
    preset: values.preset,
    path: values.to,
    customFilename: values.name,
    startAt: values.at ? parseStartTime(values.at) : undefined,
    checksum: values.checksum,
    ytDlpFormat: values.format,
    renameMedia: values.rename,
    mode: values.direct ? 'direct' : undefined,
    allowDuplicates: values.force,
  });
  for (const job of jobs) console.log(describe(job));
  if (values.watch) await watch(config, new Set(jobs.map((job) => job.id)));
}

async function findJob(config, prefix) {
  if (!prefix) throw new CliError('Give a job id. "drivedl list" shows them.');
  const { jobs } = await request(config, 'GET', '/jobs');
  const matches = jobs.filter((job) => job.id.startsWith(prefix));
  if (matches.length === 1) return matches[0];
  throw new CliError(
    matches.length === 0 ? `No job starts with "${prefix}"` : `"${prefix}" matches several jobs`,
  );
}

async function watch(config, ids) {
  const lastLine = new Map();
  let failures = 0;
  for (;;) {
    const { jobs } = await request(config, 'GET', '/jobs');
    const watched = jobs.filter((job) => (ids ? ids.has(job.id) : !FINISHED.has(job.status) || lastLine.has(job.id)));
    for (const job of watched) {
      const line = describe(job);
      if (lastLine.get(job.id) !== line) console.log(line);
      lastLine.set(job.id, line);
    }
    if (watched.every((job) => FINISHED.has(job.status))) {
      failures = watched.filter((job) => job.status !== 'completed').length;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (failures > 0) process.exitCode = 1;
}

async function main([command, ...args]) {
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }
  if (command === 'login') return login();

  const config = await loadConfig();
  if (command === 'add') return add(config, args);
  if (command === 'watch') {
    return watch(config, args[0] ? new Set([(await findJob(config, args[0])).id]) : undefined);
  }
  if (command === 'list') {
    const { jobs } = await request(config, 'GET', '/jobs');
    console.log(jobs.length > 0 ? jobs.map(describe).join('\n') : 'The queue is empty.');
    return;
  }
  if (command === 'presets') {
    const { presets } = await request(config, 'GET', '/presets');
    const lines = presets.map((preset) => `${preset.name.padEnd(20)} ${preset.path}/`);
    console.log(lines.length > 0 ? lines.join('\n') : 'No presets yet. Save one in the web app.');
    return;
  }
  if (Object.hasOwn(ACTIONS, command)) {
    const { id } = await findJob(config, args[0]);
    const { job } = await request(config, 'POST', `/jobs/${id}/${ACTIONS[command]}`);
    console.log(describe(job));
    return;
  }
  throw new CliError(`Unknown command "${command}". Run "drivedl help".`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof CliError || err.code?.startsWith('ERR_PARSE_ARGS') ? err.message : err);
  for (const item of err.duplicates ?? []) {
    console.error(`  ${item.filename} -> ${item.destination}`);
  }
  if (err.duplicates) console.error('Use --force to download again.');
  process.exitCode = 1;
});
