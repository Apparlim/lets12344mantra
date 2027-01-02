// Buttons, microphone and answers. The drawing lives in scene.js.
const $ = (id) => document.getElementById(id);
const scene = window.SpaceMedScene;
const { findTopic, topicName, topics } = window.SpaceMedTopics;

let server = null;        // what /api/health said, or null when there is no server (the online demo)
let lastQuestion = '';
let voiceOn = true;
let asking = 0;           // goes up with each question, so a slow old answer can't replace a new one
const log = [];
let localReminders = [];  // only used when there is no server

function setState(state, status = '') {
  document.body.dataset.state = state;
  scene.mode = state;
  $('status').textContent = status;
  $('listenLabel').textContent = { listening: 'Stop', thinking: 'Thinking' }[state] || (lastQuestion ? 'Ask again' : 'Listen');
}

function showQuestion(text) {
  $('question').textContent = text;
  $('question').classList.toggle('long', text.length > 46);
}

function showAnswer(text) {
  const lines = text.split('\n').map((l) => l.replace(/^[•\-*]\s*/, '').trim()).filter((l) => l && !l.startsWith('⚠️'));
  $('answer').replaceChildren(...lines.map((line, i) => {
    const li = document.createElement('li');
    li.textContent = line;
    li.style.setProperty('--i', i);
    if (i === lines.length - 1 && line.endsWith('?')) li.className = 'ask-back';
    return li;
  }));
  setState('answer');
  return lines;
}

