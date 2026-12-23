import type { JobErrorInfo } from '../types';

interface ErrorRule extends JobErrorInfo {
  pattern: RegExp;
}

// First match wins, so specific causes come before the generic HTTP and network rules.
const RULES: ErrorRule[] = [
  {
    code: 'lost-credentials',
    pattern: /never saved to disk/i,
    title: 'The login details for this job are gone',
    hint: 'Headers and archive passwords stay in memory only. Queue the link again with them.',
    retryable: false,
  },
  {
    code: 'file-expired',
    pattern: /files you sent are no longer on the server/i,
    title: 'The files are no longer on the server',
    hint: 'Files you send are kept for a day after a failure. Send them again.',
    retryable: false,
  },
  {
    code: 'risky-files',
    pattern: /^Programs found in this download/i,
    title: 'There are programs in this download',
    hint: 'Films, music and books do not need them, and they are a common way to spread malware.',
    retryable: false,
  },
  {
    code: 'broken-video',
    pattern: /^The video is damaged/i,
    title: 'The video is damaged',
    hint: 'Download it again, or look for another copy.',
    retryable: false,
  },
  {
    code: 'short-video',
    pattern: /^The video is far too short/i,
    title: 'This does not look like the whole film',
    hint: 'It may be a sample or a fake. Look for another copy, or upload it anyway.',
    retryable: false,
  },
  {
    code: 'web-page',
    pattern: /^The site sent (?:a web page|an error message|an empty file)/i,
    title: 'The site did not send the file',
    hint: 'The link has probably expired. Copy a fresh one, or try Open in browser.',
    retryable: false,
  },
  {
    code: 'missing-tool',
    pattern: /spawn \S+ ENOENT|not found in PATH|yt-dlp is not installed/i,
    title: 'A download tool is missing on the server',
    hint: 'Rebuild the Docker image so aria2c, yt-dlp, 7zip and rclone are installed.',
    retryable: false,
  },
  {
    code: 'bot-check',
    pattern: /confirm you.{0,3}re not a bot/i,
    title: 'The site thinks this server is a bot',
    hint: 'Add your browser cookies under Settings, yt-dlp, then retry.',
    retryable: false,
  },
  {
    code: 'human-check',
    pattern: /turnstile|captcha|anti-bot/i,
    title: 'This site wants to check you are human',
    hint: 'Choose Open in browser, pass the check, and start the download. The browser extension sends it here.',
    retryable: false,
  },
  {
    code: 'checksum',
    pattern: /checksum mismatch/i,
    title: 'The file does not match its checksum',
    hint: 'The download was damaged or the checksum is for another file.',
    retryable: true,
  },
  {
    code: 'drive-full',
    pattern: /storageQuotaExceeded|storage quota has been exceeded/i,
    title: 'Your Google Drive is full',
    hint: 'Free some space or empty the Drive bin, then retry.',
    retryable: false,
  },
  {
    code: 'drive-auth',
    pattern: /invalid_grant|couldn't fetch token|didn't find section in config/i,
    title: 'Google Drive is not connected',
    hint: 'Run "rclone config reconnect" for the remote on the server, then retry.',
    retryable: false,
  },
  {
    code: 'source-quota',
    pattern: /quota exceeded for this file|too many users have viewed/i,
    title: 'This shared file hit its download limit',
    hint: 'Google resets the limit after about a day. Retry then.',
    retryable: false,
  },
  {
    code: 'already-exists',
    pattern: /already exist/i,
    title: 'The file is already in Drive',
    hint: 'Keep both copies, or overwrite the one in Drive.',
    retryable: false,
  },
  {
    code: 'disk-space',
    pattern: /insufficient (?:vps )?disk space|no space left|ENOSPC/i,
    title: 'The server is low on disk space',
    hint: 'Wait for other transfers to finish, or use Direct mode, which needs no disk.',
    retryable: true,
  },
  {
    code: 'archive-password',
    pattern: /wrong password|cannot open encrypted|archive password/i,
    title: 'The archive password is missing or wrong',
    hint: 'Enter the password to extract it, or upload the archive as it is.',
    retryable: false,
  },
  {
    code: 'archive-unsafe',
    pattern: /archive bomb|unsafe entry path|exceeds maximum allowed limit/i,
    title: 'The archive looks unsafe to extract',
    hint: 'Turn off Auto-extract to upload the archive as it is.',
    retryable: false,
  },
  {
    code: 'archive-damaged',
    pattern: /^The archive is damaged/i,
    title: 'The archive is damaged',
    hint: 'Download it again. If that does not help, look for another copy.',
    retryable: false,
  },
  {
    code: 'private',
    pattern:
      /password-protected|is private|requires sign-in|private video|login required|members-only|is not public|needs? access|HTTP(?: Error)? 401|status=401|authorization failed/i,
    title: 'This link is private',
    hint: 'Ask the owner to share it publicly, or add your cookies or a login header.',
    retryable: false,
  },
  {
    code: 'gone',
    pattern:
      /HTTP(?: Error)? (?:404|410)|status=(?:404|410)|no longer available|video unavailable|(?:file|folder|item|release|resource)[^.]{0,40}(?:not found|removed|deleted|unavailable)/i,
    title: 'The file is gone',
    hint: 'The link is dead or was removed. Look for a new one.',
    retryable: false,
  },
  {
    code: 'no-video',
    pattern: /no (?:video|media)[^.]{0,30}found|there(?:'s| is) no video/i,
    title: 'There is no video on this page',
    hint: 'Open the page to check, then copy the link of the video itself.',
    retryable: false,
  },
  {
    code: 'busy',
    pattern: /HTTP(?: Error)? 429|status=429|too many requests|cooldown|rate ?limit/i,
    title: 'The site asked us to slow down',
    hint: 'Wait a few minutes before retrying.',
    retryable: true,
  },
  {
    code: 'refused',
    pattern: /HTTP(?: Error)? 403|status=403|forbidden/i,
    title: 'The site refused the download',
    hint: 'The link may have expired, or it needs your login. Try Open in browser, or queue a fresh link.',
    retryable: false,
  },
  {
    code: 'blocked-address',
    pattern: /blocked (?:private|internal)|resolved to blocked IP/i,
    title: 'That address is on a private network',
    hint: 'Only public internet links are allowed.',
    retryable: false,
  },
  {
    code: 'unsupported',
    pattern: /only supported in Staged mode|require Staged mode|unsupported|invalid yt-dlp/i,
    title: 'This link does not work with these settings',
    hint: 'Switch to Staged mode and queue it again.',
    retryable: false,
  },
  {
    code: 'network',
    pattern:
      /could not resolve|name resolution|ENOTFOUND|EAI_AGAIN|ECONN|timed? ?out|network|fetch failed|socket|TLS|SSL|HTTP(?: Error)? 5\d\d|status=5\d\d/i,
    title: 'The connection dropped',
    hint: 'This usually fixes itself on a retry.',
    retryable: true,
  },
];

const UNKNOWN: JobErrorInfo = {
  code: 'unknown',
  title: 'The transfer failed',
  hint: 'Open the logs below for the exact message, or retry.',
  retryable: true,
};

export function describeJobError(message: string): JobErrorInfo {
  const rule = RULES.find((candidate) => candidate.pattern.test(message));
  if (!rule) return UNKNOWN;
  const { pattern: _pattern, ...info } = rule;
  return info;
}
