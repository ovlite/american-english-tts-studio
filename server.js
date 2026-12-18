const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const app = express();
const PORT = process.env.PORT || 3456;
const MAX_CHARS = 60000;
const CHUNK_CHAR_LIMIT = 1800;

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// American English (en-US) Neural Voices (HD Multilingual featured first for maximum clarity)
const VOICES = [
  // Female voices
  { id: 'en-US-AvaMultilingualNeural', name: 'Ava HD', gender: 'female', style: 'Studio Pure, Warm & Crystal Clear', recommendedFor: 'Best Overall Clarity' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma HD', gender: 'female', style: 'Studio Crisp, Bright & Articulate', recommendedFor: 'A1–B2 Learning' },
  { id: 'en-US-JennyNeural', name: 'Jenny', gender: 'female', style: 'Conversational & Expressive', recommendedFor: 'Dialogues & Daily Life' },
  { id: 'en-US-AriaNeural', name: 'Aria', gender: 'female', style: 'Dynamic & Professional', recommendedFor: 'Presentations & News' },
  { id: 'en-US-MichelleNeural', name: 'Michelle', gender: 'female', style: 'Calm, Soft & Pleasant', recommendedFor: 'Long Listening (60 min)' },
  { id: 'en-US-AnaNeural', name: 'Ana', gender: 'female', style: 'Light & Approachable', recommendedFor: 'A1–A2 Beginners' },
  // Male voices
  { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew HD', gender: 'male', style: 'Studio Pure, Confident & Natural', recommendedFor: 'Best Overall Clarity' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian HD', gender: 'male', style: 'Studio Deep, Rich & Narrative', recommendedFor: 'Audiobooks & 60-min Talks' },
  { id: 'en-US-ChristopherNeural', name: 'Christopher', gender: 'male', style: 'Clear, Reliable & Steady', recommendedFor: 'A1–B2 Learning' },
  { id: 'en-US-GuyNeural', name: 'Guy', gender: 'male', style: 'Broadcast & Documentary', recommendedFor: 'News & Lectures' },
  { id: 'en-US-EricNeural', name: 'Eric', gender: 'male', style: 'Rational & Articulate', recommendedFor: 'Academic & Business' },
  { id: 'en-US-SteffanNeural', name: 'Steffan', gender: 'male', style: 'Mature, Crisp & Authoritative', recommendedFor: 'C1–C2 Mastery' },
];

const CEFR_PROFILES = {
  A1: { label: 'A1 — Beginner', defaultSpeed: 0.75, pauseMs: 650, description: 'Slow & extra-clear pacing with longer pauses between sentences.' },
  A2: { label: 'A2 — Elementary', defaultSpeed: 0.85, pauseMs: 450, description: 'Measured pacing with comfortable pauses for comprehension.' },
  B1: { label: 'B1 — Intermediate', defaultSpeed: 0.95, pauseMs: 250, description: 'Balanced everyday American English pace.' },
  B2: { label: 'B2 — Upper-Intermediate', defaultSpeed: 1.0, pauseMs: 120, description: 'Natural standard American speaking speed.' },
  C1: { label: 'C1 — Advanced', defaultSpeed: 1.05, pauseMs: 0, description: 'Fluent, uninterrupted native-like delivery.' },
  C2: { label: 'C2 — Proficient', defaultSpeed: 1.15, pauseMs: 0, description: 'Fast, native-level American English cadence.' },
};

// In-memory job store with TTL cleanup (auto-clean after 2 hours)
const jobs = new Map();
const JOB_TTL_MS = 2 * 60 * 60 * 1000;

setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now - job.createdAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
}, 10 * 60 * 1000);

/**
 * Normalizes punctuation and spacing so the neural TTS articulates
 * word boundaries and consonants clearly without rushing clauses.
 */
