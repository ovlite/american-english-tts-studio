const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpegPath = require('ffmpeg-static');

const execFileAsync = promisify(execFile);

const TARGET_SAMPLE_RATE = 44100; // 44.1kHz 16-bit studio standard
const MP3_BITRATE = '256k'; // >= 192kbps clean MP3 export
const CROSSFADE_SEC = 0.02; // 20ms smooth crossfade between chunks

/**
 * Runs ffmpeg with given args and returns { stdout, stderr }.
 */
async function runFfmpeg(args, timeoutMs = 240000) {
  return execFileAsync(ffmpegPath, args, {
    maxBuffer: 25 * 1024 * 1024,
    timeout: timeoutMs,
  });
}

/**
 * Parses real audio metrics (LUFS, True Peak, RMS, Noise Floor, Sample Rate, Duration).
 */
function parseAudioMetrics(stderr) {
  const lufsMatches = [...stderr.matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)];
  const peakMatches = [...stderr.matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)];
  const rmsMatches = [...stderr.matchAll(/RMS level dB:\s*(-?\d+(?:\.\d+)?|inf|-inf)/gi)];
  const noiseMatches = [...stderr.matchAll(/Noise floor dB:\s*(-?\d+(?:\.\d+)?|inf|-inf)/gi)];
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const srMatch = stderr.match(/(\d+)\s*Hz/);

  const toNum = (m) => {
    if (!m) return null;
    const val = parseFloat(m[1]);
    return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
  };

  let durationSec = null;
  if (durMatch) {
    durationSec = Number(
      (parseInt(durMatch[1], 10) * 3600 + parseInt(durMatch[2], 10) * 60 + parseFloat(durMatch[3])).toFixed(2)
    );
  }

  return {
    integratedLufs: lufsMatches.length ? toNum(lufsMatches[lufsMatches.length - 1]) : null,
    truePeakDb: peakMatches.length ? toNum(peakMatches[peakMatches.length - 1]) : null,
    rmsDb: rmsMatches.length ? toNum(rmsMatches[rmsMatches.length - 1]) : null,
    noiseFloorDb: noiseMatches.length ? toNum(noiseMatches[noiseMatches.length - 1]) : null,
    sampleRate: srMatch ? parseInt(srMatch[1], 10) : null,
    durationSec,
  };
}

/**
 * Measures RMS energy (dB) of a specific frequency band for Auto EQ adaptation.
 */
async function measureBandRms(filePath, lowHz, highHz) {
  try {
    const center = Math.round(Math.sqrt(lowHz * highHz));
    const width = Math.max(50, highHz - lowHz);
    const { stderr } = await runFfmpeg([
      '-hide_banner',
      '-i',
      filePath,
      '-af',
      `bandpass=f=${center}:t=h:w=${width},astats=metadata=0:reset=0`,
      '-f',
      'null',
      '-',
    ]);
    const rmsMatches = [...stderr.matchAll(/RMS level dB:\s*(-?\d+(?:\.\d+)?)/gi)];
    if (!rmsMatches.length) return null;
    const val = parseFloat(rmsMatches[rmsMatches.length - 1][1]);
    return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
  } catch {
    return null;
  }
}

/**
 * Analyzes an audio file on disk using ffmpeg ebur128 + astats + spectral bands.
 */
async function analyzeAudioFile(filePath, includeBands = false) {
  const { stderr } = await runFfmpeg([
    '-hide_banner',
    '-i',
    filePath,
    '-af',
    'ebur128=peak=true,astats=metadata=0:reset=0',
    '-f',
    'null',
    '-',
  ]);
  const metrics = parseAudioMetrics(stderr);

  if (includeBands) {
    const [lowMudDb, presenceDb, sibilanceDb] = await Promise.all([
      measureBandRms(filePath, 160, 400),
      measureBandRms(filePath, 3000, 6000),
      measureBandRms(filePath, 5500, 9500),
    ]);
    metrics.bands = { lowMudDb, presenceDb, sibilanceDb };
  }

  return metrics;
}

/**
 * Builds a clean, buzz-free 44.1kHz studio mastering filter chain.
 * Strips high-frequency MP3 aliasing/buzz (lowpass 10.5kHz) + gentle FFT hiss removal,
 * and avoids injecting any artificial noise floor.
 */
