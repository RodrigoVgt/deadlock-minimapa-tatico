// Roda todos os testes automáticos em sequência e mostra um resumo.
// Uso: npm test   (ou: node tests/run-all.js)
// Os testes não são obrigatórios para usar o app; servem para conferir que uma mudança não quebrou nada.
const { spawnSync } = require('child_process');
const path = require('path');

try { require.resolve('jsdom'); } catch (_) {
  console.error('Falta o jsdom. Rode "npm install" (ele está em devDependencies) e tente de novo.');
  process.exit(1);
}

const suites = [
  ['Campo de tempo', ['test-time-input.js']],
  ['Momentos e exportação em zip', ['test-moments.js']],
  ['Desenhos sem momento', ['test-loose.js']],
  ['Salvamento automático (app desktop)', ['test-autosave.js', 'desktop']],
  ['Salvamento automático (navegador)', ['test-autosave.js', 'browser']],
];

let failed = 0;
const t0 = Date.now();
for (const [name, [file, ...args]] of suites) {
  process.stdout.write(`• ${name}… `);
  const r = spawnSync(process.execPath, [path.join(__dirname, file), ...args], { encoding: 'utf8' });
  const out = (r.stdout || '') + (r.stderr || '');
  if (r.status === 0) {
    const n = (out.match(/^ok /gm) || []).length;
    console.log(`ok (${n} verificações)`);
  } else {
    failed++;
    console.log('FALHOU');
    console.log(out.split('\n').filter((l) => !l.startsWith('ok ')).join('\n').trim().replace(/^/gm, '    '));
  }
}
console.log(`\n${failed ? failed + ' bateria(s) com falha' : 'Tudo certo'} em ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
console.log('Opcional: "node tests/render-moment.js" gera PNGs de exemplo (precisa de @napi-rs/canvas).');
process.exit(failed ? 1 : 0);
