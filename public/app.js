const MAX_CHARS = 60000;

const LEVEL_INFO = {
  A1: {
    speed: 0.75,
    desc: 'المستوى A1 (مبتدئ): سرعة بطيئة وواضحة (0.75x) لمساعدة المبتدئين على التقاط كل كلمة بسهولة.',
    sample:
      'Hello! My name is Sarah. I live in New York with my family. Every morning, I wake up at seven o clock and drink a cup of coffee. Today the weather is sunny and warm. I like to walk in the park and read a good book.',
  },
  A2: {
    speed: 0.85,
    desc: 'المستوى A2 (أساسي): سرعة هادئة ومريحة (0.85x) مناسبة للجمل اليومية والقصص القصيرة.',
    sample:
      'Last weekend, my friends and I decided to visit a small town near Boston. We took the early train and arrived around ten in the morning. After walking around the main square, we found a cozy restaurant and ordered fresh sandwiches and lemonade.',
  },
  B1: {
    speed: 0.95,
    desc: 'المستوى B1 (متوسط): سرعة متوازنة (0.95x) تحاكي الحديث اليومي الواضح بالإنجليزية الأمريكية.',
    sample:
      'Learning a new language takes patience and daily practice. One of the best ways to improve your listening skills is to listen to short stories every day and repeat the sentences out loud. Over time, your pronunciation and confidence will grow naturally.',
  },
  B2: {
    speed: 1.0,
    desc: 'المستوى B2 (فوق المتوسط): السرعة الطبيعية القياسية (1.00x) للمتحدثين الأمريكيين.',
    sample:
      'Remote work has transformed how modern companies collaborate across different time zones. While digital tools make communication faster, teams still need clear goals and regular check-ins to stay aligned and maintain strong relationships.',
  },
  C1: {
    speed: 1.05,
    desc: 'المستوى C1 (متقدم): إيقاع طليق وسلس (1.05x) يناسب المحاضرات والمقالات المتخصصة.',
    sample:
      'As artificial intelligence continues to reshape industries from healthcare to education, policymakers face the delicate challenge of encouraging innovation while safeguarding privacy and transparency. Meaningful progress depends on thoughtful regulation and public trust.',
  },
  C2: {
    speed: 1.15,
    desc: 'المستوى C2 (إتقان): سرعة متحدث أصلي طليقة (1.15x) للتدريب على الاستماع السريع والفهم الفوري.',
    sample:
      'Beneath the apparent simplicity of everyday conversation lies a remarkably intricate web of cultural idioms, subtle intonation shifts, and unspoken context. Mastering those nuances is what ultimately bridges the gap between fluency and true eloquence.',
  },
};

const state = {
  voices: [],
  elevenLabsVoices: [],
  elevenLabsConfigured: false,
  engine: 'standard',
  selectedVoiceId: 'en-US-AvaMultilingualNeural',
  genderFilter: 'all',
  level: 'B2',
  emotion: 'warm',
  speed: 1.0,
  isGenerating: false,
};

// DOM Elements
const textInput = document.getElementById('textInput');
const charCountEl = document.getElementById('charCount');
const wordCountEl = document.getElementById('wordCount');
const estDurationEl = document.getElementById('estDuration');
const charProgressFill = document.getElementById('charProgressFill');
const btnSample = document.getElementById('btnSample');
const btnClear = document.getElementById('btnClear');
const btnGenerate = document.getElementById('btnGenerate');
const btnBrowserSpeak = document.getElementById('btnBrowserSpeak');
const btnStopAll = document.getElementById('btnStopAll');
const btnStopPlayer = document.getElementById('btnStopPlayer');
const postProcessToggle = document.getElementById('postProcessToggle');
const abCompareRow = document.getElementById('abCompareRow');
const btnVariantEnhanced = document.getElementById('btnVariantEnhanced');
const btnVariantOriginal = document.getElementById('btnVariantOriginal');
const btnDownloadWav = document.getElementById('btnDownloadWav');
const btnLike = document.getElementById('btnLike');
const likeCountEl = document.getElementById('likeCount');
const synthProgressBox = document.getElementById('synthProgressBox');
const synthStatusText = document.getElementById('synthStatusText');
const synthPercent = document.getElementById('synthPercent');
const synthBar = document.getElementById('synthBar');
const synthMeta = document.getElementById('synthMeta');
const errorBox = document.getElementById('errorBox');
const resultBox = document.getElementById('resultBox');
const resultInfo = document.getElementById('resultInfo');
const btnDownload = document.getElementById('btnDownload');
const audioPlayer = document.getElementById('audioPlayer');
const levelDescEl = document.getElementById('levelDesc');
const speedSlider = document.getElementById('speedSlider');
const speedBadge = document.getElementById('speedBadge');
const voiceListEl = document.getElementById('voiceList');
const elevenKeyBox = document.getElementById('elevenKeyBox');
const elevenApiKeyInput = document.getElementById('elevenApiKey');

