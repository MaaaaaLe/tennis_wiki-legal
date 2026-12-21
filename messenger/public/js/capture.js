// 화면 캡처 + 간단 편집기(영역 자르기, 펜, 사각형, 텍스트, 모자이크)
import { h, modal, toast } from './util.js';

export async function grabScreen() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('이 브라우저/접속 환경에서는 화면 캡처를 사용할 수 없습니다. (HTTPS 필요)');
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never' }, audio: false, selfBrowserSurface: 'include', preferCurrentTab: false });
  try {
    const video = h('video', { muted: true, playsinline: true });
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(() => r()) : setTimeout(r, 300)));
    await new Promise((r) => setTimeout(r, 150));
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    return c;
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

function canvasFromImage(img) {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth || img.width;
  c.height = img.naturalHeight || img.height;
  c.getContext('2d').drawImage(img, 0, 0);
  return c;
}

export async function canvasFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return canvasFromImage(img);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const COLORS = ['#e01e5a', '#ecb22e', '#2eb67d', '#36c5f0', '#1d1c1d', '#ffffff'];

// 편집기: 완료 시 File(PNG) 반환, 취소 시 null
export function editImage(source, { title = '화면 캡처' } = {}) {
  return new Promise((resolve) => {
    let base = source; // 현재까지 확정된 이미지
    const history = [];
    let tool = 'crop';
    let color = COLORS[0];
    let done = false;

    const view = document.createElement('canvas');
    const ctx = view.getContext('2d');
    const wrap = h('div', { class: 'cap-stage' }, view);
    let scale = 1;
    let drag = null;
    let path = [];

    const fit = () => {
      const maxW = Math.min(innerWidth * 0.86, 1400) - 40;
      const maxH = innerHeight * 0.62;
      scale = Math.min(1, maxW / base.width, maxH / base.height);
      view.width = base.width;
      view.height = base.height;
      view.style.width = `${base.width * scale}px`;
      view.style.height = `${base.height * scale}px`;
      redraw();
    };

    const redraw = () => {
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.drawImage(base, 0, 0);
      if (!drag) return;
      const { x0, y0, x1, y1 } = drag;
      const lw = Math.max(3, base.width / 400);
      if (tool === 'crop') {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,.45)';
        ctx.beginPath();
        ctx.rect(0, 0, view.width, view.height);
        ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        ctx.fill('evenodd');
        ctx.strokeStyle = '#fff';
        ctx.setLineDash([8, 6]);
        ctx.lineWidth = lw / 1.5;
        ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        ctx.restore();
      } else if (tool === 'rect') {
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      } else if (tool === 'blur') {
        ctx.strokeStyle = '#888';
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 2;
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        ctx.setLineDash([]);
      } else if (tool === 'pen') {
        drawPath(ctx, path, color, lw);
      }
    };

    const drawPath = (c, pts, col, lw) => {
      if (pts.length < 2) return;
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts.slice(1)) c.lineTo(p[0], p[1]);
      c.stroke();
    };

    const commit = (fn) => {
      history.push(base);
      const n = document.createElement('canvas');
      fn(n);
      base = n;
      fit();
    };

    const pos = (e) => {
      const r = view.getBoundingClientRect();
      return [Math.max(0, Math.min(base.width, (e.clientX - r.left) / scale)), Math.max(0, Math.min(base.height, (e.clientY - r.top) / scale))];
    };

    view.addEventListener('pointerdown', (e) => {
      view.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      if (tool === 'text') {
        const text = prompt('입력할 텍스트');
        if (!text) return;
        commit((n) => {
          n.width = base.width; n.height = base.height;
          const c = n.getContext('2d');
          c.drawImage(base, 0, 0);
          const size = Math.max(18, Math.round(base.width / 50));
          c.font = `bold ${size}px sans-serif`;
          c.lineWidth = size / 6;
          c.strokeStyle = color === '#ffffff' ? '#1d1c1d' : '#ffffff';
          c.strokeText(text, x, y);
          c.fillStyle = color;
          c.fillText(text, x, y);
        });
        return;
      }
      drag = { x0: x, y0: y, x1: x, y1: y };
      path = [[x, y]];
    });
    view.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const [x, y] = pos(e);
      drag.x1 = x; drag.y1 = y;
      if (tool === 'pen') path.push([x, y]);
      redraw();
    });
    view.addEventListener('pointerup', () => {
      if (!drag) return;
      const { x0, y0, x1, y1 } = drag;
      const d = drag;
      drag = null;
      const rx = Math.round(Math.min(x0, x1)), ry = Math.round(Math.min(y0, y1));
      const rw = Math.round(Math.abs(x1 - x0)), rh = Math.round(Math.abs(y1 - y0));
      const lw = Math.max(3, base.width / 400);
      if (tool === 'crop') {
        if (rw < 8 || rh < 8) return redraw();
        commit((n) => { n.width = rw; n.height = rh; n.getContext('2d').drawImage(base, rx, ry, rw, rh, 0, 0, rw, rh); });
      } else if (tool === 'rect') {
        if (rw < 3 || rh < 3) return redraw();
        commit((n) => {
          n.width = base.width; n.height = base.height;
          const c = n.getContext('2d');
          c.drawImage(base, 0, 0);
          c.strokeStyle = color; c.lineWidth = lw;
          c.strokeRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
        });
      } else if (tool === 'blur') {
        if (rw < 4 || rh < 4) return redraw();
        commit((n) => {
          n.width = base.width; n.height = base.height;
          const c = n.getContext('2d');
          c.drawImage(base, 0, 0);
          const block = Math.max(8, Math.round(Math.min(rw, rh) / 12));
          const tmp = document.createElement('canvas');
          tmp.width = Math.max(1, Math.ceil(rw / block)); tmp.height = Math.max(1, Math.ceil(rh / block));
          tmp.getContext('2d').drawImage(base, rx, ry, rw, rh, 0, 0, tmp.width, tmp.height);
          c.imageSmoothingEnabled = false;
          c.drawImage(tmp, 0, 0, tmp.width, tmp.height, rx, ry, rw, rh);
        });
      } else if (tool === 'pen') {
        const pts = path;
        commit((n) => {
          n.width = base.width; n.height = base.height;
          const c = n.getContext('2d');
          c.drawImage(base, 0, 0);
          drawPath(c, pts, color, lw);
        });
      }
    });

    const toolBtns = {};
    const mkTool = (id, label, tip) => (toolBtns[id] = h('button', {
      class: `cap-tool ${tool === id ? 'active' : ''}`, title: tip,
      onclick: () => { tool = id; Object.entries(toolBtns).forEach(([k, b]) => b.classList.toggle('active', k === id)); },
    }, label));
    const colorBtns = COLORS.map((c) => h('button', {
      class: `cap-color ${c === color ? 'active' : ''}`, style: { background: c }, title: c,
      onclick: (e) => { color = c; colorBtns.forEach((b) => b.classList.remove('active')); e.currentTarget.classList.add('active'); },
    }));

    const toBlob = () => new Promise((r) => base.toBlob(r, 'image/png'));
    const stamp = () => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    };

    const toolbar = h('div', { class: 'cap-toolbar' },
      mkTool('crop', '✂️ 영역 자르기', '드래그해서 필요한 영역만 남기기'),
      mkTool('pen', '✏️ 펜', '자유롭게 그리기'),
      mkTool('rect', '⬜ 사각형', '강조 표시'),
      mkTool('text', '🔤 텍스트', '클릭한 위치에 텍스트'),
      mkTool('blur', '▦ 모자이크', '민감 정보 가리기'),
      h('span', { class: 'cap-sep' }),
      colorBtns,
      h('span', { class: 'cap-sep' }),
      h('button', { class: 'cap-tool', title: '되돌리기 (Ctrl+Z)', onclick: () => { if (history.length) { base = history.pop(); fit(); } } }, '↶ 되돌리기'),
    );

    const m = modal({
      title, width: 1440, className: 'capture-modal',
      body: h('div', { class: 'cap-editor' }, toolbar, wrap, h('div', { class: 'cap-hint' }, '영역 자르기로 필요한 부분만 선택한 뒤 [첨부하기]를 누르세요. 민감 정보는 모자이크로 가릴 수 있습니다.')),
      actions: [
        { label: '취소' },
        {
          label: '클립보드 복사',
          onClick: async () => {
            try {
              await navigator.clipboard.write([new ClipboardItem({ 'image/png': await toBlob() })]);
              toast('클립보드에 복사했습니다.');
            } catch { toast('클립보드 복사를 지원하지 않는 환경입니다.', 'error'); }
            return false;
          },
        },
        {
          label: '저장',
          onClick: async () => {
            const a = h('a', { href: URL.createObjectURL(await toBlob()), download: `캡처_${stamp()}.png` });
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            return false;
          },
        },
        {
          label: '첨부하기', primary: true,
          onClick: async () => {
            const blob = await toBlob();
            done = true;
            resolve(Object.assign(new File([blob], `캡처_${stamp()}.png`, { type: 'image/png' }), { _w: base.width, _h: base.height }));
          },
        },
      ],
      onClose: () => { removeEventListener('keydown', onKey); if (!done) resolve(null); },
    });
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && history.length) { e.preventDefault(); base = history.pop(); fit(); }
    };
    addEventListener('keydown', onKey);
    fit();
    return m;
  });
}

export async function captureAndEdit() {
  const canvas = await grabScreen();
  return editImage(canvas);
}
