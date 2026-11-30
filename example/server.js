'use strict';

require('dotenv').config();
const express = require('express');
const createErrorReporter = require('../src');

const app = express();
const reporter = createErrorReporter();
app.use(express.json());

app.get('/', (req, res) => {
  res.send(`<h1>Exemplo</h1><a href="/erro">Erro numa página</a>
    <button onclick="fetch('/api/erro', { method: 'POST' })">Erro num fetch</button>`);
});

app.get('/erro', () => {
  throw new Error('Erro de teste numa página');
});

app.post('/api/erro', async () => {
  const utilizador = undefined;
  return utilizador.nome;
});

// Depois de todas as rotas e antes do error handler da aplicação.
app.use(reporter.errorHandler);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status || 500).send('<h1>Ocorreu um erro</h1>');
});

const port = process.env.PORT || 3000;
const server = app.listen(port, () => console.log(`http://localhost:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close();
    reporter.close().finally(() => process.exit(0));
  });
}