function buildStudioMasteringChain(metrics, options = {}) {
  const stages = [];
  const filters = [];

  // 0. Resample to 44.1kHz studio standard
  filters.push(`aresample=${TARGET_SAMPLE_RATE}`);
  stages.push('44.1kHz Resampling');

  // 1. Clean Buzz/Hiss Removal:
  //    - highpass 80Hz removes sub-bass rumble/hum
  //    - lowpass 10.5kHz removes 24kHz-source MP3 Nyquist ringing/buzz
  //    - gentle afftdn removes residual digital hiss without metallic artifacts
  filters.push('highpass=f=80', 'lowpass=f=10500', 'afftdn=nf=-40:tn=1');
  stages.push('Buzz & Hiss Removal (HP 80Hz, LP 10.5kHz, Gentle afftdn)');

  // 2. Adaptive Auto EQ based on measured band energy
  let warmthGain = 1.2;
  let mudCutGain = -1.5;
  let presenceGain = 1.8;
  let deesserIntensity = 0.2;

  if (metrics.bands && metrics.bands.lowMudDb !== null && metrics.bands.presenceDb !== null) {
    const tilt = metrics.bands.lowMudDb - metrics.bands.presenceDb;
    if (tilt > 14) {
      warmthGain = 0.6;
      mudCutGain = -2.5;
      presenceGain = 2.3;
    } else if (tilt < 6) {
      warmthGain = 1.8;
      mudCutGain = -0.8;
      presenceGain = 1.3;
    }
    if (metrics.bands.sibilanceDb !== null && metrics.bands.sibilanceDb > metrics.bands.presenceDb - 2) {
      deesserIntensity = 0.35;
    }
  }

  if (options.gender === 'female') {
    warmthGain = Number(Math.min(2.0, warmthGain + 0.2).toFixed(1));
  } else if (options.gender === 'male') {
    mudCutGain = Number(Math.max(-2.8, mudCutGain - 0.3).toFixed(1));
  }

  filters.push(
    `equalizer=f=180:t=q:w=1.0:g=${warmthGain}`,
    `equalizer=f=280:t=q:w=1.4:g=${mudCutGain}`,
    `equalizer=f=4200:t=q:w=1.2:g=${presenceGain}`
  );
  stages.push(`Auto EQ (180Hz +${warmthGain}dB, 280Hz ${mudCutGain}dB, 4.2kHz +${presenceGain}dB)`);

  // 3. Adaptive De-Esser
  filters.push(`deesser=i=${deesserIntensity}:m=0.5:f=0.5:s=o`);
  stages.push(`De-Esser (intensity=${deesserIntensity})`);

  // 4. Gentle Vocal Compressor
  filters.push('acompressor=threshold=-18dB:ratio=2.8:attack=5:release=50:makeup=1.5');
  stages.push('Compressor (-18dB, 2.8:1)');

  // 5. Peak Limiter (-1.0 dB ceiling -> linear 0.891)
  filters.push('alimiter=limit=0.891:attack=5:release=50');
  stages.push('Limiter (-1.0dB)');

  // 6. Loudness Normalization (-16 LUFS, True Peak -1.0 dBTP) + resample back to 44.1kHz
  filters.push(`loudnorm=I=-16:TP=-1.0:LRA=11`, `aresample=${TARGET_SAMPLE_RATE}`);
  stages.push('Loudness Normalization (-16 LUFS, TP -1.0dB)');

  return { filterString: filters.join(','), stages };
}

/**
 * Merges a batch of audio files using a smooth 20ms triangular crossfade (acrossfade).
 */
async function crossfadeGroup(filePaths, outputPath) {
  if (filePaths.length === 1) {
    await runFfmpeg(['-hide_banner', '-y', '-i', filePaths[0], '-ar', String(TARGET_SAMPLE_RATE), '-c:a', 'pcm_s16le', outputPath]);
    return;
  }

  const args = ['-hide_banner', '-y'];
  for (const fp of filePaths) {
    args.push('-i', fp);
  }

  const filterParts = [];
  for (let i = 0; i < filePaths.length; i++) {
    filterParts.push(`[${i}:a]aresample=${TARGET_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=mono[s${i}]`);
  }

  let prevLabel = 's0';
  for (let i = 1; i < filePaths.length; i++) {
    const outLabel = i === filePaths.length - 1 ? 'aout' : `m${i}`;
    filterParts.push(`[${prevLabel}][s${i}]acrossfade=d=${CROSSFADE_SEC}:c1=tri:c2=tri[${outLabel}]`);
    prevLabel = outLabel;
  }

  args.push('-filter_complex', filterParts.join(';'), '-map', '[aout]', '-ar', String(TARGET_SAMPLE_RATE), '-c:a', 'pcm_s16le', outputPath);
  await runFfmpeg(args);
}

/**
 * Merges arbitrarily many chunks using batched 20ms crossfades (safe for 60-minute texts).
 */
