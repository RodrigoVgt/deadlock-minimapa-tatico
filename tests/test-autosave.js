// Testa o salvamento automático e a recuperação: abre o app, trabalha, "fecha",
// abre de novo e recupera. Usa duas páginas jsdom que compartilham o mesmo "arquivo".
// Uso: node tests/test-autosave.js [desktop|browser]
const { JSDOM } = require('jsdom');
const { ROOT, loadProject, makeChecker, readZip } = require('./helpers');

const mode = process.argv[2] || 'desktop';
const root = process.argv[3] || ROOT;
const { html, appJs } = loadProject(root);

let file = null; // conteúdo do autosave.json simulado
let writes = 0, syncWrites = 0;
const sharedStorage = {}; // localStorage compartilhado (modo navegador)

// Metadados mínimos de partida para o loadMatch funcionar sem rede
const fakeMeta = (id) => ({
  match_info: {
    match_id: +id, duration_s: 2500, winning_team: 1, players: [], objectives: [], mid_boss: [],
    match_paths: { interval_s: 1, x_resolution: 16383, y_resolution: 16383, paths: [] },
  },
});

function openApp() {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://app.local/' });
  const w = dom.window;
  const noop = new Proxy(function () {}, { get: () => noop, apply: () => noop, set: () => true });
  w.HTMLCanvasElement.prototype.getContext = () => noop;
  w.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 });
  w.HTMLCanvasElement.prototype.setPointerCapture = () => {};
  w.ResizeObserver = class { observe() {} };
  w.TextEncoder = TextEncoder;
  w.fetch = async (url) => {
    const m = url.match(/matches\/(\d+)\/metadata/);
    return {
      ok: true, status: 200,
      json: async () => (m ? fakeMeta(m[1]) : url.includes('/assets/map') ? { radius: 10752, images: { mid: 'x.png' }, objective_positions: {} } : []),
    };
  };
  if (mode === 'desktop') {
    w.desktop = {
      isElectron: true,
      saveFile: async () => null,
      autosaveRead: async () => file,
      autosaveWrite: async (txt) => { file = txt; writes++; return true; },
      autosaveWriteSync: (txt) => { file = txt; syncWrites++; return true; },
    };
  } else {
    // localStorage compartilhado entre as duas "aberturas"
    Object.defineProperty(w, 'localStorage', { value: {
      getItem: (k) => (k in sharedStorage ? sharedStorage[k] : null),
      setItem: (k, v) => { sharedStorage[k] = String(v); writes++; },
      removeItem: (k) => { delete sharedStorage[k]; },
    } });
  }
  w.eval(appJs);
  return w;
}

const { eq, done } = makeChecker();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log(`--- modo ${mode}`);
  // 1ª abertura: nada guardado, sem faixa
  let w = openApp();
  await sleep(100);
  eq('sem sessão: faixa escondida', w.document.getElementById('restoreBar').hidden, true);

  await w.__minimap.loadMatch('153765007');
  let S = w.__minimap.S;
  eq('partida carregada', S.match && S.match.id, 153765007);
  await sleep(2300);
  eq('partida sem trabalho não grava sessão', mode === 'desktop' ? file : sharedStorage['autosave-v1'] || null, null);

  // trabalha: momento com texto + desenho, e muda o tempo
  S.t = 920; S.opts.pin = true;
  S.moments.push({ t: 920, note: 'rotação pro meio' });
  S.drawings.push({ type: 'arrow', pts: [[0.1, 0.1], [0.2, 0.2]], color: '#fff', w: 4, t: 920 });
  await sleep(2300);
  const store1 = JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']);
  eq('gravou em até 2 s', Object.keys(store1.sessions), ['153765007']);
  eq('gravou momento e texto', store1.sessions['153765007'].snapshot.moments, [{ t: 920, note: 'rotação pro meio' }]);

  // mudança logo antes de fechar: o fechamento grava na hora (síncrono)
  S.moments[0].note = 'rotação pro meio, Dynamo decide';
  w.dispatchEvent(new w.Event('beforeunload'));
  const store2 = JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']);
  eq('ao fechar grava a última mudança', store2.sessions['153765007'].snapshot.moments[0].note, 'rotação pro meio, Dynamo decide');
  if (mode === 'desktop') eq('gravação síncrona no fechamento', syncWrites, 1);
  w.close();

  // 2ª abertura: faixa de recuperação aparece
  w = openApp();
  await sleep(150);
  const bar = w.document.getElementById('restoreBar');
  eq('faixa aparece ao abrir', bar.hidden, false);
  eq('texto da faixa', /partida 153765007 \(1 momento, 1 desenho, às \d\d:\d\d\)/.test(w.document.getElementById('restoreText').textContent), true);

  // enquanto não decide, nada é sobrescrito
  await sleep(2300);
  eq('sessão intacta antes de decidir', JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']).sessions['153765007'].snapshot.moments.length, 1);

  w.document.getElementById('restoreYes').click();
  await sleep(200);
  S = w.__minimap.S;
  eq('recuperou partida, tempo, momento e desenho', [S.match && S.match.id, S.t, S.moments, S.drawings.length], [153765007, 920, [{ t: 920, note: 'rotação pro meio, Dynamo decide', export: true, imageId: null }], 1]);
  eq('faixa some', bar.hidden, true);
  eq('aba Timeline aberta', w.document.getElementById('tabMoments').hidden, false);

  // trocar de partida guarda a anterior e não oferece nada para a nova
  await w.__minimap.loadMatch('150000001');
  await sleep(100);
  eq('outra partida: sem faixa', bar.hidden, true);
  S = w.__minimap.S;
  S.moments.push({ t: 100, note: 'outra' });
  await sleep(2300);
  // voltar para a primeira: oferece recuperar a análise dela
  await w.__minimap.loadMatch('153765007');
  await sleep(100);
  eq('voltar à 1ª oferece recuperar', [bar.hidden, w.document.getElementById('restoreNo').textContent], [false, 'Começar do zero']);
  const st = JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']);
  eq('duas sessões guardadas', Object.keys(st.sessions).sort(), ['150000001', '153765007']);

  // Começar do zero apaga só a sessão desta partida
  w.document.getElementById('restoreNo').click();
  await sleep(50);
  const st2 = JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']);
  eq('descartar apaga só esta', Object.keys(st2.sessions), ['150000001']);

  // apagar todo o trabalho remove a sessão (nada a recuperar)
  await w.__minimap.loadMatch('150000001');
  await sleep(100);
  w.document.getElementById('restoreYes').click();
  await sleep(200);
  S = w.__minimap.S;
  eq('recuperou a 2ª', S.moments.map((m) => m.note), ['outra']);
  S.moments = [];
  await sleep(2300);
  eq('sem trabalho, sessão removida', Object.keys(JSON.parse(mode === 'desktop' ? file : sharedStorage['autosave-v1']).sessions), []);

  done();
})().catch((e) => { console.error(e); process.exit(1); });