async function api(path, options = {}) {
  if (options.json) {
    options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.json) };
  }
  const res = await fetch('api/' + path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* Asking */

async function ask(question, spoken = false) {
  const text = question.trim();
  if (!text) return;
  const turn = ++asking;
  hush();
  lastQuestion = text;
  showQuestion(text);
  note('You', text);
  setState('thinking');

  let answer = findTopic(text);
  if (!answer) {
    if (!server?.apis?.claude) {
      answer = `Without the AI I know five topics: ${Object.keys(topics).join(', ')}.\n`
        + (server ? 'Add an Anthropic key to .env for everything else.' : 'This is the online demo. The full version runs on your own computer.');
    } else {
      try { answer = (await api('claude', { json: { question: text } })).answer; }
      catch { answer = "I couldn't reach the server.\nCheck that it's still running, then ask again."; }
    }
  }
  if (turn !== asking) return;
  const lines = showAnswer(answer);
  note('SpaceMed', lines.join(' '));
  say(lines, spoken, topicName(text)?.replace(' ', '-'));
}

async function best() {
  if (!lastQuestion) { setState('idle', 'Ask something first, then press Best for a short plan.'); return; }
  if (!server?.apis?.claude) { setState('answer', 'Best needs the server and an Anthropic key.'); return; }
  const turn = ++asking;
  hush();
  setState('thinking');
  try {
    const { answer } = await api('claude/best', { json: { question: lastQuestion } });
    if (turn !== asking) return;
    const lines = showAnswer(answer);
    note('Best plan', lines.join(' '));
    say(lines);
  } catch {
    if (turn === asking) setState('answer', "I couldn't get a plan. Try again in a moment.");
  }
}

/* Speaking */

// The fixed answers are recordings (see tools/make_voice.py), so they sound the same
// everywhere. Anything else uses the calmest woman's voice this browser has.
const VOICES = ['Aria Online', 'Jenny Online', 'Ava', 'Samantha', 'Google UK English Female', 'Google US English', 'Zira', 'Aria', 'Jenny', 'Karen', 'Moira', 'Female'];
let clip = null;
let speaking = 0;         // goes up whenever speech stops or starts, so an old one can't carry on

function hush() {
  speaking++;
  clip?.pause();
  clip = null;
  window.speechSynthesis?.cancel();
}

function pickVoice() {
  const english = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
  for (const name of VOICES) {
    const found = english.find((v) => v.name.includes(name));
    if (found) return found;
  }
  return null;
}

function say(lines, listenAfter = false, recording = null) {
  hush();
  if (!voiceOn) return;
  const mine = speaking;
  // A spoken question keeps the conversation going without touching anything
  const done = () => { if (listenAfter && mine === speaking && document.body.dataset.state === 'answer') listen(); };
  if (!recording) { sayWithBrowser(lines, done); return; }
  clip = new Audio(`voice/${recording}.mp3`);
  clip.onended = done;
  clip.play().catch(() => { if (mine === speaking) sayWithBrowser(lines, done); });
}

// One line at a time leaves a breath between them, and Chrome cuts long speeches off
function sayWithBrowser(lines, done) {
  if (!window.speechSynthesis) return;
  const voice = pickVoice();
  lines.forEach((line, i) => {
    const speech = new SpeechSynthesisUtterance(line);
    speech.lang = voice?.lang || 'en-US';
    if (voice) speech.voice = voice;
    speech.rate = 0.9;
    if (i === lines.length - 1) speech.onend = done;
    speechSynthesis.speak(speech);
  });
}

window.speechSynthesis?.getVoices(); // some browsers only load the list once asked

/* Listening */

let stopListening = null;

function listen() {
  hush();
  if (stopListening) { stopListening(); return; }
  if (document.body.dataset.state === 'thinking') return;
  if (server?.apis?.deepgram) recordForServer();
  else if (window.SpeechRecognition || window.webkitSpeechRecognition) listenInBrowser();
  else { openType(true); setState('idle', "This browser can't listen. You can type instead."); }
}

const micProblem = (e) => (/NotAllowed|not-allowed|Permission/i.test(e?.name || e) ? 'The microphone is blocked. Allow it for this page, or type instead.'
  : /NotFound|audio-capture/i.test(e?.name || e) ? "I can't find a microphone. You can type instead."
  : "I couldn't hear that. Try again, or type instead.");

// Follows how loud the room is. Calls quiet() after three seconds of silence.
function meter(stream, quiet) {
  const audio = new AudioContext();
  const ear = audio.createAnalyser();
  ear.fftSize = 1024;
  audio.createMediaStreamSource(stream).connect(ear);
  const wave = new Float32Array(ear.fftSize);
  let lastLoud = Date.now();
  const timer = setInterval(() => {
    ear.getFloatTimeDomainData(wave);
    const loud = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
    scene.level = Math.min(1, loud * 7);
    if (loud > 0.012) lastLoud = Date.now();
    else if (Date.now() - lastLoud > 3000) quiet();
  }, 50);
  return () => { clearInterval(timer); audio.close(); scene.level = 0; };
}

async function recordForServer() {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { setState(lastQuestion ? 'answer' : 'idle', micProblem(e)); return; }

  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
  const recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  const parts = [];
  const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
  const closeMeter = meter(stream, stop);
  const limit = setTimeout(stop, 20000);
  stopListening = stop;
  recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  recorder.onstop = async () => {
    clearTimeout(limit); closeMeter(); stopListening = null;
    stream.getTracks().forEach((t) => t.stop());
    setState('thinking');
    try {
      const form = new FormData();
      form.append('audio', new Blob(parts, { type: recorder.mimeType }), 'speech');
      const { transcript } = await api('transcribe', { method: 'POST', body: form });
      if (transcript) ask(transcript, true);
      else { showQuestion("I didn't catch that."); setState('idle'); }
    } catch { showQuestion("I didn't catch that."); setState('idle', "The server couldn't turn that into text. Try again, or type instead."); }
  };
  recorder.start(250);
  showQuestion("I'm listening.");
  setState('listening');
}

// Without a server the browser's own speech recognition does the job, where it exists
function listenInBrowser() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const ear = new Recognition();
  let heard = '', problem = null;
  ear.lang = 'en-US';
  ear.interimResults = true;
  ear.onresult = (e) => {
    heard = [...e.results].map((r) => r[0].transcript).join('');
    showQuestion(heard);
    scene.level = 0.35 + Math.random() * 0.4;
  };
  ear.onerror = (e) => { problem = e.error; };
  ear.onend = () => {
    stopListening = null; scene.level = 0;
    if (heard) ask(heard, true);
    else {
      showQuestion(lastQuestion || 'Tell me what hurts.');
      setState('idle', problem === 'aborted' ? '' : micProblem(problem || ''));
    }
  };
  stopListening = () => ear.stop();
  showQuestion("I'm listening.");
  setState('listening');
  try { ear.start(); } catch (e) { stopListening = null; setState('idle', micProblem(e)); }
}

/* Typing */

function openType(open) {
  $('ask').hidden = !open;
  $('typeButton').setAttribute('aria-expanded', open);
  if (open) { openCard(false); $('askText').focus(); }
}

/* Reminders and log */

