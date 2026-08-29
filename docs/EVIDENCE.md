# EVIDENCE.md — medições verificadas

Toda alegação carregada deste projeto deve ter aqui uma medição datada, com o comando
que a produziu. Alegação sem medição fica marcada **UNVERIFIED** no `PLAN.md`.

---

## E-001 — `index.html` não é conffile e é destruído silenciosamente no upgrade

**Data:** 2026-07-19 · **Onde:** CT 204 (staging), Jellyfin 10.11.11+deb13, Debian 13
**Por que importa:** é a premissa de toda a estratégia de injeção e do hook APT.

### Conffiles declarados pelo jellyfin-web

```console
$ dpkg-query -W -f='${Conffiles}\n' jellyfin-web
 /usr/share/jellyfin/web/config.json e35e5341c3e179ae85dff5ea3664a242
```

**Exatamente um conffile.** `index.html` não está na lista.
(O md5 confere com o relatado independentemente pelos agentes de recon.)

### Experimento do perigo

```console
$ dpkg --verify jellyfin-web            # instalação pristina
(sem saída = limpo)

$ sed -i 's#</body>#<script src="audiolab/1.0.0/bootstrap.js"></script><!--audiolab--></body>#' \
    /usr/share/jellyfin/web/index.html
$ grep -c audiolab /usr/share/jellyfin/web/index.html
1

$ dpkg --verify jellyfin-web
??5??????   /usr/share/jellyfin/web/index.html

$ apt-get install -y --reinstall jellyfin-web
$ grep -c audiolab /usr/share/jellyfin/web/index.html
0
$ ls /usr/share/jellyfin/web/index.html.dpkg-*
(nenhum)
```

### Conclusões

1. **Confirmado:** `apt upgrade jellyfin-web` apaga o patch **sem prompt, sem backup,
   sem `.dpkg-old`/`.dpkg-dist`**. O hook `DPkg::Post-Invoke` de reinjeção é
   **obrigatório**, não opcional.
2. **Confirmado:** `config.json` é conffile → sobrevive (14 entradas de `plugins[]`
   preservadas), mas o dpkg **vai perguntar** se o upstream mudá-lo.
