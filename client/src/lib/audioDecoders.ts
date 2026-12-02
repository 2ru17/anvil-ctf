export interface DtmfHit {
  digit: string;
  startSec: number;
  endSec: number;
  durationMs: number;
  rowHz: number;
  colHz: number;
}

export interface DtmfDecodeResult {
  sequence: string;
  hits: DtmfHit[];
}

export interface MorseDecodeResult {
  morse: string;
  text: string;
  estimatedWpm: number;
  dotMs: number;
  toneCount: number;
  envelopePreview: number[];
}

const DTMF_ROWS = [697, 770, 852, 941] as const;
const DTMF_COLS = [1209, 1336, 1477, 1633] as const;
const DTMF_KEYPAD: readonly (readonly string[])[] = [
  ['1', '2', '3', 'A'],
  ['4', '5', '6', 'B'],
  ['7', '8', '9', 'C'],
  ['*', '0', '#', 'D'],
];

const MORSE_TABLE: Record<string, string> = {
  '.-': 'A',
  '-...': 'B',
  '-.-.': 'C',
  '-..': 'D',
  '.': 'E',
  '..-.': 'F',
  '--.': 'G',
  '....': 'H',
  '..': 'I',
  '.---': 'J',
  '-.-': 'K',
  '.-..': 'L',
  '--': 'M',
  '-.': 'N',
  '---': 'O',
  '.--.': 'P',
  '--.-': 'Q',
  '.-.': 'R',
  '...': 'S',
  '-': 'T',
  '..-': 'U',
  '...-': 'V',
  '.--': 'W',
  '-..-': 'X',
  '-.--': 'Y',
  '--..': 'Z',
  '-----': '0',
  '.----': '1',
  '..---': '2',
  '...--': '3',
  '....-': '4',
  '.....': '5',
  '-....': '6',
  '--...': '7',
  '---..': '8',
  '----.': '9',
  '.-.-.-': '.',
  '--..--': ',',
  '..--..': '?',
  '.----.': "'",
  '-.-.--': '!',
  '-..-.': '/',
  '-.--.': '(',
  '-.--.-': ')',
  '.-...': '&',
  '---...': ':',
  '-.-.-.': ';',
  '-...-': '=',
  '.-.-.': '+',
  '-....-': '-',
  '..--.-': '_',
  '.-..-.': '"',
  '...-..-': '$',
  '.--.-.': '@',
};

