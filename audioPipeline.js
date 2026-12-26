const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpegPath = require('ffmpeg-static');

const execFileAsync = promisify(execFile);

const TARGET_SAMPLE_RATE = 48000;
const MP3_BITRATE = '320k';
const CROSSFADE_SEC = 0.02; // 20ms smooth crossfade between chunks
const ROOM_TONE_DB = -60; // Subtle studio room tone bed (-60 dB)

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
 * Builds an adaptive Auto EQ + studio mastering filter chain tailored to the measured audio.
 * Never reveals internal names to client responses.
 */
function buildStudioMasteringChain(metrics, options = {}) {
  const stages = [];
  const filters = [];

  // 0. Upsample to 48kHz studio sample rate
  filters.push(`aresample=${TARGET_SAMPLE_RATE}`);
  stages.push('48kHz High-Resolution Resampling');

  // 1. Smart Conditional Noise Reduction (only when noise floor exceeds -52 dBFS)
  const noiseDetected = metrics.noiseFloorDb !== null && metrics.noiseFloorDb > -52;
  if (noiseDetected || options.forceDenoise) {
    filters.push('afftdn=nf=-26:tn=1');
    stages.push('Adaptive Noise Reduction (afftdn)');
  } else {
    stages.push('Denoise Skipped (Clean Signal)');
  }

  // 2. Auto EQ: adapt gains dynamically from measured spectral balance
  let warmthGain = 1.5; // base +1.5dB @ 180Hz
  let mudCutGain = -1.5; // base -1.5dB @ 280Hz
  let presenceGain = 2.0; // base +2.0dB @ 4.5kHz
  let airGain = 2.5; // base +2.5dB @ 11kHz (Neumann U87-style sheen)
  let deesserIntensity = 0.22;

  if (metrics.bands && metrics.bands.lowMudDb !== null && metrics.bands.presenceDb !== null) {
    const tilt = metrics.bands.lowMudDb - metrics.bands.presenceDb;
    // Higher tilt -> darker/muddier voice -> trim more mud & boost slightly more presence
    if (tilt > 14) {
      warmthGain = 0.8;
      mudCutGain = -2.8;
      presenceGain = 2.6;
    } else if (tilt < 6) {
      // Brighter/thinner voice -> add slightly more warmth, gentler presence
      warmthGain = 2.2;
      mudCutGain = -0.8;
      presenceGain = 1.4;
    }
    if (metrics.bands.sibilanceDb !== null && metrics.bands.sibilanceDb > metrics.bands.presenceDb - 2) {
      deesserIntensity = 0.38;
      airGain = 1.8;
    }
  }

  // Also subtly factor speaker gender if provided
  if (options.gender === 'female') {
    warmthGain = Number(Math.min(2.4, warmthGain + 0.3).toFixed(1));
  } else if (options.gender === 'male') {
    mudCutGain = Number(Math.max(-3.0, mudCutGain - 0.3).toFixed(1));
  }

  // Exact Studio Mastering Chain Order:
  // High-pass 80Hz -> Warmth 180Hz -> Mud Cut 280Hz -> Presence 4.5kHz -> Air Shelf 11kHz
  filters.push(
    'highpass=f=80',
    `equalizer=f=180:t=q:w=1.0:g=${warmthGain}`,
    `equalizer=f=280:t=q:w=1.4:g=${mudCutGain}`,
    `equalizer=f=4500:t=q:w=1.2:g=${presenceGain}`,
    `highshelf=f=11000:g=${airGain}`
  );
  stages.push(
    `Auto EQ (HP 80Hz, 180Hz +${warmthGain}dB, 280Hz ${mudCutGain}dB, 4.5kHz +${presenceGain}dB, 11kHz +${airGain}dB)`
  );

  // 3. Adaptive De-Esser (tames harsh s/sh without dulling articulation)
  filters.push(`deesser=i=${deesserIntensity}:m=0.5:f=0.5:s=o`);
  stages.push(`De-Esser (intensity=${deesserIntensity})`);

  // 4. Intelligent Vocal Compressor (-18dB, 3:1, 5ms attack, 50ms release)
  filters.push('acompressor=threshold=-18dB:ratio=3:attack=5:release=50:makeup=1.5');
  stages.push('Compressor (-18dB, 3:1, 5ms/50ms)');

  // 5. Peak Limiter (-1.0 dB ceiling -> linear 0.891)
  filters.push('alimiter=limit=0.891:attack=5:release=50');
  stages.push('Limiter (-1.0dB)');

  // 6. EBU R128 Loudness Normalization (-16 LUFS, True Peak -1.0 dBTP)
  filters.push('loudnorm=I=-16:TP=-1.0:LRA=11');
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
 * Runs the full real backend studio mastering pipeline:
 *  - Original raw merged MP3 (for A/B comparison)
 *  - 20ms Crossfade merge -> 48kHz PCM WAV
 *  - Auto EQ + De-Esser + Compressor + Limiter + Loudnorm + Subtle -60dB Room Tone
 *  - Exports both 48kHz MP3 320kbps and 48kHz WAV 16-bit PCM
 */
async function processTtsChunks(chunkBuffers, options = {}) {
  const { enabled = true, forceDenoise = false, gender = null } = options;
  const workDir = path.join(os.tmpdir(), `tts-studio-${crypto.randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });

  try {
    // 1. Write chunks to disk
    const chunkPaths = [];
    const listLines = [];
    for (let i = 0; i < chunkBuffers.length; i++) {
      const chunkPath = path.join(workDir, `chunk_${String(i).padStart(4, '0')}.mp3`);
      await fs.writeFile(chunkPath, chunkBuffers[i]);
      chunkPaths.push(chunkPath);
      listLines.push(`file '${chunkPath.replace(/\\/g, '/')}'`);
    }

    // Raw original merged MP3 (fast stream-copy concat for A/B comparison)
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

    // 2. Smooth 20ms Crossfade Merge -> 48kHz WAV intermediate
    const mergedWavPath = path.join(workDir, 'merged_48k.wav');
    await mergeWithCrossfade(chunkPaths, workDir, mergedWavPath);
    const mergedWavMetrics = await analyzeAudioFile(mergedWavPath, false);
    if (mergedWavMetrics.durationSec) {
      beforeMetrics.durationSec = mergedWavMetrics.durationSec;
    }

    // 3. Build adaptive Auto EQ + studio mastering chain
    const { filterString, stages } = buildStudioMasteringChain(beforeMetrics, { forceDenoise, gender });
    const enhancedWavPath = path.join(workDir, 'enhanced_48k.wav');

    // Mix subtle -60dB studio room tone bed underneath speech to remove dead digital silence.
    // Note: loudnorm internally upsamples to 192kHz, so always resample back to 48kHz before amix.
    const roomToneFilter = [
      `[0:a]${filterString},aresample=${TARGET_SAMPLE_RATE},aformat=sample_fmts=fltp:sample_rates=${TARGET_SAMPLE_RATE}:channel_layouts=mono[voice]`,
      `anoisesrc=color=pink:amplitude=1:sample_rate=${TARGET_SAMPLE_RATE},highpass=f=60,lowpass=f=1400,volume=${ROOM_TONE_DB}dB,aformat=sample_fmts=fltp:sample_rates=${TARGET_SAMPLE_RATE}:channel_layouts=mono[room]`,
      `[voice][room]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[final]`,
    ].join(';');
    stages.push(`Studio Room Tone (${ROOM_TONE_DB}dB)`);
    stages.unshift(`Crossfade (${Math.round(CROSSFADE_SEC * 1000)}ms)`);

    await runFfmpeg([
      '-hide_banner',
      '-y',
      '-i',
      mergedWavPath,
      '-filter_complex',
      roomToneFilter,
      '-map',
      '[final]',
      '-ar',
      String(TARGET_SAMPLE_RATE),
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      enhancedWavPath,
    ]);

    // 4. Encode final MP3 320kbps 48kHz from mastered 48kHz WAV
    const enhancedMp3Path = path.join(workDir, 'enhanced_48k_320k.mp3');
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
  ROOM_TONE_DB,
  analyzeAudioFile,
  buildStudioMasteringChain,
  processTtsChunks,
};
