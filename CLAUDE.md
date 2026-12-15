# CLAUDE.md: guia do projeto para agentes

Leia isto antes de mexer no código. Este guia resume o que já foi verificado e decidido, para você não precisar redescobrir. O código é a fonte da verdade: se algo aqui divergir dele, confie no código e corrija este arquivo.

## O que é

**Deadlock Minimapa Tático** é um app desktop em Electron que reproduz uma partida de Deadlock num minimapa 2D, a partir do ID da partida. Por cima do mapa dá para desenhar, escrever e exportar os momentos da partida como imagens. O público é um streamer que analisa partidas ao vivo.

- **Repositório:** https://github.com/RodrigoVgt/deadlock-minimapa-tatico (público, licença MIT).
- **Cópia local do dono:** ele mantém um clone no Windows, em `D:\programas\Deadlock Minimap`, igual ao GitHub. Isso é só referência para quem trabalha com ele: o projeto não depende de nenhum caminho fixo e roda de qualquer pasta, inclusive com espaços e acentos no nome.
- **Idioma:** interface, README, mensagens de commit e conversa com o dono em **português do Brasil**. Os nomes no código ficam em inglês.
- **Commits:** autor `rodrigovgt <20096660+RodrigoVgt@users.noreply.github.com>`. **Nunca** use o e-mail pessoal do dono: o histórico foi reescrito para tirá-lo.

## Como rodar

```bash
npm install
npm start          # abre o app (Electron 33)
npm run dist       # .exe portátil para Windows (electron-builder), sai em dist/
npm test           # testes automáticos (opcional; ver "Como testar")
```

Não há etapa de build: é JavaScript puro, sem bundler e sem framework. Basta editar e reabrir (`npm start`).

## Arquivos

| Arquivo | Papel |
|---|---|
| `main.js` | Processo principal: cria a janela, injeta CORS nas imagens do CDN e cuida de IPC para salvar e abrir arquivos, salvamento automático, sempre no topo e tela cheia. |
| `preload.js` | Expõe `window.desktop` (contextIsolation + sandbox): `saveFile`, `openFile`, `toggleAlwaysOnTop`, `toggleFullscreen`, `autosaveRead`, `autosaveWrite` e `autosaveWriteSync`. |
| `src/index.html` | Layout: barra superior, ferramentas (esquerda), mapa (centro), painel com as abas Placar e Timeline (direita) e barra de tempo (embaixo). Contém a **CSP**. |
| `src/styles.css` | Visual (tema escuro). Seletores das bolinhas de cor usam `#colors > button` por especificidade (ver Armadilhas). |
| `src/app.js` | Toda a lógica, numa IIFE (~1800 linhas), dividida em seções `// ---------- Nome ----------`. |
| `README.md` | Manual do usuário (pt-BR). |
| `docs/` | Prints usados no README. |
| `tests/` | Testes automáticos opcionais (jsdom). Não entram no `.exe`. |

### Seções de `src/app.js`

- **Estado:** um único objeto `S` (ver Modelo de dados).
- **Coordenadas:** `worldToMap`, `objectiveToMap`, `buildTowers` e `buildLanes`.
- **Assets:** `loadAssets` (mapa e heróis), `ensureItems` e `mapImageUrl`.
- **Partida:**
  - `loadMatch(id, restore?)` baixa e processa a partida.
  - `processMatch` monta jogadores, abates, objetivos e `towerFall`.
  - `alignPath` alinha os trajetos ao relógio da partida.
  - `playerState` dá a posição interpolada.
  - `trailPoints` e `statsAt` completam o resto.
- **Renderização:**
  - `render(ctx, size, ex?)` desenha o mapa inteiro.
  - `drawTower`, `drawToken` e `drawShape` desenham torres, heróis e desenhos.
