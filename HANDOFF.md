# HANDOFF — Jellyfin AudioLab

_Atualizado: 2026-07-19_

## ✅ INCIDENTE DE PRODUÇÃO — RESOLVIDO (2026-07-19)

**Causa raiz encontrada, corrigida e verificada no staging.** Detalhe completo com
medições em `docs/EVIDENCE.md`, **E-014**.

`main.js` chamava `pbm.currentItem()` **sem o argumento `player`**. O playbackManager
do Jellyfin responde `Error: player cannot be null`. Esse `throw` acontece dentro de
`Events.trigger`, que executa os listeners de forma síncrona **a partir da própria
cadeia de promessas do playbackManager** — então a exceção não quebrava só o AudioLab:
rejeitava a cadeia deles, que chamava `destroy()` no player (limpando o `src` no meio
da faixa) e exibia **"Playback Error"**.

Corrigido em duas camadas:
1. `pbm.currentItem(player)`, com o `player` vindo do próprio evento.
2. **`guard()`** — todo callback entregue ao Jellyfin é embrulhado em `try/catch`. Um
   plugin tem de ser inerte quando falha. Esta é a correção estrutural; o argumento
   faltando era só o sintoma.

Verificado 3/3 no CT 204 em **contexto seguro com limiter ativo**: a faixa avança, sem
diálogo de erro, o grafo carrega sinal e o botão do equalizador aparece visível.

### Por que a suíte anterior não pegava

Faltavam duas condições, agora ambas cobertas por `tests/e2e-playback.mjs`:

- **Tocar música de verdade.** Chromium com `--autoplay-policy=no-user-gesture-required`
  vence o bloqueio de autoplay que impedia o navegador automatizado de chegar até lá.
- **Contexto seguro.** O staging só existia em `http://` na LAN, onde `AudioWorklet`
  não existe e o limiter vira no-op — o caminho que só usuários `https://` percorrem
  nunca era exercitado. O CT 204 agora termina TLS em **:8443** (nginx, cert
  self-signed) exatamente para isso.

```bash
node tests/e2e-playback.mjs                    # controle: Jellyfin puro TEM de passar
node tests/e2e-playback.mjs --expect-audiolab  # com AudioLab instalado
```

O teste **recusa** rodar contra a produção (checagem explícita de host).

### Defeitos posteriores, também corrigidos

- **E-015** — painel colapsava a 30 px (largura inferida por shrink-to-fit).
- **E-017** — a correção do E-016 não chegou ao navegador: assets em caminho fixo
  (`audiolab/0.1.0/`), servidos do cache/service worker mesmo após hard refresh. A
  versão virou cache key. **Toda mudança em JS exige bump de `AUDIOLAB_VERSION`.**
- **E-016** — botão cinza: a varredura do `playbackManager` rodava uma vez só e perdia a
  corrida no navegador do usuário. Agora reprova, e o classificador aceita o próprio
  elemento (`elementPlaying`) como evidência, sem afrouxar o fail-closed.

Os três defeitos são a mesma classe: **o teste verificava que a peça existia, não que
ela servia.** As asserções de usabilidade (habilitado, largura, sem corte, 10 bandas)
estão agora no `tests/e2e-playback.mjs`.

### Ainda em aberto

Desativar o limiter também fazia a falha sumir; a explicação provável é temporização
(`await addModule` desloca o registro dos listeners), mas **isso não foi medido**.

### Implantado em produção (CT 203) em 2026-07-19

Instalado após o staging passar, e confirmado funcionando pelo usuário. Os arquivos em
produção são **byte-idênticos** (md5) aos que passaram no CT 204, mesma versão de
`jellyfin-web` (10.11.11+deb13).

**A regra continua valendo para toda mudança futura:**

1. `node tests/e2e-playback.mjs` — controle, sem AudioLab no staging.
2. Instalar no CT 204, `node tests/e2e-playback.mjs --expect-audiolab` — 3 execuções.
3. Só então produção. **Nada vai para o CT 203 sem passar aqui.**

