// Testa desenhos soltos (sem momento): adoção pelo M e o botão "Prender ao momento atual" (jsdom).
// Uso: node tests/test-loose.js
const { JSDOM } = require('jsdom');
const { ROOT, loadProject, makeChecker, readZip } = require('./helpers');

const root = process.argv[2] || ROOT;
const { html, appJs } = loadProject(root);

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;

const noop = new Proxy(function () {}, { get: (t, k) => (k === 'measureText' ? (s) => ({ width: String(s).length * 18 }) : noop), apply: () => noop, set: () => true });
w.HTMLCanvasElement.prototype.getContext = () => noop;
w.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 });
w.HTMLCanvasElement.prototype.setPointerCapture = () => {};
const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
w.HTMLCanvasElement.prototype.toBlob = function (cb) { cb({ arrayBuffer: async () => FAKE_PNG.buffer.slice(0) }); };
w.ResizeObserver = class { observe() {} };
w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AAAA';
w.TextEncoder = TextEncoder; // existe no Electron/Chromium; o jsdom não traz
w.fetch = async (url) => ({
  ok: true, status: 200,
  json: async () => (url.includes('/assets/map') ? { radius: 10752, images: { mid: 'x.png' }, objective_positions: {} } : []),
});
let saved = null;
w.desktop = { isElectron: true, saveFile: async (o) => { saved = o; return 'momentos.zip'; /* caminho simulado do "salvar como" */ } };

w.eval(appJs);

const { eq, done } = makeChecker();
const tick = () => new Promise((r) => setTimeout(r, 50));
const doc = w.document;
const key = (el, k, extra = {}) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, ...extra }));
const canvas = doc.getElementById('map');
const ptr = (type, x, y) => canvas.dispatchEvent(new w.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true }));
const drawArrow = (x1, y1, x2, y2) => { ptr('pointerdown', x1, y1); ptr('pointermove', x2, y2); ptr('pointerup', x2, y2); };

(async () => {
  const { S } = w.__minimap;
  S.match = { id: 154012657, duration: 2500, players: [], kills: [], objectives: [], midBoss: [], bySlot: new Map() };
  S.dirty = true; await tick();
  eq('sem opção Prender na tela', doc.getElementById('optPin'), null);

  // Desenhos soltos de versão anterior que guardavam o tempo: M no mesmo tempo os adota
  S.drawings.push(...[0, 1, 2, 3].map(() => ({ type: 'pen', pts: [[0.3, 0.3], [0.35, 0.4]], color: '#ff4d4d', w: 4, t: null, at: 1321 })));
  S.t = 1321; S.dirty = true; await tick();
  key(doc.body, 'm'); await tick();
  eq('M em 22:01 adota os traços feitos ali', [S.moments.map((m) => m.t), S.drawings.every((d) => d.t === 1321)], [[1321], true]);
  eq('aviso no status', doc.getElementById('status').textContent, '4 desenhos feitos neste tempo entraram no momento 22:01.');
  doc.activeElement.blur(); await tick();

  // Desenhar em 6:48 cria outro momento só com o traço novo
  key(doc.body, 'p');
  S.t = 408; S.dirty = true; await tick();
  ptr('pointerdown', 600, 600); ptr('pointermove', 650, 650); ptr('pointerup', 650, 650); await tick();
  eq('6:48 tem só o traço novo', [S.moments.map((m) => m.t), S.drawings.filter((d) => d.t === 408).length, S.drawings.filter((d) => d.t === 1321).length], [[408, 1321], 1, 4]);
  eq('novo momento vem marcado para exportar', S.moments.map((m) => m.export), [true, true]);

  // Desenhos fixos antigos (sem "at", como os do usuário): caixa + botão
  S.drawings.push({ type: 'pen', pts: [[0.1, 0.1], [0.2, 0.2]], color: '#f00', w: 4, t: null });
  S.drawings.push({ type: 'pen', pts: [[0.3, 0.1], [0.4, 0.2]], color: '#f00', w: 4, t: null });
  S.momentsDirty = true; S.dirty = true; await tick();
  const box = doc.getElementById('looseBox');
  eq('caixa de fixos aparece', [box.hidden, box.querySelector('span').textContent.startsWith('2 desenhos fixos')], [false, true]);
  S.t = 1320; // perto de 22:01: o botão usa esse momento
  doc.getElementById('btnAdoptLoose').click(); await tick();
  eq('botão prende os fixos ao momento atual', [S.drawings.filter((d) => d.t == null).length, S.drawings.filter((d) => d.t === 1321).length, S.t], [0, 6, 1321]);
  eq('caixa some', box.hidden, true);
  key(doc.body, 'z', { ctrlKey: true }); await tick();
  eq('Ctrl+Z desfaz', S.drawings.filter((d) => d.t == null).length, 2);

  // Em tempo sem momento, o botão cria um momento ali
  S.t = 2000; doc.getElementById('btnAdoptLoose').click(); await tick();
  eq('sem momento perto, cria um', [S.moments.map((m) => m.t), S.drawings.filter((d) => d.t === 2000).length], [[408, 1321, 2000], 2]);

  done();
})().catch((e) => { console.error(e); process.exit(1); });