- **Momentos:** `activeMomentT`, `ensureMoment`, `pruneMoments`, `deleteMoment`, `addMomentHere`, `jumpMoment`, `looseDrawings` e `adoptLooseHere`.
- **Imagem anexada:** `imageFileToDataURL`, `setMomentImage`, `removeMomentImage` e `pasteImageHere`.
- **Timeline:** `renderTrack` (barra de tempo em canvas) e `trackEventsAt` (tooltip).
- **Placar:** `renderBoard`, re-renderizado só quando o segundo muda.
- **Painel Timeline:** `showTab`, `renderMoments`, `updateExportCount` e `updateMomentsActive`.
- **Loop:** `frame` (requestAnimationFrame; redesenha só com `S.dirty`) e `resize`.
- **Interação com o mapa:** ferramentas, `commit(d)`, `eraseAt`, `pushUndo`/`undo` e `toggleSelect`.
- **Timeline (interação):** `seek`, `parseTime` (campo de tempo, atalho G) e `togglePlay`.
- **Salvar/abrir/exportar:** `snapshot`, `applyRestore`, `saveAnalysis`, `openAnalysis`, `exportMain`, `exportPng`, `renderMomentImage`, `makeZip` (zip próprio, sem dependências) e `exportMomentsZip`.
- **UI:** `buildUI`, que liga todos os eventos e atalhos de teclado.
- **Salvamento automático:** `autosaveTick`, `offerRestore` e a faixa de recuperação.
- `window.__minimap = { S, loadMatch, parseTime }` existe para depuração e testes.

## Fonte de dados: Deadlock API (comunitária, sem chave)

Base: `https://api.deadlock-api.com`. A API manda `access-control-allow-origin: *`, então o próprio renderer faz o `fetch`.

| Endpoint | Uso |
|---|---|
| `/v1/matches/{id}/metadata` | Partida (~1,3 MB). Usamos `match_info.players`, `match_paths`, `objectives`, `mid_boss` e `winning_team`. |
| `/v1/assets/map` | `radius` (10752), `images` (camadas do minimapa), `objective_positions`, `zipline_paths` e `entities`. |
| `/v1/assets/heroes` | Nome do herói e imagens: `minimap_image_webp` (ícone no mapa) e `icon_image_small_webp` (placar). |
| `/v1/assets/items` | ~6 MB. Filtramos `type === 'upgrade'`; a imagem vem de `shop_image_small_webp` ou `image_webp`. |
| `/v1/players/steam?account_ids=a,b,...` | `personaname` dos jogadores. |

As imagens ficam em `https://assets-bucket.deadlock-api.com/...`, **sem cabeçalho CORS**. Por isso `main.js` injeta `Access-Control-Allow-Origin` via `session.webRequest.onHeadersReceived`, e o app carrega as imagens com `crossOrigin='anonymous'`. Sem isso o canvas fica "contaminado" e a exportação de PNG falha.

### Fatos já verificados (não precisa reconferir)

- **Coordenadas.** O mundo vira mapa normalizado (0..1) assim: `u = 0.5 + x/(2R)`, `v = 0.5 - y/(2R)`, com `R = radius`.
  - O time 0 (Hidden King, âmbar) fica embaixo; o time 1 (Archmother, azul) fica em cima.
- **`match_paths`.** A posição de cada amostra é `x = x_min + x_pos/x_resolution*(x_max-x_min)`, usando o `x_min`/`x_max` do próprio trajeto; o mesmo vale para y.
  - Com `health == 0`, o jogador está morto.
  - As amostras são nominalmente de 1 em 1 s (`interval_s`), mas **alguns trajetos andam fora do relógio**. `alignPath` corrige isso casando as mortes (`death_details[].game_time_s`) com as quedas de vida a 0, testando deslocamento e escala, como a documentação da API recomenda.
- **Torres.** `objective_positions` dá o **canto superior esquerdo** do marcador. O centro é posição + metade do tamanho: Patrono/core mede 30%×8% (`+0.15`, `+0.04`), os demais 10%×10% (`+0.05`, `+0.05`).
  - Isso foi verificado visualmente: cada torre cai exatamente sobre a sua lane.
  - Mapa de ids (`OBJ_KEYS`): `team_objective_id` 0=core, 1/3/4=Guardião (tier1), 5/7/8=Walker (tier2), 9=titan (Patrono). Os ids 10–15 (santuários, guardiões da base) não têm posição.
- **Lanes.** São 3 ziplines, cada uma uma spline cúbica.
  - O trecho `i` vai de `P0[i]` a `P0[i+1]`, com alças `P0[i]+P2[i]` (saída) e `P0[i+1]+P1[i+1]` (chegada). Tudo é relativo a `origin`.
  - Cores: lane 1 = amarela `#F1CC30`, 3 = azul `#29b1cc`, 4 = verde `#59b247`. Os nomes no app (`LANE_NAME`) usam essas cores.
- **Torres: só o momento em que caíram.** `objectives[].destroyed_time_s` diz quando cada torre caiu (0 = não caiu). **Não existe vida das torres ao longo do tempo** nos metadados; isso só viria do `.dem`.
- **Imagem do minimapa.** É uma silhueta quase preta. Ela é desenhada com `filter: invert(1) brightness(0.34) contrast(1.5)`: o chão fica cinza e as paredes escuras.
- **Fora dos metadados:** creeps, habilidades, sentinelas e pings. Para isso seria preciso parsear o `.dem` (Boon em Python/Rust, deadem em JS).

