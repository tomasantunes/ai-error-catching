'use strict';

const { splitOnce } = require('./redact');

const GUARD_HEADER = 'x-error-reporter-screenshot';
const MAX_CAPTURE = 2 * 1024 * 1024;

// O destino fica sempre em baseUrl: só o caminho e a query vêm do pedido (evita SSRF).
function resolveUrl(baseUrl, pathAndQuery) {
  const url = new URL(baseUrl);
  const [path, query] = splitOnce(pathAndQuery, '?');
  url.pathname = path;
  url.search = query || '';
  url.hash = '';
  return url.href;
}

function pageTarget(req, baseUrl) {
  const dest = req.headers['sec-fetch-dest'];
  const isNavigation = dest
    ? dest === 'document' || dest === 'iframe'
    : /text\/html/.test(req.headers.accept || '') && !req.headers['x-requested-with'];
  if (isNavigation) {
    return { url: resolveUrl(baseUrl, req.originalUrl), useResponse: true };
  }
  // Pedido fetch/XHR: a página atual é a que o originou (Referer).
  try {
    const ref = new URL(req.headers.referer);
    if (ref.host === req.headers.host || ref.host === new URL(baseUrl).host) {
      return { url: resolveUrl(baseUrl, ref.pathname + ref.search), useResponse: false };
    }
  } catch {
    // Sem Referer válido.
  }
  return null;
}

// Guarda a resposta de erro para a fotografar sem voltar a executar a rota.
function captureResponse(res) {
  const chunks = [];
  let size = 0;
  const { write, end } = res;
  const add = (chunk, encoding) => {
    if (chunk == null || typeof chunk === 'function') return;
    const buf =
      typeof chunk === 'string'
        ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8')
        : Buffer.from(chunk);
    size += buf.length;
    if (size <= MAX_CAPTURE) chunks.push(buf);
    else chunks.length = 0;
  };
  res.write = function (chunk, encoding, cb) {
    add(chunk, encoding);
    return write.call(this, chunk, encoding, cb);
  };
  res.end = function (chunk, encoding, cb) {
    add(chunk, encoding);
    return end.call(this, chunk, encoding, cb);
  };
  return () => {
    if (!size || size > MAX_CAPTURE) return null;
    const headers = { 'content-type': String(res.getHeader('content-type') || 'text/html') };
    const csp = res.getHeader('content-security-policy');
    if (csp) headers['content-security-policy'] = String(csp);
    return { status: res.statusCode, headers, body: Buffer.concat(chunks) };
  };
}

function parseCookies(header, url) {
  return (header || '')
    .split(';')
    .map((part) => splitOnce(part.trim(), '='))
    .filter(([name, value]) => name && value !== undefined)
    .map(([name, value]) => ({
      name,
      value,
      url,
      httpOnly: true,
      secure: url.startsWith('https:'),
    }));
}

function createScreenshotter({ guardToken, timeoutMs, allowedOrigins, launchOptions }) {
  let browserPromise;

  async function getBrowser() {
    if (!browserPromise) {
      const launching = Promise.resolve().then(() =>
        require('puppeteer').launch({ headless: true, ...launchOptions })
      );
      browserPromise = launching;
      const reset = () => {
        if (browserPromise === launching) browserPromise = undefined;
      };
      launching.then((browser) => browser.once('disconnected', reset), reset);
    }
    return browserPromise;
  }

  async function capture({ url, response, cookie }) {
    const browser = await getBrowser();
    const context = await browser.createBrowserContext();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('tempo limite excedido')), timeoutMs + 10000);
    });
    try {
      return await Promise.race([render(context, { url, response, cookie }), deadline]);
    } finally {
      clearTimeout(timer);
      await context.close().catch(() => {});
    }
  }

  async function render(context, { url, response, cookie }) {
    const page = await context.newPage();
    await page.setViewport({ width: 1366, height: 768 });
    await page.setBypassServiceWorker(true);
    page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
    for (const item of parseCookies(cookie, url)) {
      await page.setCookie(item).catch(() => {});
    }

    const origin = new URL(url).origin;
    let served = false;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      handle(request).catch(() => {});
    });
    async function handle(request) {
      const target = new URL(request.url());
      const isMain = request.isNavigationRequest() && request.frame() === page.mainFrame();
      if (response && isMain) {
        // Mostra só a resposta capturada; não segue redirecionamentos da página.
        if (served) return request.abort();
        served = true;
        return request.respond(response);
      }
      if (target.protocol === 'data:' || target.protocol === 'blob:') return request.continue();
      // Só leitura: a página não pode repetir ações com a sessão do utilizador.
      if (request.method() !== 'GET') return request.abort();
      if (target.origin === origin) {
        return request.continue({
          headers: { ...request.headers(), [GUARD_HEADER]: guardToken },
        });
      }
      if (!isMain && allowedOrigins.includes(target.origin)) return request.continue();
      return request.abort();
    }

    await page.goto(url, { waitUntil: 'load', timeout: timeoutMs }).catch((err) => {
      // Se a página carregou só em parte, fotografa-a mesmo assim.
      if (err.name !== 'TimeoutError') throw err;
    });
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 3000 }).catch(() => {});
    return Buffer.from(await page.screenshot({ type: 'png' }));
  }

  return {
    capture,
    async close() {
      const browser = await Promise.resolve(browserPromise).catch(() => null);
      await browser?.close();
    },
  };
}

module.exports = {
  GUARD_HEADER,
  captureResponse,
  createScreenshotter,
  pageTarget,
  parseCookies,
  resolveUrl,
};
