const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
require('dotenv').config({ override: true, quiet: true });
const express = require('express');
const multer = require('multer');
const { findTopic } = require('./public/topics.js');
const { guard, limit, isLocal } = require('./src/guard.js');
const { createSos } = require('./src/sos.js');
const ai = require('./src/ai.js');

const MAX_QUESTION = 1000;
const MAX_REMINDERS = 100;

// Express 4 doesn't catch errors in async handlers, and one of those stops the whole server.
const safely = (handler) => (req, res, next) => Promise.resolve(handler(req, res)).catch(next);

// Health questions are private, so errors are logged without what the person said.
function fail(res, where, error) {
  console.error(`${where}:`, error.message);
  res.status(502).json({ error: 'That service did not answer' });
}

function readQuestion(req, res, next) {
  const { question } = req.body || {};
  if (typeof question !== 'string' || !question.trim()) return res.status(400).json({ error: 'No question' });
  if (question.length > MAX_QUESTION) return res.status(400).json({ error: 'That question is too long' });
  req.question = question.trim();
  next();
}

function createApp({ host = '127.0.0.1', code = '', sos = createSos({}) } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(guard({ host, code }));
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  const askLimit = limit(20);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  let reminders = [];

  app.get('/api/health', (req, res) => {
    res.json({
      status: 'healthy',
      apis: {
        claude: Boolean(process.env.ANTHROPIC_API_KEY),
        deepgram: Boolean(process.env.DEEPGRAM_API_KEY),
        twilio: sos.ready,
      },
    });
  });

  app.post('/api/claude', readQuestion, askLimit, safely(async (req, res) => {
    const fixed = findTopic(req.question);
    if (fixed) return res.json({ answer: fixed, source: 'fixed' });
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'No Anthropic key' });
    try { res.json({ answer: await ai.answer(req.question), source: 'claude' }); }
    catch (e) { fail(res, 'Claude', e); }
  }));

  app.post('/api/claude/best', readQuestion, askLimit, safely(async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'No Anthropic key' });
    try { res.json({ answer: await ai.plan(req.question), source: 'claude' }); }
    catch (e) { fail(res, 'Claude', e); }
  }));

  app.post('/api/transcribe', askLimit, upload.single('audio'), safely(async (req, res) => {
    if (!process.env.DEEPGRAM_API_KEY) return res.status(503).json({ error: 'No Deepgram key' });
    if (!req.file) return res.status(400).json({ error: 'No audio' });
    const type = req.file.mimetype.split(';')[0].trim();
    try {
      const dg = await fetch('https://api.deepgram.com/v1/listen?smart_format=true&punctuate=true&model=nova-2', {
        method: 'POST',
        headers: {
          Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`,
          'Content-Type': type.startsWith('audio/') ? type : 'audio/webm',
        },
        body: req.file.buffer,
        signal: AbortSignal.timeout(20_000),
      });
      if (!dg.ok) throw new Error(`Deepgram answered ${dg.status}`);
      const data = await dg.json();
      res.json({ transcript: data.results?.channels?.[0]?.alternatives?.[0]?.transcript || '' });
    } catch (e) { fail(res, 'Deepgram', e); }
  }));

  app.post('/api/sos', safely(async (req, res) => {
    if (!sos.ready) return res.status(503).json({ error: 'SOS is not set up' });
    try { res.json({ status: await sos.press() }); }
    catch (e) { fail(res, 'Twilio', e); }
  }));

  app.get('/api/reminders', (req, res) => res.json({ items: reminders }));

  app.post('/api/reminders', (req, res) => {
    const { text, when } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'No text' });
    const item = {
      id: crypto.randomUUID(),
      text: text.trim().slice(0, 200),
      when: typeof when === 'string' ? when.slice(0, 40) : '',
    };
    reminders = [item, ...reminders].slice(0, MAX_REMINDERS);
    res.json({ item });
  });

  app.delete('/api/reminders/:id', (req, res) => {
    const left = reminders.filter((r) => r.id !== req.params.id);
    if (left.length === reminders.length) return res.status(404).json({ error: 'Not found' });
    reminders = left;
    res.json({ ok: true });
  });

  // Express only treats this as an error handler if it takes four arguments
  app.use((error, req, res, next) => {
    const status = error.status || (error instanceof multer.MulterError ? 400 : 500);
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Something broke' : 'Bad request' });
  });

  return app;
}

function start() {
  const { env } = process;
  const port = Number(env.PORT) || 3000;
  const host = env.HOST || '127.0.0.1';
  const code = isLocal(host) ? '' : crypto.randomBytes(9).toString('base64url');
  const client = env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN
    ? require('twilio')(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN)
    : null;
  const sos = createSos({ client, from: env.TWILIO_FROM, to: env.TWILIO_TO });

  createApp({ host, code, sos }).listen(port, host, () => {
    const networks = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal);
    const links = code ? networks.map((a) => `http://${a.address}:${port}/?code=${code}`) : [`http://localhost:${port}`];
    const set = (ready) => (ready ? 'ready' : 'no key');
    console.log(`SpaceMed is on ${links.join(' or ')}`);
    console.log(`  AI answers      ${set(env.ANTHROPIC_API_KEY)}`);
    console.log(`  speech to text  ${set(env.DEEPGRAM_API_KEY)}`);
    console.log(`  SOS texts       ${set(sos.ready)}`);
  });
}

if (require.main === module) start();

module.exports = { createApp };
