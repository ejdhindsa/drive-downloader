import type { Job } from '../api/types';

export interface QueueEstimate {
  seconds: number;
  /** Waiting links that did not say how large they are, so the estimate leaves them out. */
  unknownSizes: number;
}

type EstimatedJob = Pick<
  Job,
  'status' | 'mode' | 'progress' | 'sizeBytes' | 'downloadComplete' | 'notBefore' | 'linkCheck'
>;

function sizeOf(job: EstimatedJob): number {
  return job.progress.bytesTotal || job.sizeBytes || job.linkCheck?.sizeBytes || 0;
}

/** Null when nothing is left to do, or when there is no speed to go by yet. */
export function estimateQueue(
  jobs: EstimatedJob[],
  speeds: { download: number; upload: number },
  now = Date.now(),
): QueueEstimate | null {
  let toDownload = 0;
  let toUpload = 0;
  let counted = 0;
  let unknownSizes = 0;

  for (const job of jobs) {
    const isWaiting = job.status === 'queued';
    const isRunning = ['resolving', 'downloading', 'extracting', 'uploading'].includes(job.status);
    if (!isWaiting && !isRunning) continue;
    if (isWaiting && job.notBefore && Date.parse(job.notBefore) > now) continue;

    const size = sizeOf(job);
    if (size <= 0) {
      if (!job.linkCheck?.problem) unknownSizes += 1;
      continue;
    }
    counted += 1;
    const left = Math.max(0, size - job.progress.bytesDone);
    if (job.status === 'uploading') {
      toUpload += left;
      continue;
    }
    toUpload += size;
    if (job.status === 'downloading') toDownload += left;
    else if (job.status !== 'extracting' && !job.downloadComplete) toDownload += size;
  }

  if (counted === 0) return null;
  if ((toDownload > 0 && speeds.download <= 0) || (toUpload > 0 && speeds.upload <= 0)) return null;
  const downloading = toDownload > 0 ? toDownload / speeds.download : 0;
  const uploading = toUpload > 0 ? toUpload / speeds.upload : 0;
  // Both run side by side, except that the last file still has to go through the other step.
  const overlap = Math.min(downloading, uploading) / counted;
  return { seconds: Math.max(downloading, uploading) + overlap, unknownSizes };
}
