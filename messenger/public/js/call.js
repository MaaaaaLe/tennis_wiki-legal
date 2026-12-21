// 음성/화상 통화 (WebRTC, 메시 방식). 시그널링은 WebSocket으로 서버 경유.
import { h, avatar, toast, fmtDuration, menu } from './util.js';

export function createCalls({ S, socket, convTitle, onChange }) {
  let cur = null;      // 현재 참여 중인 통화
  let ringing = null;  // 수신 중인 통화 { call, el, stop }
  let audioCtx = null;

  const user = (id) => S.users.get(id);
  const ice = () => (Array.isArray(S.config?.iceServers) ? S.config.iceServers : []);

  // ---------------- 통화 목록(배너용) ----------------
  socket.on('hello', (m) => {
    S.calls.clear();
    for (const c of m.calls || []) S.calls.set(c.id, c);
    if (cur && !S.calls.has(cur.id)) cleanup('연결이 끊겨 통화가 종료되었습니다.');
    onChange();
  });
  socket.on('call.update', ({ call }) => {
    S.calls.set(call.id, call);
    if (cur && cur.id === call.id) {
      cur.participants = call.participants;
      for (const uid of [...cur.peers.keys()]) if (!call.participants.includes(uid)) removePeer(uid);
      for (const [uid, media] of Object.entries(call.media || {})) setPeerMedia(Number(uid), media);
      renderTiles();
    }
    onChange();
  });
  socket.on('call.ended', ({ callId, reason }) => {
    S.calls.delete(callId);
    if (ringing && ringing.call.id === callId) stopRinging();
    if (cur && cur.id === callId) cleanup(reason || '통화가 종료되었습니다.');
    onChange();
  });
  socket.on('call.ring', ({ call, from }) => {
    S.calls.set(call.id, call);
    onChange();
    if (cur) { toast(`${user(from)?.name || '상대방'} 님에게서 통화가 왔지만 이미 통화 중입니다.`); return; }
    showRinging(call, from);
  });
  socket.on('call.ring.stop', ({ callId }) => { if (ringing && ringing.call.id === callId) stopRinging(); });
  socket.on('call.declined', ({ callId, uid }) => {
    if (cur && cur.id === callId) toast(`${user(uid)?.name || '상대방'} 님이 통화를 거절했습니다.`);
  });
  socket.on('call.media', ({ callId, uid, media }) => {
    if (cur && cur.id === callId && uid !== S.me.id) { setPeerMedia(uid, media); renderTiles(); }
  });
  socket.on('rtc.signal', ({ callId, from, data }) => {
    if (!cur || cur.id !== callId) return;
    const peer = cur.peers.get(from) || createPeer(from, false);
    peer.chain = peer.chain.then(() => handleSignal(peer, data)).catch((e) => console.error('signal', e));
  });

  // ---------------- 로컬 미디어 ----------------
  function checkSupport() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('음성/화상 통화는 HTTPS 접속에서만 사용할 수 있습니다. 관리자에게 HTTPS 설정을 요청하세요.');
    }
  }

  async function getMic() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, deviceId: S.prefs.mic ? { ideal: S.prefs.mic } : undefined },
      });
      return s.getAudioTracks()[0];
    } catch (e) {
      toast('마이크를 사용할 수 없어 듣기 전용으로 참여합니다.', 'error');
      return null;
    }
  }

  async function getCam() {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 }, deviceId: S.prefs.cam ? { ideal: S.prefs.cam } : undefined },
    });
    return s.getVideoTracks()[0];
  }

  function videoTrack() { return cur.screen || cur.cam || null; }

  function sendMedia() {
    if (!cur) return;
    socket.send('call.media', { callId: cur.id, audio: !!cur.mic && cur.mic.enabled, video: !!cur.cam, screen: !!cur.screen });
  }

  async function applyVideo() {
    const t = videoTrack();
    await Promise.all([...cur.peers.values()].map((p) => p.videoTx?.sender.replaceTrack(t).catch(() => {})));
    renderTiles();
    sendMedia();
  }

  // ---------------- 시작/참여 ----------------
  async function start(cid, kind = 'audio') {
    checkSupport();
    if (cur) {
      if (cur.cid === cid) { setMinimized(false); return; }
      throw new Error('이미 통화 중입니다. 현재 통화를 종료한 뒤 다시 시도하세요.');
    }
    await setup(kind === 'video');
    try {
      const res = await socket.request('call.start', { cid, kind });
      begin(res);
    } catch (e) {
      stopLocal();
      cur = null;
      throw e;
    }
  }

  async function join(callId, withVideo = false) {
    checkSupport();
    if (cur) {
      if (cur.id === callId) { setMinimized(false); return; }
      throw new Error('이미 통화 중입니다.');
    }
    stopRinging();
    await setup(withVideo);
    try {
      const res = await socket.request('call.join', { callId });
      begin(res);
    } catch (e) {
      stopLocal();
      cur = null;
      throw e;
    }
  }

  async function setup(withVideo) {
    cur = { id: null, cid: null, peers: new Map(), media: new Map(), videoEls: new Map(), mic: null, cam: null, screen: null, participants: [], minimized: false, startedAt: Date.now(), spotlight: null };
    cur.mic = await getMic();
    if (withVideo) {
      try { cur.cam = await getCam(); } catch { toast('카메라를 사용할 수 없습니다.', 'error'); }
    }
    cur.localStream = new MediaStream([cur.mic, cur.cam].filter(Boolean));
  }

  function begin({ call, peers }) {
    cur.id = call.id;
    cur.cid = call.cid;
    cur.kind = call.kind;
    cur.participants = call.participants;
    cur.startedAt = Date.now();
    S.calls.set(call.id, call);
    buildWindow();
    for (const uid of peers) offerTo(uid);
    for (const [uid, media] of Object.entries(call.media || {})) setPeerMedia(Number(uid), media);
    sendMedia();
    renderTiles();
    onChange();
  }

  function leave() {
    if (!cur) return;
    socket.send('call.leave', { callId: cur.id });
    S.calls.get(cur.id) && (S.calls.get(cur.id).participants = S.calls.get(cur.id).participants.filter((u) => u !== S.me.id));
    cleanup();
    onChange();
  }

  function stopLocal() {
    if (!cur) return;
    for (const t of [cur.mic, cur.cam, cur.screen]) t?.stop();
  }

  function cleanup(msg) {
    if (!cur) return;
    stopLocal();
    for (const uid of [...cur.peers.keys()]) removePeer(uid);
    clearInterval(cur.timer);
    clearInterval(cur.meter);
    cur.win?.remove();
    cur = null;
    if (msg) toast(msg);
    onChange();
  }

  // ---------------- 피어 연결 ----------------
  function createPeer(uid, offerer) {
    const pc = new RTCPeerConnection({ iceServers: ice() });
    const peer = {
      uid, pc, offerer, chain: Promise.resolve(), pendingIce: [], audioTx: null, videoTx: null,
      audio: new MediaStream(), video: new MediaStream(), media: cur.media.get(uid) || { audio: true, video: false, screen: false }, state: 'connecting',
    };
    pc.onicecandidate = (e) => { if (e.candidate) signal(uid, { type: 'ice', candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      const target = e.track.kind === 'audio' ? peer.audio : peer.video;
      target.getTracks().forEach((t) => target.removeTrack(t));
      target.addTrack(e.track);
      renderTiles();
    };
    pc.onconnectionstatechange = () => {
      peer.state = pc.connectionState;
      if (pc.connectionState === 'failed' && peer.offerer && !peer.restarted) {
        peer.restarted = true;
        peer.chain = peer.chain.then(async () => {
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          signal(uid, { type: 'offer', sdp: pc.localDescription.toJSON() });
        }).catch(() => {});
      }
      renderTiles();
    };
    cur.peers.set(uid, peer);
    return peer;
  }

  function removePeer(uid) {
    const p = cur?.peers.get(uid);
    if (!p) return;
    p.pc.close();
    cur.peers.delete(uid);
  }

  function signal(to, data) { socket.send('rtc.signal', { callId: cur.id, to, data }); }

  function offerTo(uid) {
    const peer = createPeer(uid, true);
    peer.chain = peer.chain.then(async () => {
      peer.audioTx = peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
      peer.videoTx = peer.pc.addTransceiver('video', { direction: 'sendrecv' });
      await peer.audioTx.sender.replaceTrack(cur.mic);
      await peer.videoTx.sender.replaceTrack(videoTrack());
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      signal(uid, { type: 'offer', sdp: peer.pc.localDescription.toJSON() });
    }).catch((e) => console.error('offer', e));
  }

  async function handleSignal(peer, data) {
    const pc = peer.pc;
    if (data.type === 'offer') {
      await pc.setRemoteDescription(data.sdp);
      for (const t of pc.getTransceivers()) {
        const kind = t.receiver.track.kind;
        if (kind === 'audio' && !peer.audioTx) { peer.audioTx = t; t.direction = 'sendrecv'; await t.sender.replaceTrack(cur.mic); }
        if (kind === 'video' && !peer.videoTx) { peer.videoTx = t; t.direction = 'sendrecv'; await t.sender.replaceTrack(videoTrack()); }
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      signal(peer.uid, { type: 'answer', sdp: pc.localDescription.toJSON() });
      await flushIce(peer);
    } else if (data.type === 'answer') {
      await pc.setRemoteDescription(data.sdp);
      await flushIce(peer);
    } else if (data.type === 'ice') {
      if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
      else peer.pendingIce.push(data.candidate);
    }
  }

  async function flushIce(peer) {
    for (const c of peer.pendingIce.splice(0)) await peer.pc.addIceCandidate(c).catch(() => {});
  }

  function setPeerMedia(uid, media) {
    if (!cur || !media) return;
    cur.media.set(uid, media);
    const p = cur.peers.get(uid);
    if (p) p.media = media;
  }

  // ---------------- 제어 ----------------
  function toggleMic() {
    if (!cur?.mic) return toast('사용 가능한 마이크가 없습니다.', 'error');
    cur.mic.enabled = !cur.mic.enabled;
    sendMedia();
    renderControls();
    renderTiles();
  }

  async function toggleCam() {
    if (cur.cam) {
      cur.cam.stop();
      cur.cam = null;
    } else {
      try { cur.cam = await getCam(); } catch { return toast('카메라를 사용할 수 없습니다.', 'error'); }
    }
    await applyVideo();
    renderControls();
  }

  async function toggleScreen() {
    if (cur.screen) {
      cur.screen.stop();
      cur.screen = null;
    } else {
      try {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
        cur.screen = s.getVideoTracks()[0];
        cur.screen.contentHint = 'detail';
        cur.screen.onended = () => { if (cur?.screen) { cur.screen = null; applyVideo(); renderControls(); } };
        cur.spotlight = S.me.id;
      } catch { return; }
    }
    await applyVideo();
    renderControls();
  }

  async function chooseDevice(anchor) {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const mics = devs.filter((d) => d.kind === 'audioinput');
    const cams = devs.filter((d) => d.kind === 'videoinput');
    const outs = devs.filter((d) => d.kind === 'audiooutput');
    const items = [];
    mics.forEach((d, i) => items.push({
      icon: '🎤', label: d.label || `마이크 ${i + 1}`, checked: cur.mic?.getSettings().deviceId === d.deviceId,
      onClick: async () => {
        S.prefs.mic = d.deviceId; S.savePrefs();
        const old = cur.mic;
        const enabled = old ? old.enabled : true;
        cur.mic = await getMic();
        if (cur.mic) cur.mic.enabled = enabled;
        old?.stop();
        for (const p of cur.peers.values()) p.audioTx?.sender.replaceTrack(cur.mic);
        renderTiles();
      },
    }));
    if (cams.length) items.push('-');
    cams.forEach((d, i) => items.push({
      icon: '📷', label: d.label || `카메라 ${i + 1}`, checked: cur.cam?.getSettings().deviceId === d.deviceId,
      onClick: async () => {
        S.prefs.cam = d.deviceId; S.savePrefs();
        if (cur.cam) { cur.cam.stop(); cur.cam = await getCam(); await applyVideo(); }
      },
    }));
    if (outs.length && HTMLMediaElement.prototype.setSinkId) {
      items.push('-');
      outs.forEach((d, i) => items.push({
        icon: '🔊', label: d.label || `스피커 ${i + 1}`, checked: (S.prefs.speaker || 'default') === d.deviceId,
        onClick: () => {
          S.prefs.speaker = d.deviceId; S.savePrefs();
          cur.audioBox?.querySelectorAll('audio').forEach((a) => a.setSinkId(d.deviceId).catch(() => {}));
        },
      }));
    }
    if (!items.length) items.push({ label: '장치를 찾을 수 없습니다', onClick: () => {} });
    menu(anchor, items, { above: true });
  }

  function setMinimized(v) {
    if (!cur) return;
    cur.minimized = v;
    cur.win.classList.toggle('minimized', v);
    renderTiles();
  }

  // ---------------- UI ----------------
  function buildWindow() {
    const title = h('div', { class: 'call-title' });
    const timer = h('span', { class: 'call-timer' }, '0:00');
    cur.grid = h('div', { class: 'call-grid' });
    cur.controls = h('div', { class: 'call-controls' });
    cur.titleEl = title;
    cur.win = h('div', { class: 'call-window' },
      h('div', { class: 'call-head' },
        h('div', { class: 'call-head-info', onclick: () => cur.minimized && setMinimized(false) }, h('span', { class: 'call-live' }), title, timer),
        h('div', { class: 'call-head-btns' },
          h('button', { class: 'icon-btn light', title: '최소화/펼치기', onclick: () => setMinimized(!cur.minimized) }, '⤡'))),
      cur.grid, cur.controls);
    document.body.append(cur.win);
    cur.timer = setInterval(() => {
      const answered = cur.peers.size > 0;
      timer.textContent = answered ? fmtDuration(Date.now() - cur.startedAt) : '연결 중…';
    }, 1000);
    startMeter();
    renderControls();
  }

  function ctrl(icon, label, onClick, { active = false, danger = false, off = false } = {}) {
    return h('button', { class: `call-btn ${active ? 'active' : ''} ${danger ? 'danger' : ''} ${off ? 'off' : ''}`, title: label, onclick: onClick },
      h('span', { class: 'call-btn-icon' }, icon), h('span', { class: 'call-btn-label' }, label));
  }

  function renderControls() {
    if (!cur) return;
    const micOn = cur.mic && cur.mic.enabled;
    cur.controls.replaceChildren(
      ctrl(micOn ? '🎤' : '🔇', micOn ? '음소거' : '음소거 해제', toggleMic, { off: !micOn }),
      ctrl(cur.cam ? '📹' : '📷', cur.cam ? '카메라 끄기' : '카메라 켜기', toggleCam, { active: !!cur.cam }),
      ctrl('🖥️', cur.screen ? '공유 중지' : '화면 공유', toggleScreen, { active: !!cur.screen }),
      ctrl('⚙️', '장치', (e) => chooseDevice(e.currentTarget)),
      ctrl('📞', '나가기', leave, { danger: true }),
    );
  }

  function tile(uid, { stream, media, local, state }) {
    const u = user(uid) || { name: '알 수 없음', id: uid };
    const showVideo = media.video || media.screen;
    const el = h('div', { class: `tile ${media.screen ? 'screen' : ''} ${cur.spotlight === uid ? 'spot' : ''}`, dataset: { uid } });
    if (showVideo && stream && stream.getVideoTracks().length) {
      // 비디오 요소를 재사용해 다시 그릴 때 깜빡임 방지
      let v = cur.videoEls.get(uid);
      if (!v) {
        v = h('video', { autoplay: true, playsinline: true });
        v.muted = true;
        cur.videoEls.set(uid, v);
      }
      const track = stream.getVideoTracks()[0];
      if (v.srcObject?.getVideoTracks()[0] !== track) v.srcObject = new MediaStream([track]);
      v.classList.toggle('mirror', !!local && !media.screen);
      el.append(v);
      queueMicrotask(() => v.play().catch(() => {}));
    } else {
      el.append(h('div', { class: 'tile-avatar' }, avatar(u, cur.minimized ? 40 : 88)));
    }
    const statusText = state && !['connected', 'new'].includes(state)
      ? { connecting: '연결 중…', disconnected: '연결 불안정', failed: '연결 실패 (네트워크/방화벽 확인)', closed: '종료됨' }[state] || '' : '';
    el.append(h('div', { class: 'tile-label' },
      !media.audio ? h('span', { class: 'tile-muted', title: '음소거' }, '🔇') : null,
      `${u.name}${local ? ' (나)' : ''}`, media.screen ? ' · 화면 공유' : '',
      statusText ? h('span', { class: 'tile-state' }, ` · ${statusText}`) : null));
    el.addEventListener('dblclick', () => {
      if (el.querySelector('video') && el.requestFullscreen) el.requestFullscreen();
    });
    el.addEventListener('click', () => { cur.spotlight = cur.spotlight === uid ? null : uid; renderTiles(); });
    return el;
  }

  function renderTiles() {
    if (!cur || !cur.grid) return;
    cur.titleEl.textContent = convTitle(cur.cid);
    // 기존 audio 요소를 재사용하지 않으면 끊김이 생기므로, 원격 오디오는 별도 컨테이너에 유지
    if (!cur.audioBox) { cur.audioBox = h('div', { class: 'call-audio' }); cur.win.append(cur.audioBox); }
    for (const [uid, p] of cur.peers) {
      let a = cur.audioBox.querySelector(`audio[data-uid="${uid}"]`);
      if (!a) {
        a = h('audio', { autoplay: true, dataset: { uid } });
        if (S.prefs.speaker && a.setSinkId) a.setSinkId(S.prefs.speaker).catch(() => {});
        cur.audioBox.append(a);
      }
      if (a.srcObject !== p.audio) a.srcObject = p.audio;
    }
    for (const a of cur.audioBox.querySelectorAll('audio')) if (!cur.peers.has(Number(a.dataset.uid))) a.remove();

    const localMedia = { audio: !!cur.mic?.enabled, video: !!cur.cam, screen: !!cur.screen };
    const localStream = videoTrack() ? new MediaStream([videoTrack()]) : null;
    for (const uid of [...cur.videoEls.keys()]) if (uid !== S.me.id && !cur.peers.has(uid)) cur.videoEls.delete(uid);
    const tiles = [tile(S.me.id, { stream: localStream, media: localMedia, local: true })];
    for (const [uid, p] of cur.peers) tiles.push(tile(uid, { stream: p.video, media: p.media, state: p.state }));
    const waiting = cur.peers.size === 0;
    const sharing = [...cur.peers.values()].find((p) => p.media.screen);
    if (!cur.spotlight && sharing) cur.spotlight = sharing.uid;
    if (cur.spotlight && !tiles.some((t) => Number(t.dataset.uid) === cur.spotlight)) cur.spotlight = null;
    tiles.forEach((t) => t.classList.toggle('spot', Number(t.dataset.uid) === cur.spotlight));
    cur.grid.className = `call-grid n${Math.min(tiles.length, 9)} ${cur.spotlight ? 'has-spot' : ''}`;
    cur.grid.replaceChildren(...tiles, ...(waiting ? [h('div', { class: 'call-waiting' }, '상대방의 응답을 기다리는 중…')] : []));
  }

  // 말하는 사람 표시 (음량 측정)
  function startMeter() {
    try { audioCtx = audioCtx || new AudioContext(); } catch { return; }
    const analysers = new Map();
    const get = (key, track) => {
      let a = analysers.get(key);
      if (a && a.track === track) return a;
      if (!track) return null;
      const node = audioCtx.createAnalyser();
      node.fftSize = 512;
      audioCtx.createMediaStreamSource(new MediaStream([track])).connect(node);
      a = { node, track, buf: new Uint8Array(node.fftSize) };
      analysers.set(key, a);
      return a;
    };
    cur.meter = setInterval(() => {
      if (!cur) return;
      const levels = [[S.me.id, cur.mic?.enabled ? cur.mic : null]];
      for (const [uid, p] of cur.peers) levels.push([uid, p.media.audio ? p.audio.getAudioTracks()[0] : null]);
      for (const [uid, track] of levels) {
        const a = get(uid, track);
        let level = 0;
        if (a) {
          a.node.getByteTimeDomainData(a.buf);
          let sum = 0;
          for (const v of a.buf) sum += (v - 128) ** 2;
          level = Math.sqrt(sum / a.buf.length);
        }
        cur.grid.querySelector(`.tile[data-uid="${uid}"]`)?.classList.toggle('speaking', level > 6);
      }
    }, 200);
  }

  // ---------------- 수신 ----------------
  function ringtone() {
    try { audioCtx = audioCtx || new AudioContext(); } catch { return () => {}; }
    let stopped = false;
    const beep = () => {
      if (stopped) return;
      const t = audioCtx.currentTime;
      for (const [f, dt] of [[880, 0], [660, 0.18], [880, 0.5], [660, 0.68]]) {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + dt);
        g.gain.exponentialRampToValueAtTime(0.15, t + dt + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.16);
        o.connect(g).connect(audioCtx.destination);
        o.start(t + dt);
        o.stop(t + dt + 0.17);
      }
    };
    beep();
    const iv = setInterval(beep, 2200);
    return () => { stopped = true; clearInterval(iv); };
  }

  function showRinging(call, from) {
    stopRinging();
    const u = user(from) || { name: '알 수 없음' };
    const isVideo = call.kind === 'video';
    const el = h('div', { class: 'ring-card' },
      avatar(u, 56),
      h('div', { class: 'ring-info' },
        h('div', { class: 'ring-name' }, u.name),
        h('div', { class: 'ring-sub' }, `${isVideo ? '영상' : '음성'} 통화 수신 중…`)),
      h('div', { class: 'ring-btns' },
        h('button', { class: 'ring-btn decline', title: '거절', onclick: () => { socket.send('call.decline', { callId: call.id }); stopRinging(); } }, '✕'),
        h('button', { class: 'ring-btn accept', title: '음성으로 받기', onclick: () => join(call.id, false).catch((e) => toast(e.message, 'error')) }, '📞'),
        isVideo ? h('button', { class: 'ring-btn accept', title: '영상으로 받기', onclick: () => join(call.id, true).catch((e) => toast(e.message, 'error')) }, '📹') : null));
    document.body.append(el);
    const stop = ringtone();
    ringing = { call, el, stop };
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const n = new Notification(`${u.name} 님의 ${isVideo ? '영상' : '음성'} 통화`, { body: '클릭하여 메신저로 이동', tag: `call-${call.id}`, requireInteraction: true });
      n.onclick = () => { window.focus(); n.close(); };
      ringing.notif = n;
    }
  }

  function stopRinging() {
    if (!ringing) return;
    ringing.stop();
    ringing.el.remove();
    ringing.notif?.close();
    ringing = null;
  }

  addEventListener('beforeunload', () => { if (cur) socket.send('call.leave', { callId: cur.id }); });

  return {
    start, join, leave,
    get current() { return cur ? { id: cur.id, cid: cur.cid } : null; },
    callForConv: (cid) => [...S.calls.values()].find((c) => c.cid === cid) || null,
    show: () => setMinimized(false),
  };
}

export function hasMediaSupport() {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia;
}