Reverter: `pct exec 203 -- sh /opt/audiolab-src/packaging/uninstall.sh` (deixa
`dpkg --verify` limpo e `config.json` byte-idêntico).

### Normalização nativa

Enquanto o AudioLab está instalado ele assume a normalização de loudness e desliga a do
Jellyfin no `localStorage` do navegador — por desenho, para as duas não brigarem. Um
uninstall no servidor **não alcança o `localStorage`**: use o botão *Restore* do painel
antes de desinstalar, ou reative em **Ajustes → Reprodução → Normalização de áudio**.

### A lacuna estrutural que permitiu isso

**~240 asserções em 3 motores não pegaram NENHUM dos três defeitos de produção:**

1. `createMediaElementSource` chamado sem verificar se o grafo entrega áudio → quebrou a reprodução
2. O autoteste que corrigiu (1) tornou a reivindicação assíncrona → `main.js` desistia
   antes da hora → o botão nunca aparecia
3. Instância dona do grafo com `deps` vazio → normalização nunca aplicava

Todos eram problemas de **integração e ordem de execução** numa página real. O harness
testava as peças; **nenhum teste montava o sistema inteiro e perguntava "a música toca?
o botão está lá?"**. Esse é o teste que falta, e é o primeiro a escrever.

---

## Estado do código: Fases 0–7 completas

O EQ processa áudio real do Jellyfin de produção, de forma medida. A arquitetura
está validada — pode-se construir sobre ela.

### Concluído

- **Fase 0** — repo, oráculo de DSP, harness de medição, LXC de staging (CT 204).
- **Fase 1** — prova de processamento no CT 203 real. Ver `docs/EVIDENCE.md` E-003.

### Artefatos

| Arquivo | Papel |
|---|---|
| `dsp/coeffs.js` | Coeficientes RBJ + magnitude. Bate com o navegador em **0.0000 dB**. |
| `dsp/bands.js` | Topologia de 10 bandas (tipos de borda configuráveis), headroom automático. |
| `tests/measure.html` | Suíte offline. `python -m http.server 8777` → `/tests/measure.html`. |
| `docs/PLAN.md` | Plano completo (49 agentes). |
| `docs/PLAN-CRITIQUE.md` | Crítica: 8 furos P0 no plano. |
| `docs/DECISIONS.md` | Decisões do usuário + 11 correções obrigatórias. |
| `docs/EVIDENCE.md` | **Toda alegação carregada tem medição datada aqui.** |

### Fatos duramente conquistados (não redescobrir)

1. Normalização do Jellyfin é **LIGADA por padrão** (chave ausente ⇒ `"TrackGain"`).
2. Criar `<audio class="mediaPlayerAudio">` antes do Jellyfin faz ele **adotar o nosso**
   — Path A confirmado na prática.
3. `BiquadFilterNode` com `gain=0` é **bit-exato**; flat não precisa de caminho seco.
4. **Um EQ gráfico ingênuo erra por 6.4 dB** (bandas de 1 oitava somam no centro).
   O solver de matriz de interação é obrigatório.
5. `index.html` **não** é conffile → `apt upgrade` apaga o patch sem aviso. Mas o dpkg
   rastreia o md5 dele → `dpkg --verify jellyfin-web` serve de detector de drift.
6. `playbackManager` fica no módulo webpack **39738**, exportado sob a chave `f`.
   Alcançável com `self.webpackChunk.push([['audiolab-probe'],{},r=>req=r])` —
   usar id de chunk **string**, nunca numérico.

## Fase 2 — núcleo CONCLUÍDO (solver + topologia + Q)

Ver `docs/EVIDENCE.md` E-004. Decidido por medição, não por argumento:

- **Solver:** Levenberg-Marquardt (`dsp/solver.js`). Newton puro diverge — Jacobiano
  singular na 2ª iteração. 0.4–5.2 ms por solve.
