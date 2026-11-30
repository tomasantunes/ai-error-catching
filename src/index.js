'use strict';

const crypto = require('node:crypto');
const { analyzeError } = require('./ai');
const { buildMessage, createMailer } = require('./mailer');
const { redactObject, redactText, redactUrl, truncate } = require('./redact');
const { GUARD_HEADER, captureResponse, createScreenshotter, pageTarget } = require('./screenshot');

function buildReport(err, req) {
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : safeJson(err));
  const routePath = req.route?.path;
  return {
    date: new Date().toISOString(),
    name: e.name,
    message: truncate(redactText(e.message), 2000),
    code: e.code,
    status: e.status || e.statusCode || 500,
    stack: truncate(redactText(e.stack), 8000),
    cause: e.cause ? truncate(redactText(e.cause.stack || e.cause), 2000) : undefined,
    method: req.method,
    // Padrão da rota (ex.: /users/:id), sem os valores dos parâmetros.
    route: routePath ? String(routePath) : '(sem rota associada)',
    url: redactUrl(req.originalUrl),
    ip: req.ip,
    userAgent: req.headers['user-agent'],
    body: req.body === undefined ? undefined : truncate(safeJson(redactObject(req.body)), 4000),
  };
}

function safeJson(value) {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return '[não serializável]';
  }
}

function createErrorReporter(options = {}) {
  const env = process.env;
  const config = {
    openaiApiKey: env.OPENAI_API_KEY,
    openaiModel: env.OPENAI_MODEL || 'gpt-4.1-mini',
    aiTimeoutMs: 60000,
    baseUrl: env.APP_BASE_URL || `http://localhost:${env.PORT || 3000}`,
    screenshotTimeoutMs: 15000,
    allowedOrigins: [],
    launchOptions: {},
    concurrency: 2,
    maxQueue: 100,
    filter: () => true,
    logger: console,
    ...options,
    smtp: {
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
      from: env.ERROR_EMAIL_FROM,
      to: env.ERROR_EMAIL_TO,
      ...options.smtp,
    },
  };
  const guardToken = env.ERROR_REPORTER_SECRET || crypto.randomBytes(32).toString('hex');
  const mailer = config.mailer || createMailer(config.smtp);
  const screenshotter =
    config.screenshotter ||
    createScreenshotter({
      guardToken,
      timeoutMs: config.screenshotTimeoutMs,
      allowedOrigins: config.allowedOrigins,
      launchOptions: config.launchOptions,
    });
  const analyze =
    config.analyze ||
    ((report) =>
      analyzeError(report, {
        apiKey: config.openaiApiKey,
        model: config.openaiModel,
        timeoutMs: config.aiTimeoutMs,
      }));

  const log = (text, err) =>
    config.logger.error(`[express-ai-error-reporter] ${text}`, redactText(err?.message || ''));

  const queue = [];
  let active = 0;
  let idleWaiters = [];

  function enqueue(job) {
    if (queue.length >= config.maxQueue) {
      log('Fila cheia: o email deste erro não será enviado:', { message: job.report.message });
      return;
    }
    queue.push(job);
    drain();
  }

  function drain() {
    while (active < config.concurrency && queue.length) {
      active++;
      processJob(queue.shift())
        .catch((err) => log('Falha ao enviar o email do erro:', err))
        .finally(() => {
          active--;
          drain();
        });
    }
    if (!active && !queue.length) {
      idleWaiters.forEach((resolve) => resolve());
      idleWaiters = [];
    }
  }

  // A análise e o screenshot são independentes: se um falhar, o email segue na mesma.
  async function processJob({ report, target, response, cookie }) {
    const failed = (err) => ({ error: redactText(err?.message || err) });
    const [analysis, screenshot] = await Promise.all([
      Promise.resolve()
        .then(() => analyze(report))
        .then((text) => ({ text }), failed),
      target
        ? Promise.resolve()
            .then(() => screenshotter.capture({ url: target.url, response, cookie }))
            .then((image) => ({ image }), failed)
        : { error: 'sem página associada ao pedido ou sem resposta de erro capturável' },
    ]);
    await mailer.send(buildMessage(report, analysis, screenshot));
  }

  function isOwnScreenshot(req) {
    const hash = (v) => crypto.createHash('sha256').update(String(v || '')).digest();
    return crypto.timingSafeEqual(hash(req.headers[GUARD_HEADER]), hash(guardToken));
  }

  // Os 4 argumentos são obrigatórios para o Express o tratar como error handler.
  function errorHandler(err, req, res, next) {
    try {
      if (!isOwnScreenshot(req) && config.filter(err, req)) schedule(err, req, res);
    } catch (reporterError) {
      log('Falha ao preparar o relatório:', reporterError);
    }
    next(err);
  }

  function schedule(err, req, res) {
    const report = buildReport(err, req);
    let target = null;
    try {
      target = pageTarget(req, config.baseUrl);
    } catch (urlError) {
      log('Não foi possível determinar a página:', urlError);
    }
    const job = { report, target, cookie: req.headers.cookie };
    // Se a resposta já tinha começado, não há página de erro completa para capturar.
    const getResponse = target?.useResponse && !res.headersSent ? captureResponse(res) : null;
    let done = false;
    const submit = () => {
      if (done) return;
      done = true;
      if (target?.useResponse) {
        job.response = getResponse?.();
        if (!job.response) job.target = null; // nunca repetir o pedido que falhou
      }
      enqueue(job);
    };
    if (res.destroyed || res.writableFinished) submit();
    else {
      res.once('finish', submit);
      res.once('close', submit);
    }
  }

  // Espera que os relatórios pendentes sejam processados.
  const flush = () =>
    !active && !queue.length
      ? Promise.resolve()
      : new Promise((resolve) => idleWaiters.push(resolve));

  return {
    errorHandler,
    flush,
    async close() {
      await flush();
      await screenshotter.close?.();
      await mailer.close?.();
    },
  };
}

// Só é necessário no Express 4, que não apanha rejeições de rotas async.
const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve()
    .then(() => fn(req, res, next))
    .catch(next);

module.exports = createErrorReporter;
module.exports.createErrorReporter = createErrorReporter;
module.exports.asyncHandler = asyncHandler;
