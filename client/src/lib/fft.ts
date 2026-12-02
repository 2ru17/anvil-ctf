export type SpectrogramColorMap = 'magma' | 'viridis' | 'tactical' | 'grayscale';

export function createHannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i += 1) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return win;
}

export function computeMagnitudeSpectrum(
  signal: Float32Array,
  offset: number,
  fftSize: number,
  window: Float32Array,
  real: Float32Array,
  imag: Float32Array,
  outMagnitudes: Float32Array,
): void {
  for (let i = 0; i < fftSize; i += 1) {
    const sample = offset + i < signal.length ? (signal[offset + i] ?? 0) : 0;
    real[i] = sample * (window[i] ?? 1);
    imag[i] = 0;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 0; i < fftSize; i += 1) {
    if (i < j) {
      const tr = real[i] ?? 0;
      const ti = imag[i] ?? 0;
      real[i] = real[j] ?? 0;
      imag[i] = imag[j] ?? 0;
      real[j] = tr;
      imag[j] = ti;
    }
    let m = fftSize >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  // Iterative Cooley-Tukey radix-2 FFT
  for (let size = 2; size <= fftSize; size <<= 1) {
    const half = size >> 1;
    const angleStep = (-2 * Math.PI) / size;
    const wStepReal = Math.cos(angleStep);
    const wStepImag = Math.sin(angleStep);

    for (let start = 0; start < fftSize; start += size) {
      let wReal = 1;
      let wImag = 0;
      for (let k = 0; k < half; k += 1) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;
        const oddReal = real[oddIdx] ?? 0;
        const oddImag = imag[oddIdx] ?? 0;

        const tReal = wReal * oddReal - wImag * oddImag;
        const tImag = wReal * oddImag + wImag * oddReal;

        const evenReal = real[evenIdx] ?? 0;
        const evenImag = imag[evenIdx] ?? 0;

        real[oddIdx] = evenReal - tReal;
        imag[oddIdx] = evenImag - tImag;
        real[evenIdx] = evenReal + tReal;
        imag[evenIdx] = evenImag + tImag;

        const nextWReal = wReal * wStepReal - wImag * wStepImag;
        wImag = wReal * wStepImag + wImag * wStepReal;
        wReal = nextWReal;
      }
    }
  }

  const bins = fftSize >> 1;
  const invN = 1 / fftSize;
  for (let i = 0; i < bins; i += 1) {
    const r = real[i] ?? 0;
    const im = imag[i] ?? 0;
    outMagnitudes[i] = Math.hypot(r, im) * invN * 2;
  }
}

function lerpStop(
  stops: [number, number, number][],
  t: number,
): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = stops[idx] ?? [0, 0, 0];
  const b = stops[idx + 1] ?? [255, 255, 255];
  return [
    Math.round(a[0] + (b[0] - a[0]) * frac),
    Math.round(a[1] + (b[1] - a[1]) * frac),
    Math.round(a[2] + (b[2] - a[2]) * frac),
  ];
}

const COLOR_STOPS: Record<SpectrogramColorMap, [number, number, number][]> = {
  magma: [
    [6, 7, 15],
    [47, 17, 95],
    [130, 37, 129],
    [214, 72, 95],
    [253, 165, 92],
    [252, 253, 191],
  ],
  viridis: [
    [13, 17, 23],
    [68, 1, 84],
    [59, 82, 139],
    [33, 145, 140],
    [94, 201, 98],
    [253, 231, 37],
  ],
  tactical: [
    [13, 17, 23],
    [18, 42, 34],
    [28, 92, 62],
    [74, 222, 128],
    [190, 242, 100],
    [240, 253, 244],
  ],
  grayscale: [
    [10, 12, 16],
    [250, 252, 255],
  ],
};

export function buildSpectrogramColorLUT(map: SpectrogramColorMap): Uint8Array {
  const lut = new Uint8Array(256 * 3);
  const stops = COLOR_STOPS[map];
  for (let i = 0; i < 256; i += 1) {
    const [r, g, b] = lerpStop(stops, i / 255);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
}
