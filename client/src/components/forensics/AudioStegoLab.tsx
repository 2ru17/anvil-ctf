import { fetchLocalApi } from '../../lib/apiClient';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileAudio,
  FileUp,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { buildJobFileRef } from '../../lib/apiClient';
import { decodeDtmf, decodeMorse } from '../../lib/audioDecoders';
import {
  buildSpectrogramColorLUT,
  computeMagnitudeSpectrum,
  createHannWindow,
  type SpectrogramColorMap,
} from '../../lib/fft';
import type { SendToFileRef, SendToSubTab, TriageJob, WorkbenchTabId } from '../../types/api';
import { CopyButton } from '../CopyButton';

interface AudioStegoLabProps {
  activeJob: TriageJob | null;
  incomingFileRef?: SendToFileRef;
  onSendTo?: (
    targetTab: WorkbenchTabId,
    payload: string,
    label?: string,
    options?: { subTab?: SendToSubTab; fileRef?: SendToFileRef },
  ) => void;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function AudioStegoLab({ activeJob, incomingFileRef, onSendTo }: AudioStegoLabProps) {
  const [audioName, setAudioName] = useState<string>('');
  const [originalBuffer, setOriginalBuffer] = useState<AudioBuffer | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [fftSize, setFftSize] = useState<512 | 1024 | 2048 | 4096>(2048);
  const [minDb, setMinDb] = useState(-95);
  const [gainDb, setGainDb] = useState(10);
  const [colorMap, setColorMap] = useState<SpectrogramColorMap>('magma');
  const [reversed, setReversed] = useState(false);
  const [speed, setSpeed] = useState(1);

  const [decoderTab, setDecoderTab] = useState<'dtmf' | 'morse'>('dtmf');
  const [dtmfMinLevel, setDtmfMinLevel] = useState(0.02);
  const [dtmfMinToneMs, setDtmfMinToneMs] = useState(35);
  const [morseThreshold, setMorseThreshold] = useState(0.35);
  const [morseAutoWpm, setMorseAutoWpm] = useState(true);
  const [morseWpm, setMorseWpm] = useState(20);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playPositionSec, setPlayPositionSec] = useState(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const playStartCtxTimeRef = useRef(0);
  const playStartOffsetRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const spectrogramCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const morseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastLoadedSourceKeyRef = useRef<string | null>(null);

  const getAudioContext = useCallback(() => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioContext();
    }
    return audioCtxRef.current;
  }, []);

  const stopPlaybackNode = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore stopped source
      }
      sourceNodeRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      stopPlaybackNode();
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, [stopPlaybackNode]);

  const decodeAudioBytes = useCallback(
    async (arrayBuffer: ArrayBuffer, label: string) => {
      stopPlaybackNode();
      setLoading(true);
      setErrorMsg(null);
      setPlayPositionSec(0);
      setReversed(false);
      try {
        const ctx = getAudioContext();
        const decoded = await ctx.decodeAudioData(arrayBuffer);
        setOriginalBuffer(decoded);
        setAudioName(label);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? `Audio decode failed: ${err.message}`
            : 'Unable to decode audio file in browser Web Audio.',
        );
      } finally {
        setLoading(false);
      }
    },
    [getAudioContext, stopPlaybackNode],
  );

  useEffect(() => {
    let targetUrl: string | null = null;
    let targetLabel = '';
    let key = '';

    if (incomingFileRef) {
      targetUrl = incomingFileRef.downloadUrl;
      targetLabel = incomingFileRef.name;
      key = `ref:${incomingFileRef.jobId}:${incomingFileRef.relativePath}`;
    } else if (activeJob && activeJob.identity.domainTags.includes('audio')) {
      const ref = buildJobFileRef(
        activeJob.jobId,
        activeJob.inputRelativePath,
        activeJob.identity.sanitizedName,
      );
      targetUrl = ref.downloadUrl;
      targetLabel = ref.name;
      key = `job:${activeJob.jobId}`;
    }

    if (!targetUrl || lastLoadedSourceKeyRef.current === key) return;
    lastLoadedSourceKeyRef.current = key;

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchLocalApi(targetUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!cancelled) {
          await decodeAudioBytes(buf, targetLabel);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to fetch audio artifact');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeJob, incomingFileRef, decodeAudioBytes]);

  const activeBuffer = useMemo(() => {
    if (!originalBuffer) return null;
    if (!reversed) return originalBuffer;

    const ctx = getAudioContext();
    const rev = ctx.createBuffer(
      originalBuffer.numberOfChannels,
      originalBuffer.length,
      originalBuffer.sampleRate,
    );
    for (let ch = 0; ch < originalBuffer.numberOfChannels; ch += 1) {
      const src = originalBuffer.getChannelData(ch);
      const dst = rev.getChannelData(ch);
      for (let i = 0; i < src.length; i += 1) {
        dst[i] = src[src.length - 1 - i] ?? 0;
      }
    }
    return rev;
  }, [originalBuffer, reversed, getAudioContext]);

  // Draw waveform
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas || !activeBuffer) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.fillStyle = '#0D1117';
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = '#1F2630';
    ctx.beginPath();
    ctx.moveTo(0, height / 2);
    ctx.lineTo(width, height / 2);
    ctx.stroke();

    const channel = activeBuffer.getChannelData(0);
    const step = Math.max(1, Math.floor(channel.length / width));
    const midY = height / 2;

    ctx.fillStyle = '#4ADE80';
    for (let x = 0; x < width; x += 1) {
      const start = x * step;
      const end = Math.min(channel.length, start + step);
      let minVal = 1;
      let maxVal = -1;
      for (let i = start; i < end; i += 1) {
        const v = channel[i] ?? 0;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
      const yTop = Math.floor(midY - maxVal * (midY - 4));
      const yBot = Math.ceil(midY - minVal * (midY - 4));
      ctx.fillRect(x, yTop, 1, Math.max(1, yBot - yTop));
    }
  }, [activeBuffer]);

  // Draw spectrogram
  useEffect(() => {
    const canvas = spectrogramCanvasRef.current;
    if (!canvas || !activeBuffer) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const signal = activeBuffer.getChannelData(0);
    const width = canvas.width;
    const height = canvas.height;
    const bins = fftSize >> 1;

    ctx.fillStyle = '#0D1117';
    ctx.fillRect(0, 0, width, height);

    if (signal.length < fftSize) return;

    const win = createHannWindow(fftSize);
    const real = new Float32Array(fftSize);
    const imag = new Float32Array(fftSize);
    const mags = new Float32Array(bins);
    const lut = buildSpectrogramColorLUT(colorMap);
    const imgData = ctx.createImageData(width, height);
    const out = imgData.data;

    const usableSpan = signal.length - fftSize;
    const dbRange = Math.max(10, -minDb);

    for (let x = 0; x < width; x += 1) {
      const sampleOffset = Math.floor((x / Math.max(1, width - 1)) * usableSpan);
      computeMagnitudeSpectrum(signal, sampleOffset, fftSize, win, real, imag, mags);

      for (let y = 0; y < height; y += 1) {
        const freqRatio = 1 - y / Math.max(1, height - 1);
        const binIdx = Math.min(bins - 1, Math.floor(freqRatio * (bins - 1)));
        const mag = Math.max(1e-7, mags[binIdx] ?? 1e-7);
        const db = 20 * Math.log10(mag) + gainDb;
        const norm = Math.max(0, Math.min(1, (db - minDb) / dbRange));
        const lutIdx = Math.min(255, Math.floor(norm * 255)) * 3;

        const px = (y * width + x) * 4;
        out[px] = lut[lutIdx] ?? 0;
        out[px + 1] = lut[lutIdx + 1] ?? 0;
        out[px + 2] = lut[lutIdx + 2] ?? 0;
        out[px + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }, [activeBuffer, fftSize, minDb, gainDb, colorMap]);

  const startPlayback = useCallback(
    (fromOffsetSec: number, bufferOverride?: AudioBuffer | null, speedOverride?: number) => {
      const buf = bufferOverride ?? activeBuffer;
      if (!buf) return;
      stopPlaybackNode();

      const ctx = getAudioContext();
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const clampedOffset = Math.max(0, Math.min(buf.duration - 0.01, fromOffsetSec));
      const rate = speedOverride ?? speed;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate;
      src.connect(ctx.destination);

      playStartCtxTimeRef.current = ctx.currentTime;
      playStartOffsetRef.current = clampedOffset;

      src.onended = () => {
        if (sourceNodeRef.current === src) {
          sourceNodeRef.current = null;
          setIsPlaying(false);
          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
          setPlayPositionSec(0);
        }
      };

      src.start(0, clampedOffset);
      sourceNodeRef.current = src;
      setIsPlaying(true);

      const tick = () => {
        if (!sourceNodeRef.current) return;
        const elapsed = (ctx.currentTime - playStartCtxTimeRef.current) * rate;
        const pos = Math.min(buf.duration, playStartOffsetRef.current + elapsed);
        setPlayPositionSec(pos);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [activeBuffer, getAudioContext, speed, stopPlaybackNode],
  );

  function handleTogglePlay() {
    if (!activeBuffer) return;
    if (isPlaying) {
      stopPlaybackNode();
    } else {
      startPlayback(playPositionSec);
    }
  }

  function handleStop() {
    stopPlaybackNode();
    setPlayPositionSec(0);
  }

  function handleToggleReverse() {
    const nextRev = !reversed;
    const wasPlaying = isPlaying;
    stopPlaybackNode();
    setReversed(nextRev);
    if (activeBuffer) {
      const mirroredPos = Math.max(0, activeBuffer.duration - playPositionSec);
      setPlayPositionSec(mirroredPos);
      if (wasPlaying) {
        // Compute reversed buffer immediately for seamless playback toggle
        const ctx = getAudioContext();
        let nextBuf = originalBuffer;
        if (nextRev && originalBuffer) {
          nextBuf = ctx.createBuffer(
            originalBuffer.numberOfChannels,
            originalBuffer.length,
            originalBuffer.sampleRate,
          );
          for (let ch = 0; ch < originalBuffer.numberOfChannels; ch += 1) {
            const src = originalBuffer.getChannelData(ch);
            const dst = nextBuf.getChannelData(ch);
            for (let i = 0; i < src.length; i += 1) {
              dst[i] = src[src.length - 1 - i] ?? 0;
            }
          }
        }
        startPlayback(mirroredPos, nextBuf);
      }
    }
  }

  function handleSpeedChange(nextSpeed: number) {
    setSpeed(nextSpeed);
    if (isPlaying && sourceNodeRef.current) {
      startPlayback(playPositionSec, activeBuffer, nextSpeed);
    }
  }

  function handleCanvasSeek(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!activeBuffer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nextSec = ratio * activeBuffer.duration;
    setPlayPositionSec(nextSec);
    if (isPlaying) {
      startPlayback(nextSec);
    }
  }

  function handleLocalFile(file: File | undefined) {
    if (!file) return;
    void file.arrayBuffer().then((buf) => decodeAudioBytes(buf, file.name));
  }

  const dtmfResult = useMemo(() => {
    if (!activeBuffer) return { sequence: '', hits: [] };
    return decodeDtmf(activeBuffer.getChannelData(0), activeBuffer.sampleRate, {
      minLevel: dtmfMinLevel,
      minToneMs: dtmfMinToneMs,
    });
  }, [activeBuffer, dtmfMinLevel, dtmfMinToneMs]);

  const morseResult = useMemo(() => {
    if (!activeBuffer) {
      return {
        morse: '',
        text: '',
        estimatedWpm: 20,
        dotMs: 60,
        toneCount: 0,
        envelopePreview: [],
      };
    }
    return decodeMorse(activeBuffer.getChannelData(0), activeBuffer.sampleRate, {
      threshold: morseThreshold,
      wpm: morseAutoWpm ? 'auto' : morseWpm,
    });
  }, [activeBuffer, morseThreshold, morseAutoWpm, morseWpm]);

  useEffect(() => {
    const canvas = morseCanvasRef.current;
    if (!canvas || !activeBuffer) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.fillStyle = '#0D1117';
    ctx.fillRect(0, 0, width, height);

    const preview = morseResult.envelopePreview;
    if (preview.length > 0) {
      ctx.fillStyle = '#4ADE80';
      const barW = Math.max(1, width / preview.length);
      for (let i = 0; i < preview.length; i += 1) {
        const amp = preview[i] ?? 0;
        const barH = Math.max(1, Math.round(amp * (height - 6)));
        const x = Math.floor((i / preview.length) * width);
        ctx.fillRect(x, height - barH, Math.ceil(barW), barH);
      }
    }

    const threshY = Math.round(height - morseThreshold * (height - 6));
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(0, threshY);
    ctx.lineTo(width, threshY);
    ctx.stroke();
    ctx.setLineDash([]);
  }, [activeBuffer, morseResult.envelopePreview, morseThreshold, decoderTab]);

  const playheadPct =
    activeBuffer && activeBuffer.duration > 0
      ? Math.min(100, Math.max(0, (playPositionSec / activeBuffer.duration) * 100))
      : 0;
  const nyquistHz = activeBuffer ? Math.round(activeBuffer.sampleRate / 2) : 22050;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <FileAudio className="h-4 w-4 text-accent" />
            <div>
              <h2 className="text-sm font-semibold text-ink">Audio Steganography & Spectrogram Lab</h2>
              <p className="text-xs text-muted">
                Inspect hidden spectrogram text/tones, scrub waveform, adjust playback speed, and reverse audio in memory.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeBuffer && (
              <span className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] tabular-nums text-accent">
                {audioName} | {activeBuffer.sampleRate} Hz | {activeBuffer.numberOfChannels}ch |{' '}
                {formatDuration(activeBuffer.duration)}
              </span>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,.wav,.mp3,.ogg,.flac"
              className="hidden"
              onChange={(e) => {
                handleLocalFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25"
            >
              <FileUp className="h-3.5 w-3.5" />
              Load Audio (.wav/.mp3/.ogg)
            </button>
          </div>
        </div>

        {loading && (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            Decoding audio samples & computing STFT spectrogram...
          </div>
        )}

        {errorMsg && (
          <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {errorMsg}
          </div>
        )}

        {!loading && !activeBuffer && (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleLocalFile(e.dataTransfer.files?.[0]);
            }}
            className="rounded border border-dashed border-border bg-canvas/50 py-10 text-center text-xs text-muted"
          >
            Drop a <code className="font-mono text-ink">.wav</code>, <code className="font-mono text-ink">.mp3</code>, or{' '}
            <code className="font-mono text-ink">.ogg</code> file here, or send an audio artifact from Triage.
          </div>
        )}

        {activeBuffer && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-canvas p-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className="tactical-transition inline-flex items-center gap-1.5 rounded border border-accent/50 bg-accent/15 px-3 py-1 text-xs font-semibold text-accent hover:bg-accent/25"
                >
                  {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </button>
                <button
                  type="button"
                  onClick={handleStop}
                  className="tactical-transition inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-xs text-muted hover:text-ink"
                >
                  <Square className="h-3 w-3" />
                  Stop
                </button>
                <button
                  type="button"
                  onClick={handleToggleReverse}
                  className={`tactical-transition inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium ${
                    reversed
                      ? 'border-amber-400/60 bg-amber-500/15 text-amber-300'
                      : 'border-border bg-surface text-muted hover:text-ink'
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reverse Playback {reversed ? '(ON)' : ''}
                </button>
                <span className="font-mono text-xs tabular-nums text-ink">
                  {formatDuration(playPositionSec)} / {formatDuration(activeBuffer.duration)}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted">Speed:</span>
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => handleSpeedChange(s)}
                    className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                      speed === s
                        ? 'border-accent/60 bg-accent/15 text-accent'
                        : 'border-border bg-surface text-muted hover:text-ink'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 rounded border border-border bg-canvas px-3 py-2 text-xs">
              <label className="flex items-center gap-1.5 text-muted">
                FFT Size:
                <select
                  value={fftSize}
                  onChange={(e) => setFftSize(Number(e.target.value) as 512 | 1024 | 2048 | 4096)}
                  className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-xs text-ink"
                >
                  {[512, 1024, 2048, 4096].map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-muted">
                Color Map:
                <select
                  value={colorMap}
                  onChange={(e) => setColorMap(e.target.value as SpectrogramColorMap)}
                  className="rounded border border-border bg-surface px-2 py-0.5 font-mono text-xs text-ink"
                >
                  <option value="magma">Magma</option>
                  <option value="viridis">Viridis</option>
                  <option value="tactical">Tactical Green</option>
                  <option value="grayscale">Grayscale</option>
                </select>
              </label>

              <label className="flex items-center gap-2 text-muted">
                Gain:
                <input
                  type="range"
                  min={-20}
                  max={45}
                  value={gainDb}
                  onChange={(e) => setGainDb(Number(e.target.value))}
                  className="w-24 accent-accent"
                />
                <span className="w-10 font-mono text-[11px] tabular-nums text-ink">
                  {gainDb > 0 ? `+${gainDb}` : gainDb}dB
                </span>
              </label>

              <label className="flex items-center gap-2 text-muted">
                Floor:
                <input
                  type="range"
                  min={-120}
                  max={-40}
                  value={minDb}
                  onChange={(e) => setMinDb(Number(e.target.value))}
                  className="w-24 accent-accent"
                />
                <span className="w-11 font-mono text-[11px] tabular-nums text-ink">{minDb}dB</span>
              </label>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted">
                Waveform Scrub (click anywhere to seek)
              </div>
              <div className="relative overflow-hidden rounded border border-border bg-canvas">
                <canvas
                  ref={waveformCanvasRef}
                  width={1000}
                  height={92}
                  onClick={handleCanvasSeek}
                  className="h-24 w-full cursor-pointer"
                />
                <div
                  style={{ left: `${playheadPct}%` }}
                  className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-amber-300"
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-muted">
                <span>Spectrogram (0 Hz - {nyquistHz} Hz)</span>
                <span className="font-mono">
                  {reversed ? 'Reversed timeline' : 'Forward timeline'}
                </span>
              </div>
              <div className="relative flex overflow-hidden rounded border border-border bg-canvas">
                <div className="flex w-14 shrink-0 flex-col justify-between border-r border-border bg-surface px-1.5 py-1 text-right font-mono text-[10px] tabular-nums text-muted">
                  <span>{Math.round(nyquistHz / 1000)}k</span>
                  <span>{Math.round((nyquistHz * 0.75) / 1000)}k</span>
                  <span>{Math.round((nyquistHz * 0.5) / 1000)}k</span>
                  <span>{Math.round((nyquistHz * 0.25) / 1000)}k</span>
                  <span>0 Hz</span>
                </div>
                <div className="relative flex-1">
                  <canvas
                    ref={spectrogramCanvasRef}
                    width={1000}
                    height={300}
                    onClick={handleCanvasSeek}
                    className="h-[300px] w-full cursor-pointer"
                  />
                  <div
                    style={{ left: `${playheadPct}%` }}
                    className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-amber-300/80"
                  />
                </div>
              </div>
            </div>

            {/* Signal Decoders: DTMF & Morse */}
            <div className="rounded border border-border bg-canvas p-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-ink">
                    Signal Decoders (Goertzel DTMF &amp; Morse Envelope)
                  </span>
                </div>
                <div className="flex items-center gap-1 rounded border border-border bg-surface p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setDecoderTab('dtmf')}
                    className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                      decoderTab === 'dtmf'
                        ? 'bg-accent/20 font-semibold text-accent'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    DTMF Decoder ({dtmfResult.hits.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDecoderTab('morse')}
                    className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                      decoderTab === 'morse'
                        ? 'bg-accent/20 font-semibold text-accent'
                        : 'text-muted hover:text-ink'
                    }`}
                  >
                    Morse Code Decoder
                  </button>
                </div>
              </div>

              {decoderTab === 'dtmf' ? (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center gap-4 text-muted">
                    <label className="flex items-center gap-2">
                      Sensitivity floor:
                      <input
                        type="range"
                        min={0.005}
                        max={0.25}
                        step={0.005}
                        value={dtmfMinLevel}
                        onChange={(e) => setDtmfMinLevel(Number(e.target.value))}
                        className="w-24 accent-accent"
                      />
                      <span className="font-mono text-[11px] tabular-nums text-ink">
                        {(dtmfMinLevel * 100).toFixed(1)}%
                      </span>
                    </label>
                    <label className="flex items-center gap-2">
                      Min tone:
                      <input
                        type="range"
                        min={15}
                        max={120}
                        step={5}
                        value={dtmfMinToneMs}
                        onChange={(e) => setDtmfMinToneMs(Number(e.target.value))}
                        className="w-24 accent-accent"
                      />
                      <span className="font-mono text-[11px] tabular-nums text-ink">
                        {dtmfMinToneMs} ms
                      </span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-surface px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-[10px] uppercase text-muted">Decoded Keypad Sequence</div>
                      <div className="mt-0.5 break-all font-mono text-sm font-semibold text-accent">
                        {dtmfResult.sequence || '(no DTMF tones detected)'}
                      </div>
                    </div>
                    {dtmfResult.sequence && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        {onSendTo && (
                          <button
                            type="button"
                            onClick={() =>
                              onSendTo('cyberchef', dtmfResult.sequence, 'DTMF sequence')
                            }
                            className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-muted hover:text-ink"
                          >
                            CyberChef
                          </button>
                        )}
                        <CopyButton value={dtmfResult.sequence} label="Copy" />
                      </div>
                    )}
                  </div>

                  {dtmfResult.hits.length > 0 && (
                    <div className="max-h-44 overflow-auto rounded border border-border bg-surface">
                      <table className="w-full text-left font-mono text-xs">
                        <thead className="sticky top-0 bg-canvas text-[10px] uppercase text-muted">
                          <tr className="border-b border-border">
                            <th className="px-2.5 py-1.5">Digit</th>
                            <th className="px-2.5 py-1.5">Start</th>
                            <th className="px-2.5 py-1.5">Duration</th>
                            <th className="px-2.5 py-1.5">Freq Pair (Hz)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50">
                          {dtmfResult.hits.map((hit, idx) => (
                            <tr
                              key={`${hit.startSec}-${idx}`}
                              onClick={() => {
                                setPlayPositionSec(hit.startSec);
                                if (isPlaying) startPlayback(hit.startSec);
                              }}
                              className="cursor-pointer hover:bg-subtle/50"
                            >
                              <td className="px-2.5 py-1 font-semibold text-accent">{hit.digit}</td>
                              <td className="px-2.5 py-1 tabular-nums text-ink">
                                {hit.startSec.toFixed(3)}s
                              </td>
                              <td className="px-2.5 py-1 tabular-nums text-muted">
                                {hit.durationMs} ms
                              </td>
                              <td className="px-2.5 py-1 tabular-nums text-muted">
                                {hit.rowHz} + {hit.colHz} Hz
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center gap-4 text-muted">
                    <label className="flex items-center gap-2">
                      Noise threshold:
                      <input
                        type="range"
                        min={0.05}
                        max={0.9}
                        step={0.02}
                        value={morseThreshold}
                        onChange={(e) => setMorseThreshold(Number(e.target.value))}
                        className="w-24 accent-accent"
                      />
                      <span className="font-mono text-[11px] tabular-nums text-ink">
                        {Math.round(morseThreshold * 100)}%
                      </span>
                    </label>

                    <label className="inline-flex items-center gap-1.5 text-ink">
                      <input
                        type="checkbox"
                        checked={morseAutoWpm}
                        onChange={(e) => setMorseAutoWpm(e.target.checked)}
                        className="accent-accent"
                      />
                      <span>Auto WPM</span>
                    </label>

                    <label className="flex items-center gap-2">
                      Speed (WPM):
                      <input
                        type="range"
                        min={5}
                        max={45}
                        step={1}
                        disabled={morseAutoWpm}
                        value={morseAutoWpm ? Math.round(morseResult.estimatedWpm) : morseWpm}
                        onChange={(e) => setMorseWpm(Number(e.target.value))}
                        className="w-24 accent-accent disabled:opacity-45"
                      />
                      <span className="font-mono text-[11px] tabular-nums text-ink">
                        {morseResult.estimatedWpm} WPM ({morseResult.dotMs}ms dot)
                      </span>
                    </label>
                  </div>

                  <div className="overflow-hidden rounded border border-border bg-surface">
                    <canvas
                      ref={morseCanvasRef}
                      width={800}
                      height={56}
                      className="h-14 w-full"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
                    <div className="rounded border border-border bg-surface p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] uppercase text-muted">
                          Dots &amp; Dashes ({morseResult.toneCount} pulses)
                        </span>
                        {morseResult.morse && <CopyButton value={morseResult.morse} label="Copy" />}
                      </div>
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-ink">
                        {morseResult.morse || '(no keyed Morse envelope detected)'}
                      </pre>
                    </div>

                    <div className="rounded border border-border bg-surface p-2.5 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] uppercase text-muted">Decoded ASCII Text</span>
                        {morseResult.text && (
                          <div className="flex items-center gap-1.5">
                            {onSendTo && (
                              <button
                                type="button"
                                onClick={() =>
                                  onSendTo('cyberchef', morseResult.text, 'Decoded Morse text')
                                }
                                className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[11px] text-muted hover:text-ink"
                              >
                                CyberChef
                              </button>
                            )}
                            <CopyButton value={morseResult.text} label="Copy" />
                          </div>
                        )}
                      </div>
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-sm font-semibold text-accent">
                        {morseResult.text || '(no decoded text)'}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