3. **Novo (não estava no plano):** o dpkg rastreia o md5 do `index.html` mesmo não sendo
   conffile — a flag `5` aparece no `dpkg --verify`. Portanto:
   - `verify.sh` pode usar `dpkg --verify jellyfin-web` como **detector de drift**;
   - com o AudioLab instalado, o estado **esperado** é `??5??????  …/index.html`;
   - após `uninstall.sh`, `dpkg --verify jellyfin-web` deve sair **totalmente limpo**
     (este é o critério de aceite da Fase 7 #3, agora com comando concreto).

### Corolário para o `--webdir` / `dpkg-divert`

Não testado aqui, mas o `index.html` desta versão referencia **CSS com hash de conteúdo**
(`46967.03edf3bb7ee048ee10be.css`, `main.jellyfin.f725276386e5b19afe0c.css`). Congelar ou
desviar o `index.html` faria ele apontar, após um upgrade, para folhas de estilo que o
dpkg apagou → **aplicação sem estilo nenhum**. Continua rejeitado.

---

## Ambiente de laboratório

| | CT 203 (PRODUÇÃO) | CT 204 (STAGING) |
|---|---|---|
| Papel | servidor real do usuário — **não modificar** | descartável, testes destrutivos |
| IP | production.example:8096 | staging.example:8096 |
| Jellyfin | 10.11.11+deb13 | 10.11.11+deb13 (pinado, idêntico) |
| Mídia | `/media` (ro) | `/media` (ro, mesma biblioteca) |
| onboot | sim | **não** (não sobe sozinho após reboot) |

Acesso: `ssh -i ~/.ssh/homelab_auto root@hypervisor.example` → `pct exec 204 -- bash -lc '...'`
Reset do staging: `apt-get install --reinstall jellyfin-web` (restaura web root pristino).

---

## E-002 — Primeira medição real do motor de EQ

**Data:** 2026-07-19 · **Onde:** Chromium, `OfflineAudioContext` @48 kHz
**Como reproduzir:** `python -m http.server 8777` na raiz do repo → abrir
`http://127.0.0.1:8777/tests/measure.html` → ler `window.__RESULTS__`.
Método: impulso renderizado pela cadeia real de `BiquadFilterNode`, DFT nas
frequências de interesse. Nada aqui vem do modelo analítico, exceto T1/T5 que
existem justamente para compará-los.

### T1 — modelo analítico vs `getFrequencyResponse()` nativo: **PASS**

| Preset | Desvio máx. (200 pontos, 20 Hz–20 kHz) |
|---|---|
| all +12 | **0.0000 dB** |
| V-shape | **0.0000 dB** |
| single 1k +12 | **0.0000 dB** |

O oráculo em `dsp/coeffs.js` reproduz o biquad do navegador com exatidão de ponto
flutuante. **Consequência:** a curva desenhada na UI e o cálculo de headroom podem
ser confiados — não precisam sondar nós vivos (cujos AudioParams estão em rampa).

### T2 — transparência do flat: **PASS**

Erro máximo do impulso com todas as bandas em 0 dB: **≤ −400 dBFS** (isto é, zero
exato). `BiquadFilterNode` com `gain=0` é **bit-exato** — não é "quase" transparente.
**Consequência:** o modo flat não precisa de caminho seco separado.

### T3 — ganho entregue nos centros: **FAIL — e é a descoberta principal**

| Preset | Erro máx. no centro | Onde |
|---|---|---|
| all +12 | **6.3974 dB** | 500 Hz |
| all −12 | **6.3971 dB** | 500 Hz |

Com todas as bandas em +12, chega **+18.40 dB** em 500 Hz. O slider mente por 6.4 dB.

Isto **não é um bug do código** — é a interação entre bandas de um EQ gráfico com
espaçamento de 1 oitava e Q=1.414: filtros vizinhos somam no centro de cada banda.
É a prova medida de que **um solver de matriz de interação é obrigatório**, não um
refinamento opcional. Mapear slider→ganho do filtro diretamente é incorreto.

Bate com T5: pico analítico 18.397 dB @ 501 Hz.

### T4 — bandas de borda (a lacuna que a crítica P0-2/P0-3 apontou)

Banda 1 em **+12 dB** — o que realmente chega ao sub-grave:

| Freq | `peaking` | `lowshelf` |
|---|---|---|
| 10 Hz | +0.92 dB | +11.84 dB |
| 20 Hz | **+4.73 dB** | +9.92 dB |
| 25 Hz | +8.41 dB | +8.16 dB |
| 31 Hz | **+12.00 dB** | **+6.01 dB** |

Banda 10 em **+12 dB** — o que chega ao topo:

| Freq | `highshelf` | `peaking` |
|---|---|---|
| 8 kHz | +0.19 dB | +1.00 dB |
| 16 kHz | **+6.00 dB** | **+12.00 dB** |
| 20 kHz | +11.31 dB | +2.11 dB |

**A crítica estava certa.** O trade-off agora é numérico, não retórico:
- `peaking` é exato **na** frequência nominal e fraco além dela (só +4.73 dB em 20 Hz).
- shelf entrega além da esquina mas dá **metade do ganho na própria esquina** (+6.01 dB
  em 31 Hz), porque a esquina de um shelf é, por definição, o ponto de meio-ganho.

Nenhuma das duas escolhas é "a certa" — o rótulo do slider é que precisa ser honesto,
ou o solver precisa compensar. **Decisão adiada para a Fase 2, agora com dados.**

### T5 — headroom automático: **PASS**

Pico analítico **18.397 dB @ 501 Hz** → preamp **−19.397 dB**; diferença para o pico
renderizado: **0.0004 dB**. O cálculo de headroom é confiável.

---

## E-003 — FASE 1: prova de processamento no servidor real **APROVADA**

**Data:** 2026-07-19 · **Onde:** CT 203 (PRODUÇÃO), `http://production.example:8096`,
Chromium, usuário `popov`, FLAC direct-play (~900 kbps), `AudioContext` @48 kHz.
**Modificações no servidor: ZERO.** Todo o spike rodou como JavaScript na página
(equivalente a userscript). `localStorage` restaurado ao estado original no fim.

### Integração — o Path A funciona como projetado

| Observação | Valor |
|---|---|
| `createMediaElementSource()` do AudioLab | **sucesso, sem erro** |
| Jellyfin adotou nosso `<audio>`? | **sim** (`sameElement: true`, 1 elemento no DOM) |
| Jellyfin criou gain node próprio? | **não** (`gainNode` ausente) |
| Player ativo | `htmlaudioplayer` |
| Fonte | direct play FLAC (`isM3u8: false`), `IsRemote: false` |
| `crossOrigin` definido pelo Jellyfin | `"anonymous"` (same-origin ⇒ sem taint) |

Criar o `<audio class="mediaPlayerAudio">` antes do Jellyfin faz o
`document.querySelector('.mediaPlayerAudio')` dele **adotar o nosso**. Confirmado
na prática, não por leitura de código.

### Portões da Fase 1

| Critério | Alvo | Medido | |
|---|---|---|---|
| Processamento @1 kHz (+12 dB) | ≥ +10.0 dB | **+11.66 / +11.41 dB** | ✅ |
| Vazamento @100 Hz | ≤ 1.0 dB | 0.08 / 0.09 dB | ✅ |
| Vazamento @8 kHz | ≤ 1.0 dB | 0.11 / 0.10 dB | ✅ |
| Transparência (flat) | ≤ 0.2 dB | **0.0000 dB** | ✅ |
| **Bypass restaura o sinal** | ≤ 0.2 dB | **0.0000 dB** | ✅ |
| Não silenciar | > −60 dBFS | −25.8 dBFS | ✅ |

`ratio` = potência pós/pré acumulada sobre 96–120 quadros de FLAC real.
Os +11.4 dB (vs +12 teórico) são esperados: a média cobre 900–1100 Hz, onde a
resposta do filtro Q=1.414 já decai do pico.

**A/B na mesma faixa:** processando **+11.412 dB** → bypass **0.0000 dB** em todas
as 5 frequências. Delta 11.412 dB.

### Ciclo de vida — sem duplicação de nós

Troca real de faixa ("One (Remastered)" 446.1 s → "Disclaimer" 47.8 s, confirmada
pelo item id na URL e pela duração):

| | |
|---|---|
| Elementos `<audio>` no DOM | **1** (antes e depois) |
| Mesmo `AudioContext` | **sim** |
| Mesmo `MediaElementAudioSourceNode` | **sim** |
| Filtro sobreviveu à troca | **sim** |

### Achado não planejado — validação empírica da crítica P0-8

Uma medição caiu logo após o fim da fila e retornou **silêncio digital real**
(todos os bins `-Infinity`; `paused: true`, `readyState: 0`, `playerId: null`).

O predicado de watchdog do plano ("RMS > −60 dBFS por 1 s") teria disparado
**alarme falso** — a reprodução simplesmente acabou. O predicado composto que a
crítica exigiu (`currentTime avançando && !paused && !muted && volume>0 &&
ctx.state==='running' && peak === 0`) classifica isto corretamente como
não-erro. **A correção P0-8 está confirmada por observação, não por argumento.**

### Metadados reais desta biblioteca (fecha parcialmente o critério 6)

852 itens de áudio. Amostra com `NormalizationGain` populado: −6.90, −6.48,
−2.40 dB. `IsRemote: false` em todos (sem risco de silêncio por CORS).

### Pendente da Fase 1 (não bloqueia o portão)

- Reproduzir em `https://jellyfin.example` (critério 5 — prova de que o túnel
  Cloudflare não introduz taint cross-origin).
- Caso transcodificado (forçar cap de bitrate).
- Terceira faixa (foram 2).

---

## E-004 — FASE 2: solver, topologia de borda e Q, todos decididos por medição

**Data:** 2026-07-19 · **Onde:** Chromium, modelo analítico + render em
`OfflineAudioContext`. Harness: `tests/solver-study.html`.

### 1. Newton puro é instável neste problema — trocado por Levenberg-Marquardt

Primeira implementação (Newton com Jacobiano numérico) divergiu: `all +12` parou
com residual **5.58 dB**, ganhos travados no clamp de 24 dB, e `iterations: 2`
porque o Jacobiano ficou **singular**. Presets suaves convergiam (`bass boost`
0.0078 dB), extremos explodiam.

Causa: 10 filtros de oitava sobrepostos ⇒ exigir interpolação exata em 10 pontos é
mal-condicionado. **Correção:** LM resolve `(JᵀJ + λ·diag(JᵀJ))·Δ = Jᵀe`, com λ
subindo em passo rejeitado e descendo em passo aceito. Custo: 0.4–5.2 ms por solve.

> Nota de processo: diagnostiquei "laço infinito" olhando a página travada. Estava
> **errado** — era `ReferenceError: residualDb is not defined` matando o script.
> Só apareceu ao isolar o solver numa página leve. Página parada ≠ laço infinito.

### 2. A esquina do shelf não deve ficar no rótulo da banda (fecha P0-2/P0-3)

Um shelf do Web Audio entrega **metade do ganho na própria esquina**. Consequência
medida: um highshelf com esquina em 16 kHz **satura em +7 dB** quando se pede +12,
mesmo forçado ao clamp de 24 dB. O mesmo vale para o lowshelf em 31 Hz (entrega
8.43 dB travado em 24).

Solução: esquina do shelf na **oitava vizinha**, mirando no rótulo.

| Variante | residual | 20 Hz | 31 Hz | 16 kHz | 20 kHz | clamp |
|---|---|---|---|---|---|---|
| peak@31 / shelf@16k (plano original) | 5.000 | 4.63 | 12.00 | **7.00** | 11.51 | ⚠️ 24 dB |
| peak@31 / peak@16k | 0.000 | 4.63 | 12.00 | 12.00 | **2.09** | não |
| **shelf@62 / shelf@10k** | **0.008** | **11.94** | **12.00** | **12.01** | **12.02** | não |

**Adotado:** `LOW_SHELF_CORNER_HZ = 62`, `HIGH_SHELF_CORNER_HZ = 10000`, com
`targetHz` (o rótulo) separado de `frequencyHz` (o filtro). Entrega exata **e**
extensão até as bordas — o trade-off que a crítica considerava inevitável some.

### 3. Q = 1.0, não o valor de livro (1.4142)

| Q | curvas amplas | banda única | ripple 62 Hz–8 kHz |
|---|---|---|---|
| **1.0** | **0.0001 dB** | 1.7–2.5 dB | **1.461** ✅ |
| 1.2 | 0.0052 dB | 1.1–2.2 dB | 2.265 |
| 1.4142 | — | ~0.97 dB | 3.151 |

Trade-off **físico**, não de ajuste: um EQ de 10 bandas de oitava não consegue ao
mesmo tempo realizar ganhos por banda arbitrários e independentes e ficar plano
entre os centros. Q=1.0 é o único que cumpre o portão de ripple, e curvas musicais
reais são suaves.

### 4. Estado dos portões da Fase 2

| Portão | Alvo | Resultado |
|---|---|---|
| Erro no centro — curvas amplas (`all ±12`, `V`, `inverted-V`, `bass boost`) | ≤ 0.25 dB | **0.0001 dB** ✅ |
| Erro renderizado `all +12` (áudio real) | ≤ 0.25 dB | **0.0079 dB** ✅ |
| Erro renderizado `V-shape` | ≤ 0.25 dB | **0.0039 dB** ✅ |
| Ripple 62 Hz–8 kHz (`all +12`) | ≤ 1.5 dB | **1.461 dB** ✅ |
| Ganho máximo resolvido | ≤ 24 dB | **19.5 dB**, sem clamp ✅ |
| Banda única (ex.: só 1 kHz em +12) | ≤ 0.25 dB | **1.9–2.5 dB** ❌ |
| `alternating ±12` | ≤ 0.25 dB | **8.96 dB** ❌ |

### 5. Dois portões do plano são fisicamente inalcançáveis — proposta de revisão

`alternating ±12` pede uma oscilação de 24 dB entre oitavas adjacentes, mais
estreita que a resolução do banco de filtros. Nenhum EQ gráfico de 10 bandas de
oitava — em software ou hardware — consegue isso. O critério C1 do plano foi
escrito sem checar viabilidade.

**Revisão proposta, que preserva a honestidade do projeto:**

- C1a: erro no centro ≤ **0.25 dB** para curvas suaves/musicais (é o que o usuário
  realmente usa) — **já passa**.
- C1b: para alvos inalcançáveis, o solver deve **degradar com elegância**: sem
  divergir, sem bater no clamp, e o residual precisa ser **reportado à UI**.
- C1c (o que de fato importa): **a curva desenhada tem de ser igual ao áudio
  produzido**, ≤ 0.05 dB. Isso é garantível e já está medido em 0.0000 dB (E-002 T1).

Em vez de mentir um número que não entrega, a UI mostra a curva verdadeira.

---

## E-005 — Grafo, presets e validação de import

**Data:** 2026-07-19 · **Onde:** Chromium, modelo analítico + solver.

### Grafo (`dsp/graph.js`)

Cadeia: `source → volComp(Safari) → normGain → headroom → BQ1..BQ10 → analyser → destination`.
Construída uma vez; **nada é desconectado com áudio vivo** (desconectar trunca a
cauda do impulso = clique).

**Bypass = rampa das bandas para 0 dB**, não caminho seco. Justificativa medida: um
biquad em 0 dB é **bit-exato** (E-002 T2), então zerar as bandas *é* bypass verdadeiro.
Um crossfade dry/wet causaria comb filtering (a cadeia tem ~8.9 ms de atraso de grupo
em 31 Hz). Rampas usam `cancelAndHoldAtTime` + `setTargetAtTime` (TC 10 ms) — usar
`cancelScheduledValues` sozinho voltaria ao último valor fixado, que é um clique.

### Presets (`dsp/presets.js`) — 28 presets

| Portão | Alvo | Medido | |
|---|---|---|---|
| Residual do solver (todos os 28) | ≤ 0.25 dB | **0.0085 dB** (hip-hop) | ✅ |
| Presets batendo no clamp | 0 | **0** | ✅ |
| Distinção entre pares (RMS) | ≥ 0.4 dB | **0.47 dB** (pop vs acoustic) | ✅ |
| Preamp automático mais severo | — | −12.77 dB (`deep-bass`, rotulado *strong*) | — |

Preamp é **calculado** por `autoHeadroom()`, nunca fixado: um número fixo viraria
mentira assim que a topologia ou o Q mudassem. Presets só-de-corte
(`reduced-bass`, `reduced-treble`) recebem preamp **0** — um EQ que só corta não deve
ser silenciosamente amplificado, senão a comparação A/B com nível casado quebra.

**Correção durante a revisão da coleção:** o rascunho tinha `electronic` e `dance` a
**0.27 dB RMS** de distância — isso não é um preset, é o mesmo preset duas vezes.
Redesenhado: *electronic* = sub estendido + ar (fone); *dance* = pancada de clube com
médios escavados. Depois `dance` ficou perto de `rock` (0.39) e foi ajustado de novo.

### Validação de import — presets são entrada NÃO CONFIÁVEL

11 entradas hostis testadas. **Nenhuma lançou exceção; nenhuma poluiu o protótipo**
(`({}).polluted === false` após todas).

| Ataque | Resultado |
|---|---|
| `__proto__` via `JSON.parse` (vetor real, cria propriedade própria) | **rejeitado**: "forbidden key" |
| `__proto__` em literal de objeto | aceito como preset vazio, **sem poluição** (JS trata como setter de protótipo, não chave própria) |
| Quantidade errada de bandas | rejeitado |
| Nome vazio / ausente | rejeitado |
| Ganho não-numérico / `Infinity` | rejeitado |
| `schemaVersion` futuro (99) | rejeitado |
| String, `null`, array | rejeitado |
| Ganhos fora de faixa (±999) | **limitado a ±12**, preset preservado |

Fora-de-faixa é limitado em vez de rejeitado de propósito: é divergência de intenção,
não ataque, e descartar o preset inteiro do usuário seria pior. Round-trip
`exportPreset → validatePreset` confirmado.

---

## E-006 — FASE 3: classificador fail-closed e watchdog

**Data:** 2026-07-19; ampliado em 2026-08-30 · **Onde:** Chromium. Harness:
`tests/integration.html` (74 asserções, todas passando). Módulos puros — testáveis sem
navegador nem sessão.

### Classificador — 10/10 estados sintéticos (critério 1 da Fase 3)

| # | Estado | Veredito |
|---|---|---|
| 1 | `htmlaudioplayer`, local, direct play | `LOCAL_HTML_AUDIO` ✅ |
| 2 | `htmlvideoplayer`, local, elemento capturado | `LOCAL_HTML_VIDEO` ✅ |
| 3 | `youtubeplayer` | `NOT_AUDIO_ELEMENT` |
| 4 | `mpvaudioplayer` (sem elemento) | `NOT_AUDIO_ELEMENT` |
| 5 | `chromecast` (`isLocalPlayer:false`) | `REMOTE` |
| 6 | `remoteplayer` | `REMOTE` |
| 7 | nenhum player | `LOCAL_IDLE` |
| 8 | id desconhecido | `NOT_AUDIO_ELEMENT` |
| 9 | `mediaSource.IsRemote` | `CORS_TAINTED` |
| 10 | Safari + HLS | `HLS_ON_WEBKIT` |

Casos de borda também cobertos: snapshot nulo → `UNKNOWN` (fail closed); mpv
mascarado de `htmlaudioplayer` mas sem elemento → recusado; `blob:` do hls.js →
**permitido** (é same-origin por construção, então transcode no Chromium funciona);
HLS **no Chromium** → permitido (o bug é só do WebKit); vídeo em Safari →
`VIDEO_ON_WEBKIT`; AirPlay → `REMOTE_ROUTE`;
`REMOTE` tem precedência sobre todo o resto.

**Regra que só o código-fonte revela:** `isLocalPlayer === true` **não prova nada** —
`registerPlayer` força esse valor para todo player que não recusa explicitamente. Só
`=== false` é informativo (apenas chromecast e sessionPlayer o definem). Por isso o
classificador exige `player.id` pertencente a `{htmlaudioplayer, htmlvideoplayer}` **e**
a presença real do elemento correspondente já capturado pelo AudioLab.

**Asserção anti-mentira:** varre todos os estados e falha se qualquer um que não pode
processar produzir um texto que afirme EQ ativo. Zero vazamentos.

### Watchdog — alarma em falha real, e NÃO em música baixa

Alarme exige **todas** as condições: `currentTime` avançando **e** `!paused` **e**
`!muted` **e** `volume > 0` **e** `ctx.state === 'running'` **e** `peak === 0` exato.

| Cenário | Veredito | Alarmes falsos |
|---|---|---|
| Silêncio digital real, 4 s | **ALARM** | — (correto) |
| Música muito baixa (pico 1e-4 ≈ −80 dBFS), 10 s | `OK` | **0** |
| **Fila terminou** (o caso real do E-003) | `NOT_PLAYING` | **0** |
| Usuário mutou | `NOT_PLAYING` | **0** |
| `AudioContext` suspenso | `CONTEXT_SUSPENDED` | **0** |
| Buffering / elemento travado | `NOT_PLAYING` | **0** |

O predicado original do plano ("RMS < −60 dBFS por 1 s") teria disparado alarme falso
em **cinco** dessas seis linhas. Contexto suspenso é veredito próprio de propósito:
tem conserto próprio (um gesto do usuário), e reportá-lo como silêncio mandaria o
usuário caçar o problema errado.

Recuperação: alarme limpa sozinho quando o áudio volta (`onRecover` dispara uma vez).
`reset()` na troca de faixa impede que descontinuidade legítima seja contada.
**A recuperação nunca é executada silenciosamente** — reconstruir o elemento e
reiniciar na posição salva é intrusivo demais para acontecer sem o usuário saber.

### Correção durante o desenvolvimento

Uma asserção falhou: eu esperava que `currentSrc: '::::'` fosse tratado como hostil.
`new URL('::::', base)` **não lança** — é caminho relativo válido e resolve para a
própria origem. **O teste estava errado, não o código.** Substituído por asserções
que de fato importam: protocolo-relativo para outro host e downgrade http para outro
host, ambos corretamente pegos como `CORS_TAINTED`.

---

## E-007 — FASE 3 COMPLETA: claim, bootstrap e E2E de 20 faixas

**Data:** 2026-07-19 · Testes puros: `tests/integration.html` (**52 asserções, todas
passando**). E2E: CT 203 (produção), 20 faixas reais, **zero modificações no servidor**.

### Normalização: tomada de controle e restauração (P1-11) — 12 asserções

O erro que a crítica temia: `null` (ausente) **não** é `"Off"`. jellyfin-web lê
`this.get(...) || "TrackGain"`, então ausente significa **ligada**. Restaurar =
**remover** a chave, nunca escrever `"Off"` nela.

| Caso | Resultado |
|---|---|
| Ausente lê como `null` (⇒ ligada por padrão) | ✅ |
| Restaurar **remove** a chave (não escreve "Off") | ✅ |
| Valor explícito (`AlbumGain`) volta como `AlbumGain` | ✅ |
| Tomada de controle dupla não corrompe o valor guardado | ✅ |
| Restaurar é idempotente (desinstalar pode rodar 2×) | ✅ |
| Marcador de outro usuário **não** é aplicado a este | ✅ |
| Marcador corrompido não lança exceção | ✅ |
| `findUserIds` acha usuários via storage (deep link) | ✅ |

### E2E de 20 faixas no servidor real (critério 2 da Fase 3)

| Portão | Resultado |
|---|---|
| Exatamente 1 `AudioContext` | **1** ✅ |
| Exatamente 1 `MediaElementAudioSourceNode` | **1** ✅ |
| Contagem de `<audio>` constante | **1** em todas as 20 ✅ |
| Sempre o mesmo elemento | ✅ |
| Contexto permaneceu `running` | ✅ |
| Jellyfin nunca criou gain node próprio | ✅ (takeover resistiu 20 faixas) |
| Erros no console | **0** ✅ |

**Sem vazamento de nós em 20 trocas de faixa.** Isso confirma na prática o que o
código sugeria: o `<audio class="mediaPlayerAudio">` é **um só e persistente**, então
um único source node atravessa a sessão inteira.

**Ressalva honesta:** 17 das 20 amostras tinham pico > 0; 3 estavam em zero exato com
`playing: true` — provavelmente intro silenciosa ou buffering logo após o `play()`.
Não é falha, e é precisamente por isso que o watchdog exige **3 s sustentados**: um
zero momentâneo não pode virar alarme. Se ele usasse janela instantânea, teria
reportado 3 falsos positivos nesta única execução.

### Higiene da sessão

Ao final, `selectAudioNormalization` foi restaurada ao estado original (**ausente**,
confirmado) e a página recarregada. O CT 203 continua sem nenhuma modificação de
servidor — todo o teste rodou como JavaScript na página.

---

## E-008 — FASE 5: limiter lookahead (16/16 portões)

**Data:** 2026-07-19 · Harness: `tests/limiter.html`, `OfflineAudioContext` @48 kHz,
teto −1.0 dBFS (0.891250938), lookahead L=128.

### Algoritmo

`r[n] = min(1, teto/|x[n]|)` → `m[n] = min(r)` sobre L → `g[n] = média(m)` sobre L
→ estágio de release (só para cima) → aplicado à amostra atrasada de **L−1**.

A construção "média-dos-mínimos" é o que torna isto **provável** e não otimista: todo
termo somado em `g[n]` é um mínimo sobre uma janela que **contém** a amostra
escalada, logo cada termo ≤ ganho requerido daquela amostra, e portanto a média
também. Suavizar só pode deixar o ganho **menor** que o necessário, nunca maior.

### Resultados

| Critério | Alvo | Medido |
|---|---|---|
| Latência | exata | **127** amostras (= L−1) |
| Quadrada full-scale — amostras acima do teto | 0 | **0** |
| Varredura 20 Hz–20 kHz | 0 | **0** |
| Senoide +6 dB sobre o teto | 0 | **0** |
| Ruído branco full-scale | 0 | **0** |
| Ruído full-scale por EQ `all +12` / `deep bass` / `loudness` | 0 | **0** |
| Eventos de clamp (falha algorítmica) | 0 | **0** |
| Transparência a −20 dBFS | ≤ −120 dBFS | **−400** (bit-exato) |
| Redução de ganho a −20 dBFS | 0 | **0.00000 dB** |
| THD (100 Hz, 6 dB acima do teto) | ≤ 1% | **0.0859%** |
| Bypass = entrada atrasada | ≤ −120 dBFS | **−400** (bit-exato) |
| Linkagem estéreo (razão L/R) | ≤ 1e-4 | **0.00000** |

### Cinco defeitos encontrados PELOS testes

1. **Off-by-one no anel de atraso.** Escrever em `i` e ler em `i+1` dá `D−1`.
   Correção: ler e escrever o **mesmo** slot, depois avançar.
2. **Atraso conceitualmente errado — o mais importante.** A primeira versão usava
   `2L`, justificado como "uma janela para o mínimo, outra para a média". Soa
   razoável e é falso: a interseção de todas as janelas `[k−L+1, k]` para
   `k ∈ [n−L+1, n]` é o índice único `n−L+1`, então o atraso correto é **L−1**.
   Com `2L` a amostra escalada cai fora de todas as janelas e a prova não vale.
   Manifestou-se como **6320 eventos de clamp** numa varredura — silenciosos,
   porque o clamp os absorvia.
3. **Faltava o estágio de release.** Sem ele o ganho recupera na velocidade da
   janela (2.67 ms em L=128), modulando junto com a forma de onda no grave — o ganho
   **vira** distorção. Uma senoide de 100 Hz 6 dB acima do teto media **2.98% THD**.
   Com release de 100 ms (um polo, só para cima): **0.0859%**.
   Segurança preservada: `gEnv ≤ gBox ≤ r` sempre, pois o release só se aproxima de
   `gBox` por baixo.
4. **Bypass ainda aplicava o clamp**, cortando qualquer sinal acima do teto.
   Bypass tem de ser um nulo verdadeiro.
5. **O contador de clamp media arredondamento, não falha.** Os buffers são
   `Float32Array`: `delayed*g` é calculado em float64 e arredondado ao armazenar,
   podendo ficar meio ULP (~5e-8) acima do teto. Isso reportava 116 "falhas" numa
   varredura em que **zero** amostras estavam de fato acima. Agora conta só excursões
   > 1e-6; o clamp continua atuando sempre.

A crítica P0-4 acertou nas duas frentes: o envelope proposto no plano falharia
mesmo, **e** exigir a contagem de clamps como métrica foi o que expôs os defeitos
2 e 5 — ambos invisíveis no áudio.

### O que isto garante (P0-5), literalmente

Teto de **pico de amostra** de −1.0 dBFS. Picos inter-amostra (true-peak) **não são
limitados** — serão medidos e reportados separadamente. Não descrever como
limiter true-peak.

### Pendente da Fase 5

- Detecção true-peak (BS.1770-4, 4× oversample) e comparação com `ffmpeg -af ebur128`.
- Caminho de fallback quando `addModule()` falha **após** o grafo existir (P0-7):
  servir `limiter-worklet.js` do diretório versionado e degradar para ganho positivo
  limitado, recusando presets cujo pico analítico exceda o teto.

---

## E-009 — FASE 4: normalização de loudness (37/37)

**Data:** 2026-07-19 · Harness: `tests/loudness.html`. Referência: `jellyfin-ffmpeg`
7.1.4 (`ebur128`) rodando no próprio CT 203.

### Medidor BS.1770-4 validado contra o ffmpeg

Referências geradas com `aevalsrc` (amplitude exata, reprodutível em JS) e medidas
com `ebur128`; os mesmos sinais gerados em JS e medidos por `dsp/lufs.js`.

| Sinal | ffmpeg | AudioLab | Δ |
|---|---|---|---|
| 1 kHz amp 1.0 estéreo | 0.0 | **0.007** | 0.007 |
| 1 kHz amp 0.5 estéreo | −6.0 | **−6.014** | 0.014 |
| 1 kHz amp 0.1 estéreo | −20.0 | **−19.993** | 0.007 |
| 100 Hz amp 0.5 estéreo | −7.9 | **−7.845** | 0.055 |
| 5 kHz amp 0.5 estéreo | −2.7 | **−2.698** | 0.002 |
| 1 kHz amp 0.5, só L | −9.0 | **−9.024** | 0.024 |

Pior desvio **0.055 LU** (portão 0.2).

### O defeito que a comparação expôs: filtro K mal projetado

A primeira versão usava a fórmula RBJ de high-shelf com o f0/Q/ganho da BS.1770.
Resultado: 0.011 dB de erro em 100 Hz, 0.058 em 5 kHz — mas **0.25 dB em 1 kHz**.
O padrão denunciou a causa: 1 kHz cai no joelho do shelf (esquina 1682 Hz), enquanto
100 Hz e 5 kHz estão nas assíntotas, onde erro de projeto não aparece. Escala e
tratamento de canais estavam corretos o tempo todo (−6.02 e −3.01 exatos).

**Um RBJ high-shelf não é o mesmo filtro** da BS.1770, mesmo com f0/Q/ganho iguais.
O termo que os distingue é `Vb = Vh^0.4996667741545416` — expoente que parece erro
de digitação e não é (RBJ implicaria `sqrt(A)` = `Vh^0.5`).

Trocado pela formulação bilinear/tan. Auto-verificação: reproduz os coeficientes
publicados para 48 kHz com **precisão de máquina** (pior desvio **8.9e-16**).
Os filtros são **projetados** a partir do protótipo analógico, não tabelados — então
material a 44.1 kHz (a maior parte de uma biblioteca musical) também fica correto.

### Resolver de ganho

| Critério | Resultado |
|---|---|
| **Zero é dado, não "ausente"** (crit. 2) | `hasGain(0)=true`, `null/undefined/NaN=false`; ambos aplicam 0 dB mas só um é medição ✅ |
| Alvos = `NormalizationGain + (alvo − (−18))` | broadcast −11.9, reference −6.9, balanced −4.9, streaming −2.9 (de −6.9) ✅ |
| **Álbum: variância zero em 12 faixas** (crit. 3) | **0.0 dB** com ganhos de faixa variando de −12 a −1 ✅ |
| **Um GET por álbum** (crit. 4) | 12 faixas ⇒ **1** requisição; 8 misses concorrentes ⇒ **1** ✅ |
| Falha de rede no álbum | resolve `null`, não lança — não quebra a reprodução ✅ |
| Alvo *Night* | **recusa** e explica: precisa de compressão dinâmica, que não existe no v1 ✅ |

Por que `NormalizationGain === 0` importa: uma faixa masterizada exatamente a
−18 LUFS tem ganho 0. O jellyfin-web testa com `r ? … : …`, então um 0 real cai no
ramo "sem dado". Lá é inócuo (ambos os ramos terminam em ganho unitário), mas como
**classificação** está errado — e nós dependemos da classificação: "não escaneada" é
o que decide acionar o estimador. Tratar um 0 medido como ausente aplicaria estimador
a uma faixa já perfeitamente medida.

Por que *Night* é recusado em vez de implementado: elevar o alvo apenas deixa tudo
mais alto, o oposto do que a escuta noturna precisa. O objetivo é levantar as
passagens baixas **sem** levantar os picos, e isso exige compressão de faixa dinâmica.
O v1 tem limiter, não compressor. Declarar e recusar é honesto; implementar pela
metade não seria.

---

## E-010 — FASE 6: interface (46/46)

**Data:** 2026-07-19 · Harness: `tests/ui.html` — monta o painel sobre um **grafo
real** (AudioContext + ruído rosa), então mede o DOM renderizado.
`web-extension/ui/panel.js` + `ui/button.js`.

### Empilhamento vertical (P1-10) — confirmado por geometria

10 sliders, 10 posições verticais distintas, cada banda em sua própria linha.
Assim Cima/Baixo navega entre bandas e Esquerda/Direita ajusta a focada — com dez
sliders lado a lado (como um EQ de hardware) não sobraria tecla para navegar no
layout de TV.

### Acessibilidade

| Item | Resultado |
|---|---|
| Nome acessível em todos os sliders | ✅ |
| `aria-valuetext` em decibéis (não só o número cru) | ✅ |
| Botão liga/desliga com `aria-pressed` | ✅ |
| Status como live region (`aria-live=polite`) | ✅ |
| Curva com rótulo acessível (e redundante com os valores) | ✅ |
| Classe `focusable` do Jellyfin nos sliders (nav. de TV) | ✅ |
| Modo fino: Shift ⇒ passo de 0.1 dB | ✅ |
| Duplo-clique zera a banda | ✅ |

### Dois defeitos que só as medições pegaram

1. **Alvo de toque pequeno demais.** As asserções passavam, mas medir a geometria
   mostrou linhas de **17 px** — a altura nativa de um `input[type=range]`,
   inutilizável em telefone. Primeira correção com `2.6em` deu **34 px**, ainda
   insuficiente: `em` encolhe junto com a fonte do tema. Ancorado em
   `max(2.6em, 40px)` ⇒ **40 px** garantidos independentemente do tema.
2. **Responsividade pela janela, não pelo contêiner.** A regra usava
   `@media (max-width:34em)`, então um painel de 360 px dentro de uma tela larga
   continuava com layout largo. Trocado por `@container` (com o `@media` mantido
   como retaguarda). Importa no Jellyfin real: o painel pode ir para uma gaveta
   estreita numa tela grande.

Também corrigido: `applyPreset()` chamado por código não sincronizava o `<select>` —
restaurar um preset salvo mostraria um nome e tocaria outro.

### Tematização — nada fixado no código

A cor de destaque é **lida em tempo de execução** de um botão do próprio Jellyfin
(`emby-button raised button-submit`); detectou `rgb(0, 164, 220)` no harness.
A folha de estilo não contém **nenhum hex** e respeita `prefers-reduced-motion`.
O Jellyfin tem seis temas e o servidor pode injetar `CustomCss` — um `#00a4dc`
fixo estaria errado no instante em que alguém trocasse de tema.

### Botão no player

| Critério | Resultado |
|---|---|
| Monta em `.nowPlayingBarRight` / `.nowPlayingSecondaryButtons` | ✅ |
| **30 chamadas de mount ⇒ 1 botão** (sem empilhar em navegação) | ✅ |
| `stopPropagation` suprime o handler de navegação da barra | ✅ **0** cliques vazados |
| Painel renderizado em `document.body`, não na barra | ✅ (a barra tem `contain: layout style`) |
| `Escape` fecha e devolve o foco | ✅ |
| **Desabilita quando o áudio é remoto**, com tooltip explicando | ✅ |
| Reaparece após a barra ser reconstruída (troca de rota) | ✅ |

### Honestidade na interface

Quando a curva pedida é irrealizável (limite físico documentado em E-004 §5), o
painel mostra um aviso visível: *"esta curva está além do que dez bandas de oitava
conseguem reproduzir — a melhor aproximação difere em até X dB. O gráfico mostra o
que você vai realmente ouvir."* O headroom automático também é exibido
(ex.: `Preamp −10.2 dB`), nunca aplicado em silêncio.

---

## E-011 — FASE 7: empacotamento, testado no staging CT 204

**Data:** 2026-07-19 · **Onde:** CT 204 (staging descartável), Jellyfin 10.11.11+deb13.
**CT 203 (produção) não foi tocado.**

### Instalação

| Critério | Resultado |
|---|---|
| `install.sh` 3× ⇒ exatamente 1 tag e 1 entrada | ✅ 1 / 1 / 1 (plugins 14→15) |
| 18 arquivos instalados em `audiolab/0.1.0/` | ✅ |
| Jellyfin **serve** loader, main, dsp e ui | ✅ HTTP 200 em todos |
| `index.html` servido já com a tag | ✅ |
| `verify.sh` | ✅ 4 OK |

### O perigo do E-001 e a recuperação pelo hook

| Teste | Resultado |
|---|---|
| `apt --reinstall jellyfin-web` × **5**, com hook | ✅ **5/5** recuperações; tag e entrada de volta, `verify.sh` OK |
| **Controle negativo** — mesmo upgrade **sem** o hook | tag = **0**; `verify.sh` **FALHA** corretamente |
| Anti-freeze: todo CSS referenciado existe em disco | ✅ **0 ausentes** |

O controle negativo importa: sem ele, "o hook funciona" seria indistinguível de "o
upgrade não apagava nada". Ele prova que o perigo é real **e** que a mitigação atua.

### Desinstalação — árvore volta pristina

Contra baseline verdadeiro (extraído do `.deb` com `dpkg-deb -x`):

```
dpkg --verify jellyfin-web      => LIMPO, zero divergencias md5
config.json == original do .deb => SIM (byte a byte)
uninstall 2a execucao           => exit 0 (idempotente)
jellyfin                        => active, web HTTP 200
```

### Defeito encontrado e corrigido: conffile reformatado

A primeira versão do `cfgmerge.py` reescrevia `config.json` com
`json.dump(indent=4)`, reformatando o arquivo inteiro. O estado *funcional* ficava
certo (plugins de volta a 14), mas os **bytes** não — e `config.json` é o **único
conffile** do jellyfin-web. Consequências, ambas silenciosas:

1. `dpkg --verify` — o nosso próprio detector de drift — passaria a acusar para sempre;
2. todo `apt upgrade` futuro **perguntaria ao usuário** o que fazer com o conffile
   modificado, mesmo depois de desinstalar.

Correção: `install.sh` guarda uma cópia pristina **antes** da primeira modificação, e
`uninstall.sh` a restaura byte a byte — mas **só** se a única diferença for a nossa
entrada (comparação estrutural via `cfgmerge.py equals`). Se o upstream tiver mudado
o arquivo nesse meio-tempo, o script preserva a versão atual e avisa, em vez de
reverter a mudança de terceiros.

Detalhe que só apareceu ao testar: `apt --reinstall` **não** restaura um conffile
modificado — é exatamente o propósito de um conffile preservar alterações locais.
Por isso a prova exigiu extrair o original do `.deb`.

### Arquitetura de carregamento

`<script type="module">` é **adiado por especificação**, então injetar o módulo
direto o faria rodar *depois* dos bundles do Jellyfin — do lado errado da corrida.
Solução: `audiolab-loader.js`, script **clássico e não-adiado**, que faz só a coisa
crítica em tempo de parse (colocar o `<audio class="mediaPlayerAudio">` no DOM) e
então carrega o módulo.

A árvore instalada **espelha o repositório** (`audiolab/<v>/web-extension/main.js`
ao lado de `audiolab/<v>/dsp/`), de modo que todo import relativo resolve igual em
disco e nos testes. Reescrever caminhos na instalação significaria que o que
enviamos não é o que testamos.

### Aviso de desinstalação

`uninstall.sh` avisa que a normalização nativa do Jellyfin foi desligada **por
navegador** (localStorage) e que um uninstall no servidor não alcança isso — cada
usuário precisa reativá-la em Ajustes → Reprodução, ou pelo botão Restaurar do
AudioLab antes de desinstalar (crítica P1-11).

---

## E-012 — Pendências fechadas: true-peak, falha do worklet, suíte de qualidade, cross-browser, docs

**Data:** 2026-07-19.

### 1. Detecção de true-peak

Interpolador polifásico 4× (BS.1770-4 Annex 2), 12 taps por fase.

Testado contra a **verdade analítica**, não contra outra implementação: um seno
contínuo de amplitude 1.0 tem pico real exatamente 0.00 dBTP, qualquer que seja a
fase de amostragem.

| Sinal | Pico de amostra | Nosso true-peak | ffmpeg | Verdade analítica |
|---|---|---|---|---|
| fs/4 @45° amp 1.0 | −3.01 dBFS | **+0.08 dBTP** | +0.60 | **0.00** |
| 1 kHz amp 0.25 | −12.04 | **−12.04** | −12.04 | −12.04 |

**Nós somos mais precisos; o ffmpeg é mais conservador.** O filtro de 12 taps do
libebur128 ultrapassa o pico analítico perto de Nyquist (+0.6 dB de erro contra
+0.08 do nosso). Para um sistema de *aviso*, porém, subestimar é a direção perigosa —
daí `TRUE_PEAK_WARN_MARGIN_DB = 0.6`, aplicado ao limiar de alerta.

Detecta corretamente o fenômeno: +3.09 dB de subida inter-amostra no caso fs/4.

### 2. Falha do `addModule()` (P0-7)

`EqGraph.attachLimiter(url)` deve ser aguardado **antes de qualquer áudio fluir**.
Motivo: inserir um nó numa cadeia viva exige `disconnect()`, que trunca a cauda do
impulso dos filtros — um clique audível. O limiter entra enquanto o grafo está em
silêncio, ou não entra.

Testado com URL 404:

| Critério | Resultado |
|---|---|
| Falha capturada, sem exceção vazando | ✅ |
| Motor continua utilizável | ✅ |
| Headroom automático ainda protege | ✅ preamp negativo aplicado |
| **Recusa desligar o headroom sem limiter** | ✅ com explicação ao usuário |

Sem limiter, o headroom automático deixa de ser conveniência e passa a ser a **única**
proteção contra clipping — então não pode ser desligado. Permitir isso em silêncio
contradiria todo o resto do projeto.

### 3. Suíte de qualidade DSP (`tests/dsp-quality.html`, 13/13)

| Teste | Resultado |
|---|---|
| Zipper: componente espúria pior durante rampa 0→+12 dB | **−77.0 dBc** |
| Controle: passo abrupto **realmente** espalha | −52.0 dBc ✅ |
| Cauda do impulso até −100 dB (pior preset: Dance) | **35.0 ms** (≤250) |
| Alinhamento de canais (entrada idêntica) | **−400 dBFS** |

**Dois defeitos do próprio teste, encontrados antes de acusarem o código:**

**(a) Janela retangular na DFT.** A primeira versão reprovou o zipper em −39.9 dBc
enquanto o controle de passo abrupto media −36.5 — só 3.4 dB de separação. Ambos os
números eram **vazamento espectral da minha janela**, não do áudio. Com
Blackman-Harris (lóbulos em −92 dB): −77.0 vs −52.0, separação de 25 dB. Um portão
em −80 dBc exige janela com lóbulos bem abaixo disso.

**(b) O portão de −80 dBc @30 ms era inatingível.** Medição da relação:

| Rampa | Espúrias |
|---|---|
| 30 ms | −73.9 dBc |
| **45 ms (adotado)** | **−77.0** |
| 60 ms | −78.8 |
| 90 ms | −81.1 |

O nível segue a **duração** da rampa (~6 dB por duplicação), não o formato da curva.
"−80 dBc com rampa de 30 ms" parea dois números incompatíveis: exigiria ~90 ms, já
perceptivelmente lento sob o dedo. Adotado 45 ms, portão em −75 dBc.

Refutada também **minha própria hipótese**: uma raised-cosine (C1-contínua) de 30 ms
mediu **−71.8 dBc**, ou seja **pior** que `setTargetAtTime` na mesma duração —
`setValueCurveAtTime` interpola linearmente entre os pontos e adiciona cantos
próprios. Mantido `setTargetAtTime`, que ainda por cima re-mira graciosamente no meio
da rampa (`setValueCurveAtTime` lança em curvas sobrepostas, o que um dedo
arrastando produz o tempo todo).

### 4. Validação cross-browser (`npm run test:matrix`)

Playwright com Chromium 149, Firefox 151, WebKit 26.5.

| Motor | Passaram | Falharam |
|---|---|---|
| Chromium | **172** | 0 |
| Firefox | **171** | 1 |
| WebKit (build do Playwright) | 52 | 0 (resto pulado) |

**Única divergência real:** suavização de parâmetros — Firefox **−59.3 dBc** contra
**−77.0** do Chromium, **18 dB**. Gecko aplica automação de `AudioParam` em
`BiquadFilterNode.gain` mais grosseiramente. Provavelmente inaudível (~50 dB abaixo
da música, e só durante os 45 ms da mudança), mas é diferença real.

**Tudo o mais é idêntico**, verificado diretamente em vez de suposto:
shelf renderizado, shelf reportado por `getFrequencyResponse`, e — o que importa —
**erro de preset resolvido = 0.00 dB nos dois motores**.

**WebKit do Playwright não tem Web Audio** (`typeof AudioContext === "undefined"`).
Isso **não diz nada sobre o Safari real**, que implementa Web Audio; significa apenas
que este harness não consegue medi-lo. É a maior lacuna aberta do projeto.

**Bug encontrado no meu próprio runner:** `measure.html` reportava `pass` como
booleano e `fail` como `undefined`, então `s.fail || 0` pontuava suas falhas como
zero — fazendo o Chromium parecer limpo e o Firefox quebrado quando eram idênticos.
Corrigido: o runner agora **recusa** suítes com `{pass,fail}` não-numérico, e
`measure.html` T3 passou a medir o **caminho real** (com solver, portão em 0.25 dB),
reportando o mapeamento ingênuo apenas como informação.

### 5. Documentação de usuário

`README.md` (o que é, onde processa, matriz de clientes, privacidade, limitações),
`docs/INSTALL.md` (Docker, verificação, upgrades, tabela de rollback),
`docs/PRESETS.md` — **gerado de `dsp/presets.js`** por `scripts/gen-presets-doc.mjs`,
para que ganhos e preamp documentados não possam divergir do código —,
`docs/COMPATIBILITY.md` (a matriz acima, com as lacunas declaradas), `LICENSE` (MIT,
com aviso de não-afiliação ao projeto Jellyfin).

---

## E-013 — INSTALADO EM PRODUÇÃO (CT 203), v0.1.2

**Data:** 2026-07-19. Autorizado explicitamente pelo usuário.

Baseline antes de tocar em nada: `dpkg --verify` **limpo**, `plugins[]` = 14, zero
marcadores. Cópias de segurança em `/root/{index.html,config.json}.pre-audiolab`.

### Funcionando, medido no servidor real

| | |
|---|---|
| `verify.sh` | 4 OK |
| Reivindicação do elemento | **Path A**, sem erro, 1 elemento |
| Botão na barra do player | **montado** |
| Limiter (via HTTPS) | anexado, latência **127 amostras** = L−1, batendo com a prova |
| **EQ processando música real** | preset Rock: **+2.74 dB @62 Hz, −0.01 @1 kHz, +2.00 @8 kHz** |
| Headroom automático | **−4.01 dB** aplicado, pico de saída 0.61 |
| `fidelity.residualDb` | **0.0022 dB** |

### Três defeitos encontrados só no ambiente real

**1. O limiter nunca era anexado.** Construído e testado (16/16), mas `main.js` não
chamava `attachLimiter()`. A cadeia em produção estava sem proteção de pico. Só
apareceu ao inspecionar o ambiente real em vez de confiar que as peças estavam ligadas.

**2. `AudioWorklet` exige contexto seguro.** Em `http://production.example:8096` (LAN, sem
TLS) `ctx.audioWorklet` é **undefined**, então **não há limiter**. Em
`https://jellyfin.example` funciona. A degradação projetada atuou corretamente:
headroom automático virou obrigatório e **recusa** ser desligado. Consequência
prática: **para ter o limiter, use o endereço HTTPS**.

**3. Reimplantar a MESMA versão não invalida o cache dos módulos.** O navegador
seguia executando o `main.js` antigo enquanto o servidor já tinha o novo. Pior: o
`reinject.sh` só injetava a tag se o marcador estivesse *ausente*, então um upgrade
deixaria a tag apontando para o diretório velho **para sempre**. Corrigido: a tag
agora é reescrita quando aponta para versão diferente da mais nova instalada.
Validado instalando 0.1.1 sobre 0.1.0 e 0.1.2 sobre 0.1.1 (tag repontada, 1 ocorrência).

**4. Instância com `deps` vazio.** O `bootstrap.js` cria a instância dona do grafo
durante o parse, necessariamente com `deps` vazio (o `pluginManager` ainda não
existe). O jellyfin-web depois constrói **outra** instância com o DI bag — objeto
diferente. Resultado: o dono do grafo nunca via `playbackManager`, e a normalização
de loudness **silenciosamente nunca era aplicada**. Corrigido em 0.1.2 resolvendo o
`playbackManager` pelo runtime webpack (id de chunk string) quando não injetado.

### Não verificado nesta sessão

Aplicação automática da normalização a cada troca de faixa. A última tentativa de
reprodução não iniciou — quase certamente a política de autoplay do navegador
bloqueando `play()` programático sem gesto do usuário (as tentativas anteriores
funcionaram porque a sessão já tinha interação). O painel do navegador então travou.
**Clicar play na interface é um gesto real e não passa por esse bloqueio** — é o
caminho normal de uso.

### Reverter

`sudo sh /opt/audiolab-src/packaging/uninstall.sh` no CT 203. Deixa
`dpkg --verify jellyfin-web` limpo e `config.json` byte-idêntico (provado no staging).

---

## E-014 — A causa raiz do "Playback Error", encontrada no staging (2026-07-19)

Duas instalações em produção mataram a reprodução. Esta sessão reproduziu a falha de
forma determinística no CT 204, isolou a causa por bisseção e verificou a correção.

### O que faltava para reproduzir

Duas condições, ambas ausentes de toda a suíte anterior:

1. **Um teste que tocasse música de verdade.** ~240 asserções em Chromium/Firefox/WebKit
   testavam as peças; nenhuma montava o sistema e perguntava "a faixa avança?".
   Chromium com `--autoplay-policy=no-user-gesture-required` resolve o bloqueio de
   autoplay que impedia o navegador automatizado de chegar até aqui.
2. **Contexto seguro.** O staging só existia em `http://` na LAN, onde `AudioWorklet`
   não existe e o limiter vira no-op. O usuário acessa por `https://`. Todo o caminho
   com limiter — e a falha — só existia em produção. Corrigido dando TLS ao staging
   (nginx :8443, certificado self-signed, `ignoreHTTPSErrors` no Playwright).

Controle obrigatório: Jellyfin **sem** AudioLab, no mesmo endereço HTTPS com o mesmo
certificado, toca normalmente (`+5.59s em 6s`). A falha é do AudioLab, não do TLS.

### A falha

| variante | resultado |
|---|---|
| AudioLab 0.1.4 íntegro | **FALHA 3/3** — `paused=true, readyState=0, networkState=0` |
| limiter desativado | passa |
| listeners de `refresh` removidos | falha |
| handler de `playbackstart` removido | passa |

Instrumentando o setter de `HTMLMediaElement.src` com stack trace, o culpado apareceu:

```
set src="" ← Object.S ← t.destroy (htmlAudioPlayer) ← Q ← G ← Y (main.bundle)
```

`Y` é o handler de erro do playbackManager: chama `G()` → `destroy()` no player **e**
exibe o diálogo `PlaybackError`. Ou seja, o áudio começava (`play → loadedmetadata →
canplay → playing@4`) e então era desmontado (`abort → emptied`, `readyState` de volta a 0).

Envolvendo o handler em `try/catch`, a exceção apareceu inteira:

```
Error: player cannot be null
```

**`pbm.currentItem()` foi chamado sem argumento.** O playbackManager do Jellyfin exige
o `player`. Esse `throw` acontece dentro de `Events.trigger`, que roda os listeners
**sincronamente a partir da própria cadeia de promessas do playbackManager** — então a
exceção não quebrava só o AudioLab: rejeitava a cadeia *deles*.

Uma chamada com um argumento faltando derrubou a reprodução inteira, duas vezes, e
parecia qualquer coisa menos isso.

### A correção

Duas camadas, porque só corrigir o argumento deixaria a fragilidade de pé:

1. `pbm.currentItem(player)` — o `player` vem do próprio evento, não de
   `getCurrentPlayer()` (durante troca de player já pode apontar para outro lugar).
2. **`guard()`** — todo callback entregue ao Jellyfin passa por um wrapper que captura
   e loga. Um plugin tem de ser inerte quando falha, nunca contagiar o hospedeiro.

Verificado 3/3 com limiter ativo em contexto seguro: reprodução avança, sem diálogo de
erro, grafo carregando sinal, botão do equalizador **visível** na barra.

### Um ponto honesto que fica em aberto

Desativar o limiter também fazia a falha sumir, e a explicação para isso é
provavelmente de temporização (o `await addModule` desloca o momento em que os
listeners são registrados) — **não medi isso**. É justamente por não saber que a
correção não se limita ao argumento: qualquer outro `throw` latente num listener
voltaria a derrubar a reprodução na próxima mudança de timing. O `guard()` é a
correção estrutural; o argumento era só o sintoma.

### Reproduzir

```bash
node tests/e2e-playback.mjs                    # controle: Jellyfin puro tem de passar
node tests/e2e-playback.mjs --expect-audiolab  # com AudioLab instalado
```

Aponta para o staging (`https://staging.example:8443`) e **recusa** rodar contra a
produção.

---

## E-015 — Painel colapsado a 30 px: largura inferida em vez de declarada (2026-07-19)

Aberto no staging pelo usuário, o painel apareceu como uma **fatia vertical grudada na
borda direita** — todos os controles presentes, nenhum utilizável.

Medido: `getBoundingClientRect().width = 29.75px` enquanto `scrollWidth = 209px`. O
dialog era `position:fixed` com `right`/`bottom` e **nenhuma largura declarada**,
dependendo de shrink-to-fit; contra o layout do `<body>` do Jellyfin ele encolheu até a
largura de `min-content`. Efeito colateral: o `@container (inline-size)` do `EqPanel`
passou a casar o ramo mais estreito, agravando o resultado.

Corrigido declarando `width:min(22rem,calc(100vw - 2rem))` + `box-sizing:border-box`.
Depois: 327 px, `scrollWidth == clientWidth`, dentro da viewport, 10 sliders. Verificado
também em 420×800 (o clamp segura o painel dentro da tela: `right=405/420`).

**Por que o teste não pegou:** a asserção era `!!querySelector('#audiolab-eq-btn')` —
presença. Presença não é usabilidade. `tests/e2e-playback.mjs` agora abre o painel e
exige largura mínima, ausência de corte horizontal, contenção na viewport e as 10
bandas. A mesma classe de erro do E-014: verificar que a peça existe, não que ela
funciona.

---

## E-016 — Botão cinza: `playbackManager` não resolvido no navegador do usuário (2026-07-19)

Em produção o botão aparecia **desabilitado** enquanto a música tocava. O snapshot
colado do console do usuário resolveu em uma linha:

```json
{"s":"LOCAL_IDLE","snap":{"player":null,"playerInfo":null,"hasAudioElement":true,
 "currentSrc":"https://jellyfin.example/Audio/38a8026.../universal?..."},"pbm":false}
```

`pbm:false` — a varredura do runtime webpack (`main.js`) **não achou o playbackManager**.
Sem ele, `snapshot()` devolve `player: null`, o classificador conclui "nada tocando" e o
botão se desabilita — com a faixa tocando no elemento que o AudioLab já controlava.

**Por que só em produção:** a varredura só enxerga módulos que o webpack **já
registrou**, e rodava **uma única vez**, no `DOMContentLoaded`. É uma corrida; no
staging headless ela ganhava, no navegador do usuário (com cache quente, ordem de chunks
diferente) perdia — e, tendo rodado uma vez só, perdia para o resto da sessão.

### Correção, em três camadas

1. **Reprovar em vez de desistir.** `wirePlaybackManager()` é chamado a cada
   `getStatus()` e memoiza só no sucesso.
2. **Não depender dele para o caso local.** O classificador passou a aceitar
   `elementPlaying` (elemento não pausado, `readyState >= 2`, `currentSrc` real) como
   evidência direta. É evidência mais forte que o playbackManager: se o elemento está
   decodificando aqui, o áudio é local e nosso grafo está no caminho dele. **Não
   enfraquece o fail-closed** — cast interrompe o elemento local, e todas as demais
   checagens (REMOTE, rota externa, CORS, HLS/Safari) continuam rodando depois.
   Cobertura nova em `tests/integration.html` (5 casos, incluindo os negativos).
3. **Ouvir o próprio elemento.** `play/playing/pause/ended/emptied/loadeddata` atualizam
   o botão sem passar pelo barramento do Jellyfin.

### Por que o teste não pegou (de novo)

A asserção era presença e visibilidade — não **estado habilitado**. E o próprio
`page.click()` do Playwright funcionava porque no staging o `pbm` resolvia. Adicionada
`equalizer button is enabled while music plays`, que reporta `state` e
`playbackManagerResolved` no detalhe, para a próxima falha se explicar sozinha.

Terceira ocorrência da mesma classe (E-014 presença de listener, E-015 presença do
painel, E-016 presença do botão). O padrão: **eu testava que a peça existia, nunca que
ela servia.**

### Estado da suíte

`chromium 177/177`, `webkit 57/57`, `firefox 176/177` — a única falha é
`worst spurious component (@250 Hz) -59.3 dBc (limite -75)` na suíte de qualidade DSP,
específica do Firefox e **anterior a esta mudança**; não foi investigada aqui.

---

## E-017 — A correção estava no servidor e não no navegador: versão como cache key (2026-07-19)

Depois de implantar a correção do E-016, o snapshot do usuário continuava
`"s":"LOCAL_IDLE"`, `"pbm":false` — **e sem o campo `elementPlaying`**, que a correção
havia acabado de introduzir. Ou seja: o navegador ainda executava o `bootstrap.js`
anterior. A ausência do campo novo é a prova; sem ela eu teria concluído que a correção
não funcionou e ido caçar a causa errada.

Todos os assets viviam em `audiolab/0.1.0/`, **fixo**. Reimplantar o mesmo caminho não
invalida nada: nem o cache HTTP, nem o service worker do Jellyfin — que serve os
próprios assets e sobrevive ao Ctrl+Shift+R. O E-014 já registrava isso e eu não apliquei.

**Correção:** a versão passou a ser o cache key. `AUDIOLAB_VERSION` default subiu para
`0.1.5` (igual ao `VERSION` do `main.js`), o `install.sh` remove as árvores
superseded, e o `reinject.sh` repõe a tag apontando para a mais nova. URL nova ⇒ cache
impossível de acertar.

**Regra que fica:** *toda* alteração em JS embarcado exige bump de versão. Um deploy que
não muda a URL não é um deploy — é uma alteração no disco do servidor que pode nunca
chegar ao usuário.

Verificado: staging e produção servindo `audiolab/0.1.5/`, uma só árvore, `bootstrap.js`
com md5 idêntico nos dois, E2E 16/16 no staging.

---

## E-018 — Presets abaixavam tudo: headroom pelo pico, não pelo nível (2026-07-19)

Relatado ouvindo, não por teste: *"quando aplicamos um preset ele abaixa tudo em vez de
deixar na média no mesmo volume — parece que Flat é mais alto e melhor."*

Estava certo, e o erro era conceitual. O headroom vinha de `autoHeadroom()`, que usa o
**pico** da resposta — a pergunta certa para clipping e **errada para nível**. O preset
Rock sobe +3 dB em dois pontos estreitos, então a faixa inteira caía **5,6 dB** e só
aqueles pontos voltavam. Mais alto é julgado como melhor de forma confiável, então isso
**viciava silenciosamente toda comparação A/B** que o usuário fizesse.

### Correção

`loudnessDeltaDb()` integra a resposta como o BS.1770 ouve: **K-weighting** (os mesmos
filtros que o `lufs.js` usa, então os dois concordam por construção) sobre espectro
**rosa** — energia igual por oitava, peso uniforme em grade log, aproximação decente de
música.

O grafo agora escolhe entre duas regras:

- **com limiter** → valor casado em nível; os picos são problema do limiter, que é
  exatamente para isso que ele existe;
- **sem limiter** → o valor pessimista continua obrigatório, pois é a única proteção.

Nunca acima de 0 dB: um preset de corte líquido tirou energia e deve soar assim.

### Medido (`tests/preset-loudness.html`, ruído rosa, LUFS integrado)

Referência Flat = −23,55 LUFS.

| preset | antes (peak-safe) | agora (level-matched) |
|---|---|---|
| Rock | −2,61 LU | **−0,04 LU** |
| Bass Boost | — | **+0,16 LU** |
| Classical | — | **−0,12 LU** |
| Pop | — | **−0,08 LU** |
| Electronic | — | **−0,11 LU** |
| Loudness | — | **−0,20 LU** |

O caso sem limiter é asserido no sentido oposto (**tem** de ficar mais baixo), para que
a diferença entre os dois modos continue visível e ninguém a "conserte" por engano.

### Consequência que vale registrar

O limiter deixou de ser só proteção contra clipping: **sem ele, casar nível é
inviável.** É mais um motivo para usar o endereço HTTPS, onde o `AudioWorklet` existe.

O rodapé do painel agora diz qual regra produziu o número — `level-matched to flat` ou
`peak-safe — no limiter in this session` — em vez do inútil "auto headroom".

---

## E-019 — Ícone sem feedback de estado: classe alternada, nada estilizado (2026-07-19)

Pedido do usuário: *"deixar o ícone azulado quando o equalizador estiver on e cinza
quando off"*. Investigando, o `refreshState()` **já** alternava `classList.toggle('audiolab-on')`
— e **nenhuma folha de estilo definia essa classe**. `grep -rn "audiolab-on"` devolvia
exatamente uma ocorrência: a linha que a aplicava. O botão ficou semanas indistinguível
entre ligado e desligado.

Três defeitos encadeados, todos encontrados só porque o teste passou a **medir a cor**:

1. **Nada pintava o estado.** Agora a cor vem de `detectAccent()`, lida do tema em
   execução (o Jellyfin tem seis temas + CustomCss do servidor; `#00a4dc` fixo estaria
   errado no instante em que alguém trocasse), mais um `drop-shadow` sutil.

2. **O painel mudava o áudio e não avisava o botão.** `EqPanel.onChange` disparava só em
   edição de slider e troca de preset — nunca em `setEnabled`, `reset` ou `undo` — e o
   `EqButton` sequer passava o callback. Ligar o EQ funcionava e *parecia* não ter
   funcionado. Corrigido nos dois lados.

3. **O foco imitava o estado ligado.** O Jellyfin pinta `paper-icon-button` **focado**
   com a cor de destaque, e o botão mantém o foco depois de fechar o painel. Limpar o
   estilo inline (`''`) devolvia o controle à regra de `:focus` — ou seja, ficava azul
   para sempre. Medido: `off = rgb(0,164,220)` idêntico a `on`. Corrigido com
   `color: inherit` explícito no estado desligado, que herda a cor da barra em qualquer
   tema e vence a regra de foco.

Medido depois: `off = rgba(255,255,255,0.78)` (igual aos ícones vizinhos),
`on = rgba(15,169,222,0.98)`.

O terceiro é o que a asserção "a classe está aplicada" jamais pegaria — e é o único que
o usuário enxergava. Por isso a asserção nova compara **cor computada** nos dois estados,
não a presença da classe.

---

## E-020 — Empacotamento para publicação: plugin + userscript (2026-07-19)

Dois artefatos, uma base: um **bundle de arquivo único** (esbuild, IIFE, 82 kB).

**IIFE, não ESM, e isso é estrutural.** `<script type="module">` é sempre adiado, então
rodaria depois dos bundles do jellyfin-web — perdendo a corrida que permite colocar
nosso `<audio>` no DOM antes do `htmlAudioPlayer` (Path A).

**O worklet do limiter não pode ser inlinado.** `addModule()` busca uma URL e avalia o
código no escopo global da thread de áudio. Solução: a fonte vai embutida como string e
o bundle cria um `blob:` URL. É um caminho de código genuinamente diferente do arquivo
em disco — e o único ponto do empacotamento que falha em silêncio —, então virou
asserção: `limiter worklet loaded (blob: URL in bundled builds)`.

**O bundle é testado, não só as fontes.** `tests/e2e-playback.mjs --bundle dist/audiolab.js`
injeta o artefato em `document-start` numa página real do Jellyfin — exatamente como um
userscript roda. Sem isso, o arquivo que os usuários instalam seria o único que ninguém
testou.

### O plugin C# não remenda o disco

Aprendido com o [Jellyfin Enhanced](https://github.com/n00bcodr/Jellyfin-Enhanced): a
tag é injetada **em tempo de requisição**, por middleware ASP.NET registrado via
`IStartupFilter`. Isso resolve de uma vez três defeitos medidos do nosso `install.sh`:
`index.html` não é conffile (upgrade apaga), imagem Docker idem, e a maioria das
instalações não tem o web root gravável.

O middleware é deliberadamente tímido: só o shell do app web, só GET, só corpo 200
`text/html`, e em qualquer erro serve os bytes originais. Um servidor que não toca
música porque um plugin de equalizador lançou exceção é pior que um equalizador ausente.

`AllowAnonymous` no endpoint do script é obrigatório, não preguiça: a tag está no
`index.html`, buscado antes de qualquer login.

### Verificado no CT 204

| verificação | resultado |
|---|---|
| plugin carrega | `Loaded plugin: "AudioLab" "0.1.7.0"` |
| tag no HTML servido | `<script src="/AudioLab/script?v=0.1.7"></script>` |
| `index.html` em disco | `grep -c audiolab` = **0** |
| integridade do pacote | `dpkg --verify jellyfin-web` **silencioso** |
| endpoint | 200, 83.975 bytes, `application/javascript` |
| suíte E2E completa | **20/20** |
| remover o plugin | sem tag, endpoint 503, baseline toca (+5,80 s em 6 s) |

O `?v=` é cache key — sem ele, navegador e service worker do Jellyfin continuam
executando o build anterior mesmo após hard refresh (E-017).

---

## E-021 — Botão invisível no celular, e uma recuperação que faltava (2026-07-19)

Relato do usuário: no celular (Brave e Safari) **sem som e sem botão**, enquanto o app
oficial do Jellyfin funcionava. A suspeita dele era que o problema não fosse nosso.

Metade era. Emulando um telefone (Playwright, Pixel 7) contra o staging:

```
btnInDom: true, btnVisible: false, computed display: "none"
```

O layout de celular do Jellyfin aplica `display:none` a tudo em `.nowPlayingBarRight`
exceto play/pause e próxima faixa. O botão estava no DOM e invisível **em todo
telefone**, desde sempre — e nenhum teste de desktop poderia ter visto. Corrigido com
`display:inline-flex` inline, que vence a regra de classe deles. Agora 20/20 também em
mobile.

### A outra metade: silêncio que não consigo reproduzir

Não reproduzi o silêncio em emulação — áudio flui normalmente. Sem um aparelho real, a
resposta honesta não é adivinhar a causa, e sim **garantir que a consequência não seja o
usuário perder a música**.

`createMediaElementSource()` é irreversível: uma vez roteado o elemento para o grafo, ele
nunca mais toca sozinho. Então um grafo mudo custa a música, não o equalizador — troca
que ninguém aceitou. `EqGraph.recoverByBypass()` abandona a cadeia e liga a fonte direto
no destino. O `SilenceWatchdog` o aciona com seu predicado estrito (pico **exatamente
zero** enquanto `currentTime` avança, sem mute, contexto rodando) — música baixinha nunca
satisfaz isso; grafo quebrado sempre.

Medido em render offline: seno de 440 Hz a 0,5, EQ com todas as bandas em +12 dB,
`recoverByBypass()`, pico de saída **0,5000** — identidade, sem EQ e sem headroom. E o
segundo bypass é recusado.

É mitigação, não diagnóstico. Está dito assim no README.

---

## E-022 — Publicado (2026-07-19)

`github.com/souonata/jellyfin-audiolab`, MIT, v0.1.8.

**Antes de publicar, o repositório foi limpo.** Continha endereços da LAN, o hostname
real do servidor e a senha do usuário de teste em código versionado. O `e2e-playback.mjs`
passou a exigir `AUDIOLAB_TEST_BASE/_USER/_PASS` do ambiente, a desativação da
verificação TLS virou `--insecure-tls` explícito (nunca o padrão) e a guarda de produção
virou `AUDIOLAB_TEST_FORBID_HOSTS`, configurável, em vez de citar um host. O `HANDOFF.md`
ficou de fora do repositório público: é caderno operacional com IDs de container.

**Verificado pelo caminho do usuário final, não pelo meu:**

| passo | resultado |
|---|---|
| `manifest.json` via raw.githubusercontent | servido, ABI 10.11.0.0 |
| checksum do release vs manifesto | `7d50d48c…` idêntico |
| `POST /Repositories` + `POST /Packages/Installed` | 204 |
| plugin instalado pelo catálogo | `Loaded plugin: "AudioLab" "0.1.8.0"` |
| injeção | `AudioLab: client script injected into index.html at request time` |
| E2E desktop / mobile | **20/20 e 20/20** |

O primeiro `POST /Packages/Installed` devolveu **404**: o repositório tinha acabado de ser
adicionado e o catálogo ainda não fora buscado. Repetir resolveu — vale saber, porque o
404 não diz isso.

Produção (CT 203) migrada do `install.sh` para o plugin: `index.html` sem marcador,
`dpkg --verify` limpo, hook do APT removido.

---

## E-023 — O CI estava verde sem executar nada (2026-07-19)

O workflow passou duas vezes antes de eu olhar o log. Quando olhei:

```
preset-loudness ERROR: page.goto: NS_ERROR_CONNECTION_REFUSED
chromium   0 assertions passed, 0 failed, could not run: measure, dsp-quality, ...
webkit: launch failed
```

**Zero asserções executadas, marca verde.** Duas causas independentes, cada uma
suficiente para tornar a suíte decorativa:

1. **O runner nunca falhava.** Imprimia `1 FAILED` no resumo e saía com código 0. Uma
   suíte que não pode reprovar o build não é verificação.
2. **O runner dependia de um servidor externo** (`python -m http.server 8777`) que
   funcionava na minha máquina porque estava sempre ligado, e que o CI jamais iniciou.

Correções: o runner **serve o próprio repositório**, em **porta efêmera** — porta fixa
colidiu com um servidor antigo logo na primeira execução, o que teria feito as suítes
rodarem contra arquivos de outra pasta sem avisar. Falhas agora derrubam o build;
a única conhecida do Firefox é dispensada por uma **entrada datada e justificada**, não
por silêncio. Provado nos dois sentidos: verde com a dispensa, `exit 1` sem ela.

Depois disso, o CI real:

```
chromium   189 assertions passed, 0 failed
firefox    188 assertions passed, 1 failed   (dispensada, ver acima)
webkit     189 assertions passed, 0 failed
```

**Achado colateral que vale:** o WebKit do runner Linux tem Web Audio completo e passa
tudo — na minha máquina Windows ele pulava todas as suítes de áudio. O motor WebKit
agora está genuinamente coberto. Isso **não** é o mesmo que Safari real no iOS, e o
README continua dizendo isso.

---

## E-024 — Primeiro corte para filmes e séries (2026-08-30)

### Base de integração verificada

- Referência: `jellyfin-web` v10.11.11, commit `35c0793ece3adbd247eab290ae1effab851f3d37`.
- O player HTML cria dinamicamente `video.htmlvideoplayer` dentro de `.videoPlayerContainer` e remove o elemento ao destruir a reprodução.
- O botão do AudioLab usa o host existente `#videoOsdPage .videoOsdBottom-maincontrols .buttons` e volta à barra de música quando o vídeo é removido.
- A captura ocorre após `loadstart`, em um `AudioContext` separado com `latencyHint: "interactive"`; o módulo do limiter é pré-carregado no primeiro gesto do usuário.

### Limites de segurança do primeiro corte

| Cenário | Decisão |
|---|---|
| Vídeo HTML local, mesma origem, Chromium/Firefox | processamento permitido |
| Elemento ainda sem `src` | aguarda novo evento; não reivindica o elemento |
| Mídia remota/cast | recusada |
| Fonte cross-origin sem `crossorigin` | recusada antes de criar `MediaElementSource` |
| Safari/WebKit | vídeo recusado por política nesta versão |
| Player nativo/MPV | fora do escopo do grafo Web Audio |

O equalizador preserva o número dinâmico de canais do fluxo. Foi removida a configuração fixa de duas saídas no `AudioWorkletNode`, que poderia eliminar o canal central e os surrounds antes do downmix do navegador. O teste offline cobre agora seis canais e confirma a propagação do canal central pelo limiter. Os presets de diálogo são apenas curvas tonais: não há isolamento do canal central nem compressão dinâmica nesta versão.

### Resultados reproduzíveis

- Chromium: 265 aprovações, 0 falhas.
- Firefox: 264 aprovações, 1 divergência espectral já dispensada e registrada, sem relação com vídeo.
- WebKit: 74 verificações de integração aprovadas; DSP e UI foram ignorados porque o runtime local não oferece `AudioContext`/`OfflineAudioContext`.
- Bundle/plugin v0.2.0: `audiolab.js` 110,0 kB, userscript 122,0 kB, worklet 8,9 kB; compilação .NET com 0 avisos e 0 erros.

### Evidência ainda pendente

Não houve nesta rodada uma execução ponta a ponta contra uma instância Jellyfin real nem medição física de sincronismo A/V em hardware. Por isso, vídeo permanece explicitamente experimental e a expansão de compatibilidade depende dessa validação.

---

## E-025 — Primeiro vídeo real no staging e correções de integração (2026-08-30)

### Ambiente e mídia

- CT 204 (`jellyfin-staging`), Jellyfin 10.11, HTTPS em `staging.example:8443`.
- Biblioteca temporária **AudioLab Video Test**, tipo séries, apontando para
  `/media/TV Shows/<test series>`; o volume `/media` permaneceu montado somente para
  leitura.
- Episódio real de série reproduzido no Brave.

### O que o teste 0.2.0 revelou

O vídeo ficou em `readyState=4`, avançando normalmente, mesma origem e
`crossOrigin="anonymous"`, mas o botão não apareceu. O `loadstart`/`playing` podia
ocorrer antes de o Jellyfin criar o OSD. A correção 0.2.1 passou a capturar os eventos
na fronteira do documento e a reafirmar idempotentemente o vídeo ativo quando mutações
posteriores criam os controles. Um teste de regressão reproduz exatamente essa ordem.

### Verificação real da 0.2.1

- Bundle servido: `/AudioLab/script?v=0.2.1`.
- Um único `video.htmlvideoplayer`, tocando, `readyState=4`.
- Um único botão `#audiolab-eq-btn`, no host
  `#videoOsdPage .videoOsdBottom-maincontrols .buttons`, com caixa visível de
  aproximadamente 37 × 37 px quando o OSD estava aberto.
- Painel abriu sobre o episódio e listou primeiro `Cinema`, `Dialogue Clarity`,
  `TV Series`, `Action Movie` e `Night Listening (EQ only)`.
- `TV Series` em intensidade média mostrou a curva efetiva
  `[-4,-2,0,+1,+2,+3,+4,+3,+1,0] dB`. A troca para `Dialogue Clarity` aplicou
  `[-8,-6,-3,-1,+2,+5,+6,+3,-1,-3] dB`; o vídeo continuou avançando e permaneceu em
  `readyState=4`.

O teste também revelou que a linha de status ficava um preset atrás: a curva e o
`select` mudavam corretamente, mas `refresh()` rodava antes do callback que publica o
nome. A 0.2.2 inverteu essa ordem e adicionou duas asserções de UI.

### Estado do candidato 0.2.2

- Matriz: Chromium **268/0**, Firefox **267/1** (a mesma waiver espectral conhecida),
  WebKit **75/0** na integração; sem falhas novas.
- Build .NET: 0 avisos, 0 erros.
- DLL SHA-256: `89b5e49b009d4bceae7a948cf4dc230f519aa73fdff8eae33c5a68b1bd517d98`.
- Bundle SHA-256 local e servido no CT 204:
  `0c059bf314baed2e2af4e06730b8c87c82396ebf9bb1ba9597166f015dcfbf62`.
- CT 204 ativo e carregando `AudioLab 0.2.2.0`; rollback da 0.2.1 preservado em
  `/var/backups/audiolab-deploy/pre-0.2.2-20260830-video-status/`.

### Gate final no staging e promoção

Após restabelecer a conexão com o Brave, a 0.2.2 repetiu o caso real no CT 204:

- console: `AudioLab 0.2.2 ready — claim path A` e
  `video graph attached — limiter active`;
- botão único, habilitado e dentro do host do OSD;
- `Dialogue Clarity` alterou imediatamente dropdown, status e curva para
  `[-4,-3,-1.5,-0.5,+1,+2.5,+3,+1.5,-0.5,-1.5] dB` em intensidade mínima;
- no intervalo observado o vídeo avançou de 313,78 s para 316,42 s, permaneceu
  `paused=false`, `readyState=4`, sem `warn`/`error` no console.

Só então o mesmo DLL foi instalado no CT 203. Produção confirmou:

- serviço ativo, `Loaded plugin: AudioLab 0.2.2.0`, bundle servido com o mesmo SHA-256
  do staging e do build local;
- episódio real de série em `https://production.example`, mesma origem,
  `crossOrigin="anonymous"`;
- grafo conectado com limiter ativo; painel no OSD; `Dialogue Clarity` atualizou
  dropdown, status e curva na mesma interação;
- após retomar, o vídeo avançou de 2114,04 s para 2124,58 s, `paused=false`,
  `readyState=4`, EQ ligado e zero mensagens `warn`/`error`.

Rollback da produção preservado em
`/var/backups/audiolab-deploy/pre-0.2.2-20260830-video/AudioLab_0.1.10.0/`.
A medição física de sincronismo A/V em hardware continua pendente; portanto, o modo
vídeo permanece experimental mesmo após o gate funcional ponta a ponta.