function goertzelPower(
  samples: Float32Array,
  start: number,
  window: Float32Array,
  coeff: number,
): number {
  let s1 = 0;
  let s2 = 0;
  const len = window.length;
  for (let i = 0; i < len; i += 1) {
    const x = (samples[start + i] ?? 0) * (window[i] ?? 1);
    const s0 = x + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
}

export function decodeDtmf(
  samples: Float32Array,
  sampleRate: number,
  options: {
    minLevel?: number;
    dominance?: number;
    minToneMs?: number;
    minGapMs?: number;
  } = {},
): DtmfDecodeResult {
  if (samples.length === 0 || sampleRate < 4000) {
    return { sequence: '', hits: [] };
  }

  const frameLen = Math.max(64, Math.round(sampleRate * 0.04));
  const hopLen = Math.max(32, Math.round(sampleRate * 0.01));
  if (samples.length < frameLen) {
    return { sequence: '', hits: [] };
  }

  const minLevel = options.minLevel ?? 0.02;
  const dominance = options.dominance ?? 3.5;
  const minToneMs = options.minToneMs ?? 35;
  const minGapMs = options.minGapMs ?? 25;

  let globalPeak = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const abs = Math.abs(samples[i] ?? 0);
    if (abs > globalPeak) globalPeak = abs;
  }
  if (globalPeak < 1e-6) {
    return { sequence: '', hits: [] };
  }

  const hann = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameLen - 1)));
  }

  const rowCoeffs = DTMF_ROWS.map((hz) => 2 * Math.cos((2 * Math.PI * hz) / sampleRate));
  const colCoeffs = DTMF_COLS.map((hz) => 2 * Math.cos((2 * Math.PI * hz) / sampleRate));
  const rmsFloor = globalPeak * minLevel;

  interface RawFrame {
    timeSec: number;
    digit: string | null;
    rowHz: number;
    colHz: number;
  }
  const frames: RawFrame[] = [];

  for (let start = 0; start + frameLen <= samples.length; start += hopLen) {
    let energy = 0;
    for (let i = 0; i < frameLen; i += 1) {
      const s = (samples[start + i] ?? 0) * (hann[i] ?? 1);
      energy += s * s;
    }
    const rms = Math.sqrt(energy / frameLen);
    const timeSec = (start + frameLen / 2) / sampleRate;

    if (rms < rmsFloor || energy <= 0) {
      frames.push({ timeSec, digit: null, rowHz: 0, colHz: 0 });
      continue;
    }

    let bestRowIdx = 0;
    let bestRowP = -1;
    let secondRowP = 0;
    for (let r = 0; r < DTMF_ROWS.length; r += 1) {
      const p = goertzelPower(samples, start, hann, rowCoeffs[r]!);
      if (p > bestRowP) {
        secondRowP = Math.max(0, bestRowP);
        bestRowP = p;
        bestRowIdx = r;
      } else if (p > secondRowP) {
        secondRowP = p;
      }
    }

    let bestColIdx = 0;
    let bestColP = -1;
    let secondColP = 0;
    for (let c = 0; c < DTMF_COLS.length; c += 1) {
      const p = goertzelPower(samples, start, hann, colCoeffs[c]!);
      if (p > bestColP) {
        secondColP = Math.max(0, bestColP);
        bestColP = p;
        bestColIdx = c;
      } else if (p > secondColP) {
        secondColP = p;
      }
    }

    const rowOk = bestRowP > 0 && bestRowP >= secondRowP * dominance;
    const colOk = bestColP > 0 && bestColP >= secondColP * dominance;
    const twistOk = bestRowP <= bestColP * 10 && bestColP <= bestRowP * 10;
    const energyRatio = (bestRowP + bestColP) / (frameLen * energy);

    if (rowOk && colOk && twistOk && energyRatio >= 0.12) {
      const digit = DTMF_KEYPAD[bestRowIdx]?.[bestColIdx] ?? null;
      frames.push({
        timeSec,
        digit,
        rowHz: DTMF_ROWS[bestRowIdx] ?? 0,
        colHz: DTMF_COLS[bestColIdx] ?? 0,
      });
    } else {
      frames.push({ timeSec, digit: null, rowHz: 0, colHz: 0 });
    }
  }

  // Group runs and bridge micro-gaps <= minGapMs
  const frameStepSec = hopLen / sampleRate;
  const maxGapFrames = Math.max(0, Math.floor(minGapMs / 1000 / frameStepSec));
  const hits: DtmfHit[] = [];

  let activeDigit: string | null = null;
  let activeStart = 0;
  let activeEnd = 0;
  let activeRowHz = 0;
  let activeColHz = 0;
  let gapCount = 0;

  const flushHit = () => {
    if (!activeDigit) return;
    const durMs = Math.round((activeEnd - activeStart) * 1000);
    if (durMs >= minToneMs) {
      hits.push({
        digit: activeDigit,
        startSec: Math.max(0, activeStart),
        endSec: activeEnd,
        durationMs: durMs,
        rowHz: activeRowHz,
        colHz: activeColHz,
      });
    }
    activeDigit = null;
    gapCount = 0;
  };

  for (const frame of frames) {
    if (frame.digit === null) {
      if (activeDigit !== null) {
        gapCount += 1;
        if (gapCount > maxGapFrames) {
          flushHit();
        }
      }
      continue;
    }

    if (activeDigit === frame.digit) {
      activeEnd = frame.timeSec + frameStepSec / 2;
      gapCount = 0;
    } else {
      flushHit();
      activeDigit = frame.digit;
      activeStart = Math.max(0, frame.timeSec - frameStepSec / 2);
      activeEnd = frame.timeSec + frameStepSec / 2;
      activeRowHz = frame.rowHz;
      activeColHz = frame.colHz;
      gapCount = 0;
    }
  }
  flushHit();

  return {
    sequence: hits.map((h) => h.digit).join(''),
    hits,
  };
}

