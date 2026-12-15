// Utilidades comuns dos testes: caminhos do projeto, comparação e leitura de zip.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// HTML do app sem a tag <script> (o app.js é executado à parte, com eval) e o código do app.
function loadProject(root = ROOT) {
  const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8').replace(/<script src="app.js"><\/script>/, '');
  const appJs = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  return { html, appJs };
}

// eq(nome, obtido, esperado): imprime ok/FALHA; done() encerra com o código certo.
function makeChecker() {
  let fails = 0;
  const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) fails++;
    console.log(`${ok ? 'ok  ' : 'FALHA'} ${name}: ${JSON.stringify(got)}${ok ? '' : ' (esperado ' + JSON.stringify(want) + ')'}`);
  };
  const done = () => {
    console.log(fails ? `\n${fails} falha(s)` : '\nTodos os testes passaram.');
    process.exit(fails ? 1 : 0);
  };
  return { eq, done };
}

// Lê um zip sem compressão (o formato que o app gera) e confere o CRC de cada arquivo.
// Devolve [{ name, data: Buffer, crcOk }]. Lança erro se a estrutura estiver quebrada.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function readZip(input) {
  const buf = Buffer.from(input);
  // fim do diretório central
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('zip sem diretório central');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('entrada do diretório central inválida');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    if (method !== 0) throw new Error(`método de compressão inesperado em ${name}`);
    if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error(`cabeçalho local inválido em ${name}`);
    const lnlen = buf.readUInt16LE(off + 26), lxlen = buf.readUInt16LE(off + 28);
    const data = buf.slice(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + size);
    out.push({ name, data, crcOk: crc32(data) === crc });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

module.exports = { ROOT, loadProject, makeChecker, readZip };
