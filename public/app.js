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
  selectedVoiceId: 'en-US-AvaMultilingualNeural',
  genderFilter: 'all',
  level: 'B2',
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

function renderVoices() {
  const filtered = state.voices.filter((v) =>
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
    const sampleLine = `Hi, I am ${voice.name}. I speak clear American English with crisp pronunciation.`;
    const res = await fetch('/api/tts/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: sampleLine,
        voiceId: voice.id,
        speed: state.speed,
        level: state.level,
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
    const evtSource = new EventSource(`/api/tts/stream/${jobId}`);
    evtSource.onmessage = (event) => {
      const data = JSON.parse(event.data);
      onProgress(data);
      if (data.status === 'completed') {
        evtSource.close();
        resolve(data);
      } else if (data.status === 'error') {
        evtSource.close();
        reject(new Error(data.error || 'فشل تحويل النص إلى صوت'));
      }
    };
    evtSource.onerror = () => {
      evtSource.close();
      // Fallback polling once if SSE closes unexpectedly
      fetch(`/api/tts/status/${jobId}`)
        .then((r) => r.json())
        .then((d) => {
          if (d.status === 'completed') resolve(d);
          else reject(new Error(d.error || 'انقطع الاتصال أثناء التحويل'));
        })
        .catch(() => reject(new Error('انقطع الاتصال بالخادم')));
    };
  });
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
      }),
    });
    const startData = await res.json();
    if (!res.ok) throw new Error(startData.error || 'تعذر بدء التحويل');

    const finalData = await waitForJob(startData.jobId, (prog) => {
      synthBar.style.width = `${prog.progress}%`;
      synthPercent.textContent = `${prog.progress}%`;
      synthStatusText.textContent =
        prog.progress < 100
          ? `جاري توليد الصوت (الجزء ${prog.completedChunks} من ${prog.totalChunks})...`
          : 'تم دمج الصوت بنجاح!';
      synthMeta.textContent = `الصوت: ${startData.voice.name} (${startData.voice.gender === 'female' ? 'أنثى' : 'ذكر'}) • المستوى: ${state.level} • السرعة: ${state.speed.toFixed(2)}x`;
    });

    const sizeMB = (finalData.sizeBytes / (1024 * 1024)).toFixed(2);
    audioPlayer.src = finalData.audioUrl;
    audioPlayer.preservesPitch = true;
    audioPlayer.playbackRate = state.speed;
    btnDownload.href = `${finalData.audioUrl}?download=1`;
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

btnGenerate.addEventListener('click', handleGenerate);
btnBrowserSpeak.addEventListener('click', handleBrowserSpeak);
btnStopAll.addEventListener('click', stopAllAudio);
btnStopPlayer.addEventListener('click', stopAllAudio);
audioPlayer.addEventListener('play', updateGlobalStopVisibility);
audioPlayer.addEventListener('pause', updateGlobalStopVisibility);
audioPlayer.addEventListener('ended', updateGlobalStopVisibility);

// Initialize
async function init() {
  setLevel('B2');
  updateStats();
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    state.voices = data.voices || [];
    renderVoices();
  } catch {
    showError('تعذر تحميل قائمة الأصوات من الخادم.');
  }
}

init();
