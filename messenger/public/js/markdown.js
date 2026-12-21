// 안전한 메시지 서식 렌더러 (HTML 이스케이프 후 제한된 서식만 적용)
import { esc } from './util.js';
import { SHORTCODES } from './emoji.js';

const URL_RE = /\b(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}])/g;

export function renderText(text, ctx) {
  const store = [];
  const keep = (html) => `\u0000${store.push(html) - 1}\u0000`;
  let out = '';

  // ``` 코드 블록 분리
  const parts = String(text).split(/```/);
  parts.forEach((part, i) => {
    if (i % 2 === 1 && i < parts.length - 1) {
      out += keep(`<pre class="code-block">${esc(part.replace(/^\n/, '').replace(/\n$/, ''))}</pre>`);
    } else {
      out += inline(i % 2 === 1 ? '```' + part : part, ctx, keep);
    }
  });

  // 인용(>) 처리: 줄 단위
  const lines = out.split('\n');
  const res = [];
  let quote = [];
  const flush = () => { if (quote.length) { res.push(`<blockquote>${quote.join('<br>')}</blockquote>`); quote = []; } };
  for (const line of lines) {
    const m = /^&gt;\s?(.*)$/.exec(line);
    if (m) quote.push(m[1]);
    else { flush(); res.push(line); }
  }
  flush();
  out = res.join('\n').replace(/\n/g, '<br>').replace(/<\/blockquote><br>/g, '</blockquote>').replace(/<br>(\u0000\d+\u0000)/g, (m, p1) => (store[p1.slice(1, -1)]?.startsWith('<pre') ? p1 : m));
  return out.replace(/\u0000(\d+)\u0000/g, (_, n) => store[n]);
}

function inline(text, ctx, keep) {
  let s = esc(text);
  // 인라인 코드
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  // 링크
  s = s.replace(URL_RE, (u) => keep(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
  // 멘션
  s = s.replace(/(^|[^\w@])@([A-Za-z0-9._-]+|channel|here|전체)/g, (m, pre, name) => {
    if (['channel', 'here', '전체'].includes(name)) return pre + keep(`<span class="mention mention-all">@${name}</span>`);
    const u = ctx?.userByName?.(name);
    if (!u) return m;
    const me = ctx.me && u.id === ctx.me.id;
    return pre + keep(`<span class="mention ${me ? 'mention-me' : ''}" data-uid="${u.id}">@${esc(u.name)}</span>`);
  });
  // 이모지 단축코드
  s = s.replace(/:([a-z0-9_+-]+):/g, (m, code) => SHORTCODES[code] || m);
  // 굵게/기울임/취소선
  s = s.replace(/\*(\S(?:[^*\n]*?\S)?)\*/g, '<b>$1</b>');
  s = s.replace(/(^|[^\w])_(\S(?:[^_\n]*?\S)?)_(?!\w)/g, '$1<i>$2</i>');
  s = s.replace(/(^|[^\w])~(\S(?:[^~\n]*?\S)?)~(?!\w)/g, '$1<s>$2</s>');
  return s;
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}])*\s*){1,5}$/u;
export function isJumbo(text) {
  const t = String(text).trim();
  return t.length > 0 && t.length <= 40 && EMOJI_ONLY.test(t);
}

export function mentionsUser(text, me) {
  if (!text) return false;
  return new RegExp(`(^|[^\\w@])@(${me.username.replace(/[.]/g, '\\.')}|channel|here|전체)(?![\\w.-])`).test(text);
}
