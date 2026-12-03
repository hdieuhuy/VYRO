"use strict";

// Self-contained: Chrome serializes this function into the selected tab.
globalThis.VyroUniversalPip = async function (desired) {
  if (/(^|\.)tiktok\.com$/i.test(globalThis.location?.hostname || '')) {
    return { pipControl: true, pipOpen: false, pipCanOpen: false, ok: false,
      frameOrigins: [], hint: 'VYRO không hỗ trợ hoặc thao tác trên TikTok.', error: 'TikTok đã được gỡ khỏi VYRO.' };
  }
  const videos = [], documents = [], visited = new Set(), frameOrigins = new Set();
  function scan(root, depth = 0) {
    try { if (/(^|\.)tiktok\.com$/i.test(root?.location?.hostname || '')) return; } catch { return; }
    if (!root || visited.has(root) || depth > 16) return;
    visited.add(root);
    if (root.nodeType === 9) documents.push(root);
    for (const video of root.querySelectorAll('video')) videos.push(video);
    for (const frame of root.querySelectorAll('iframe')) {
      try {
        if (frame.contentDocument) { scan(frame.contentDocument, depth + 1); continue; }
      } catch { /* Cross-origin frame needs a separate host grant. */ }
      try {
        const rect = frame.getBoundingClientRect();
        if (rect.width < 160 || rect.height < 90) continue;
        const url = new URL(frame.src, document.baseURI);
        if (/^https?:$/.test(url.protocol) && !/(^|\.)tiktok\.com$/i.test(url.hostname)) frameOrigins.add(url.origin + '/*');
      } catch { /* Missing/opaque frame URL. */ }
    }
    for (const node of root.querySelectorAll('*')) {
      if (node.shadowRoot) scan(node.shadowRoot, depth + 1);
    }
  }
  scan(document);
  const owner = documents.find(doc => doc.pictureInPictureElement);
  const candidates = videos.map(video => {
    const doc = video.ownerDocument;
    const style = doc.defaultView.getComputedStyle(video), rect = video.getBoundingClientRect();
    const width = Math.max(0, Math.min(rect.right, doc.defaultView.innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, doc.defaultView.innerHeight) - Math.max(rect.top, 0));
    return { video, area: width * height, visible: video.isConnected !== false && style.display !== 'none' &&
      style.visibility !== 'hidden' && style.opacity !== '0' && width > 0 && height > 0 };
  }).filter(item => item.visible && item.video.readyState >= 1 && item.video.videoWidth > 0 &&
    item.video.ownerDocument.pictureInPictureEnabled && typeof item.video.requestPictureInPicture === 'function');
  const largest = Math.max(0, ...candidates.map(item => item.area));
  const substantial = candidates.filter(item => item.area >= largest * 0.5);
  substantial.sort((a, b) => Number(!b.video.paused && !b.video.ended) - Number(!a.video.paused && !a.video.ended) || b.area - a.area);
  const video = substantial[0]?.video;
  const state = () => ({ pipControl: true, pipMode: 'native-web', pipOpen: documents.some(doc => !!doc.pictureInPictureElement),
    pipCanOpen: !!video, hasVideo: videos.length > 0, frameOrigins: [...frameOrigins],
    candidateArea: substantial[0]?.area || 0,
    hint: !video ? (frameOrigins.size ? 'Player nằm trong iframe khác tên miền. Bấm Cấp quyền player bên dưới rồi thử lại.' : videos.length ? 'Video chưa sẵn sàng hoặc trang chặn PiP. Hãy bấm Play và chờ video chạy.' : 'Chưa có video trong trang. Đóng popup, bấm nút Play lớn rồi mở VYRO lại.') : '' });
  if (typeof desired !== 'boolean') return state();
  if (desired === state().pipOpen) return { ...state(), ok: true };
  try {
    if (!desired) await owner.exitPictureInPicture();
    else {
      if (!video) return { ...state(), ok: false, error: 'Chưa tìm thấy video sẵn sàng. Hãy phát video; video nhúng khác tên miền có thể chưa truy cập được.' };
      const disabled = video.getAttribute('disablepictureinpicture');
      const restore = () => { if (disabled !== null) video.setAttribute('disablepictureinpicture', disabled); };
      if (disabled !== null) video.removeAttribute('disablepictureinpicture');
      try {
        await video.requestPictureInPicture();
        if (disabled !== null) video.addEventListener('leavepictureinpicture', restore, { once: true });
      } catch (error) { restore(); throw error; }
    }
    return { ...state(), ok: state().pipOpen === desired };
  } catch {
    return { ...state(), ok: false, error: 'Trang hoặc Chrome từ chối PiP. Hãy phát video và thử lại; một số player không cho phép PiP.' };
  }
};

// Inspect accessible frames separately; only the selected frame receives an open/close action.
globalThis.VyroInspectFrames = async function (tabId) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'ISOLATED', func: VyroUniversalPip });
  const states = results.filter(item => item.result?.pipControl);
  const selected = states.find(item => item.result.pipOpen) || states.filter(item => item.result.pipCanOpen)
    .sort((a, b) => b.result.candidateArea - a.result.candidateArea)[0] || states[0];
  if (!selected) return null;
  return { ...selected.result, frameId: selected.frameId,
    frameOrigins: [...new Set(states.flatMap(item => item.result.frameOrigins || []))] };
};
