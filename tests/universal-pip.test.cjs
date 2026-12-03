const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
function fixture() {
  const doc = { nodeType: 9, videos: [], frames: [], nodes: [], pictureInPictureEnabled: true,
    defaultView: { innerWidth: 1000, innerHeight: 800, getComputedStyle: v => v.style },
    querySelectorAll(s) { return s === 'video' ? this.videos : s === 'iframe' ? this.frames : this.nodes; },
    async exitPictureInPicture() { const v = this.pictureInPictureElement; this.pictureInPictureElement = null; v?.leave?.(); }
  };
  const ctx = { document: doc };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/universal-pip.js'), 'utf8'), ctx);
  function video(area = 500, paused = false) {
    const attrs = new Map();
    const v = { ownerDocument: doc, readyState: 3, videoWidth: 1920, isConnected: true, paused,
      style: { display: 'block', visibility: 'visible', opacity: '1' },
      getBoundingClientRect: () => ({ left: 0, top: 0, right: area, bottom: 400 }),
      getAttribute: n => attrs.get(n) ?? null, setAttribute: (n, x) => attrs.set(n, x), removeAttribute: n => attrs.delete(n),
      addEventListener: (n, cb) => { if (n === 'leavepictureinpicture') v.leave = cb; },
      async requestPictureInPicture() { doc.pictureInPictureElement = v; }
    }; doc.videos.push(v); return v;
  }
  return { doc, video, run: ctx.VyroUniversalPip };
}
test('universal PiP inspects without opening, then opens/closes without changing playback', async () => {
  const app = fixture(), v = app.video(600, true);
  assert.equal((await app.run()).pipCanOpen, true);
  assert.equal(app.doc.pictureInPictureElement, undefined);
  assert.equal((await app.run(true)).ok, true);
  assert.equal(app.doc.pictureInPictureElement, v);
  assert.equal(v.paused, true);
  assert.equal((await app.run(false)).pipOpen, false);
});
test('universal PiP ignores hidden/loading/audio-only players and tiny playing previews', async () => {
  const app = fixture(), main = app.video(800, true);
  app.video(100); const hidden = app.video(900); hidden.style.display = 'none';
  const audio = app.video(900); audio.videoWidth = 0;
  const loading = app.video(900); loading.readyState = 0;
  await app.run(true); assert.equal(app.doc.pictureInPictureElement, main);
});
test('universal PiP restores disabled attribute after close and API rejection', async () => {
  const app = fixture(), v = app.video(); v.setAttribute('disablepictureinpicture', 'original');
  await app.run(true); assert.equal(v.getAttribute('disablepictureinpicture'), null);
  await app.run(false); assert.equal(v.getAttribute('disablepictureinpicture'), 'original');
  v.requestPictureInPicture = async () => { throw Error('Denied'); };
  assert.equal((await app.run(true)).ok, false);
  assert.equal(v.getAttribute('disablepictureinpicture'), 'original');
});
test('universal PiP finds videos in accessible frames and open shadow roots while ignoring cross-origin frames', async () => {
  const app = fixture(), v = app.video(); app.doc.videos = [];
  const shadow = { querySelectorAll: s => s === 'video' ? [v] : [] };
  const child = { nodeType: 9, querySelectorAll: s => s === '*' ? [{ shadowRoot: shadow }] : [] };
  app.doc.frames = [{ contentDocument: child }, { get contentDocument() { throw Error('Cross origin'); } }];
  assert.equal((await app.run()).pipCanOpen, true);
  assert.equal((await app.run(true)).ok, true);
});
test('universal PiP reports unavailable video or permissions rather than claiming success', async () => {
  const app = fixture(); assert.equal((await app.run()).pipCanOpen, false);
  assert.equal((await app.run(true)).ok, false);
  app.video(); app.doc.pictureInPictureEnabled = false;
  assert.equal((await app.run(true)).ok, false);
});

test('universal PiP distinguishes click-to-load posters from cross-origin players requiring permission', async () => {
  const app = fixture();
  assert.match((await app.run()).hint, /Play lớn/);
  app.doc.frames = [{ src: 'https://player.example/embed/1', getBoundingClientRect: () => ({ width: 800, height: 450 }), contentDocument: null },
    { src: 'https://ad.example/pixel', getBoundingClientRect: () => ({ width: 1, height: 1 }), contentDocument: null }];
  // Supply URL globals to the serialized function's context through a fresh fixture.
  const ctx = { document: app.doc, URL };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/universal-pip.js'), 'utf8'), ctx);
  const state = await ctx.VyroUniversalPip();
  assert.deepEqual(Array.from(state.frameOrigins), ['https://player.example/*']);
  assert.match(state.hint, /Cấp quyền/);
  assert.equal(state.pipCanOpen, false);
});

test('frame inspector chooses the ready iframe player rather than an empty top document', async () => {
  let target;
  const ctx = { chrome: { scripting: { executeScript: async args => {
    target = args.target;
    return [{ frameId: 0, result: { pipControl: true, pipCanOpen: false, frameOrigins: ['https://player.example/*'] } },
      { frameId: 4, result: { pipControl: true, pipCanOpen: true, candidateArea: 20000, frameOrigins: [] } },
      { frameId: 5, result: { pipControl: true, pipCanOpen: true, candidateArea: 100, frameOrigins: [] } }];
  } } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/universal-pip.js'), 'utf8'), ctx);
  const state = await ctx.VyroInspectFrames(7);
  assert.equal(target.allFrames, true);
  assert.equal(target.tabId, 7);
  assert.equal(state.frameId, 4);
  assert.equal(state.pipCanOpen, true);
  assert.deepEqual(Array.from(state.frameOrigins), ['https://player.example/*']);
});

test('frame inspector prioritizes the PiP owner for closure over a larger unselected video', async () => {
  const ctx = { chrome: { scripting: { executeScript: async () => [
    { frameId: 0, result: { pipControl: true, pipCanOpen: true, candidateArea: 999999 } },
    { frameId: 12, result: { pipControl: true, pipOpen: true, candidateArea: 100 } }
  ] } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/universal-pip.js'), 'utf8'), ctx);
  assert.equal((await ctx.VyroInspectFrames(7)).frameId, 12);
});

test('TikTok is excluded from universal PiP before any DOM scan or playback action', async () => {
  for (const hostname of ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'player.tiktok.com']) {
    const ctx = { location: { hostname }, document: { querySelectorAll() { throw Error('Must not touch TikTok'); } } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/universal-pip.js'), 'utf8'), ctx);
    for (const desired of [undefined, true, false]) {
      const result = await ctx.VyroUniversalPip(desired);
      assert.equal(result.ok, false); assert.equal(result.pipCanOpen, false);
    }
  }
});
