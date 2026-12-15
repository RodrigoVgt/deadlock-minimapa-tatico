# Deadlock Minimapa Tático

App desktop (Windows, Mac e Linux) para rever qualquer partida de Deadlock num minimapa 2D, com desenhos e anotações por cima. Feito para análise ao vivo em stream.

Os dados vêm da Deadlock API (https://deadlock-api.com), um projeto da comunidade. O app não tem vínculo com a Valve.

![O app com uma partida carregada, lanes, torres e a Timeline de momentos](docs/app.jpg)

<img src="docs/exportacao.jpg" alt="Um momento exportado: tempo e placar, mapa com desenho e o texto embaixo" width="360" align="right" />

**Exemplo de exportação:** cada momento vira uma imagem com o tempo, o placar daquele instante, o mapa com os desenhos e o texto.

<br clear="right" />

## Como rodar

Você precisa do Node.js 20 ou mais novo (https://nodejs.org).

```bash
npm install
npm start
```

### Gerar o executável (.exe portátil para Windows)

Rode no próprio Windows:

```bash
npm run dist
```

O `.exe` fica na pasta `dist/`. É só copiar e abrir, não precisa instalar.
No Mac, use `npm run dist:mac`; no Linux, `npm run dist:linux`.

## Como usar

1. Cole o ID da partida no topo e clique em **Carregar**. O ID aparece no histórico de partidas do jogo, ou em sites como Statlocker e Tracklock.
2. Use a timeline embaixo para ir a qualquer momento:
   - os riscos em cima são abates, na cor de quem matou;
   - os losangos embaixo são objetivos derrubados;
   - as bolinhas roxas são o Mid Boss.

   Passe o mouse sobre a timeline para ver o que aconteceu em cada momento.
   Para ir direto a um tempo, clique no relógio ao lado do play (ou aperte **G**), digite o tempo e aperte Enter.
   Formatos aceitos: `12:30`, `12` (minutos), `1230`, `12m30s` e `45s`. Esc cancela.
3. Desenhe com as ferramentas da esquerda e arraste os bonecos para simular jogadas. Um boneco arrastado fica parado até você clicar em **↺ Posições**.
4. Clique num jogador, no mapa ou no placar, para destacá-lo. Com alguém destacado, o rastro mostra só os jogadores destacados.

### Atalhos

| Tecla | Ação |
|---|---|
| Espaço | Play / pausa |
| ← / → | Volta / avança 5 s (com Shift: 30 s) |
| G | Digitar um tempo para ir até ele (ex.: 12:30 e Enter) |
| V P A L C R T E | Mover, Caneta, Seta, Linha, Círculo, Retângulo, Texto, Borracha |
| Ctrl+Z | Desfazer |
| Ctrl+S / Ctrl+O | Salvar / abrir análise |
| M | Criar um momento no tempo atual |
| [ / ] (ou PageUp / PageDown) | Momento anterior / próximo |
| Ctrl+E | Exportar: zip com os momentos marcados (sem momentos, a imagem atual) |
| Ctrl+Shift+E | Exportar só a imagem atual (PNG 2048×2048) |
| F | Modo stream (só mapa e timeline) |
| Esc | Cancelar desenho e limpar destaque |

### Recursos para stream

- **Modo stream (F):** esconde os painéis e deixa só o mapa e a timeline. Fica bom para capturar a janela no OBS.
- **Fundo verde (OBS):** fundo chroma key para recortar o mapa no OBS.
- **📌 Topo:** mantém a janela sempre por cima das outras.
- **Timeline de momentos:** veja a seção abaixo. Serve para preparar a análise antes da live e depois ir passando momento a momento com [ e ].

### Timeline: momentos com desenho e texto

Um **momento** é um instante da partida que guarda desenhos e um texto. Ele funciona como um slide.

- **Criar:** é só desenhar. Com uma partida carregada, todo desenho pertence ao momento do tempo atual: se já houver um momento a até 2 s, o desenho entra nele; senão, nasce um momento novo. Também dá para criar um momento vazio, para escrever antes de desenhar, apertando **M** ou clicando em **+ Momento** na aba **Timeline** (painel da direita).
- **Escrever:** cada momento tem um campo de texto na aba Timeline. Clicar no texto leva o mapa até aquele momento.
- **Imagem:** cada momento pode ter uma imagem, como um print do jogo. Há três jeitos de anexar:
  - **Ctrl+V no texto do momento.**
  - **Arrastar um arquivo** para o cartão do momento.
  - **Escolher um arquivo** pelo link do cartão.

  Ctrl+V fora de qualquer campo também funciona: a imagem vai para o momento atual ou cria um. Colar outra imagem substitui a anterior, e o ✕ remove (Ctrl+Z desfaz). A imagem é reduzida para até 1600 px de largura e salva em JPEG, para não pesar.
- **Ver:** o mapa mostra só os desenhos do momento mais próximo do tempo atual, dentro de ±8 s.
- **Exportar ou não:** cada momento tem a caixa **exportar**, que já vem marcada. Desmarcado, o momento continua no app (fica esmaecido na lista e com o marcador vazado na barra de tempo), mas não entra no Exportar. **Exportar todos** marca ou desmarca todos de uma vez, e o botão Exportar mostra quantos vão sair.
- **Desenhos sem momento:** análises de versões anteriores podem ter desenhos fixos, que aparecem em todos os tempos. A aba Timeline avisa quando eles existem e tem o botão **Prender ao momento atual**. Sem partida carregada, os desenhos também ficam fixos, porque não há tempo.
- **Navegar:** [ e ] pulam entre os momentos. Os marcadores amarelos na barra de tempo mostram o texto ao passar o mouse, e clicar perto de um deles vai para o tempo exato.
- **Apagar:** a lixeira do momento apaga ele e os desenhos dele (Ctrl+Z desfaz). Um momento sem desenho e sem texto some sozinho.

**Exportar** (Ctrl+E) gera um `.zip` com os momentos marcados com "exportar":
- um PNG por momento (`01_15m20s.png`, …). Cada PNG tem um cabeçalho com o tempo e o placar daquele instante (abates e almas), a imagem anexada (se houver), o mapa com os desenhos do momento e o texto embaixo;
- `momentos.md`, um roteiro com o tempo e o texto de cada momento;
- a análise `.dlmap.json`, que dá para reabrir no app com **Abrir**.
- **Salvar análise:** grava num `.json` o ID da partida, os desenhos, as posições arrastadas e o momento atual. Dá para preparar antes da live e abrir na hora.

### Salvamento automático

O app guarda sozinho o seu trabalho a cada 2 segundos e também ao fechar. Isso inclui momentos, textos, desenhos, posições arrastadas e o tempo em que você estava. Fica guardada uma sessão por partida, das 10 partidas mais recentes.

- **Ao abrir o app:** se ficou algo não salvo, aparece uma faixa em cima do mapa com **Recuperar** e **Descartar**.
- **Ao carregar uma partida que tem trabalho guardado:** a faixa oferece **Recuperar** ou **Começar do zero**. Trocar de partida não apaga o trabalho da anterior.
- **Onde fica:** no arquivo `autosave.json`, dentro da pasta de dados do app:
  - Windows: `%APPDATA%\Deadlock Minimapa Tático\`
  - macOS: `~/Library/Application Support/Deadlock Minimapa Tático/`
  - Linux: `~/.config/Deadlock Minimapa Tático/`

Para guardar uma análise em definitivo, ou mandar para alguém, use **Salvar**.

### Lanes e torres

O mapa mostra as três lanes (amarela, azul e verde, as cores das ziplines no jogo) e as torres de cada time no tempo escolhido:
- **Guardião:** círculo.
- **Walker:** círculo com anel.
- **Patrono:** losango.

Uma torre derrubada fica cinza com um X. Os dois itens podem ser ligados e desligados em **Torres** e **Lanes**, e aparecem mesmo sem partida carregada, para montar estratégias. Os dados da partida trazem só quando cada torre caiu, não a vida dela ao longo do tempo, então não dá para mostrar a vida atual.

## O que os dados permitem (e o que não)

- **Posição:** uma amostra por segundo por jogador, com interpolação entre amostras. Movimentos muito rápidos (lutas, dashes) ficam suavizados.
- **Vida:** a API só diz se o jogador está vivo ou morto.
- **Fora dos dados da API:** creeps, uso de habilidades, pings com posição e sentinelas. Para isso seria preciso ler o arquivo de replay (`.dem`) com um parser como o Boon (Python/Rust) ou o deadem (JavaScript).
- **Alinhamento no tempo:** os trajetos de alguns jogadores andam um pouco fora do relógio da partida. O app corrige isso alinhando as mortes registradas com as quedas de vida do trajeto, como a documentação da API recomenda.
- **Torres:** a posição segue a regra da documentação da API, e cada torre cai exatamente sobre a sua lane. A vida das torres ao longo do tempo não vem nos dados, só o momento em que caíram.
- **Mapa:** o app usa sempre a versão mais recente do mapa. Partidas de patches antigos podem não bater 100% com o mapa atual.

## Testes (opcional)

Há testes automáticos em `tests/`. Eles não são necessários para usar o app; servem para conferir que uma mudança não quebrou nada.

```bash
npm install
npm test
```

## Licença e créditos

O código é distribuído sob a licença MIT (veja [LICENSE](LICENSE)).

- **Deadlock:** o nome, o mapa e as imagens de heróis e itens pertencem à Valve. O app baixa essas imagens da Deadlock API enquanto roda; elas não fazem parte deste repositório.
- **Dados:** os dados das partidas vêm da [Deadlock API](https://deadlock-api.com), um projeto da comunidade.

## Estrutura

```
main.js       processo principal do Electron (janela, salvar/abrir, sempre no topo)
preload.js    ponte segura entre a interface e o sistema
src/
  index.html  layout
  styles.css  visual
  app.js      lógica: API, conversão de coordenadas, renderização, desenho, timeline, placar
tests/        testes automáticos opcionais (npm test)
CLAUDE.md     guia do projeto para agentes de IA (Claude Code e similares)
```

## Ideias para as próximas versões

- Ler o `.dem` para ter posição por tick, habilidades e sentinelas
- Modo prancheta: adicionar bonecos de qualquer herói sem precisar de partida
- Camadas de desenho com nome, para ligar e desligar
- Lista de partidas recentes de um jogador (pelo Steam ID)
- Atalhos globais, que funcionam com o jogo em foco