function normalizeForClearSpeech(text, clearMode = true) {
  let cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (clearMode) {
    cleaned = cleaned
      // Ensure space after punctuation so words never slur together
      .replace(/([.!?,;:])([A-Za-z0-9"'])/g, '$1 $2')
      // Replace em-dashes and slashes with clean comma pauses
      .replace(/\s*[—–]\s*/g, ', ')
      // Ensure sentence endings have clean separation
      .replace(/\n+/g, '\n');
  }
  return cleaned;
}

/**
 * Splits text up to 60,000 chars into clean chunks <= CHUNK_CHAR_LIMIT
 * respecting paragraph and sentence boundaries.
 */
function splitTextIntoChunks(text, maxLen = CHUNK_CHAR_LIMIT, clearMode = true) {
  const normalized = normalizeForClearSpeech(text, clearMode);
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n+/);
  const chunks = [];
  let current = '';

  const pushCurrent = () => {
    if (current.trim()) {
      chunks.push(current.trim());
      current = '';
    }
  };

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) continue;

    if (trimmedPara.length <= maxLen) {
      if ((current + ' ' + trimmedPara).trim().length <= maxLen) {
        current = (current ? current + '\n' : '') + trimmedPara;
      } else {
        pushCurrent();
        current = trimmedPara;
      }
      continue;
    }

    // Split long paragraph into sentences
    const sentences = trimmedPara.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [trimmedPara];
    for (const sentence of sentences) {
      const s = sentence.trim();
      if (!s) continue;

      if (s.length <= maxLen) {
        if ((current + ' ' + s).trim().length <= maxLen) {
          current = (current ? current + ' ' : '') + s;
        } else {
          pushCurrent();
          current = s;
        }
      } else {
        // Hard-split extremely long sentence by words
        pushCurrent();
        const words = s.split(/\s+/);
        for (const w of words) {
          if ((current + ' ' + w).trim().length <= maxLen) {
            current = (current ? current + ' ' : '') + w;
          } else {
            pushCurrent();
            if (w.length > maxLen) {
              for (let i = 0; i < w.length; i += maxLen) {
                chunks.push(w.slice(i, i + maxLen));
              }
            } else {
              current = w;
            }
          }
        }
      }
    }
  }

  pushCurrent();
  return chunks;
}

/**
 * Converts speed multiplier (0.5 - 2.0) to Edge TTS rate string (e.g. "+25%", "-25%").
 */