function updateStats() {
  const text = textInput.value;
  const chars = text.length;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  // Average American English speech ~150 words/min at 1.0x
  const totalSeconds = Math.round((words / (150 * state.speed)) * 60);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;

  charCountEl.textContent = chars.toLocaleString('en-US');
  wordCountEl.textContent = words.toLocaleString('en-US');
  estDurationEl.textContent = `${mins}:${String(secs).padStart(2, '0')}`;

  const pct = Math.min(100, (chars / MAX_CHARS) * 100);
  charProgressFill.style.width = `${pct}%`;
  charProgressFill.style.background =
    pct > 90 ? '#ef4444' : 'linear-gradient(90deg, #3b82f6, #06b6d4)';
}

function setSpeed(val) {
  const clamped = Math.max(0.5, Math.min(2.0, Number(val)));
  state.speed = clamped;
  speedSlider.value = clamped;
  speedBadge.textContent = `${clamped.toFixed(2)}x`;

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.speed) - clamped) < 0.01);
  });

  // Apply speed live to audio player with pitch preservation (crystal clear, no underwater vocoder)
  if (audioPlayer) {
    audioPlayer.preservesPitch = true;
    audioPlayer.playbackRate = clamped;
  }
  if (activePreviewAudio) {
    activePreviewAudio.preservesPitch = true;
    activePreviewAudio.playbackRate = clamped;
  }

  updateStats();
}

function setLevel(lvl) {
  if (!LEVEL_INFO[lvl]) return;
  state.level = lvl;

  document.querySelectorAll('.level-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.level === lvl);
  });

  levelDescEl.textContent = LEVEL_INFO[lvl].desc;
  setSpeed(LEVEL_INFO[lvl].speed);
}

function getActiveVoiceList() {
  return state.engine === 'elevenlabs' ? state.elevenLabsVoices : state.voices;
}