- **Bandas de borda:** shelves com a esquina na **oitava vizinha** —
  `lowshelf@62 Hz → rótulo 31 Hz`, `highshelf@10 kHz → rótulo 16 kHz`. `targetHz`
  (rótulo) é separado de `frequencyHz` (filtro). Entrega exata **e** extensão às bordas.
- **Q = 1.0**, não o 1.4142 de livro. Único que cumpre o ripple ≤1.5 dB.

Verificado contra áudio renderizado: `all +12` 0.0003 dB, `bass boost` 0.0008 dB,
`V-shape` 0.004 dB. Ganhos resolvidos 5.8–11.4 dB, longe do clamp.

### Limite físico documentado (não é bug)

Um EQ de 10 bandas de oitava **não consegue** ganhos por banda arbitrários e
independentes *e* ripple baixo. Alvos de banda única erram 1.7–2.5 dB;
`alternating ±12` erra ~9 dB e é inalcançável por qualquer EQ gráfico de oitava.
Dois portões do plano (C1/C2 como escritos) são inviáveis — revisão proposta em
E-004 §5: exigir precisão nas curvas suaves, degradação elegante nas inalcançáveis,
e **a curva exibida = o áudio produzido** (≤0.05 dB; já medido em 0.0000 dB).

### Grafo e presets — FEITOS (E-005)

- `dsp/graph.js` — cadeia completa, rampas com `cancelAndHoldAtTime`, bypass por
  rampa-para-zero (não dry/wet: a cadeia tem ~8.9 ms de atraso de grupo em 31 Hz),
  curva exibida = áudio produzido, `fidelity()` reporta o residual à UI.
- `dsp/presets.js` — 28 presets. Residual máx. **0.0085 dB**, zero clamps, distinção
  mínima entre pares **0.47 dB RMS**. Preamp calculado, nunca fixado. Validação de
  import testada contra 11 entradas hostis: nenhuma exceção, nenhuma poluição de protótipo.

## Fase 3 — COMPLETA (E-006, E-007)

`tests/integration.html` — **52 asserções, todas passando**.

- `web-extension/integration/classifier.js` — 10/10 estados sintéticos corretos,
  fail-closed em `UNKNOWN`, e asserção que impede qualquer estado não-processável de
  produzir texto afirmando "EQ ativo".
- `web-extension/integration/watchdog.js` — predicado composto de P0-8. Alarma em
  silêncio real; **zero** alarmes falsos em música baixa, fila terminada, mudo,
  contexto suspenso e buffering (o predicado do plano falharia em 5 dos 6).
- `web-extension/integration/claim.js` — Path A/B/C + tomada/restauração da
  normalização. 12 asserções cobrindo P1-11 (ausente ≠ "Off"; restaurar = remover).
- `web-extension/bootstrap.js` — reivindica na hora do parse, registra a classe de
  plugin (`window.JellyfinAudioLab`), amarra grafo + classificador + watchdog,
  trata troca de usuário sem reload (P1-12) e gesto em fase de captura (P1-13).

**E2E de 20 faixas no CT 203 real (E-007):** 1 contexto, 1 source node, contagem de
`<audio>` constante em 1, takeover resistiu às 20 trocas, **zero erros de console**.
Sem vazamento de nós.

## Fase 5 — limiter FEITO (E-008)

`tests/limiter.html` — **16/16 portões**. `dsp/limiter-worklet.js`.

Cadeia: `r = min(1, teto/|x|)` → mínimo móvel sobre L → média móvel sobre L →
release (só para cima) → aplicado à amostra atrasada de **L−1**.

- Zero amostras acima do teto em: quadrada e ruído full-scale, varredura 20 Hz–20 kHz,
  senoide 6 dB acima, e ruído full-scale através dos presets `all +12`/`deep bass`/`loudness`.
- Transparência e bypass **bit-exatos** (−400 dBFS). THD 0.086%. Latência 127 amostras.
- **Atraso correto é L−1, não 2L** — a interseção das janelas de mínimo é um índice só.
  Errar isso não faz barulho: some dentro do clamp.