async function mergeWithCrossfade(chunkPaths, workDir, outputPath) {
  const BATCH_SIZE = 8;
  let currentPaths = chunkPaths;
  let round = 0;

  while (currentPaths.length > 1) {
    round++;
    const nextPaths = [];
    for (let i = 0; i < currentPaths.length; i += BATCH_SIZE) {
      const group = currentPaths.slice(i, i + BATCH_SIZE);
      const isFinal = currentPaths.length <= BATCH_SIZE;
      const outFile = isFinal ? outputPath : path.join(workDir, `xfade_r${round}_g${i}.wav`);
      await crossfadeGroup(group, outFile);
      nextPaths.push(outFile);
    }
    currentPaths = nextPaths;
  }

  if (currentPaths[0] !== outputPath) {
    await runFfmpeg(['-hide_banner', '-y', '-i', currentPaths[0], '-ar', String(TARGET_SAMPLE_RATE), '-c:a', 'pcm_s16le', outputPath]);
  }
}

/**
 * Runs the full real backend studio mastering pipeline (buzz-free 44.1kHz):
 *  - Original raw merged MP3 (for A/B comparison)
 *  - 20ms Crossfade merge -> 44.1kHz PCM WAV
 *  - Buzz/Hiss Removal + Auto EQ + De-Esser + Compressor + Limiter (-1.0dB) + Loudnorm (-16 LUFS)
 *  - Exports both 44.1kHz MP3 256kbps (>=192kbps) and 44.1kHz WAV 16-bit PCM
 */
async function processTtsChunks(chunkBuffers, options = {}) {
  const { enabled = true, gender = null } = options;
  const workDir = path.join(os.tmpdir(), `tts-studio-${crypto.randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });

  try {
    const chunkPaths = [];
    const listLines = [];
    for (let i = 0; i < chunkBuffers.length; i++) {
      const chunkPath = path.join(workDir, `chunk_${String(i).padStart(4, '0')}.mp3`);
      await fs.writeFile(chunkPath, chunkBuffers[i]);
      chunkPaths.push(chunkPath);
      listLines.push(`file '${chunkPath.replace(/\\/g, '/')}'`);
    }

    const listPath = path.join(workDir, 'concat.txt');
    await fs.writeFile(listPath, listLines.join('\n'), 'utf8');
    const originalPath = path.join(workDir, 'original.mp3');
    await runFfmpeg(['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', originalPath]);
    const originalBuffer = await fs.readFile(originalPath);
    const beforeMetrics = await analyzeAudioFile(originalPath, true);

    if (!enabled) {
      return {
        enabled: false,
        originalBuffer,
        enhancedBuffer: null,
        enhancedWavBuffer: null,
        beforeMetrics,
        afterMetrics: null,
        appliedStages: ['Disabled'],
      };
    }

    const mergedWavPath = path.join(workDir, 'merged_44k.wav');
    await mergeWithCrossfade(chunkPaths, workDir, mergedWavPath);
    const mergedWavMetrics = await analyzeAudioFile(mergedWavPath, false);
    if (mergedWavMetrics.durationSec) {
      beforeMetrics.durationSec = mergedWavMetrics.durationSec;
    }

    const { filterString, stages } = buildStudioMasteringChain(beforeMetrics, { gender });
    stages.unshift(`Crossfade (${Math.round(CROSSFADE_SEC * 1000)}ms)`);

    const enhancedWavPath = path.join(workDir, 'enhanced_44k.wav');
    await runFfmpeg([
      '-hide_banner',
      '-y',
      '-i',
      mergedWavPath,
      '-af',
      filterString,
      '-ar',
      String(TARGET_SAMPLE_RATE),
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      enhancedWavPath,
    ]);

    const enhancedMp3Path = path.join(workDir, 'enhanced_44k_256k.mp3');
    await runFfmpeg([
      '-hide_banner',
      '-y',
      '-i',
      enhancedWavPath,
      '-ar',
      String(TARGET_SAMPLE_RATE),
      '-b:a',
      MP3_BITRATE,
      '-c:a',
      'libmp3lame',
      enhancedMp3Path,
    ]);

    const enhancedWavBuffer = await fs.readFile(enhancedWavPath);
    const enhancedBuffer = await fs.readFile(enhancedMp3Path);
    const afterMetrics = await analyzeAudioFile(enhancedMp3Path, false);

    return {
      enabled: true,
      originalBuffer,
      enhancedBuffer,
      enhancedWavBuffer,
      beforeMetrics,
      afterMetrics,
      appliedStages: stages,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = {
  TARGET_SAMPLE_RATE,
  MP3_BITRATE,
  CROSSFADE_SEC,
  analyzeAudioFile,
  buildStudioMasteringChain,
  processTtsChunks,
};
