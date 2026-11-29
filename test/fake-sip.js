// টেস্টের জন্য ছোট্ট নকল SIP সার্ভার (WebSocket এর উপর): রেজিস্টার নেয় আর দুই এজেন্টের মধ্যে কল পৌঁছে দেয়।
// আসল SIP কোম্পানি বা ব্রিজ ছাড়াই প্যানেলের ফোন পুরোটা টেস্ট করা যায়।
const { WebSocketServer } = require('ws');

function parse(raw) {
  const [head] = raw.split('\r\n\r\n');
  const lines = head.split('\r\n');
  const first = lines.shift();
  const headers = {};
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i > 0) {
      const k = l.slice(0, i).trim().toLowerCase();
      (headers[k] = headers[k] || []).push(l.slice(i + 1).trim());
    }
  }
  const isResponse = first.startsWith('SIP/2.0');
  const [method, uri] = isResponse ? [null, null] : first.split(' ');
  return { raw, first, headers, isResponse, method, uri, h: (k) => (headers[k] || [])[0] || '' };
}

const userOf = (uri) => ((String(uri).match(/sips?:([^@;>]+)@/) || [])[1] || '').trim();

function startFakeSip(port = 0) {
  const wss = new WebSocketServer({ port, host: '127.0.0.1', handleProtocols: (p) => (p.has('sip') ? 'sip' : false) });
  const byUser = new Map(); // ইউজার বা Contact এর নাম -> সংযোগ
  const calls = new Map(); // Call-ID -> [a, b]
  const log = [];
  const registered = new Set();
  const authFail = new Set(); // এই ইউজারদের রেজিস্টার ব্যর্থ হবে

  function reply(ws, req, code, reason, extra = []) {
    const lines = [`SIP/2.0 ${code} ${reason}`];
    for (const v of req.headers.via || []) lines.push(`Via: ${v}`);
    lines.push(`From: ${req.h('from')}`);
    const to = req.h('to');
    lines.push(`To: ${/;tag=/.test(to) ? to : `${to};tag=fs${Math.random().toString(36).slice(2, 8)}`}`);
    lines.push(`Call-ID: ${req.h('call-id')}`, `CSeq: ${req.h('cseq')}`, ...extra, 'Content-Length: 0', '', '');
    ws.send(lines.join('\r\n'));
  }

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const m = parse(data.toString());
      for (const c of m.headers.contact || [])
        if (userOf(c)) byUser.set(userOf(c), ws);
      if (m.isResponse) {
        const pair = calls.get(m.h('call-id'));
        if (pair) {
          const other = pair[0] === ws ? pair[1] : pair[0];
          if (other && other.readyState === 1) other.send(m.raw);
        }
        return;
      }
      log.push({ method: m.method, uri: m.uri, from: userOf(m.h('from')) });
      if (m.method === 'REGISTER') {
        const user = userOf(m.h('to'));
        if (authFail.has(user)) return reply(ws, m, 403, 'Forbidden');
        byUser.set(user, ws);
        registered.add(user);
        return reply(ws, m, 200, 'OK', [`Contact: ${m.h('contact')};expires=300`]);
      }
      if (m.method === 'OPTIONS') return reply(ws, m, 200, 'OK');
      const target = byUser.get(userOf(m.uri));
      if (!target || target.readyState !== 1) {
        if (m.method !== 'ACK') reply(ws, m, 404, 'Not Found');
        return;
      }
      const id = m.h('call-id');
      if (!calls.has(id)) calls.set(id, [ws, target]);
      target.send(m.raw);
    });
  });

  return new Promise((resolve) => {
    wss.on('listening', () =>
      resolve({
        url: `ws://127.0.0.1:${wss.address().port}`,
        log,
        registered,
        authFail,
        close: () => new Promise((r) => wss.close(() => r())),
      })
    );
  });
}

module.exports = { startFakeSip };