- Release de 100 ms é o que impede o ganho de virar distorção no grave (2.98% → 0.086%).
- Garante **pico de amostra**, não true-peak (P0-5).

## Fase 4 — loudness FEITA (E-009)

`tests/loudness.html` — **37/37**. `dsp/loudness.js` + `dsp/lufs.js`.

- Medidor BS.1770-4 validado contra `ffmpeg ebur128` no próprio CT 203: pior desvio
  **0.055 LU**. Filtros K **projetados** (não tabelados) → 44.1 kHz correto; batem com
  a tabela publicada de 48 kHz em **8.9e-16**.
- Um RBJ high-shelf **não é** o filtro da BS.1770: o termo `Vh^0.49966677` é o que os
  separa. Errar isso dava 0.25 dB de viés em 1 kHz e nada nas assíntotas.
- Modos off/track/album/smart; alvos como offset de −18 LUFS; **1 GET por álbum**;
  variância zero no modo álbum; `NormalizationGain === 0` é dado, não ausência.
- Alvo *Night* é **recusado com explicação** — precisa de compressor, que o v1 não tem.

## Fase 6 — UI FEITA (E-010)

`tests/ui.html` — **46/46**, montando o painel sobre um grafo real.

- `ui/panel.js` — 10 bandas **empilhadas verticalmente** (P1-10), curva de resposta
  em canvas (= o áudio produzido), presets, undo, headroom exibido, aviso quando a
  curva é irrealizável. Alvos de toque de **40 px** ancorados em `max(em, px)`.
  Responsivo por **container query**, não por viewport.
- `ui/button.js` — botão na barra do player; **30 mounts ⇒ 1 botão**;
  `stopPropagation` impede a navegação delegada da barra; painel em `document.body`;
  Escape fecha; **desabilita e explica** quando o áudio é remoto.
- Cor de destaque **lida do tema em runtime**; zero hex na folha de estilo.

## Fase 7 — empacotamento FEITO (E-011), validado no staging CT 204

- `packaging/{install,uninstall,verify,reinject}.sh` + `cfgmerge.py` + `audiolab-loader.js`.
- **5/5** recuperações após `apt --reinstall jellyfin-web`; controle negativo prova
  que sem o hook a tag some.
- Desinstalação deixa `dpkg --verify` **limpo** e o `config.json` **byte-idêntico**
  ao `.deb` — corrigido um defeito em que reformatar o conffile faria o apt
  perguntar ao usuário em todo upgrade futuro, para sempre.
- Loader **clássico não-adiado** porque `type="module"` é sempre deferido; a árvore
  instalada espelha o repo, então nenhum caminho é reescrito na instalação.

**Instalar (staging primeiro!):** `sudo sh packaging/install.sh` · verificar:
`sh packaging/verify.sh` · remover: `sudo sh packaging/uninstall.sh`

## Próximo passo

1. Pendências da Fase 5: detecção true-peak (BS.1770-4) e o caminho de falha de
   `addModule()` após o grafo existir (P0-7).
3. Suíte formal que falta: zipper-free (0→+12 dB em 30 ms sem componente acima de
   −80 dBc), cauda do impulso < −100 dB em 250 ms, CPU.
4. **Fase 7 — empacotamento**: `install.sh`/`verify.sh`/`uninstall.sh` + hook APT de
   reinjeção, testado no staging CT 204 (o perigo já está provado em E-001).

## Pendências da Fase 1 (não bloqueiam)

- Reproduzir em `https://jelly.engnata.eu` (prova de ausência de taint pelo túnel).
- Caso transcodificado (forçar cap de bitrate).
- Terceira faixa.

## Regras de segurança deste projeto

- **CT 203 é produção.** Até agora **nada** foi modificado nele — o spike roda só na
  página. Qualquer instalação real vai para o CT 204 primeiro.
- Ao mexer em `selectAudioNormalization`, **guardar e restaurar** o valor anterior
  (ausente ≠ `"Off"`; restaurar = remover a chave).
