/**
 * Pure-TS Audio Signal Analyzer (Zero DOM / Web Audio globals)
 * Shared identically by live AudioEngine and offline deterministic verification suite.
 *
 * Key properties:
 * - Dedicated 512–1024 sample time-domain window for ultra-low-latency kick transient detection.
 * - Pre-AGC linear band levels computed BEFORE any adaptive normalization (for SongStructure).
 * - Separate EQ compensation path for `mic` vs `device` / `demo`.
 * - Zero per-frame allocations.
 */

export type SignalSourceType = 'demo' | 'device' | 'mic';

export interface SignalFeatures {
  /** True low-latency kick energy extracted from the 512–1024 sample window (0..1+) */
  kickWindowEnergy: number;
  /** Positive half-wave kick transient flux from the 512–1024 sample window */
  kickWindowFlux: number;
  /** Positive half-wave snare/clap transient flux (180–2400 Hz) */
  snareFlux: number;
  /** Positive half-wave hi-hat transient flux (5500–14000 Hz) */
  hatFlux: number;
  /** Normalized low-band spectral energy (0..1+) pre-AGC */
  rawSub: number;
  /** Normalized kick-band spectral energy (0..1+) pre-AGC */
  rawKick: number;
  /** Normalized mid-band spectral energy (0..1+) pre-AGC */
  rawMid: number;
  /** Normalized air/hat spectral energy (0..1+) pre-AGC */
  rawAir: number;
  /** Pre-AGC full-band RMS loudness (linear 0..1+) */
  preAgcRms: number;
  /** Pre-AGC low-end energy (20–160 Hz, linear 0..1+) */
  preAgcLow: number;
  /** Pre-AGC mid energy (200–2400 Hz, linear 0..1+) */
  preAgcMid: number;
  /** Pre-AGC high energy (4500–15500 Hz, linear 0..1+) */
  preAgcHigh: number;
  /** Pre-AGC positive broadband spectral flux (for novelty / hard-cut detection) */
  preAgcFlux: number;
  /** Spectral discontinuity score (0..1+) for track-change / hard-cut detection */
  spectralNovelty: number;
  /** Absolute spectral centroid jump between frames (0..1) — distinguishes track cuts from drops */
  centroidJump: number;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function designLowPass(sampleRate: number, cutoffHz: number, q = 0.7071): BiquadCoeffs {
  const omega = (2 * Math.PI * cutoffHz) / Math.max(8000, sampleRate);
  const sinW = Math.sin(omega);
  const cosW = Math.cos(omega);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cosW) / 2 / a0,
    b1: (1 - cosW) / a0,
    b2: (1 - cosW) / 2 / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function designBandPass(sampleRate: number, centerHz: number, q = 1.0): BiquadCoeffs {
  const omega = (2 * Math.PI * centerHz) / Math.max(8000, sampleRate);
  const sinW = Math.sin(omega);
  const cosW = Math.cos(omega);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

function finiteNonNeg(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

export class SignalAnalyzer {
  private sampleRate = 44100;
  private lpCoeffs: BiquadCoeffs = designLowPass(44100, 140, 0.7071);
  private bpCoeffs: BiquadCoeffs = designBandPass(44100, 95, 1.05);

  private prevFreqBins: Float32Array | null = null;
  private prevLowWindowEnergy = 0;
  private prevPreAgcRms = 0;
  private prevSpectralCentroid = 0.5;
  private prevKickFluxSample = 0;

  // Reusable zero-GC output struct
  public readonly features: SignalFeatures = {
    kickWindowEnergy: 0,
    kickWindowFlux: 0,
    snareFlux: 0,
    hatFlux: 0,
    rawSub: 0,
    rawKick: 0,
    rawMid: 0,
    rawAir: 0,
    preAgcRms: 0,
    preAgcLow: 0,
    preAgcMid: 0,
    preAgcHigh: 0,
    preAgcFlux: 0,
    spectralNovelty: 0,
    centroidJump: 0,
  };

  public reset(): void {
    this.prevLowWindowEnergy = 0;
    this.prevPreAgcRms = 0;
    this.prevSpectralCentroid = 0.5;
    this.prevKickFluxSample = 0;
    if (this.prevFreqBins) {
      this.prevFreqBins.fill(0);
    }
  }

  private ensureSampleRate(sampleRate: number): void {
    const safeSr = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 44100;
    if (Math.abs(safeSr - this.sampleRate) > 1) {
      this.sampleRate = safeSr;
      this.lpCoeffs = designLowPass(safeSr, 140, 0.7071);
      this.bpCoeffs = designBandPass(safeSr, 95, 1.05);
    }
  }

  /**
   * Analyze a single frame from:
   * - `freqBins`: normalized FFT magnitude array [0..255] (4096 FFT -> 2048 bins)
   * - `kickWindow`: normalized time-domain buffer [-1..1] of 512–1024 samples
   */
  public analyze(
    freqBins: Uint8Array,
    kickWindow: Float32Array,
    sampleRate: number,
    source: SignalSourceType
  ): Readonly<SignalFeatures> {
    this.ensureSampleRate(sampleRate);

    const f = this.features;
    const isMic = source === 'mic';
    const nyquist = this.sampleRate * 0.5;
    const binCount = freqBins.length;
    const hzPerBin = nyquist / Math.max(1, binCount);

    if (!this.prevFreqBins || this.prevFreqBins.length !== binCount) {
      this.prevFreqBins = new Float32Array(binCount);
    }

    // ------------------------------------------------------------------
    // 1. Dedicated 512–1024 sample time-domain kick window analysis
    //    Runs a 2-pole Butterworth LPF (140 Hz) + BPF (95 Hz) and
    //    measures the recent tail RMS + rising attack ratio.
    // ------------------------------------------------------------------
    const winLen = kickWindow.length;
    const tailLen = Math.min(winLen, 512);
    const tailStart = winLen - tailLen;

    const lp = this.lpCoeffs;
    const bp = this.bpCoeffs;
    let lpX1 = 0, lpX2 = 0, lpY1 = 0, lpY2 = 0;
    let bpX1 = 0, bpX2 = 0, bpY1 = 0, bpY2 = 0;

    let fullRmsSq = 0;
    let lpTailSq = 0;
    let bpTailSq = 0;
    let lpPrevSq = 0;
    const prevLen = Math.max(1, tailStart);

    for (let i = 0; i < winLen; i++) {
      const xRaw = kickWindow[i];
      const x = Number.isFinite(xRaw) ? xRaw : 0;
      fullRmsSq += x * x;

      // Low-pass filter (140 Hz)
      const ly = lp.b0 * x + lp.b1 * lpX1 + lp.b2 * lpX2 - lp.a1 * lpY1 - lp.a2 * lpY2;
      lpX2 = lpX1; lpX1 = x;
      lpY2 = lpY1; lpY1 = ly;

      // Band-pass filter (95 Hz)
      const by = bp.b0 * x + bp.b1 * bpX1 + bp.b2 * bpX2 - bp.a1 * bpY1 - bp.a2 * bpY2;
      bpX2 = bpX1; bpX1 = x;
      bpY2 = bpY1; bpY1 = by;

      if (i >= tailStart) {
        lpTailSq += ly * ly;
        bpTailSq += by * by;
      } else {
        lpPrevSq += ly * ly;
      }
    }

    const fullRms = Math.sqrt(fullRmsSq / Math.max(1, winLen));
    const lpTailRms = Math.sqrt(lpTailSq / Math.max(1, tailLen));
    const bpTailRms = Math.sqrt(bpTailSq / Math.max(1, tailLen));
    const lpPrevRms = tailStart > 0 ? Math.sqrt(lpPrevSq / prevLen) : lpTailRms;

    // Gentle mic bass compensation (laptop mics attenuate <100 Hz strongly)
    const micLowGain = isMic ? 1.85 : 1.0;
    const winKickEnergy = finiteNonNeg((lpTailRms * 0.58 + bpTailRms * 0.42) * 2.15 * micLowGain);

    // Combine frame-to-frame low energy rise and intra-window rising transient edge
    const interFrameRise = Math.max(0, winKickEnergy - this.prevLowWindowEnergy);
    const intraWindowRise = Math.max(0, (lpTailRms - lpPrevRms) * 2.0 * micLowGain);
    this.prevLowWindowEnergy = winKickEnergy;

    // ------------------------------------------------------------------
    // 2. Full-spectrum bands & Pre-AGC linear levels
    // ------------------------------------------------------------------
    const rawSubBase = readBandEnergy(freqBins, 20, 85, hzPerBin);
    const rawKickBase =
      0.58 * readBandEnergy(freqBins, 45, 130, hzPerBin) +
      0.42 * readBandEnergy(freqBins, 115, 190, hzPerBin);

    let rawMidBase: number;
    if (isMic) {
      const lowMid = readBandEnergy(freqBins, 190, 550, hzPerBin);
      const vocalFormant = readBandEnergy(freqBins, 550, 1900, hzPerBin) * 0.68;
      const upperMid = readBandEnergy(freqBins, 1900, 2600, hzPerBin);
      rawMidBase = lowMid * 0.5 + vocalFormant * 0.3 + upperMid * 0.2;
    } else {
      rawMidBase = readBandEnergy(freqBins, 190, 2600, hzPerBin);
    }

    const rawAirBase =
      0.5 * readBandEnergy(freqBins, 2600, 6500, hzPerBin) +
      0.5 * readBandEnergy(freqBins, 6500, 15500, hzPerBin);

    // Pre-AGC linear values (never normalized by peak trackers)
    const preAgcLow = clamp((rawSubBase * 0.48 + rawKickBase * 0.52) * micLowGain, 0, 2);
    const preAgcMid = clamp(rawMidBase * (isMic ? 0.85 : 1.0), 0, 2);
    const preAgcHigh = clamp(rawAirBase * (isMic ? 1.35 : 1.0), 0, 2);
    const preAgcRms = clamp(
      Math.max(fullRms * (isMic ? 1.35 : 1.0), preAgcLow * 0.52 + preAgcMid * 0.32 + preAgcHigh * 0.16),
      0,
      2
    );

    // Positive half-wave spectral flux across kick, snare, hat, and broadband
    const kickStart = Math.max(0, Math.floor(40 / hzPerBin));
    const kickEnd = Math.min(binCount - 1, Math.ceil(165 / hzPerBin));
    const snareStart = Math.max(0, Math.floor(190 / hzPerBin));
    const snareEnd = Math.min(binCount - 1, Math.ceil(2400 / hzPerBin));
    const hatStart = Math.max(0, Math.floor(5500 / hzPerBin));
    const hatEnd = Math.min(binCount - 1, Math.ceil(14500 / hzPerBin));

    let lowFlux = 0;
    let snareFlux = 0;
    let hatFlux = 0;
    let totalFlux = 0;
    let weightedSum = 0;
    let magSum = 0;

    for (let i = 0; i < binCount; i++) {
      const curr = freqBins[i] / 255;
      const prev = this.prevFreqBins[i];
      this.prevFreqBins[i] = curr;

      const diff = curr - prev;
      if (diff > 0) {
        totalFlux += diff;
        if (i >= kickStart && i <= kickEnd) lowFlux += diff;
        else if (i >= snareStart && i <= snareEnd) snareFlux += diff;
        else if (i >= hatStart && i <= hatEnd) hatFlux += diff;
      }

      if (i >= kickStart && i <= hatEnd) {
        weightedSum += curr * i;
        magSum += curr;
      }
    }

    lowFlux /= Math.max(1, kickEnd - kickStart + 1);
    snareFlux /= Math.max(1, snareEnd - snareStart + 1);
    hatFlux /= Math.max(1, hatEnd - hatStart + 1);
    const broadFlux = totalFlux / Math.max(1, binCount);

    const centroid = magSum > 0.001 ? weightedSum / (magSum * binCount) : this.prevSpectralCentroid;
    const centroidJump = Math.abs(centroid - this.prevSpectralCentroid);
    const rmsJump = Math.abs(preAgcRms - this.prevPreAgcRms);
    this.prevSpectralCentroid = centroid;
    this.prevPreAgcRms = preAgcRms;

    // Combine time-domain 512–1024 kick transient + narrow low spectral flux for sharp onset accuracy
    const rawKickFlux =
      interFrameRise * 0.42 +
      intraWindowRise * 0.34 +
      lowFlux * micLowGain * 2.15;

    // Keep slight smoothing only against single-sample aliasing glitches
    const smoothedKickFlux = rawKickFlux * 0.85 + this.prevKickFluxSample * 0.15;
    this.prevKickFluxSample = rawKickFlux;

    // Spectral novelty score (peaks strongly on hard cuts & track changes)
    const spectralNovelty = clamp(centroidJump * 3.8 + rmsJump * 2.6 + broadFlux * 3.2, 0, 2);

    f.kickWindowEnergy = clamp(winKickEnergy, 0, 2);
    f.kickWindowFlux = clamp(smoothedKickFlux, 0, 2);
    f.snareFlux = clamp(snareFlux * (isMic ? 0.85 : 1.15) * 2.0, 0, 2);
    f.hatFlux = clamp(hatFlux * (isMic ? 1.4 : 1.0) * 2.2, 0, 2);

    f.rawSub = clamp(isMic ? rawSubBase * 1.65 : rawSubBase, 0, 1);
    f.rawKick = clamp(isMic ? rawKickBase * 1.5 : rawKickBase, 0, 1);
    f.rawMid = clamp(isMic ? rawMidBase * 0.8 : rawMidBase, 0, 1);
    f.rawAir = clamp(isMic ? rawAirBase * 1.4 : rawAirBase, 0, 1);

    f.preAgcRms = preAgcRms;
    f.preAgcLow = preAgcLow;
    f.preAgcMid = preAgcMid;
    f.preAgcHigh = preAgcHigh;
    f.preAgcFlux = clamp(broadFlux, 0, 2);
    f.spectralNovelty = spectralNovelty;
    f.centroidJump = clamp(centroidJump, 0, 1);

    return f;
  }
}

export function readBandEnergy(
  bins: Uint8Array,
  lowHz: number,
  highHz: number,
  hzPerBin: number
): number {
  const start = Math.max(0, Math.floor(lowHz / hzPerBin));
  const end = Math.min(bins.length - 1, Math.max(start, Math.ceil(highHz / hzPerBin)));
  let sum = 0;
  let peak = 0;
  const count = end - start + 1;
  for (let i = start; i <= end; i++) {
    const v = bins[i] / 255;
    sum += v;
    if (v > peak) peak = v;
  }
  const avg = count > 0 ? sum / count : 0;
  return avg * 0.65 + peak * 0.35;
}
