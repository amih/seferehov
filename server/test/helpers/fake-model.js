// A stand-in for Ollama on a local port: /api/generate and /api/chat answer with what the test
// set (model.answer = { private: true, ... }, a text, or a function (may be async) of the
// request body that returns one; a number = that HTTP status, null = 503). Streamed requests
// get one NDJSON line. Every request is kept in model.calls. Pass model.url as OLLAMA_URL to
// freshDb().
import { createServer } from 'node:http';

export async function fakeModel() {
  const model = { calls: [], answer: { private: false, reason: '', snippets: [] }, url: '', close: null };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      let json = null;
      try { json = JSON.parse(body); } catch { /* not JSON */ }
      model.calls.push({ path: req.url, body: json });
      const a = typeof model.answer === 'function' ? await model.answer(json, req.url) : model.answer;
      if (a == null || typeof a === 'number') { res.writeHead(a ?? 503).end(); return; }
      const text = typeof a === 'string' ? a : JSON.stringify(a);
      res.writeHead(200, { 'Content-Type': json?.stream ? 'application/x-ndjson' : 'application/json' });
      const msg = req.url.startsWith('/api/chat') ? { message: { role: 'assistant', content: text }, done: true } : { response: text, done: true };
      res.end(JSON.stringify(msg) + (json?.stream ? '\n' : ''));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  server.unref(); // never what keeps a test file from ending
  model.url = `http://127.0.0.1:${server.address().port}`;
  model.close = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  return model;
}
