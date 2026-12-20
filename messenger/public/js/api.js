// REST + WebSocket 클라이언트

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'X-Requested-With': 'messenger', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `요청 실패 (${res.status})`);
    e.status = res.status;
    throw e;
  }
  return data;
}

// 진행률 표시를 위해 XHR 사용
export function upload(file, { name, width, height, onProgress } = {}) {
  const xhr = new XMLHttpRequest();
  const params = new URLSearchParams({ name: name || file.name || 'file' });
  if (width) params.set('w', width);
  if (height) params.set('h', height);
  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', `/api/upload?${params}`);
    xhr.setRequestHeader('X-Requested-With', 'messenger');
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status === 200) resolve(data.file);
      else reject(new Error(data.error || `업로드 실패 (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('업로드 중 네트워크 오류'));
    xhr.onabort = () => reject(new Error('업로드 취소됨'));
    xhr.send(file);
  });
  promise.abort = () => xhr.abort();
  return promise;
}

export class Socket {
  constructor() {
    this.handlers = new Map();
    this.pending = new Map();
    this.rid = 0;
    this.queue = [];
    this.retry = 0;
    this.ws = null;
    this.stopped = false;
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }

  emit(type, data) {
    for (const fn of this.handlers.get(type) || []) {
      try { fn(data); } catch (e) { console.error(type, e); }
    }
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.emit('$open');
      for (const q of this.queue.splice(0)) ws.send(q);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'ack') {
        const p = this.pending.get(m.rid);
        if (p) {
          this.pending.delete(m.rid);
          clearTimeout(p.timer);
          m.ok ? p.resolve(m.data) : p.reject(new Error(m.error));
        }
        return;
      }
      this.emit(m.t, m);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      for (const [rid, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('서버 연결이 끊어졌습니다.')); this.pending.delete(rid); }
      this.emit('$close', e);
      if (e.code === 4001 || this.stopped) { this.emit('$kicked'); return; }
      const delay = Math.min(30000, 500 * 2 ** this.retry++) + Math.random() * 500;
      setTimeout(() => this.connect(), delay);
    };
  }

  get open() { return this.ws && this.ws.readyState === WebSocket.OPEN; }

  send(t, data = {}) {
    const s = JSON.stringify({ t, ...data });
    if (this.open) this.ws.send(s);
    else if (t !== 'typing') this.queue.push(s);
  }

  request(t, data = {}, timeout = 15000) {
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(rid); reject(new Error('서버 응답 시간 초과')); }, timeout);
      this.pending.set(rid, { resolve, reject, timer });
      this.send(t, { ...data, rid });
    });
  }

  stop() { this.stopped = true; this.ws?.close(); }
}
