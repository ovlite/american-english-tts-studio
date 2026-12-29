const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');
const { processTtsChunks, convertMp3BufferToWav } = require('./audioPipeline');

const app = express();
const PORT = process.env.PORT || 3456;
const MAX_CHARS = 60000;
const CHUNK_CHAR_LIMIT = 1800;

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// All 17 real American English (en-US) Neural Voices — expressive HD voices listed first
const VOICES = [
  // Female voices (9)
  { id: 'en-US-AvaMultilingualNeural', name: 'Ava HD', gender: 'female', style: 'Expressive, Caring & Warm', recommendedFor: 'Emotional & Natural' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma HD', gender: 'female', style: 'Cheerful, Clear & Conversational', recommendedFor: 'Podcasts & Stories' },
  { id: 'en-US-AvaNeural', name: 'Ava Classic', gender: 'female', style: 'Pleasant, Friendly & Soft', recommendedFor: 'Daily Listening' },
  { id: 'en-US-EmmaNeural', name: 'Emma Classic', gender: 'female', style: 'Crisp, Bright & Friendly', recommendedFor: 'A1–B2 Learning' },
  { id: 'en-US-JennyNeural', name: 'Jenny', gender: 'female', style: 'Considerate, Warm & Comforting', recommendedFor: 'Dialogues & Empathy' },
  { id: 'en-US-AriaNeural', name: 'Aria', gender: 'female', style: 'Positive, Confident & Expressive', recommendedFor: 'Presentations & News' },
  { id: 'en-US-MichelleNeural', name: 'Michelle', gender: 'female', style: 'Calm, Soft & Pleasant', recommendedFor: 'Long Listening (60 min)' },
  { id: 'en-US-AnaNeural', name: 'Ana', gender: 'female', style: 'Light, Youthful & Cute', recommendedFor: 'A1–A2 Beginners' },
  // Male voices (9)
  { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew HD', gender: 'male', style: 'Warm, Authentic & Confident', recommendedFor: 'Best Male Clarity' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian HD', gender: 'male', style: 'Approachable, Sincere & Deep', recommendedFor: 'Audiobooks & Stories' },
  { id: 'en-US-RogerNeural', name: 'Roger', gender: 'male', style: 'Lively, Energetic & Human', recommendedFor: 'YouTube & Talks' },
  { id: 'en-US-GuyNeural', name: 'Guy', gender: 'male', style: 'Passionate & Documentary', recommendedFor: 'News & Narration' },
  { id: 'en-US-AndrewNeural', name: 'Andrew Classic', gender: 'male', style: 'Honest, Steady & Warm', recommendedFor: 'Articles & Lessons' },
  { id: 'en-US-BrianNeural', name: 'Brian Classic', gender: 'male', style: 'Casual, Smooth & Natural', recommendedFor: 'Conversations' },
  { id: 'en-US-ChristopherNeural', name: 'Christopher', gender: 'male', style: 'Reliable, Clear & Authoritative', recommendedFor: 'A1–B2 Learning' },
  { id: 'en-US-EricNeural', name: 'Eric', gender: 'male', style: 'Rational & Articulate', recommendedFor: 'Academic & Business' },
  { id: 'en-US-SteffanNeural', name: 'Steffan', gender: 'male', style: 'Mature, Crisp & Serious', recommendedFor: 'C1–C2 Mastery' },
];

// Optional Real ElevenLabs voices (used only when user/server provides ELEVENLABS_API_KEY)
const ELEVENLABS_VOICES = [
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel (ElevenLabs)', gender: 'female', style: 'Calm, Narrative & Studio Pure', recommendedFor: 'Audiobooks & Stories', engine: 'elevenlabs' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah (ElevenLabs)', gender: 'female', style: 'Soft, Emotional & Warm', recommendedFor: 'Expressive & Natural', engine: 'elevenlabs' },
  { id: 'MF3mGyEYCl7XYWbV9V6O', name: 'Elli (ElevenLabs)', gender: 'female', style: 'Youthful, Bright & Expressive', recommendedFor: 'Conversations', engine: 'elevenlabs' },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam (ElevenLabs)', gender: 'male', style: 'Deep, Confident & Cinematic', recommendedFor: 'Narration & YouTube', engine: 'elevenlabs' },
  { id: 'ErXwobaYiN019PkySvjV', name: 'Antoni (ElevenLabs)', gender: 'male', style: 'Warm, Authentic & Friendly', recommendedFor: 'Podcasts & Daily Life', engine: 'elevenlabs' },
  { id: 'TxGEqnHWrfWFTfGW9XjX', name: 'Josh (ElevenLabs)', gender: 'male', style: 'Deep Storytelling & Human', recommendedFor: 'Long Listening', engine: 'elevenlabs' },
  { id: 'yoZ06aMxZJJ28mfd3POQ', name: 'Sam (ElevenLabs)', gender: 'male', style: 'Raspy, Real & Energetic', recommendedFor: 'Talks & Commentary', engine: 'elevenlabs' },
];

