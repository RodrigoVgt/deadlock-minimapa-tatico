// Testa momentos (Timeline) e a exportação em zip numa página simulada (jsdom).
// Uso: node tests/test-moments.js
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
  // Sem partida, desenho fica fixo (não há tempo)
  key(doc.body, 'a');
  drawArrow(100, 100, 300, 300);
  eq('sem partida: desenho fixo', [S.moments.length, S.drawings[0].t], [0, null]);
  S.match = { id: 153765007, duration: 2500, players: [], kills: [], objectives: [], midBoss: [], bySlot: new Map() };
  S.dirty = true; await tick();

  // Com partida: todo desenho cria/entra num momento e abre a aba Timeline
  S.t = 920.4; S.dirty = true; await tick();
  drawArrow(200, 200, 400, 250);
  await tick();
  eq('cria momento em 15:20', S.moments.map((m) => m.t), [920]);
  eq('aba Timeline aberta', doc.getElementById('tabMoments').hidden, false);
  eq('lista mostra 1 momento', doc.querySelectorAll('#momentList .moment').length, 1);

  // Desenho a 1 s de distância entra no mesmo momento
  S.t = 921; drawArrow(500, 500, 600, 600); await tick();
  eq('snap no mesmo momento', [S.moments.length, S.drawings.filter((d) => d.t === 920).length], [1, 2]);
  eq('contador de desenhos', doc.querySelector('#momentList .minfo').textContent, '#1 · 2 desenhos');

  // Outro momento mais à frente
  S.t = 930; drawArrow(700, 700, 800, 650); await tick();
  eq('segundo momento', S.moments.map((m) => m.t), [920, 930]);
  eq('contador na aba', doc.getElementById('momentCount').textContent, '(2)');

  // Só o momento ativo aparece (mais próximo, dentro de ±8 s)
  S.t = 921; S.dirty = true; await tick();
  eq('painel destaca 15:20', doc.querySelector('#momentList .moment.active').dataset.mt, '920');
  S.t = 950; S.dirty = true; await tick();
  eq('fora da janela: nenhum ativo', doc.querySelector('#momentList .moment.active'), null);

  // Texto do momento
  const ta = doc.querySelector('#momentList [data-mt="920"] textarea');
  ta.focus();
  await tick();
  eq('focar o texto leva ao momento', S.t, 920);
  ta.value = 'Archmother rotaciona pro meio.\nHidden King deveria ter recuado.';
  ta.dispatchEvent(new w.Event('input', { bubbles: true }));
  eq('texto salvo no momento', S.moments[0].note, 'Archmother rotaciona pro meio.\nHidden King deveria ter recuado.');
  // Digitar no texto não aciona atalhos
  const toolBefore = S.tool; key(ta, 'e'); key(ta, 'm');
  eq('atalhos ignorados no texto', [S.tool, S.moments.length], [toolBefore, 2]);
  ta.blur(); await tick();

  // Navegação [ e ]
  S.t = 0;
  key(doc.body, ']'); eq('] vai para o 1º', S.t, 920);
  key(doc.body, ']'); eq('] vai para o 2º', S.t, 930);
  key(doc.body, ']'); eq('] no último fica', S.t, 930);
  key(doc.body, '['); eq('[ volta', S.t, 920);

  // + Momento (tecla M) num tempo sem nada, depois some se ficar vazio
  S.t = 1500; key(doc.body, 'm'); await tick();
  eq('M cria momento em 25:00', S.moments.map((m) => m.t), [920, 930, 1500]);
  const ta3 = doc.querySelector('#momentList [data-mt="1500"] textarea');
  eq('texto do novo momento focado', doc.activeElement === ta3, true);
  ta3.blur(); await tick(); await tick();
  eq('momento vazio some ao sair', S.moments.map((m) => m.t), [920, 930]);

  // Exportar: zip com PNGs + roteiro + análise
  doc.getElementById('btnExport').click();
  for (let i = 0; i < 20 && !saved; i++) await tick();
  eq('exportou com encoding binário', saved && [saved.encoding, saved.defaultName], ['binary', 'momentos-153765007.zip']);
  let zip = readZip(saved.data);
  const file = (name) => zip.find((f) => f.name === name).data.toString('utf8');
  const listing = zip.map((f) => f.name);
  eq('arquivos no zip', listing, ['01_15m20s.png', '02_15m30s.png', 'momentos.md', 'analise-153765007.dlmap.json']);
  eq('botão mostra quantos', doc.getElementById('btnExport').textContent, 'Exportar (2)');
  eq('zip íntegro (CRC de todos os arquivos)', zip.every((f) => f.crcOk), true);
  eq('PNGs começam com a assinatura PNG', zip.filter((f) => f.name.endsWith('.png')).every((f) => f.data[0] === 0x89 && f.data[1] === 0x50), true);
  const md = file('momentos.md');
  eq('roteiro tem o texto', md.includes('Archmother rotaciona pro meio.'), true);
  const an = JSON.parse(file('analise-153765007.dlmap.json'));
  eq('análise guarda momentos', an.moments.map((m) => m.t), [920, 930]);

  // Desmarcar "exportar" tira o momento do zip
  {
    const cb = doc.querySelector('#momentList [data-mt="920"] .mexp input');
    cb.checked = false; cb.dispatchEvent(new w.Event('change', { bubbles: true }));
    eq('desmarcado: flag e visual', [S.moments[0].export, doc.querySelector('#momentList [data-mt="920"]').classList.contains('noexport'), doc.getElementById('btnExport').textContent], [false, true, 'Exportar (1)']);
    eq('Exportar todos fica indeterminado', doc.querySelector('#expAll input').indeterminate, true);
    saved = null;
    doc.getElementById('btnExport').click();
    for (let i = 0; i < 20 && !saved; i++) await tick();
    zip = readZip(saved.data);
    eq('zip só com o marcado', zip.map((f) => f.name), ['01_15m30s.png', 'momentos.md', 'analise-153765007.dlmap.json']);
    const md2 = file('momentos.md');
    eq('roteiro só com o marcado', [md2.includes('15:30'), md2.includes('Archmother')], [true, false]);
    const an2 = JSON.parse(file('analise-153765007.dlmap.json'));
    eq('análise guarda a marcação', an2.moments.map((m) => m.export), [false, true]);
    // nenhum marcado: avisa e não exporta
    const all = doc.querySelector('#expAll input');
    all.checked = false; all.dispatchEvent(new w.Event('change', { bubbles: true })); await tick();
    saved = null; doc.getElementById('btnExport').click(); await tick();
    eq('nenhum marcado: não exporta e avisa', [saved, doc.getElementById('status').textContent.startsWith('Nenhum momento marcado')], [null, true]);
    all.checked = true; all.dispatchEvent(new w.Event('change', { bubbles: true })); await tick();
    eq('Exportar todos remarca', [S.moments.every((m) => m.export), doc.getElementById('btnExport').textContent], [true, 'Exportar (2)']);
  }

  // Sem momentos (ou Shift), exporta a imagem atual
  saved = null;
  doc.getElementById('btnExport').dispatchEvent(new w.MouseEvent('click', { shiftKey: true, bubbles: true }));
  for (let i = 0; i < 20 && !saved; i++) await tick();
  eq('Shift+Exportar = imagem atual', saved && saved.encoding, 'dataurl');

  // Apagar momento apaga seus desenhos; Ctrl+Z desfaz
  const nDraw = S.drawings.length;
  doc.querySelector('#momentList [data-mt="930"] .mdel').click(); await tick();
  eq('apagou momento e desenho', [S.moments.map((m) => m.t), S.drawings.length], [[920], nDraw - 1]);
  key(doc.body, 'z', { ctrlKey: true }); await tick();
  eq('Ctrl+Z restaura', [S.moments.map((m) => m.t), S.drawings.length], [[920, 930], nDraw]);
  eq('Ctrl+Z mantém o texto', S.moments[0].note.startsWith('Archmother'), true);

  // Borracha: apagar o único desenho de um momento sem texto remove o momento
  S.t = 930; S.dirty = true; key(doc.body, 'e');
  ptr('pointerdown', 750, 675); ptr('pointerup', 750, 675); await tick();
  eq('borracha remove momento vazio', S.moments.map((m) => m.t), [920]);

  done();
})().catch((e) => { console.error(e); process.exit(1); });