function speedToEdgeRate(speed) {
  const clamped = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  const pct = Math.round((clamped - 1.0) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

/**
 * Synthesizes a single text chunk to an MP3 Buffer using MsEdgeTTS.
 */
async function synthesizeChunk(text, voiceId, rateStr, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, { rate: rateStr, volume: '+0%' });

      const buffers = [];
      await new Promise((resolve, reject) => {
        audioStream.on('data', (chunk) => buffers.push(chunk));
        audioStream.on('end', resolve);
        audioStream.on('error', reject);
      });

      const result = Buffer.concat(buffers);
      if (result.length === 0) {
        throw new Error('Empty audio stream returned');
      }
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

app.get('/api/config', (req, res) => {
  res.json({
    maxChars: MAX_CHARS,
    maxMinutes: 60,
    voices: VOICES,
    cefrProfiles: CEFR_PROFILES,
  });
});

app.post('/api/tts/start', (req, res) => {
  const { text, voiceId, speed = 1.0, level = 'B2', clearArticulation = true, nativeStudioRate = true } = req.body || {};

  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Text is required.' });
  }
  if (text.length > MAX_CHARS) {
    return res.status(400).json({ error: `Text exceeds maximum length of ${MAX_CHARS} characters.` });
  }

  const validVoice = VOICES.find((v) => v.id === voiceId) || VOICES[0];
  const validLevel = CEFR_PROFILES[level] ? level : 'B2';
  const clampedSpeed = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  // Synthesize at native 0% rate when nativeStudioRate is enabled to avoid Edge TTS vocoder distortion,
  // and let the browser player adjust playbackRate cleanly without underwater artifacts.
  const rateStr = nativeStudioRate ? '+0%' : speedToEdgeRate(clampedSpeed);

  const chunks = splitTextIntoChunks(text, CHUNK_CHAR_LIMIT, Boolean(clearArticulation));
  if (chunks.length === 0) {
    return res.status(400).json({ error: 'No speakable text found.' });
  }

  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    status: 'processing', // processing | completed | error
    totalChunks: chunks.length,
    completedChunks: 0,
    progress: 0,
    charCount: text.length,
    voice: validVoice,
    level: validLevel,
    speed: clampedSpeed,
    rateStr,
    audioBuffer: null,
    error: null,
    createdAt: Date.now(),
    listeners: new Set(),
  };

  jobs.set(jobId, job);

  const notifyListeners = () => {
    const payload = JSON.stringify({
      id: job.id,
      status: job.status,
      totalChunks: job.totalChunks,
      completedChunks: job.completedChunks,
      progress: job.progress,
      error: job.error,
      audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}` : null,
      sizeBytes: job.audioBuffer ? job.audioBuffer.length : 0,
    });
    for (const resStream of job.listeners) {
      resStream.write(`data: ${payload}\n\n`);
    }
  };

  // Process chunks in small concurrent batches (3 at a time) to stay fast & reliable
  (async () => {
    try {
      const results = new Array(chunks.length);
      const CONCURRENCY = 3;
      let nextIndex = 0;

      const worker = async () => {
        while (nextIndex < chunks.length) {
          const idx = nextIndex++;
          const buf = await synthesizeChunk(chunks[idx], validVoice.id, rateStr);
          results[idx] = buf;
          job.completedChunks++;
          job.progress = Math.round((job.completedChunks / job.totalChunks) * 100);
          notifyListeners();
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));

      job.audioBuffer = Buffer.concat(results);
      job.status = 'completed';
      job.progress = 100;
      notifyListeners();
    } catch (err) {
      job.status = 'error';
      job.error = err.message || 'TTS synthesis failed.';
      notifyListeners();
    }
  })();

  res.json({
    jobId,
    totalChunks: chunks.length,
    voice: validVoice,
    speed: clampedSpeed,
    level: validLevel,
  });
});

app.get('/api/tts/stream/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  job.listeners.add(res);

  // Send immediate state
  res.write(
    `data: ${JSON.stringify({
      id: job.id,
      status: job.status,
      totalChunks: job.totalChunks,
      completedChunks: job.completedChunks,
      progress: job.progress,
      error: job.error,
      audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}` : null,
      sizeBytes: job.audioBuffer ? job.audioBuffer.length : 0,
    })}\n\n`
  );

  req.on('close', () => {
    job.listeners.delete(res);
  });
});

app.get('/api/tts/status/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found.' });
  }
  res.json({
    id: job.id,
    status: job.status,
    totalChunks: job.totalChunks,
    completedChunks: job.completedChunks,
    progress: job.progress,
    error: job.error,
    audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}` : null,
    sizeBytes: job.audioBuffer ? job.audioBuffer.length : 0,
  });
});

app.get('/api/tts/audio/:jobId', (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.status !== 'completed' || !job.audioBuffer) {
    return res.status(404).json({ error: 'Audio not ready or job not found.' });
  }

  const total = job.audioBuffer.length;
  const range = req.headers.range;
  const download = req.query.download === '1';

  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Accept-Ranges', 'bytes');
  if (download) {
    res.setHeader('Content-Disposition', `attachment; filename="us-english-${job.voice.name.toLowerCase()}-${job.level}.mp3"`);
  }

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', chunkSize);
    res.end(job.audioBuffer.subarray(start, end + 1));
  } else {
    res.setHeader('Content-Length', total);
    res.end(job.audioBuffer);
  }
});

app.listen(PORT, () => {
  console.log(`American English TTS Studio running at http://localhost:${PORT}`);
});