function renderVoices() {
  const source = getActiveVoiceList();
  const filtered = source.filter((v) =>
    state.genderFilter === 'all' ? true : v.gender === state.genderFilter
  );

  voiceListEl.innerHTML = '';
  for (const voice of filtered) {
    const card = document.createElement('div');
    card.className = `voice-card ${voice.id === state.selectedVoiceId ? 'selected' : ''}`;
    card.innerHTML = `
      <div class="voice-info">
        <div class="voice-title-row">
          <span class="voice-name">${voice.name}</span>
          <span class="gender-pill ${voice.gender}">${voice.gender === 'female' ? 'أنثى' : 'ذكر'}</span>
        </div>
        <span class="voice-style">${voice.style} • ${voice.recommendedFor}</span>
      </div>
      <button type="button" class="preview-btn" data-preview="${voice.id}">▶ معاينة</button>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.preview-btn')) return;
      state.selectedVoiceId = voice.id;
      renderVoices();
    });

    const previewBtn = card.querySelector('.preview-btn');
    previewBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      previewVoice(voice, previewBtn);
    });

    voiceListEl.appendChild(card);
  }
}

let activePreviewAudio = null;
let activePreviewBtn = null;

function updateGlobalStopVisibility() {
  const isPlayerPlaying = !audioPlayer.paused && !audioPlayer.ended;
  const isPreviewPlaying = activePreviewAudio && !activePreviewAudio.paused && !activePreviewAudio.ended;
  const isBrowserSpeaking = 'speechSynthesis' in window && window.speechSynthesis.speaking;
  btnStopAll.classList.toggle('hidden', !(isPlayerPlaying || isPreviewPlaying || isBrowserSpeaking));
}

function stopAllAudio() {
  // Stop main MP3 player
  if (!audioPlayer.paused) {
    audioPlayer.pause();
  }
  audioPlayer.currentTime = 0;

  // Stop voice preview audio
  if (activePreviewAudio) {
    activePreviewAudio.pause();
    activePreviewAudio.currentTime = 0;
    activePreviewAudio = null;
  }
  if (activePreviewBtn) {
    activePreviewBtn.disabled = false;
    activePreviewBtn.textContent = '▶ معاينة';
    activePreviewBtn = null;
  }

  // Stop browser speech synthesis
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  btnBrowserSpeak.classList.remove('hidden');
  updateGlobalStopVisibility();
}

async function previewVoice(voice, btn) {
  // If this exact voice preview is currently playing, stop it
  if (activePreviewBtn === btn && activePreviewAudio && !activePreviewAudio.paused) {
    stopAllAudio();
    return;
  }

  stopAllAudio();
  btn.disabled = true;
  btn.textContent = '⏳...';
  try {
    const sampleLine = `Hi! I am ${voice.name.replace(/\s*\(ElevenLabs\)/i, '')}. I speak natural, expressive American English!`;
    const res = await fetch('/api/tts/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: sampleLine,
        voiceId: voice.id,
        speed: state.speed,
        level: state.level,
        emotion: state.emotion,
        engine: state.engine,
        elevenLabsApiKey: (elevenApiKeyInput?.value || '').trim(),
        clearArticulation: true,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Preview failed');

    await waitForJob(data.jobId, () => {});
    const audio = new Audio(`/api/tts/audio/${data.jobId}`);
    audio.preservesPitch = true;
    audio.playbackRate = state.speed;
    activePreviewAudio = audio;
    activePreviewBtn = btn;
    btn.disabled = false;
    btn.textContent = '⏹️ إيقاف';

    audio.addEventListener('ended', () => {
      if (activePreviewAudio === audio) {
        activePreviewAudio = null;
        activePreviewBtn = null;
        btn.textContent = '▶ معاينة';
        updateGlobalStopVisibility();
      }
    });
    audio.addEventListener('pause', updateGlobalStopVisibility);

    await audio.play();
    updateGlobalStopVisibility();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '▶ معاينة';
    showError(err.message);
  }
}

function showError(msg) {
  errorBox.textContent = `⚠️ ${msg}`;
  errorBox.classList.remove('hidden');
}

function clearError() {
  errorBox.classList.add('hidden');
  errorBox.textContent = '';
}

function waitForJob(jobId, onProgress) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer = null;
    let evtSource = null;

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      try { if (evtSource) evtSource.close(); } catch {}
      if (err) reject(err);
      else resolve(data);
    };

    const checkStatusOnce = async () => {
      try {
        const r = await fetch(`/api/tts/status/${jobId}`);
        if (!r.ok) return;
        const d = await r.json();
        onProgress(d);
        if (d.status === 'completed') finish(null, d);
        else if (d.status === 'error') finish(new Error(d.error || 'فشل تحويل النص إلى صوت'));
      } catch {}
    };

    // Always run a lightweight backup poll every 3s so UI never freezes even if SSE drops
    pollTimer = setInterval(checkStatusOnce, 3000);

    try {
      evtSource = new EventSource(`/api/tts/stream/${jobId}`);
      evtSource.onmessage = (event) => {
        const data = JSON.parse(event.data);
        onProgress(data);
        if (data.status === 'completed') {
          finish(null, data);
        } else if (data.status === 'error') {
          finish(new Error(data.error || 'فشل تحويل النص إلى صوت'));
        }
      };
      evtSource.onerror = () => {
        try { evtSource.close(); } catch {}
        checkStatusOnce();
      };
    } catch {
      checkStatusOnce();
    }
  });
}

let lastResultData = null;

function setAudioVariant(variant) {
  if (!lastResultData) return;
  const targetUrl =
    variant === 'original' ? lastResultData.originalAudioUrl : (lastResultData.enhancedAudioUrl || lastResultData.originalAudioUrl);
  if (!targetUrl) return;

  const wasPlaying = !audioPlayer.paused;
  const savedTime = audioPlayer.currentTime || 0;

  btnVariantEnhanced.classList.toggle('active', variant === 'enhanced');
  btnVariantOriginal.classList.toggle('active', variant === 'original');

  audioPlayer.src = targetUrl;
  audioPlayer.preservesPitch = true;
  audioPlayer.playbackRate = state.speed;
  btnDownload.href = `${targetUrl}&download=1`;

  audioPlayer.addEventListener(
    'loadedmetadata',
    () => {
      if (savedTime > 0 && savedTime < audioPlayer.duration) {
        audioPlayer.currentTime = savedTime;
      }
      if (wasPlaying) {
        audioPlayer.play().catch(() => {});
      }
    },
    { once: true }
  );
}

async function handleGenerate() {
  clearError();
  stopAllAudio();
  const text = textInput.value.trim();
  if (!text) {
    showError('الرجاء إدخال نص إنجليزي أولاً.');
    return;
  }
  if (text.length > MAX_CHARS) {
    showError(`النص يتجاوز الحد الأقصى (${MAX_CHARS.toLocaleString()} حرف).`);
    return;
  }

  state.isGenerating = true;
  btnGenerate.disabled = true;
  resultBox.classList.add('hidden');
  synthProgressBox.classList.remove('hidden');
  synthBar.style.width = '0%';
  synthPercent.textContent = '0%';
  synthStatusText.textContent = 'جاري تقسيم النص وتحضير الصوت الأمريكي...';
  synthMeta.textContent = '';

  try {
    const res = await fetch('/api/tts/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        voiceId: state.selectedVoiceId,
        speed: state.speed,
        level: state.level,
        emotion: state.emotion,
        engine: state.engine,
        elevenLabsApiKey: (elevenApiKeyInput?.value || '').trim(),
        postProcess: postProcessToggle.checked,
      }),
    });
    const startData = await res.json();
    if (!res.ok) throw new Error(startData.error || 'تعذر بدء التحويل');

    const finalData = await waitForJob(startData.jobId, (prog) => {
      synthBar.style.width = `${prog.progress}%`;
      synthPercent.textContent = `${prog.progress}%`;
      if (prog.status === 'postprocessing') {
        synthStatusText.textContent = 'جاري تجهيز النسخة النهائية بجودة الاستوديو...';
      } else {
        synthStatusText.textContent =
          prog.progress < 100
            ? `جاري توليد الصوت (الجزء ${prog.completedChunks} من ${prog.totalChunks})...`
            : 'تم تجهيز الصوت بنجاح!';
      }
      synthMeta.textContent = `الصوت: ${startData.voice.name} (${startData.voice.gender === 'female' ? 'أنثى' : 'ذكر'}) • المستوى: ${state.level} • السرعة: ${state.speed.toFixed(2)}x`;
    });

    lastResultData = finalData;
    const sizeMB = (finalData.sizeBytes / (1024 * 1024)).toFixed(2);
    const hasEnhanced = Boolean(finalData.enhancedAudioUrl);

    abCompareRow.classList.toggle('hidden', !hasEnhanced);
    if (finalData.wavDownloadUrl) {
      btnDownloadWav.href = finalData.wavDownloadUrl;
      btnDownloadWav.classList.remove('hidden');
    } else {
      btnDownloadWav.classList.add('hidden');
    }
    setAudioVariant(hasEnhanced ? 'enhanced' : 'original');

    resultInfo.textContent = `الصوت: ${startData.voice.name} • المستوى: ${state.level} • السرعة: ${state.speed.toFixed(2)}x • الحجم: ${sizeMB} MB`;
    resultBox.classList.remove('hidden');
    audioPlayer.play().catch(() => {});
  } catch (err) {
    showError(err.message);
  } finally {
    state.isGenerating = false;
    btnGenerate.disabled = false;
  }
}

// Browser Web Speech API Fallback
function handleBrowserSpeak() {
  clearError();
  const text = textInput.value.trim();
  if (!text) {
    showError('الرجاء إدخال نص إنجليزي أولاً.');
    return;
  }
  if (!('speechSynthesis' in window)) {
    showError('متصفحك لا يدعم التشغيل الفوري، استخدم زر تحويل MP3.');
    return;
  }

  stopAllAudio();
  const utter = new SpeechSynthesisUtterance(text.slice(0, 15000));
  utter.lang = 'en-US';
  utter.rate = state.speed;

  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en-US'));
  if (voices.length > 0) {
    utter.voice = voices[0];
  }

  btnBrowserSpeak.classList.add('hidden');
  btnStopAll.classList.remove('hidden');

  utter.onend = utter.onerror = () => {
    btnBrowserSpeak.classList.remove('hidden');
    updateGlobalStopVisibility();
  };

  window.speechSynthesis.speak(utter);
}

// Event Listeners
textInput.addEventListener('input', updateStats);

btnSample.addEventListener('click', () => {
  textInput.value = LEVEL_INFO[state.level].sample;
  updateStats();
});

btnClear.addEventListener('click', () => {
  textInput.value = '';
  updateStats();
  resultBox.classList.add('hidden');
  synthProgressBox.classList.add('hidden');
  clearError();
});

document.querySelectorAll('.level-btn').forEach((btn) => {
  btn.addEventListener('click', () => setLevel(btn.dataset.level));
});

speedSlider.addEventListener('input', (e) => setSpeed(e.target.value));

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => setSpeed(btn.dataset.speed));
});

document.querySelectorAll('.gender-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.genderFilter = tab.dataset.gender;
    document.querySelectorAll('.gender-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    renderVoices();
  });
});

document.querySelectorAll('.emotion-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.emotion = btn.dataset.emotion;
    document.querySelectorAll('.emotion-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

document.querySelectorAll('.engine-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.engine = tab.dataset.engine;
    document.querySelectorAll('.engine-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    elevenKeyBox.classList.toggle('hidden', state.engine !== 'elevenlabs' || state.elevenLabsConfigured);
    const list = getActiveVoiceList();
    if (list.length > 0 && !list.some((v) => v.id === state.selectedVoiceId)) {
      state.selectedVoiceId = list[0].id;
    }
    renderVoices();
  });
});

// Load saved ElevenLabs API key if user stored one locally
const savedElKey = localStorage.getItem('tts_eleven_key') || '';
if (elevenApiKeyInput && savedElKey) {
  elevenApiKeyInput.value = savedElKey;
}
if (elevenApiKeyInput) {
  elevenApiKeyInput.addEventListener('input', () => {
    localStorage.setItem('tts_eleven_key', elevenApiKeyInput.value.trim());
  });
}

btnGenerate.addEventListener('click', handleGenerate);
btnBrowserSpeak.addEventListener('click', handleBrowserSpeak);
btnStopAll.addEventListener('click', stopAllAudio);
btnStopPlayer.addEventListener('click', stopAllAudio);
btnVariantEnhanced.addEventListener('click', () => setAudioVariant('enhanced'));
btnVariantOriginal.addEventListener('click', () => setAudioVariant('original'));
audioPlayer.addEventListener('play', updateGlobalStopVisibility);
audioPlayer.addEventListener('pause', updateGlobalStopVisibility);
audioPlayer.addEventListener('ended', updateGlobalStopVisibility);

// Like Button with Floating Hearts
let likeCount = parseInt(localStorage.getItem('tts_like_count') || '0', 10);
likeCountEl.textContent = likeCount;

function spawnFloatingHearts(originBtn) {
  const rect = originBtn.getBoundingClientRect();
  const hearts = ['❤️', '💖', '💗', '💕', '💘'];
  for (let i = 0; i < 8; i++) {
    const el = document.createElement('span');
    el.className = 'floating-heart';
    el.textContent = hearts[i % hearts.length];
    const offsetX = (Math.random() - 0.5) * 60;
    const drift = (Math.random() - 0.5) * 80;
    const rot = (Math.random() - 0.5) * 40;
    el.style.left = `${rect.left + rect.width / 2 + offsetX}px`;
    el.style.top = `${rect.top + window.scrollY * 0}px`;
    el.style.setProperty('--drift', `${drift}px`);
    el.style.setProperty('--rot', `${rot}deg`);
    el.style.animationDelay = `${i * 0.05}s`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1600);
  }
}

btnLike.addEventListener('click', () => {
  likeCount++;
  localStorage.setItem('tts_like_count', String(likeCount));
  likeCountEl.textContent = likeCount;
  spawnFloatingHearts(btnLike);
});

// Initialize
async function init() {
  setLevel('B2');
  updateStats();
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    state.voices = data.voices || [];
    state.elevenLabsVoices = data.elevenLabsVoices || [];
    state.elevenLabsConfigured = Boolean(data.elevenLabsConfigured);
    renderVoices();
  } catch {
    showError('تعذر تحميل قائمة الأصوات من الخادم.');
  }
}

init();