## Modelo de dados (estado `S`)

- **`S.drawings`:** lista de `{ type, pts, color, w, t, at, text? }`.
  - `type` ∈ `pen|line|arrow|rect|circle|text`.
  - `pts` são pontos `[u, v]` normalizados (0..1); a espessura `w` está na escala de um mapa de 1000 px.
  - `t` é o tempo (s) do momento a que o desenho pertence; `null` = desenho fixo (aparece sempre).
  - `at` é o tempo em que o desenho foi feito.
- **`S.moments`:** lista de `{ t, note, export, imageId }`, ordenada por `t`. Um momento é um "slide".
- **`S.imgStore`:** `Map(imageId → dataURL JPEG)`. As imagens ficam fora dos momentos para o desfazer (que serializa os momentos) continuar leve.
- **`S.overrides`:** `{ slot: { u, v } }`, os bonecos arrastados à mão. Valem para a análise inteira, não por momento.
- **`S.match`:** a partida processada: `players`, `bySlot`, `kills`, `objectives`, `midBoss`, `towerFall` (Map `"team:id" → t`), `duration`.
- **`S.lanes` / `S.towers`:** vêm só do mapa, por isso aparecem mesmo sem partida.
- **`S.opts`:** `trails`, `deaths`, `objectives` (torres), `lanes`, `names`, `chroma` e `layer`. A antiga opção `pin` foi removida e é ignorada se aparecer em arquivos velhos.

### Regras dos momentos (decisões do dono, não mudar sem perguntar)

1. Com partida carregada, **todo desenho pertence a um momento** (`commit` chama `ensureMoment(S.t)`). Desenhar a até `MOMENT_SNAP` = 2 s de um momento entra nele; senão, cria um novo.
2. **Só um momento aparece por vez:** o mais próximo do tempo atual, dentro de `MOMENT_WINDOW` = ±8 s (`activeMomentT`).
3. Cada momento tem **texto**, **uma imagem** (colar com Ctrl+V, arrastar ou escolher arquivo; reduzida para ≤1600 px e salva em JPEG 0.88) e a caixa **exportar**, que vem marcada.
4. **Limpeza automática:** um momento sem desenho, sem texto e sem imagem é removido (`pruneMoments`). O `focusout` do texto só limpa se o campo ainda estiver no DOM (`isConnected`), porque o redesenho da lista não pode contar como "saiu do campo".
5. **Desenhos fixos** (`t == null`) só surgem sem partida carregada ou em análises antigas. A aba Timeline avisa e oferece "Prender ao momento atual". M / "+ Momento" adota os soltos feitos no mesmo tempo (via `at`).
6. **Exportar** (Ctrl+E) gera um zip só com os momentos marcados:
   - um PNG por momento, na ordem cabeçalho (tempo e placar), imagem anexada, mapa 1600×1600 e texto;
   - `momentos.md`;
   - `analise-<id>.dlmap.json`.

   Ctrl+Shift+E (ou sem momentos) exporta só a imagem atual, em 2048².

### Formatos persistidos

- **Análise (`.dlmap.json`, `snapshot()`):** `{ app, version: 2, match_id, t, drawings, overrides, selected, opts, moments, images: {id: dataURL} }`. `applyRestore` aceita a versão 1, recriando momentos a partir de `d.t`.
- **Salvamento automático:** `<userData>/autosave.json` (`app.getPath('userData')`). No Windows fica em `%APPDATA%\Deadlock Minimapa Tático\`, no macOS em `~/Library/Application Support/Deadlock Minimapa Tático/` e no Linux em `~/.config/Deadlock Minimapa Tático/`.
  - Conteúdo: `{ last, sessions: { [matchId]: { savedAt, snapshot } } }`, uma sessão por partida, das 10 mais recentes.
  - Grava a cada 2 s se a assinatura mudou e de forma síncrona no `beforeunload`. A escrita é atômica (`.tmp` + `rename`).
  - Enquanto a faixa "Recuperar" estiver aberta para uma partida, a sessão dela não é sobrescrita.
  - No navegador (sem Electron), usa `localStorage['autosave-v1']`.

## Armadilhas conhecidas

- **CSP** em `src/index.html`: `connect-src` só libera `https://api.deadlock-api.com`. Um host novo de `fetch` precisa entrar ali.
- **Especificidade do CSS:** `.tool-group > button:not(.tool)` esticava as bolinhas de cor. Use `#colors > button`.
- **Desfazer:** `pushUndo` serializa `{drawings, overrides, moments}` em JSON (máximo de 100 passos). `undo` preserva o texto e a caixa "exportar" editados depois do ponto restaurado; já o `imageId` volta junto, porque o Ctrl+Z desfaz anexar e remover imagem. As imagens antigas continuam no `imgStore`, por isso desfazer uma remoção traz a imagem de volta. Não coloque dados pesados nos momentos; use o `imgStore`.
- **Assíncrono e momentos:** leia o arquivo/imagem **antes** de criar ou escolher o momento. Senão, um redesenho no meio limpa o momento vazio. Esse bug já aconteceu.
- **Eventos de teclado:** o handler global ignora `input`, `textarea` e `select`. Ctrl+S e Ctrl+E funcionam mesmo dentro do texto de um momento.
- **Mapa de patch antigo:** `/v1/assets/map` aceita `client_version`, mas o app usa sempre o mapa mais recente.

