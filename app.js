/* ليجي — مساعد صوتي بيسمع لوحده */
(() => {
  'use strict';

  const PROVIDERS = {
    groq: {
      label: 'Groq (مجاني)',
      base: 'https://api.groq.com/openai/v1',
      models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'allam-2-7b']
    },
    openrouter: {
      label: 'OpenRouter (احتياطي)',
      base: 'https://openrouter.ai/api/v1',
      models: ['google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-super-vl:free', 'z-ai/glm-5.3:free']
    }
  };

  const SYS = [
    'انت «ليجي»، مساعد صوتي مصري على تليفون صاحبه.',
    'اتكلم مصري عامي زي شاب من الجيزة، بكلام بسيط وطبيعي.',
    'الرد جملة أو جملتين بالكتير، لأنه بيتقرأ بصوت.',
    'ممنوع الفصحى وممنوع الأسلوب الرسمي.',
    'ممنوع إيموجي أو رموز أو ماركداون أو قوايم أو عناوين.',
    'لو السؤال مش واضح اسأل سؤال قصير واحد.',
    'لو مش عارف حاجة قول مش عارف، ومتخترعش.',
    'متقولش انك موديل أو ذكاء اصطناعي، ومتتكلمش عن نفسك كبرنامج.'
  ].join(' ');

  const CFG_KEY = 'lege.voice.cfg.v1';
  const HIST_KEY = 'lege.voice.hist.v1';
  const WAKE_WORDS = ['يا ليجي', 'ياليجي', 'ليجي', 'يليجي', 'يا ليجى', 'ليجى', 'ليجا'];

  const DEFAULTS = { provider: 'groq', model: 'openai/gpt-oss-120b', key: '', wake: true, voice: '', ack: false };

  const $ = (s) => document.querySelector(s);
  const orb = $('#orb'), labelEl = $('#label'), heardEl = $('#heard'), sayEl = $('#say');
  const sheet = $('#sheet'), keyIn = $('#key'), provSel = $('#provider'), modelSel = $('#model');
  const wakeIn = $('#wake'), noteEl = $('#note');
  const privacy = $('#privacy'), ackBtn = $('#ack'), stopBtn = $('#stop');

  let cfg = loadCfg();
  let hist = loadHist();
  let state = 'off';
  let rec = null;
  let want = false;
  let pending = '';
  let interim = '';
  let flushTimer = null;
  let restartTimer = null;
  let lastStart = 0;
  let rapidFails = 0;
  let wl = null;

  function loadCfg() {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); }
    catch (e) { return Object.assign({}, DEFAULTS); }
  }
  function saveCfg() { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) {} }
  function loadHist() {
    try { return (JSON.parse(localStorage.getItem(HIST_KEY) || '[]') || []).slice(-12); }
    catch (e) { return []; }
  }
  function saveHist() { try { localStorage.setItem(HIST_KEY, JSON.stringify(hist.slice(-12))); } catch (e) {} }

  const LABELS = { off: 'مقفول', listening: 'بسمعك…', thinking: 'بفكر…', speaking: 'بتكلم…' };

  function setState(s, msg) {
    state = s;
    orb.dataset.state = s;
    labelEl.textContent = (s === 'error') ? (msg || 'فيه مشكلة') : (LABELS[s] || '');
    if (s === 'listening') heardEl.textContent = cfg.wake ? 'قول «يا ليجي»' : '';
    if (s === 'off') { heardEl.textContent = ''; sayEl.classList.remove('on'); }
    stopBtn.hidden = (s === 'off');
  }

  function normalize(t) {
    return (t || '').toLowerCase()
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[^\u0600-\u06FFa-z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  // لو فيه كلمة السر، رجّع الكلام اللي بعدها. لو مفيش، رجّع null.
  function wakeSplit(text) {
    const words = text.split(/\s+/).filter(Boolean);
    const norm = words.map(normalize);
    for (let i = 0; i < norm.length; i++) {
      if (/^(يا)?(ليج|ليجي|ليجى|ليجا)$/.test(norm[i])) return words.slice(i + 1).join(' ').trim();
      if (norm[i] === 'يا' && norm[i + 1] && /^ليج/.test(norm[i + 1])) return words.slice(i + 2).join(' ').trim();
    }
    return null;
  }

  function cleanForSpeech(t) {
    return (t || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[*_`#>~|]/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function pickVoice() {
    if (!('speechSynthesis' in window)) return null;
    const vs = speechSynthesis.getVoices() || [];
    if (cfg.voice) {
      const chosen = vs.find((v) => v.voiceURI === cfg.voice);
      if (chosen) return chosen;
    }
    const ar = vs.filter((v) => /^ar/i.test(v.lang || ''));
    return ar.find((v) => /ar[-_]EG/i.test(v.lang)) || ar[0] || null;
  }

  function speak(text) {
    return new Promise((resolve) => {
      const t = cleanForSpeech(text);
      if (!t) return resolve();
      if (!('speechSynthesis' in window)) return setTimeout(resolve, 1400);
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(t);
        const v = pickVoice();
        if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = 'ar-EG'; }
        u.rate = 1.02; u.pitch = 1; u.volume = 1;
        u.onend = finish;
        u.onerror = finish;
        speechSynthesis.speak(u);
        setTimeout(finish, Math.min(30000, 2500 + t.length * 115));
      } catch (e) { finish(); }
    });
  }

  async function ask(text) {
    const p = PROVIDERS[cfg.provider] || PROVIDERS.groq;
    const url = p.base.replace(/\/+$/, '') + '/chat/completions';
    const messages = [{ role: 'system', content: SYS }]
      .concat(hist.slice(-8))
      .concat([{ role: 'user', content: text }]);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 22000);
    let r;
    try {
      r = await fetch(url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + cfg.key
        },
        body: JSON.stringify({
          model: cfg.model,
          messages: messages,
          temperature: 0.6,
          max_tokens: 220,
          top_p: 0.9
        })
      });
    } finally { clearTimeout(timer); }
    if (!r.ok) {
      let b = '';
      try { b = (await r.text()).slice(0, 160); } catch (e) {}
      throw new Error('HTTP ' + r.status + ' ' + b);
    }
    const j = await r.json();
    const out = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    return cleanForSpeech(out) || 'معلش، مخدتش رد.';
  }

  async function handle(text) {
    let phrase = text;
    if (cfg.wake) {
      const rest = wakeSplit(text);
      if (rest === null) { heardEl.textContent = ''; return; }
      phrase = rest;
      if (!phrase) {
        stopRec();
        setState('speaking');
        await speak('أيوه؟');
        if (want) { setState('listening'); startListening(); }
        return;
      }
    }
    stopRec();
    setState('thinking');
    heardEl.textContent = phrase;
    try {
      const reply = await ask(phrase);
      hist.push({ role: 'user', content: phrase }, { role: 'assistant', content: reply });
      saveHist();
      sayEl.textContent = reply;
      sayEl.classList.add('on');
      setState('speaking');
      await speak(reply);
      sayEl.classList.remove('on');
      if (want) { setState('listening'); startListening(); }
    } catch (err) {
      const msg = /HTTP 401|HTTP 403/.test(String(err)) ? 'المفتاح مش شغال' : 'مش عارف أوصل للموديل';
      setState('error', msg);
      await sleep(2200);
      if (want) { setState('listening'); startListening(); }
    }
  }

  function flush() {
    clearTimeout(flushTimer);
    flushTimer = null;
    const text = (pending + ' ' + interim).replace(/\s+/g, ' ').trim();
    pending = ''; interim = '';
    if (!text) return;
    handle(text);
  }

  function onResult(e) {
    let finalTxt = '', interTxt = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const txt = (r[0] && r[0].transcript) || '';
      if (r.isFinal) finalTxt += txt; else interTxt += txt;
    }
    if (finalTxt) pending += finalTxt + ' ';
    interim = interTxt;
    const shown = (pending + interim).trim();
    if (shown) heardEl.textContent = shown.slice(-90);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, finalTxt ? 260 : 1150);
  }

  function onError(e) {
    const err = (e && e.error) || '';
    if (err === 'not-allowed' || err === 'service-not-allowed') {
      want = false;
      setState('error', 'المايك مقفول — افتح صلاحية المايك');
      return;
    }
    // no-speech / aborted / network: نكمل عادي، onend هو اللي هيعيد التشغيل
  }

  function onEnd() {
    rec = null;
    if (pending || interim) flush();
    if (!want || state !== 'listening') return;
    const quick = (Date.now() - lastStart) < 1500;
    rapidFails = quick ? Math.min(rapidFails + 1, 6) : 0;
    scheduleRestart(rapidFails ? Math.min(5000, 700 * rapidFails) : 550);
  }

  function scheduleRestart(delay) {
    if (restartTimer) return;
    restartTimer = setTimeout(() => { restartTimer = null; if (want && state === 'listening') startListening(); }, delay || 550);
  }

  function stopRec() {
    clearTimeout(flushTimer); flushTimer = null;
    pending = ''; interim = '';
    if (rec) {
      try {
        rec.onresult = null; rec.onerror = null; rec.onend = null;
        rec.abort();
      } catch (e) {}
      rec = null;
    }
  }

  function startListening() {
    if (!cfg.key) { openSheet(true); return; }
    want = true;
    keepAwake();
    if (!('SpeechRecognition' in window) && !('webkitSpeechRecognition' in window)) {
      want = false;
      setState('error', 'المتصفح ده مش بيدعم السماع — افتح من كروم');
      return;
    }
    if (rec) { try { rec.start(); } catch (e) {} return; }
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    rec = new R();
    rec.lang = 'ar-EG';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = onResult;
    rec.onerror = onError;
    rec.onend = onEnd;
    try {
      rec.start();
      lastStart = Date.now();
      setState('listening');
    } catch (e) {
      rec = null;
      setTimeout(() => { if (want && state === 'listening') startListening(); }, 700);
    }
  }

  function stopAll() {
    want = false;
    stopRec();
    if ('speechSynthesis' in window) { try { speechSynthesis.cancel(); } catch (e) {} }
    if (wl) { try { wl.release(); } catch (e) {} wl = null; }
    setState('off');
  }

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !wl) {
        wl = await navigator.wakeLock.request('screen');
        wl.addEventListener('release', () => { wl = null; });
      }
    } catch (e) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && want && state === 'listening') {
      keepAwake();
      if (!rec) startListening();
    }
  });

  orb.addEventListener('click', () => {
    if (state === 'off' || state === 'error') {
      // فك قفل الصوت من أول لمسة
      try { speechSynthesis.getVoices(); } catch (e) {}
      maybeStart();
    } else {
      stopAll();
    }
  });

  stopBtn.addEventListener('click', () => stopAll());

  function maybeStart() {
    if (!cfg.ack) { privacy.classList.add('open'); return; }
    if (!cfg.key) { openSheet(true); return; }
    startListening();
  }

  /* ---------- الإعدادات ---------- */

  function fillProviders() {
    provSel.innerHTML = '';
    Object.keys(PROVIDERS).forEach((k) => {
      const o = document.createElement('option');
      o.value = k; o.textContent = PROVIDERS[k].label;
      provSel.appendChild(o);
    });
    provSel.value = cfg.provider;
    fillModels();
  }

  function fillModels() {
    const p = PROVIDERS[provSel.value] || PROVIDERS.groq;
    modelSel.innerHTML = '';
    p.models.forEach((m) => {
      const o = document.createElement('option');
      o.value = m; o.textContent = m;
      modelSel.appendChild(o);
    });
    if (!p.models.includes(cfg.model)) cfg.model = p.models[0];
    modelSel.value = cfg.model;
  }

  function openSheet(first) {
    keyIn.value = cfg.key;
    wakeIn.checked = !!cfg.wake;
    fillProviders();
    const hasArabic = !!pickVoice();
    const keyNote = 'المفتاح بيتحفظ في المتصفح على التليفون، و بيتبعت لـ Groq مع كل طلب عشان يعرف إنه انت. مش موجود جوه الموقع نفسه.';
    noteEl.innerHTML = first
      ? 'حط المفتاح مرة واحدة و دوس حفظ. ' + keyNote
      : (hasArabic
        ? keyNote
        : '<span class="err">مفيش صوت عربي متسطّب على التلفون. الرد هيظهر مكتوب بس.</span>');
    sheet.classList.add('open');
  }

  function closeSheet() { sheet.classList.remove('open'); }

  provSel.addEventListener('change', () => { cfg.provider = provSel.value; fillModels(); });
  modelSel.addEventListener('change', () => { cfg.model = modelSel.value; });

  $('#save').addEventListener('click', () => {
    cfg.key = keyIn.value.trim();
    cfg.wake = wakeIn.checked;
    cfg.provider = provSel.value;
    cfg.model = modelSel.value;
    saveCfg();
    closeSheet();
    if (cfg.key) { setState('off'); startListening(); }
  });

  $('#testVoice').addEventListener('click', () => {
    const v = pickVoice();
    if (!v) { noteEl.innerHTML = '<span class="err">مفيش صوت عربي على التلفون.</span>'; return; }
    speak('أهلا يا يوسف، أنا ليجي. جرب تقول يا ليجي و اسألني أي حاجة.');
  });

  $('#clearChat').addEventListener('click', () => {
    hist = []; saveHist();
    noteEl.textContent = 'اتمسحت المحادثة.';
  });

  ackBtn.addEventListener('click', () => {
    cfg.ack = true; saveCfg();
    privacy.classList.remove('open');
    if (!cfg.key) openSheet(true);
    else startListening();
  });

  $('#delKey').addEventListener('click', () => {
    if (!confirm('متأكد إنك عايز تمسح المفتاح من التليفون؟ هتحتاج تحطه تاني عشان أرد عليك.')) return;
    cfg.key = '';
    saveCfg();
    stopAll();
    keyIn.value = '';
    noteEl.textContent = 'اتمسح المفتاح من التليفون.';
  });

  $('#gear').addEventListener('click', () => openSheet(false));

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  // أول تشغيل
  setState('off');
  if (!cfg.ack) setTimeout(() => privacy.classList.add('open'), 500);
  else if (!cfg.key) setTimeout(() => openSheet(true), 600);

  // الأصوات بتتحمّل بعد شوية على أندرويد، فبنستنى قبل ما نقول مفيش صوت عربي
  function checkVoice() {
    if (!pickVoice() && cfg.key) heardEl.textContent = 'مفيش صوت عربي على التلفون — هرد مكتوب';
  }
  if ('speechSynthesis' in window) {
    speechSynthesis.addEventListener('voiceschanged', checkVoice);
    setTimeout(checkVoice, 2500);
  }
})();