// Emotional Delivery Profiles (subtle natural prosody without distortion)
const EMOTION_PROFILES = {
  natural: { label: 'طبيعي وسلس', pitch: '+0Hz', rateAdj: 0, elStability: 0.5, elStyle: 0.25 },
  warm: { label: 'دافئ وحميمي (بودكاست)', pitch: '-2Hz', rateAdj: -3, elStability: 0.45, elStyle: 0.45 },
  emotional: { label: 'عاطفي ومؤثر', pitch: '+2Hz', rateAdj: -5, elStability: 0.32, elStyle: 0.72 },
  cheerful: { label: 'حيوي ومبهج', pitch: '+4Hz', rateAdj: 4, elStability: 0.38, elStyle: 0.65 },
  storyteller: { label: 'حكواتي وهادئ', pitch: '-4Hz', rateAdj: -6, elStability: 0.52, elStyle: 0.5 },
  dramatic: { label: 'درامي وعميق', pitch: '-6Hz', rateAdj: -5, elStability: 0.3, elStyle: 0.8 },
};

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
 * Normalizes spacing around punctuation while strictly preserving
 * punctuation marks (!, ?, ..., , , .) and UPPERCASE emphasis words (like "SO").
 */
function normalizeForClearSpeech(text, clearMode = true) {
  let cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (clearMode) {
    cleaned = cleaned
      .replace(/([.!?,;:])([A-Za-z0-9"'])/g, '$1 $2')
      .replace(/\s*[—–]\s*/g, ', ')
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
 * Synthesizes a single text chunk using Microsoft Edge Neural TTS.
 */
async function synthesizeEdgeChunk(text, voiceId, rateStr, pitchStr, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, {
        rate: rateStr,
        pitch: pitchStr,
        volume: '+0%',
      });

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

/**
 * Synthesizes a single text chunk using real ElevenLabs API (eleven_multilingual_v2).
 */
async function synthesizeElevenLabsChunk(text, voiceId, apiKey, emotionProfile) {
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: {
        stability: emotionProfile.elStability,
        similarity_boost: 0.82,
        style: emotionProfile.elStyle,
        use_speaker_boost: true,
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`ElevenLabs error (${resp.status}): ${errText.slice(0, 140)}`);
  }

  const arr = await resp.arrayBuffer();
  return Buffer.from(arr);
}

// Fast lightweight health check for uptime monitors (keeps Render awake)
app.get('/health', (req, res) => {
  res.status(200).send('ok');
});

app.get('/api/config', (req, res) => {
  res.json({
    maxChars: MAX_CHARS,
    maxMinutes: 60,
    voices: VOICES,
    elevenLabsVoices: ELEVENLABS_VOICES,
    elevenLabsConfigured: Boolean(process.env.ELEVENLABS_API_KEY),
    emotions: Object.entries(EMOTION_PROFILES).map(([id, info]) => ({ id, label: info.label })),
    cefrProfiles: CEFR_PROFILES,
  });
});

app.post('/api/tts/start', (req, res) => {
  const {
    text,
    voiceId,
    speed = 1.0,
    level = 'B2',
    emotion = 'warm',
    clearArticulation = true,
    postProcess = true,
    engine = 'standard',
    elevenLabsApiKey = '',
  } = req.body || {};

  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Text is required.' });
  }
  if (text.length > MAX_CHARS) {
    return res.status(400).json({ error: `Text exceeds maximum length of ${MAX_CHARS} characters.` });
  }

  const emotionKey = EMOTION_PROFILES[emotion] ? emotion : 'natural';
  const emotionProfile = EMOTION_PROFILES[emotionKey];
  const useElevenLabs = engine === 'elevenlabs';
  const activeKey = (elevenLabsApiKey || process.env.ELEVENLABS_API_KEY || '').trim();

  if (useElevenLabs && !activeKey) {
    return res.status(400).json({ error: 'ElevenLabs API key is required for ElevenLabs voices.' });
  }

  const validVoice = useElevenLabs
    ? ELEVENLABS_VOICES.find((v) => v.id === voiceId) || ELEVENLABS_VOICES[0]
    : VOICES.find((v) => v.id === voiceId) || VOICES[0];

  const validLevel = CEFR_PROFILES[level] ? level : 'B2';
  const clampedSpeed = Math.max(0.5, Math.min(2.0, Number(speed) || 1.0));
  // Subtle emotional rate nudge only (browser applies full user playbackRate cleanly without distortion)
  const rateStr = `${emotionProfile.rateAdj >= 0 ? '+' : ''}${emotionProfile.rateAdj}%`;
  const pitchStr = emotionProfile.pitch;

  const chunks = splitTextIntoChunks(text, CHUNK_CHAR_LIMIT, Boolean(clearArticulation));
  if (chunks.length === 0) {
    return res.status(400).json({ error: 'No speakable text found.' });
  }

  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    status: 'processing', // processing | postprocessing | completed | error
    totalChunks: chunks.length,
    completedChunks: 0,
    progress: 0,
    charCount: text.length,
    voice: validVoice,
    level: validLevel,
    emotion: emotionKey,
    speed: clampedSpeed,
    postProcess: Boolean(postProcess),
    originalBuffer: null,
    enhancedBuffer: null,
    error: null,
    createdAt: Date.now(),
    listeners: new Set(),
  };

  jobs.set(jobId, job);

  // Public payload: strictly hides internal audio processing details from the client
  const buildPayload = () => ({
    id: job.id,
    status: job.status,
    totalChunks: job.totalChunks,
    completedChunks: job.completedChunks,
    progress: job.progress,
    error: job.error,
    postProcess: job.postProcess,
    audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=${job.enhancedBuffer ? 'enhanced' : 'original'}` : null,
    originalAudioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=original` : null,
    enhancedAudioUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced` : null,
    wavDownloadUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced&format=wav&download=1` : null,
    sizeBytes: job.enhancedBuffer ? job.enhancedBuffer.length : (job.originalBuffer ? job.originalBuffer.length : 0),
    originalSizeBytes: job.originalBuffer ? job.originalBuffer.length : 0,
  });

  const notifyListeners = () => {
    const payload = JSON.stringify(buildPayload());
    for (const resStream of job.listeners) {
      resStream.write(`data: ${payload}\n\n`);
    }
  };

  (async () => {
    try {
      const results = new Array(chunks.length);
      const CONCURRENCY = useElevenLabs ? 2 : 3;
      let nextIndex = 0;

      const worker = async () => {
        while (nextIndex < chunks.length) {
          const idx = nextIndex++;
          const buf = useElevenLabs
            ? await synthesizeElevenLabsChunk(chunks[idx], validVoice.id, activeKey, emotionProfile)
            : await synthesizeEdgeChunk(chunks[idx], validVoice.id, rateStr, pitchStr);
          results[idx] = buf;
          job.completedChunks++;
          job.progress = Math.min(88, Math.round((job.completedChunks / job.totalChunks) * 88));
          notifyListeners();
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker));

      job.status = 'postprocessing';
      job.progress = 90;
      notifyListeners();

      let processed;
      try {
        processed = await processTtsChunks(results, {
          enabled: job.postProcess,
          gender: validVoice.gender,
          includeMetrics: false,
          onProgress: (done, total) => {
            job.progress = Math.min(99, 90 + Math.round((done / total) * 9));
            notifyListeners();
          },
        });
      } catch (pipeErr) {
        console.warn(`[Job ${job.id}] Post-processing fallback to raw merged audio:`, pipeErr.message);
        processed = {
          originalBuffer: Buffer.concat(results),
          enhancedBuffer: null,
          appliedStages: ['Fallback (Raw Merged)'],
        };
      }

      job.originalBuffer = processed.originalBuffer;
      job.enhancedBuffer = processed.enhancedBuffer;

      console.log(`[Job ${job.id}] Engine=${useElevenLabs ? 'elevenlabs' : 'edge'} Voice=${validVoice.name} Emotion=${emotionKey} Stages:`, processed.appliedStages);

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
    emotion: emotionKey,
    postProcess: job.postProcess,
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

  // Send keep-alive heartbeat every 5s so proxies never close idle SSE streams
  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 5000);

  res.write(
    `data: ${JSON.stringify({
      id: job.id,
      status: job.status,
      totalChunks: job.totalChunks,
      completedChunks: job.completedChunks,
      progress: job.progress,
      error: job.error,
      postProcess: job.postProcess,
      audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=${job.enhancedBuffer ? 'enhanced' : 'original'}` : null,
      originalAudioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=original` : null,
      enhancedAudioUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced` : null,
      wavDownloadUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced&format=wav&download=1` : null,
      sizeBytes: job.enhancedBuffer ? job.enhancedBuffer.length : (job.originalBuffer ? job.originalBuffer.length : 0),
      originalSizeBytes: job.originalBuffer ? job.originalBuffer.length : 0,
    })}\n\n`
  );

  req.on('close', () => {
    clearInterval(heartbeat);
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
    postProcess: job.postProcess,
    audioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=${job.enhancedBuffer ? 'enhanced' : 'original'}` : null,
    originalAudioUrl: job.status === 'completed' ? `/api/tts/audio/${job.id}?variant=original` : null,
    enhancedAudioUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced` : null,
    wavDownloadUrl: job.status === 'completed' && job.enhancedBuffer ? `/api/tts/audio/${job.id}?variant=enhanced&format=wav&download=1` : null,
    sizeBytes: job.enhancedBuffer ? job.enhancedBuffer.length : (job.originalBuffer ? job.originalBuffer.length : 0),
    originalSizeBytes: job.originalBuffer ? job.originalBuffer.length : 0,
  });
});

app.get('/api/tts/audio/:jobId', async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job || job.status !== 'completed') {
    return res.status(404).json({ error: 'Audio not ready or job not found.' });
  }

  const variant = req.query.variant === 'original' ? 'original' : 'enhanced';
  const format = req.query.format === 'wav' ? 'wav' : 'mp3';
  const mp3Buffer =
    variant === 'original'
      ? job.originalBuffer
      : (job.enhancedBuffer || job.originalBuffer);

  if (!mp3Buffer) {
    return res.status(404).json({ error: 'Audio buffer not found.' });
  }

  const targetBuffer = format === 'wav' ? await convertMp3BufferToWav(mp3Buffer) : mp3Buffer;

  const total = targetBuffer.length;
  const range = req.headers.range;
  const download = req.query.download === '1';

  res.setHeader('Content-Type', format === 'wav' ? 'audio/wav' : 'audio/mpeg');
  res.setHeader('Accept-Ranges', 'bytes');
  if (download) {
    res.setHeader('Content-Disposition', `attachment; filename="us-english-${job.voice.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${job.level}-${variant}.${format}"`);
  }

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', chunkSize);
    res.end(targetBuffer.subarray(start, end + 1));
  } else {
    res.setHeader('Content-Length', total);
    res.end(targetBuffer);
  }
});

app.listen(PORT, () => {
  console.log(`American English TTS Studio running at http://localhost:${PORT}`);
});