## Como testar

Existem testes automáticos em `tests/`, mas **não são obrigatórios**: o app não depende deles, e uma mudança pequena pode ser conferida à mão. Use-os para ter segurança em mudanças maiores, principalmente em momentos, exportação e salvamento automático. Se a sua mudança alterar um comportamento coberto, atualize o teste junto.

```bash
npm install   # instala o jsdom (devDependency)
npm test      # roda todas as baterias (~30 s)
```

| Arquivo | Cobre |
|---|---|
| `tests/test-time-input.js` | Campo de tempo: formatos aceitos, Enter, Esc, atalho G e atalhos ignorados ao digitar. |
| `tests/test-moments.js` | Criação de momentos ao desenhar, snap de 2 s, texto, navegação com [ e ], M, apagar/desfazer, borracha, caixa "exportar" e o zip (lido e com CRC conferido por `tests/helpers.js`). |
| `tests/test-loose.js` | Desenhos sem momento: adoção pelo M (via `at`) e o botão "Prender ao momento atual". |
| `tests/test-autosave.js` | Salvamento automático e recuperação, nos modos `desktop` (IPC simulado) e `browser` (localStorage): faixa, trocar de partida, descartar. |
| `tests/render-moment.js` | Opcional, não roda no `npm test`. Gera PNGs reais de exportação com dados sintéticos para inspeção visual; precisa de `npm i --no-save @napi-rs/canvas`. |

**Como funcionam:**
- Uma página jsdom carrega `src/index.html` e executa `src/app.js`.
- O `fetch` é falso (mapa e partida mínimos, sem rede) e o canvas também (um `Proxy` que aceita qualquer chamada).
- `window.desktop` é falso, para simular salvar e o salvamento automático.
- `window.__minimap` (`S`, `loadMatch`, `parseTime`) serve para inspecionar o estado.

Por isso os testes não validam o visual nem a API real. Eles também não dependem de caminhos nem do sistema: localizam o projeto pela própria pasta `tests/`, não usam a rede nem comandos externos, e rodam de qualquer pasta.

**Para ver o app real com a API** (sem Electron): abra no Chrome uma URL de `assets-bucket.deadlock-api.com`, para que as imagens sejam da mesma origem e o canvas não fique contaminado. Monte o `index.html` e o `styles.css` na página e rode `app.js` via `eval`. A partida `153765007` (41:40, ranked) é boa para testes. Nessa página, `#app` precisa de `width: 100vw` (peculiaridade da página de imagem do Chrome, não do app).

Nunca foram testados automaticamente: o Electron empacotado (IPC de salvar e abrir, escrita do `autosave.json`, "sempre no topo"). O dono usa no Windows e relata problemas.

## Ideias combinadas ou pendentes

- Bonecos arrastados por momento (hoje `overrides` valem para a análise inteira).
- Outros formatos de exportação: apresentação HTML (slides navegáveis, boa para fonte de navegador no OBS), PDF (uma página por momento) e GIF/vídeo curto.
- Releases com `.exe` via GitHub Actions: o dono recusou "por agora".
- Perguntar antes de fechar quando houver trabalho não salvo: não pedido (o salvamento automático cobre).
- Modo prancheta (bonecos de qualquer herói sem partida), camadas de desenho com nome, partidas recentes de um jogador e atalhos globais.
- Parse do `.dem`: posição por tick, habilidades, sentinelas e vida das torres.
