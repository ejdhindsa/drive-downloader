import type { LogVoice } from '../stores/prefs.svelte';

type Event =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'downloaded'
  | 'verified'
  | 'extracting'
  | 'renamed'
  | 'uploading'
  | 'completed'
  | 'paused'
  | 'resumed'
  | 'cancelled'
  | 'retry'
  | 'restarted'
  | 'error';

// `$1` and `$2` are the names, paths and numbers captured from the original line.
const EVENTS: Array<[RegExp, Event]> = [
  [/^Queued \(.+\) -> (.+)$/, 'queued'],
  [/^Resolving via (.+?)\.\.\.$/, 'resolving'],
  [/^Starting (aria2c|yt-dlp) .*$/, 'downloading'],
  [/^Downloaded (.+)$/, 'downloaded'],
  [/^Checksum verified \((\w+) .*$/, 'verified'],
  [/^Extracting archive: (.+)$/, 'extracting'],
  [/^Renamed "(.+)" -> "(.+)"$/, 'renamed'],
  [/^Running rclone move -> (.+)$/, 'uploading'],
  [/^Completed -> (.+)$/, 'completed'],
  [/^Job paused.*$/, 'paused'],
  [/^Resuming job.*$/, 'resumed'],
  [/^Job cancelled$/, 'cancelled'],
  [/^Retry (\d+) of \d+ in (\d+)s$/, 'retry'],
  [/^Server restarted.*$/, 'restarted'],
  [/^ERROR: (.+)$/, 'error'],
];

export const LOG_VOICES: Array<{ id: LogVoice; label: string }> = [
  { id: 'plain', label: 'Plain' },
  { id: 'facility', label: 'Testing facility' },
  { id: 'forge', label: 'Machine cult' },
  { id: 'noir', label: 'Detective' },
];

const LINES: Record<Exclude<LogVoice, 'plain'>, Record<Event, string>> = {
  facility: {
    queued: 'Your request has been filed under $1. Please remain seated.',
    resolving: 'Interviewing $1. It was not told why.',
    downloading: 'Test begins. $1 has volunteered. It had no choice.',
    downloaded: '$1 has arrived intact. A statistical surprise.',
    verified: 'The $1 matches. For once, nobody lied.',
    extracting: 'Opening $1. Please stand behind the yellow line.',
    renamed: '"$1" is now "$2". You are welcome.',
    uploading: 'Relocating the specimen to $1.',
    completed: 'Test complete. The result is in $1. Your reward is the result.',
    paused: 'Test suspended. The clock is still judging you.',
    resumed: 'Resuming. We will pretend that pause was science.',
    cancelled: 'Test abandoned. This will be mentioned in your file.',
    retry: 'Attempt $1 in $2 seconds. Persistence is almost a talent.',
    restarted: 'The facility lost power briefly. Nobody important was affected.',
    error: 'An unscheduled learning opportunity: $1',
  },
  forge: {
    queued: 'The petition is inscribed. Its destination is $1.',
    resolving: 'Consulting the oracle of $1.',
    downloading: 'The rite of $1 begins. Sixteen channels are opened.',
    downloaded: '$1 is received into the forge.',
    verified: 'The $1 seal is unbroken. The data is pure.',
    extracting: 'Breaking the wax on $1.',
    renamed: '"$1" is reborn as "$2".',
    uploading: 'The relic ascends to $1.',
    completed: 'It rests in $1. The machine is content.',
    paused: 'The engines idle. The incense still burns.',
    resumed: 'The engines wake.',
    cancelled: 'The rite is ended. Sweep up the candles.',
    retry: 'Rite $1 begins again in $2 seconds. Apply more oil.',
    restarted: 'The machine slept and has woken. The work continues.',
    error: 'The machine is displeased: $1',
  },
  noir: {
    queued: 'A new case landed on my desk. The trail ends at $1.',
    resolving: 'I leaned on $1 for a name. It talked.',
    downloading: 'I put $1 on the case. Quiet type. Works fast.',
    downloaded: '$1 walked in like it owned the place.',
    verified: 'The $1 checked out. That made one of us.',
    extracting: 'I cracked open $1. They always have something inside.',
    renamed: '"$1" was an alias. The real name was "$2".',
    uploading: 'I drove it out to $1 myself.',
    completed: 'Case closed. You will find it at $1.',
    paused: 'I lit a lamp and waited.',
    resumed: 'Back on the street.',
    cancelled: 'The client changed their mind. They always do.',
    retry: 'Try number $1, in $2 seconds. This city does not make it easy.',
    restarted: 'The lights went out. When they came back, so did I.',
    error: 'Then it all went wrong: $1',
  },
};

/** Restyles known log lines for display. Unknown lines and copied logs stay as they are. */
export function voiceLogLine(line: string, voice: LogVoice): string {
  if (voice === 'plain') return line;
  const parts = /^(\[[^\]]+\] )(.*)$/.exec(line);
  if (!parts) return line;
  for (const [pattern, event] of EVENTS) {
    const match = pattern.exec(parts[2]);
    if (!match) continue;
    const text = LINES[voice][event].replace(/\$(\d)/g, (_, i: string) => match[Number(i)] ?? '');
    return `${parts[1]}${text}`;
  }
  return line;
}
