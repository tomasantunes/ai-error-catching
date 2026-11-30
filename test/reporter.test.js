'use strict';

// Usa um servidor HTTP real e dependências simuladas: não requer pacotes instalados.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const createErrorReporter = require('../src');
const { analyzeError } = require('../src/ai');
const { redactText, redactObject, redactUrl } = require('../src/redact');
const { pageTarget, parseCookies, resolveUrl } = require('../src/screenshot');

async function run({ path = '/erro', headers = {}, options = {}, error, respond, before } = {}) {
  const mails = [];
  const shots = [];
  const logs = [];
  const reporter = createErrorReporter({
    baseUrl: 'http://app.test',
    analyze: async () => 'Verificar <null>',
    mailer: { send: async (m) => mails.push(m) },
    screenshotter: { capture: async (s) => (shots.push(s), Buffer.from('png')) },
    logger: { error: (...a) => logs.push(a.join(' ')) },
    ...options,
  });
  const server = http.createServer((req, res) => {
    req.originalUrl = req.url;
    req.route = { path: '/erro' };
    before?.(req, res);
    reporter.errorHandler(error ?? new Error('falhou <b>'), req, res, () => {
      if (respond) return respond(res);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/html');
      res.write('<h1>');
      res.end('Olá</h1>');
    });
  });
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}${path}`;
  const body = await new Promise((resolve) => {
    http
      .get(url, { headers: { accept: 'text/html', connection: 'close', ...headers } }, (res) => {
        let text = '';
        res.on('data', (d) => (text += d));
        res.on('end', () => resolve(text));
        res.on('error', () => resolve(text));
      })
      .on('error', () => resolve(null));
  });
  await new Promise((r) => server.close(r));
  await new Promise((r) => setImmediate(r));
  await reporter.flush();
  return { mails, shots, logs, body };
}

test('envia um email com erro, análise e screenshot da resposta', async () => {
  const { mails, shots, body } = await run({ headers: { cookie: 'sid=1' } });
  assert.equal(body, '<h1>Olá</h1>');
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /falhou/);
  assert.match(mails[0].text, /Verificar/);
  assert.ok(!mails[0].html.includes('<null>'));
  assert.equal(mails[0].attachments.length, 1);
  assert.equal(shots[0].url, 'http://app.test/erro');
  assert.equal(shots[0].response.body.toString(), '<h1>Olá</h1>');
  assert.equal(shots[0].cookie, 'sid=1');
});

test('o email segue mesmo que a IA e o screenshot falhem', async () => {
  const fail = async () => {
    throw new Error('indisponivel');
  };
  const { mails } = await run({ options: { analyze: fail, screenshotter: { capture: fail } } });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].attachments.length, 0);
});

test('falha de SMTP não afeta a resposta', async () => {
  const send = async () => {
    throw new Error('smtp');
  };
  const { body, logs } = await run({ options: { mailer: { send } } });
  assert.equal(body, '<h1>Olá</h1>');
  assert.match(logs.join(), /smtp/);
});

test('num fetch fotografa a página do Referer; sem página não fotografa', async () => {
  const fetchHeaders = { 'sec-fetch-dest': 'empty', referer: 'http://app.test/lista?p=2' };
  const a = await run({ headers: fetchHeaders });
  assert.equal(a.shots[0].url, 'http://app.test/lista?p=2');
  assert.equal(a.shots[0].response, undefined);
  const b = await run({ headers: { 'sec-fetch-dest': 'empty', referer: 'http://mau.test/' } });
  assert.equal(b.shots.length, 0);
  assert.equal(b.mails.length, 1);
});

test('resposta já iniciada: envia email sem repetir o pedido', async () => {
  const { mails, shots } = await run({
    before: (req, res) => res.write('x'),
    respond: (res) => res.destroy(),
  });
  assert.equal(mails.length, 1);
  assert.equal(shots.length, 0);
});

test('o pedido do próprio screenshot não gera email; um token falso gera', async () => {
  process.env.ERROR_REPORTER_SECRET = 'segredo';
  try {
    const h = 'x-error-reporter-screenshot';
    assert.equal((await run({ headers: { [h]: 'segredo' } })).mails.length, 0);
    assert.equal((await run({ headers: { [h]: 'outro' } })).mails.length, 1);
  } finally {
    delete process.env.ERROR_REPORTER_SECRET;
  }
});

test('aceita valores lançados que não são Error e respeita o filtro', async () => {
  assert.match((await run({ error: 'texto' })).mails[0].text, /texto/);
  assert.equal((await run({ options: { filter: () => false } })).mails.length, 0);
});

test('asyncHandler encaminha exceções síncronas e assíncronas', async () => {
  const sync = () => {
    throw new Error('a');
  };
  for (const fn of [sync, async () => sync()]) {
    const err = await new Promise((next) => createErrorReporter.asyncHandler(fn)({}, {}, next));
    assert.equal(err.message, 'a');
  }
});

test('remove dados sensíveis', () => {
  const text = redactText('mongodb://u:pw123@host Bearer abc.def password=xyz');
  assert.ok(!/pw123|abc|xyz/.test(text));
  assert.ok(!redactText('{"password":"olá mundo"}').includes('mundo'));
  assert.ok(!JSON.stringify(redactObject({ a: { password: 'xyz' } })).includes('xyz'));
  assert.ok(!redactUrl('/a?token=xyz&b=1').includes('xyz'));
});

test('o destino do screenshot não sai de baseUrl', () => {
  for (const path of ['//mau.test/x', '/\\mau.test', 'http://mau.test/']) {
    assert.equal(new URL(resolveUrl('http://app.test', path)).host, 'app.test');
  }
  const req = { headers: { accept: 'text/html' }, originalUrl: '//mau.test/' };
  assert.equal(new URL(pageTarget(req, 'http://app.test').url).host, 'app.test');
  assert.equal(parseCookies('a=1=2; b=3', 'http://app.test/')[0].value, '1=2');
});

test('OpenAI: lê a resposta e não envia corpo nem URL', async () => {
  let sent;
  const fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    const content = [{ type: 'output_text', text: 'ok' }];
    return { ok: true, json: async () => ({ output: [{ type: 'message', content }] }) };
  };
  const report = { message: 'm', body: 'PRIVADO', url: '/PRIVADO' };
  const options = { apiKey: 'k', model: 'x', timeoutMs: 1000, fetch };
  assert.equal(await analyzeError(report, options), 'ok');
  assert.ok(!sent.input.includes('PRIVADO'));
  await assert.rejects(analyzeError(report, { ...options, apiKey: '' }), /OPENAI_API_KEY/);
});