function note(who, text) {
  log.unshift({ who, text, at: new Date() });
  drawLog();
}

function row(text, small) {
  const li = document.createElement('li');
  const body = document.createElement('div');
  body.textContent = text;
  if (small) { const s = document.createElement('small'); s.textContent = small; body.append(s); }
  li.append(body);
  return li;
}

function drawLog() {
  const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('log').replaceChildren(...(log.length ? log.map((l) => row(l.text, `${l.who}, ${time(l.at)}`)) : [row('Nothing asked yet.')]));
}

async function drawReminders() {
  let items = localReminders;
  if (server) { try { items = (await api('reminders')).items; } catch { items = []; } }
  $('reminders').replaceChildren(...(items.length ? items.map((r) => {
    const when = r.when ? new Date(r.when).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const li = row(r.text, when);
    li.className = 'row';
    const done = document.createElement('button');
    done.type = 'button'; done.className = 'done';
    done.setAttribute('aria-label', `Done: ${r.text}`);
    done.onclick = async () => {
      if (server) await api(`reminders/${r.id}`, { method: 'DELETE' }).catch(() => {});
      else localReminders = localReminders.filter((x) => x !== r);
      drawReminders();
    };
    li.prepend(done);
    return li;
  }) : [row('Nothing yet. They disappear when SpaceMed closes.')]));
}

function openCard(open) {
  $('card').hidden = !open;
  $('listButton').setAttribute('aria-expanded', open);
  if (open) { openType(false); drawReminders(); drawLog(); }
}

$('reminderForm').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('reminderText').value.trim(), when = $('reminderWhen').value;
  if (!text) { $('reminderText').focus(); return; }
  if (server) await api('reminders', { json: { text, when } }).catch(() => {});
  else localReminders.unshift({ text, when });
  e.target.reset();
  drawReminders();
};

/* SOS: the first press lifts the cover, the second one sends */

let coverTimer;
function openCover(open) {
  clearTimeout(coverTimer);
  $('sos').classList.toggle('open', open);
  $('sosCover').setAttribute('aria-expanded', open);
  $('sosCover').setAttribute('aria-label', open ? 'SOS. Close the cover' : 'SOS. Lift the cover');
  $('sosButton').tabIndex = open ? 0 : -1;
  if (open) { $('sosButton').focus(); coverTimer = setTimeout(() => openCover(false), 8000); }
}

async function sendHelp() {
  openCover(false);
  asking++;
  hush();
  lastQuestion = lastQuestion || 'SOS';
  if (!server?.apis?.twilio) {
    showQuestion('SOS is not connected here.');
    say(showAnswer('Nobody was contacted.\nIf you need help now, call 911 or your local emergency number.'), false, 'sos-not-connected');
    return;
  }
  showQuestion('Sending SOS');
  setState('thinking');
  try {
    await api('sos', { json: {} });
    showQuestion('SOS sent.');
    showAnswer('Your contact has been messaged.\nIf you are in danger, call 911 as well.');
    note('SOS', 'Message sent');
  } catch {
    showQuestion('SOS did not go through.');
    showAnswer('The text may not have gone out.\nCall 911 or your local emergency number now.');
    note('SOS', 'Failed to send');
  }
}

/* Wiring */

$('listen').onclick = listen;
$('try').onclick = (e) => { if (e.target.dataset.ask) ask(e.target.dataset.ask); };
$('typeButton').onclick = () => openType($('ask').hidden);
$('ask').onsubmit = (e) => { e.preventDefault(); const q = $('askText').value; $('askText').value = ''; if (q.trim()) { openType(false); ask(q); } };
$('bestButton').onclick = best;
$('listButton').onclick = () => openCard($('card').hidden);
$('cardClose').onclick = () => { openCard(false); $('listButton').focus(); };
$('voiceButton').onclick = () => {
  voiceOn = !voiceOn;
  if (!voiceOn) hush();
  $('voiceButton').setAttribute('aria-pressed', voiceOn);
  $('voiceButton').textContent = voiceOn ? 'Voice on' : 'Voice off';
};
$('sosCover').onclick = () => openCover(!$('sos').classList.contains('open'));
$('sosButton').onclick = sendHelp;
addEventListener('keydown', (e) => { if (e.key === 'Escape') { openCard(false); openType(false); openCover(false); } });

api('health').then((health) => { if (health.apis) server = health; }).catch(() => {});
