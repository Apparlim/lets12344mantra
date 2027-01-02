// Run with: npm test
// No keys and no internet needed. Claude and Twilio are replaced by stand-ins.
process.env.DOTENV_CONFIG_PATH = '/dev/null';
for (const key of ['ANTHROPIC_API_KEY', 'DEEPGRAM_API_KEY', 'ANTHROPIC_MODEL']) delete process.env[key];

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../server.js');
const { createSos, MESSAGE } = require('../src/sos.js');
const { topics } = require('../public/topics.js');

const realFetch = globalThis.fetch;

async function start(t, options) {
  const server = createApp(options).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body, headers = {}) => realFetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual',
  });
  return { base, post, port: server.address().port };
}

function fakeTwilio({ failFirst = false } = {}) {
  const texts = [];
  let fail = failFirst;
  const client = {
    messages: {
      create: async (m) => {
        if (fail) { fail = false; throw new Error('no signal'); }
        texts.push(m);
      },
    },
  };
  return { texts, sos: createSos({ client, from: '+15550001', to: '+15550002' }) };
}

test('the five fixed topics are answered without the AI', async (t) => {
  const { post } = await start(t);
  for (const name of Object.keys(topics)) {
    const data = await (await post('/api/claude', { question: `What about ${name.toUpperCase()}?` })).json();
    assert.equal(data.source, 'fixed');
    assert.match(data.answer, /Not medical advice/);
  }
});

test('every fixed topic has a recording', () => {
  for (const name of Object.keys(topics)) {
    const file = path.join(__dirname, '../public/voice', `${name.replace(' ', '-')}.mp3`);
    assert.ok(fs.existsSync(file), `${file} is missing`);
  }
});

test('other questions go to the AI, which is told it is not a doctor', async (t) => {
  const { post } = await start(t);
  let sent;
  process.env.ANTHROPIC_API_KEY = 'not-a-real-key';
  globalThis.fetch = async (url, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: '• Rest the knee' }] }) };
  };
  t.after(() => { globalThis.fetch = realFetch; delete process.env.ANTHROPIC_API_KEY; });

  const data = await (await post('/api/claude', { question: 'My knee is swollen' })).json();
  assert.match(data.answer, /^• Rest the knee\n.*Not medical advice/);
  assert.equal(sent.messages[0].content, 'My knee is swollen');
  assert.match(sent.system, /not a human or a licensed doctor/);
  assert.match(sent.system, /911/);
});

test('a strange question gets a 400 and the server keeps running', async (t) => {
  const { base, post } = await start(t);
  for (const question of [undefined, '  ', { a: 1 }, ['x'], 7, 'x'.repeat(1001)]) {
    assert.equal((await post('/api/claude', { question })).status, 400);
    assert.equal((await post('/api/claude/best', { question })).status, 400);
  }
  const broken = await realFetch(`${base}/api/claude`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(broken.status, 400);
  assert.equal((await realFetch(`${base}/api/health`)).status, 200);
});

test('questions are limited, so nobody can run up the AI bill', async (t) => {
  const { post } = await start(t);
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push((await post('/api/claude', { question: 'fever' })).status);
  assert.deepEqual(codes, [...Array(20).fill(200), 429]);
});

test('a reminder can be added and removed', async (t) => {
  const { base, post } = await start(t);
  const { item } = await (await post('/api/reminders', { text: ' Take meds ', when: '2027-01-01T08:00' })).json();
  assert.equal(item.text, 'Take meds');
  assert.equal((await post('/api/reminders', { text: '' })).status, 400);
  const url = `${base}/api/reminders/${item.id}`;
  assert.equal((await realFetch(url, { method: 'DELETE' })).status, 200);
  assert.equal((await realFetch(url, { method: 'DELETE' })).status, 404);
});

test('SOS says so when it is not set up', async (t) => {
  const { post } = await start(t);
  assert.equal((await post('/api/sos', {})).status, 503);
});

test('the request cannot choose the number or the words of an SOS', async (t) => {
  const { texts, sos } = fakeTwilio();
  const { post } = await start(t, { sos });
  await post('/api/sos', { to: '+19005551234', type: 'call', message: '</Say><Dial>+19005551234</Dial>' });
  assert.deepEqual(texts, [{ to: '+15550002', from: '+15550001', body: MESSAGE }]);
});

test('pressing SOS several times sends one text', async (t) => {
  const { texts, sos } = fakeTwilio();
  const { post } = await start(t, { sos });
  const all = await Promise.all([post('/api/sos', {}), post('/api/sos', {})]);
  all.push(await post('/api/sos', {}));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.equal(texts.length, 1);
});

test('an SOS that failed can be sent again at once', async (t) => {
  const { texts, sos } = fakeTwilio({ failFirst: true });
  const { post } = await start(t, { sos });
  assert.equal((await post('/api/sos', {})).status, 502);
  assert.equal((await post('/api/sos', {})).status, 200);
  assert.equal(texts.length, 1);
});

test('another website cannot press SOS', async (t) => {
  const { texts, sos } = fakeTwilio();
  const { base, port, post } = await start(t, { sos });
  for (const origin of ['https://evil.example', 'null', `http://127.0.0.1:${port + 1}`]) {
    assert.equal((await post('/api/sos', {}, { Origin: origin })).status, 403);
  }
  assert.equal(texts.length, 0);
  assert.equal((await post('/api/sos', {}, { Origin: base })).status, 200);
});

test('a site that points its own name at this computer is refused', async (t) => {
  const { port } = await start(t);
  const status = (host) => new Promise((done) => {
    http.get({ host: '127.0.0.1', port, path: '/api/reminders', headers: { Host: host } }, (res) => { res.resume(); done(res.statusCode); });
  });
  assert.equal(await status('evil.example'), 403);
  assert.equal(await status(`localhost:${port}`), 200);
});

test('on the network, nothing opens without the code', async (t) => {
  const { texts, sos } = fakeTwilio();
  const { base, post } = await start(t, { host: '0.0.0.0', code: 'right-code', sos });
  assert.equal((await realFetch(base)).status, 401);
  assert.equal((await post('/api/sos', {})).status, 401);
  assert.equal((await realFetch(`${base}/?code=wrong`)).status, 401);

  const opened = await realFetch(`${base}/?code=right-code`, { redirect: 'manual' });
  const set = opened.headers.get('set-cookie');
  assert.match(set, /HttpOnly; SameSite=Strict/);
  assert.equal((await post('/api/sos', {}, { Cookie: set.split(';')[0] })).status, 200);
  assert.equal(texts.length, 1);
});
