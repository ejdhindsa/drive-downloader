const COLORS = ['#cc7832', '#a5d0f8', '#ffc66d', '#47c9a7', '#dcb8d5'];
const PIECES = 110;
const DURATION_MS = 2200;

let audio: AudioContext | null = null;

function playNote(frequency: number, delay: number, length: number): void {
  if (!audio) return;
  const start = audio.currentTime + delay;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = 'triangle';
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(0.18, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, start + length);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(start);
  oscillator.stop(start + length);
}

export async function playOutcomeSound(outcome: 'completed' | 'failed'): Promise<void> {
  audio ??= new AudioContext();
  // Browsers keep audio suspended until the page has been clicked once.
  if (audio.state === 'suspended') await audio.resume().catch(() => {});
  if (outcome === 'completed') {
    [523.25, 659.25, 783.99].forEach((note, i) => playNote(note, i * 0.11, 0.45));
  } else {
    [311.13, 233.08].forEach((note, i) => playNote(note, i * 0.18, 0.5));
  }
}

export function throwConfetti(): void {
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return;
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.className = 'confetti';
  document.body.append(canvas);

  const pieces = Array.from({ length: PIECES }, (_, i) => ({
    x: canvas.width / 2 + (Math.random() - 0.5) * canvas.width * 0.3,
    y: canvas.height * 0.35,
    vx: (Math.random() - 0.5) * 900,
    vy: -300 - Math.random() * 500,
    size: 5 + Math.random() * 6,
    spin: Math.random() * 12,
    color: COLORS[i % COLORS.length],
  }));
  const startedAt = performance.now();
  let previous = startedAt;

  const draw = (now: number) => {
    const elapsed = now - startedAt;
    const step = Math.min((now - previous) / 1000, 0.05);
    previous = now;
    if (elapsed >= DURATION_MS) {
      canvas.remove();
      return;
    }
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = Math.min(1, (DURATION_MS - elapsed) / 600);
    for (const piece of pieces) {
      piece.vy += 1100 * step;
      piece.x += piece.vx * step;
      piece.y += piece.vy * step;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate((elapsed / 1000) * piece.spin);
      context.fillStyle = piece.color;
      context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
      context.restore();
    }
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}
