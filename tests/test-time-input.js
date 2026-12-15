// Testa o campo de tempo do Minimapa Tático numa página simulada (jsdom).
// Uso: node tests/test-time-input.js
const { JSDOM } = require('jsdom');
const { ROOT, loadProject, makeChecker, readZip } = require('./helpers');

const root = process.argv[2] || ROOT;
const { html, appJs } = loadProject(root);

const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;

// Canvas sem implementação: devolve um contexto que aceita qualquer chamada.
const noop = new Proxy(function () {}, { get: () => noop, apply: () => noop, set: () => true });
w.HTMLCanvasElement.prototype.getContext = () => noop;
w.ResizeObserver = class { observe() {} };
// API falsa: mapa e heróis mínimos.
w.fetch = async (url) => ({
  ok: true, status: 200,
  json: async () => (url.includes('/assets/map') ? { radius: 10752, images: { mid: 'x.png' }, objective_positions: {} } : []),
});

w.eval(appJs);

const { eq, done } = makeChecker();

(async () => {
  const { S, parseTime } = w.__minimap;

  // 1) Formatos aceitos
  const cases = {
    '12:30': 750, '0:05': 5, '1:2': 62, '12': 720, '5': 300, '1230': 750, '930': 570,
    '12m30s': 750, '12m': 720, '12m30': 750, '45s': 45, ' 12 : 30 ': 750, '12.30': 750, '12,30': 750,
    '12:75': null, '1290': null, 'abc': null, '': null, '-3': null,
  };
  for (const [inp, want] of Object.entries(cases)) eq(`parseTime(${JSON.stringify(inp)})`, parseTime(inp), want);

  // 2) Comportamento do campo com uma partida carregada (falsa, 41:40)
  S.match = { id: 1, duration: 2500, players: [], kills: [], objectives: [], midBoss: [], bySlot: new Map() };
  S.dirty = true;
  await new Promise((r) => setTimeout(r, 60));
  const ti = w.document.getElementById('timeInput');
  const key = (el, k) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true }));

  eq('total exibido', w.document.getElementById('timeTotal').textContent, '/ 41:40');

  // Atalho G foca o campo
  key(w.document.body, 'g');
  eq('G foca o campo', w.document.activeElement === ti, true);

  // Enquanto digita, o loop não sobrescreve o valor
  ti.value = '15:';
  S.t = 100; S.dirty = true;
  await new Promise((r) => setTimeout(r, 60));
  eq('não sobrescreve enquanto digita', ti.value, '15:');

  ti.value = '15:20';
  key(ti, 'Enter');
  await new Promise((r) => setTimeout(r, 60));
  eq('Enter vai para 15:20', S.t, 920);
  eq('campo perde o foco', w.document.activeElement === ti, false);
  eq('campo mostra 15:20', ti.value, '15:20');

  // Tempo inválido: não mexe no tempo e marca o campo
  ti.focus(); ti.value = '99:99'; key(ti, 'Enter');
  eq('inválido mantém o tempo', S.t, 920);
  eq('inválido marca o campo', ti.classList.contains('invalid'), true);
  eq('inválido mantém o foco', w.document.activeElement === ti, true);

  // Esc cancela e restaura o tempo atual
  key(ti, 'Escape');
  await new Promise((r) => setTimeout(r, 60));
  eq('Esc restaura o valor', ti.value, '15:20');

  // Além do fim: vai para o final
  ti.focus(); ti.value = '60'; key(ti, 'Enter');
  eq('além do fim vai para o final', S.t, 2500);

  // Teclas digitadas no campo não acionam atalhos (ex.: "e" não troca para borracha)
  ti.focus(); const before = S.tool; key(ti, 'e'); key(ti, ' ');
  eq('atalhos ignorados no campo', [S.tool, S.playing], [before, false]);

  done();
})();
