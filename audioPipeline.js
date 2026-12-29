const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpegPath = require('ffmpeg-static');

const execFileAsync = promisify(execFile);

const TARGET_SAMPLE_RATE = 44100; // 44.1kHz studio standard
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
 * Analyzes an audio file on disk using ffmpeg ebur128 + astats (single fast pass).
 */
async function analyzeAudioFile(filePath) {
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
  return parseAudioMetrics(stderr);
}

/**
 * Builds a fast, buzz-free 44.1kHz studio mastering filter chain.
 */
function buildStudioMasteringChain(options = {}) {
  const stages = [];
  const filters = [];

  filters.push(`aresample=${TARGET_SAMPLE_RATE}`);
  stages.push('44.1kHz Resampling');

  // Remove sub-bass hum, 24kHz-source MP3 aliasing/buzz (>10.5kHz), and gentle hiss
  filters.push('highpass=f=80', 'lowpass=f=10500', 'afftdn=nf=-40:tn=1');
  stages.push('Buzz & Hiss Removal');

  // Adaptive EQ tuned by speaker gender
  const warmthGain = options.gender === 'female' ? 1.5 : 1.0;
  const mudCutGain = options.gender === 'male' ? -1.8 : -1.2;
  const presenceGain = 1.8;

  filters.push(
    `equalizer=f=180:t=q:w=1.0:g=${warmthGain}`,
    `equalizer=f=280:t=q:w=1.4:g=${mudCutGain}`,
    `equalizer=f=4200:t=q:w=1.2:g=${presenceGain}`
  );
  stages.push(`Auto EQ (180Hz +${warmthGain}dB, 280Hz ${mudCutGain}dB, 4.2kHz +${presenceGain}dB)`);

  filters.push('deesser=i=0.22:m=0.5:f=0.5:s=o');
  stages.push('De-Esser');

  filters.push('acompressor=threshold=-18dB:ratio=2.8:attack=5:release=50:makeup=1.5');
  stages.push('Compressor (-18dB, 2.8:1)');

  filters.push('alimiter=limit=0.891:attack=5:release=50');
  stages.push('Limiter (-1.0dB)');

  filters.push(`loudnorm=I=-16:TP=-1.0:LRA=11`, `aresample=${TARGET_SAMPLE_RATE}`);
  stages.push('Loudness Normalization (-16 LUFS, TP -1.0dB)');

  return { filterString: filters.join(','), stages };
}

/**
 * Merges chunks and runs the studio mastering pipeline in minimal passes
 * so Render Free Tier (0.1 vCPU, 512MB RAM) completes fast without timeouts or OOM.
 */
async function processTtsChunks(chunkBuffers, options = {}) {
  const { enabled = true, gender = null, includeMetrics = false } = options;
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
    const beforeMetrics = includeMetrics ? await analyzeAudioFile(originalPath) : null;

    if (!enabled) {
      return {
        enabled: false,
        originalBuffer,
        enhancedBuffer: null,
        beforeMetrics,
        afterMetrics: null,
        appliedStages: ['Disabled'],
      };
    }

    const { filterString, stages } = buildStudioMasteringChain({ gender });
    const enhancedMp3Path = path.join(workDir, 'enhanced_44k_256k.mp3');

    // Single fast pass: if <= 8 chunks, apply 20ms crossfade + full mastering chain directly to 44.1kHz 256k MP3!
    // If > 8 chunks, concat cleanly first then apply mastering chain in 1 pass (prevents Render CPU timeout).
    if (chunkPaths.length > 1 && chunkPaths.length <= 8) {
      const args = ['-hide_banner', '-y'];
      for (const fp of chunkPaths) args.push('-i', fp);

      const filterParts = [];
      for (let i = 0; i < chunkPaths.length; i++) {
        filterParts.push(`[${i}:a]aresample=${TARGET_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=mono[s${i}]`);
      }
      let prev = 's0';
      for (let i = 1; i < chunkPaths.length; i++) {
        const out = i === chunkPaths.length - 1 ? 'merged' : `m${i}`;
        filterParts.push(`[${prev}][s${i}]acrossfade=d=${CROSSFADE_SEC}:c1=tri:c2=tri[${out}]`);
        prev = out;
      }
      filterParts.push(`[merged]${filterString}[final]`);
      stages.unshift(`Crossfade (${Math.round(CROSSFADE_SEC * 1000)}ms)`);

      args.push(
        '-filter_complex',
        filterParts.join(';'),
        '-map',
        '[final]',
        '-ar',
        String(TARGET_SAMPLE_RATE),
        '-b:a',
        MP3_BITRATE,
        '-c:a',
        'libmp3lame',
        enhancedMp3Path
      );
      await runFfmpeg(args);
    } else {
      await runFfmpeg([
        '-hide_banner',
        '-y',
        '-i',
        originalPath,
        '-af',
        filterString,
        '-ar',
        String(TARGET_SAMPLE_RATE),
        '-b:a',
        MP3_BITRATE,
        '-c:a',
        'libmp3lame',
        enhancedMp3Path,
      ]);
    }

    const enhancedBuffer = await fs.readFile(enhancedMp3Path);
    const afterMetrics = includeMetrics ? await analyzeAudioFile(enhancedMp3Path) : null;

    return {
      enabled: true,
      originalBuffer,
      enhancedBuffer,
      beforeMetrics,
      afterMetrics,
      appliedStages: stages,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Converts an MP3 Buffer to 44.1kHz 16-bit WAV on-demand (avoids storing huge WAVs in RAM).
 */
async function convertMp3BufferToWav(mp3Buffer) {
  const workDir = path.join(os.tmpdir(), `tts-wav-${crypto.randomUUID()}`);
  await fs.mkdir(workDir, { recursive: true });
  try {
    const inPath = path.join(workDir, 'in.mp3');
    const outPath = path.join(workDir, 'out.wav');
    await fs.writeFile(inPath, mp3Buffer);
    await runFfmpeg(['-hide_banner', '-y', '-i', inPath, '-ar', String(TARGET_SAMPLE_RATE), '-ac', '1', '-c:a', 'pcm_s16le', outPath]);
    return await fs.readFile(outPath);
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
  convertMp3BufferToWav,
};
