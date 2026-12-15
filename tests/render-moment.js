// Gera o zip de momentos com um canvas real (@napi-rs/canvas) e dados sintéticos,
// para conferir visualmente o layout do PNG exportado.
// Uso: node tests/render-moment.js [pasta de saída]
// Opcional: precisa de @napi-rs/canvas (npm i --no-save @napi-rs/canvas); sem ele, é pulado.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const { ROOT, loadProject, readZip } = require('./helpers');
let createCanvas;
try { ({ createCanvas } = require('@napi-rs/canvas')); } catch (_) {
  console.log('Pulado: instale @napi-rs/canvas para gerar os PNGs (npm i --no-save @napi-rs/canvas).');
  process.exit(0);
}

const root = ROOT;
const outDir = process.argv[2] || path.join(os.tmpdir(), 'minimapa-render');
const { html, appJs } = loadProject(root);
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;

const noop = new Proxy(function () {}, { get: () => noop, apply: () => noop, set: () => true });
const real = new WeakMap();
w.HTMLCanvasElement.prototype.getContext = function () {
  if (this.id === 'map' || this.id === 'track') return noop;
  let cv = real.get(this);
  if (!cv || cv.width !== this.width || cv.height !== this.height) { cv = createCanvas(this.width, this.height); real.set(this, cv); }
  return cv.getContext('2d');
};
w.HTMLCanvasElement.prototype.toBlob = function (cb) {
  const buf = real.get(this).toBuffer('image/png');
  cb({ arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });
};
w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AAAA';
w.ResizeObserver = class { observe() {} };
w.TextEncoder = TextEncoder;
w.fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.includes('/assets/map') ? { radius: 10752, images: { mid: 'x.png' }, objective_positions: {"team0_core":{"left_relative":0.2905,"top_relative":0.92},"team1_core":{"left_relative":0.4095,"top_relative":0},"team0_titan":{"left_relative":0.3905,"top_relative":0.8236},"team1_titan":{"left_relative":0.5095,"top_relative":0.0757},"team0_tier2_1":{"left_relative":0.1583,"top_relative":0.6702},"team0_tier2_3":{"left_relative":0.3901,"top_relative":0.6115},"team0_tier2_4":{"left_relative":0.7117,"top_relative":0.6853},"team1_tier2_1":{"left_relative":0.1981,"top_relative":0.2164},"team1_tier2_3":{"left_relative":0.5099,"top_relative":0.2885},"team1_tier2_4":{"left_relative":0.7497,"top_relative":0.2279},"team0_tier1_1":{"left_relative":0.069,"top_relative":0.5363},"team0_tier1_3":{"left_relative":0.45,"top_relative":0.5333},"team0_tier1_4":{"left_relative":0.7774,"top_relative":0.5423},"team1_tier1_1":{"left_relative":0.1226,"top_relative":0.3577},"team1_tier1_3":{"left_relative":0.45,"top_relative":0.3667}}, zipline_paths: [{"origin":[-1280,-10774,1472],"color":"#29b1cc","P0_points":[[0,0,0],[0,1158,288],[0,1847,708],[1200,9000,0],[2560,21000,0]],"P1_points":[[0,0,0],[0,-328,-148],[0,-328,-240],[-600,-2500,0],[0,-2000,0]],"P2_points":[[16,606,26],[0,430,186],[0,430,265],[600,2500,0],[0,0,0]]}] } : []) });
let saved = null;
w.desktop = { isElectron: true, saveFile: async (o) => { saved = o; return 'momentos.zip'; /* caminho simulado do "salvar como" */ } };
w.eval(appJs);

(async () => {
  const { S } = w.__minimap;
  // Partida sintética: 12 heróis espalhados
  const names = ['Abrams', 'Bebop', 'Dynamo', 'Haze', 'Infernus', 'Ivy', 'Kelvin', 'Lady Geist', 'Lash', 'McGinnis', 'Mo & Krill', 'Paradox'];
  const players = names.map((n, i) => {
    const team = i < 6 ? 0 : 1;
    const N = 2501, u = new Float32Array(N), v = new Float32Array(N), alive = new Uint8Array(N).fill(1);
    for (let k = 0; k < N; k++) { u[k] = 0.25 + 0.5 * ((i % 6) / 5) + 0.02 * Math.sin(k / 9 + i); v[k] = (team ? 0.32 : 0.68) + 0.03 * Math.cos(k / 7 + i); }
    return { slot: i + 1, team, hero: { name: n }, name: 'Jogador ' + (i + 1), path: { n: N, u, v, alive, k: 1, s: 0 }, deaths: [], stats: [{ t: 0, nw: 0, assists: 0, level: 1 }, { t: 2500, nw: 40000 + i * 900, assists: 3, level: 30 }], items: [] };
  });
  S.match = { id: 153765007, duration: 2500, players, bySlot: new Map(players.map((p) => [p.slot, p])), towerFall: new Map([['0:1', 500], ['1:3', 900], ['0:5', 1200]]), kills: [{ t: 600, killer: 2, victim: 8 }, { t: 700, killer: 9, victim: 3 }, { t: 800, killer: 4, victim: 10 }], objectives: [], midBoss: [] };
  S.items = new Map();
  S.moments = [
    { t: 920, note: 'Archmother rotaciona três heróis pro meio enquanto a lane direita fica vazia.\nHidden King deveria ter recuado o Bebop em vez de forçar a luta embaixo do Walker. Repare no Dynamo chegando pela zipline: é ele que decide a luta.' },
    { t: 1500, note: '' },
  ];
  S.drawings = [
    { type: 'arrow', pts: [[0.42, 0.62], [0.55, 0.45]], color: '#ffd23f', w: 5, t: 920 },
    { type: 'circle', pts: [[0.5, 0.4], [0.58, 0.4]], color: '#ff4d4d', w: 4, t: 920 },
    { type: 'text', pts: [[0.6, 0.5]], text: 'rotação!', color: '#ffffff', w: 6, t: 920 },
    { type: 'rect', pts: [[0.2, 0.6], [0.35, 0.75]], color: '#3ddc84', w: 4, t: 1500 },
    { type: 'arrow', pts: [[0.1, 0.1], [0.2, 0.15]], color: '#4cc9ff', w: 4, t: null },
  ];
  w.document.getElementById('btnExport').click();
  for (let i = 0; i < 60 && !saved; i++) await new Promise((r) => setTimeout(r, 50));
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of readZip(saved.data)) fs.writeFileSync(path.join(outDir, f.name), f.data);
  console.log(`PNGs e roteiro gravados em ${outDir}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
