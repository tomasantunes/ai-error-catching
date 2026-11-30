'use strict';

const escapeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function buildMessage(report, analysis, screenshot) {
  const subject = `[Erro ${report.status}] ${report.method} ${report.route}: ${report.message}`
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 180);
  const details = [
    ['Data', report.date],
    ['Pedido', `${report.method} ${report.url}`],
    ['Rota', report.route],
    ['Erro', `${report.name}: ${report.message}`],
    ['Código', report.code],
    ['Status', report.status],
    ['IP', report.ip],
    ['User-Agent', report.userAgent],
    ['Causa', report.cause],
  ].filter(([, v]) => v !== undefined && v !== '');
  const blocks = [
    ['Análise IA', analysis.text || `Indisponível: ${analysis.error}`],
    ['Stack trace', report.stack],
    ['Corpo do pedido', report.body],
  ].filter(([, v]) => v);
  const noShot = `Indisponível: ${screenshot.error}`;

  const text = [
    ...details.map(([k, v]) => `${k}: ${v}`),
    ...blocks.map(([k, v]) => `\n--- ${k} ---\n${v}`),
    `\n--- Screenshot ---\n${screenshot.image ? 'Em anexo.' : noShot}`,
  ].join('\n');

  const pre = 'white-space:pre-wrap;background:#f4f4f4;padding:12px;font:13px Consolas,monospace';
  const html =
    '<div style="font-family:Arial,sans-serif"><table>' +
    details
      .map(([k, v]) => `<tr><td><b>${escapeHtml(k)}</b></td><td>${escapeHtml(v)}</td></tr>`)
      .join('') +
    '</table>' +
    blocks
      .map(([k, v]) => `<h3>${escapeHtml(k)}</h3><div style="${pre}">${escapeHtml(v)}</div>`)
      .join('') +
    '<h3>Screenshot</h3>' +
    (screenshot.image
      ? '<img src="cid:screenshot" alt="Screenshot" style="max-width:100%">'
      : `<p>${escapeHtml(noShot)}</p>`) +
    '</div>';

  const attachments = screenshot.image
    ? [{
        filename: 'screenshot.png',
        content: screenshot.image,
        contentType: 'image/png',
        cid: 'screenshot',
      }]
    : [];
  return { subject, text, html, attachments };
}

function createMailer({ host, port, user, pass, from, to }) {
  let transport;
  return {
    async send(message) {
      if (!host || !from || !to) {
        throw new Error('Definir SMTP_HOST, ERROR_EMAIL_FROM e ERROR_EMAIL_TO');
      }
      transport ??= require('nodemailer').createTransport({
        host,
        port,
        secure: port === 465,
        auth: user ? { user, pass } : undefined,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 30000,
      });
      await transport.sendMail({ from, to, ...message });
    },
    close() {
      transport?.close();
    },
  };
}

module.exports = { buildMessage, createMailer };