export function decodeMorse(
  samples: Float32Array,
  sampleRate: number,
  options: {
    threshold?: number;
    wpm?: number | 'auto';
  } = {},
): MorseDecodeResult {
  if (samples.length === 0 || sampleRate <= 0) {
    return {
      morse: '',
      text: '',
      estimatedWpm: 20,
      dotMs: 60,
      toneCount: 0,
      envelopePreview: [],
    };
  }

  const binSamples = Math.max(1, Math.round(sampleRate * 0.005));
  const binCount = Math.floor(samples.length / binSamples);
  if (binCount === 0) {
    return {
      morse: '',
      text: '',
      estimatedWpm: 20,
      dotMs: 60,
      toneCount: 0,
      envelopePreview: [],
    };
  }

  const rawEnv = new Float32Array(binCount);
  let maxRms = 0;
  for (let b = 0; b < binCount; b += 1) {
    const start = b * binSamples;
    let sumSq = 0;
    for (let i = 0; i < binSamples; i += 1) {
      const s = samples[start + i] ?? 0;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / binSamples);
    rawEnv[b] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  if (maxRms < 1e-6) {
    return {
      morse: '',
      text: '',
      estimatedWpm: 20,
      dotMs: 60,
      toneCount: 0,
      envelopePreview: [],
    };
  }

  // Normalize and apply 3-bin smoothing
  const env = new Float32Array(binCount);
  for (let b = 0; b < binCount; b += 1) {
    const prev = (rawEnv[Math.max(0, b - 1)] ?? 0) / maxRms;
    const curr = (rawEnv[b] ?? 0) / maxRms;
    const next = (rawEnv[Math.min(binCount - 1, b + 1)] ?? 0) / maxRms;
    env[b] = prev * 0.25 + curr * 0.5 + next * 0.25;
  }

  // Downsample preview to <= 400 points
  const previewLen = Math.min(400, binCount);
  const envelopePreview: number[] = [];
  for (let i = 0; i < previewLen; i += 1) {
    const start = Math.floor((i * binCount) / previewLen);
    const end = Math.max(start + 1, Math.floor(((i + 1) * binCount) / previewLen));
    let peak = 0;
    for (let j = start; j < end; j += 1) {
      if ((env[j] ?? 0) > peak) peak = env[j] ?? 0;
    }
    envelopePreview.push(peak);
  }

  const threshold = Math.max(0.02, Math.min(0.95, options.threshold ?? 0.35));
  const binSec = binSamples / sampleRate;
  const minGlitchBins = Math.max(1, Math.round(0.012 / binSec));

  // Run-length encode active state
  const active = new Uint8Array(binCount);
  for (let b = 0; b < binCount; b += 1) {
    active[b] = (env[b] ?? 0) >= threshold ? 1 : 0;
  }

  interface Segment {
    on: boolean;
    bins: number;
  }
  const segments: Segment[] = [];
  for (let b = 0; b < binCount; b += 1) {
    const on = active[b] === 1;
    const last = segments[segments.length - 1];
    if (last && last.on === on) {
      last.bins += 1;
    } else {
      segments.push({ on, bins: 1 });
    }
  }

  // Suppress short glitches and merge adjacent same-state segments
  const cleaned: Segment[] = [];
  for (const seg of segments) {
    if (seg.bins < minGlitchBins && cleaned.length > 0) {
      cleaned[cleaned.length - 1]!.bins += seg.bins;
      continue;
    }
    const last = cleaned[cleaned.length - 1];
    if (last && last.on === seg.on) {
      last.bins += seg.bins;
    } else {
      cleaned.push({ ...seg });
    }
  }

  while (cleaned.length > 0 && !cleaned[0]!.on) cleaned.shift();
  while (cleaned.length > 0 && !cleaned[cleaned.length - 1]!.on) cleaned.pop();

  const onDurations = cleaned.filter((s) => s.on).map((s) => s.bins * binSec);
  if (onDurations.length === 0) {
    return {
      morse: '',
      text: '',
      estimatedWpm: 20,
      dotMs: 60,
      toneCount: 0,
      envelopePreview,
    };
  }

  let dotSec: number;
  if (typeof options.wpm === 'number' && Number.isFinite(options.wpm) && options.wpm > 0) {
    dotSec = 1.2 / options.wpm;
  } else {
    const sorted = [...onDurations].sort((a, b) => a - b);
    const minD = sorted[0]!;
    const maxD = sorted[sorted.length - 1]!;
    if (maxD / Math.max(1e-4, minD) >= 1.8) {
      let c1 = minD;
      let c2 = maxD;
      for (let iter = 0; iter < 10; iter += 1) {
        let sum1 = 0;
        let cnt1 = 0;
        let sum2 = 0;
        let cnt2 = 0;
        for (const d of sorted) {
          if (Math.abs(d - c1) <= Math.abs(d - c2)) {
            sum1 += d;
            cnt1 += 1;
          } else {
            sum2 += d;
            cnt2 += 1;
          }
        }
        if (cnt1 > 0) c1 = sum1 / cnt1;
        if (cnt2 > 0) c2 = sum2 / cnt2;
      }
      const shortDot = c1;
      const longDot = c2 / 3;
      dotSec = (shortDot + longDot) / 2;
    } else {
      dotSec = sorted[Math.floor(sorted.length / 2)]!;
    }
    dotSec = Math.max(0.02, Math.min(0.35, dotSec));
  }

  const estimatedWpm = Math.round((1.2 / dotSec) * 10) / 10;
  const dotMs = Math.round(dotSec * 1000);

  const morseParts: string[] = [];
  const textParts: string[] = [];
  let currentSymbol = '';

  const flushSymbol = () => {
    if (!currentSymbol) return;
    morseParts.push(currentSymbol);
    textParts.push(MORSE_TABLE[currentSymbol] ?? '?');
    currentSymbol = '';
  };

  for (const seg of cleaned) {
    const durSec = seg.bins * binSec;
    if (seg.on) {
      currentSymbol += durSec < 2.0 * dotSec ? '.' : '-';
    } else {
      if (durSec >= 5.0 * dotSec) {
        flushSymbol();
        morseParts.push('/');
        textParts.push(' ');
      } else if (durSec >= 2.0 * dotSec) {
        flushSymbol();
      }
    }
  }
  flushSymbol();

  const morse = morseParts
    .join(' ')
    .replace(/\s+\/\s+/g, ' / ')
    .trim();
  const text = textParts.join('').replace(/\s+/g, ' ').trim();

  return {
    morse,
    text,
    estimatedWpm,
    dotMs,
    toneCount: onDurations.length,
    envelopePreview,
  };
}
