# Decisões de arquitetura — Jellyfin AudioLab

_Decidido por Alexandre em 2026-07-19, após o plano multi-agente (`PLAN.md`) e a
crítica de completude (`PLAN-CRITIQUE.md`)._

## D1 — Normalização de loudness: **ASSUMIR O CONTROLE**

O AudioLab força `localStorage["<userId>-selectAudioNormalization"] = "Off"` e passa
a ser o dono de toda a cadeia de ganho.

**Por quê:** o Jellyfin escreve `gainNode.gain.value` **sem rampa** a cada início de
faixa (inclusive `= 1` forçado quando a faixa não tem dado → descontinuidade audível
em toda transição), aplica ganho positivo **sem limiter e sem conhecimento de true-peak**
(até +4.6 dB observado nesta biblioteca), e no Safari reescreve o mesmo nó a **cada
`volumechange`**. Compartilhar esse nó é inviável.

**Obrigações que isso cria:**
- Aviso único dispensável + botão **"Restaurar padrão do Jellyfin"**.
- Guardar o valor anterior em `audiolab.priorNormalization` e **restaurá-lo** ao
  desinstalar/desativar (crítica P1 #11 — senão o usuário fica sem normalização para sempre).
- Escrever pelo caminho de `userSettings`/disparar o evento de mudança, não `setItem` cru
  (senão a tela de Ajustes mostra valor obsoleto até recarregar).

## D2 — Ambiente de desenvolvimento: **LXC DE STAGING DEDICADO**

Container descartável com Jellyfin 10.11.11 idêntico. **CT 203 (produção, com a música
do usuário) não é modificado** até tudo estar validado.

**Por quê:** o plano exige testes destrutivos por construção — simular
`apt upgrade jellyfin-web` para provar que o hook de reinjeção funciona, e rodar
`uninstall.sh` até `dpkg --verify` sair limpo. Isso não se faz no servidor que a
família usa.

## D3 — Auto EQ: **ADAPTATIVO AO CONTEÚDO**

Escolha do usuário (minha recomendação era curva-alvo de fone; ele preferiu o adaptativo).

**Risco assumido, reconhecido:** é a opção mais difícil de provar correta e a que mais
facilmente irrita. Só é defensável com travas rígidas:

| Trava | Valor | Motivo |
|---|---|---|
| Correção máxima por banda | **±3.0 dB** | Acima disso deixa de ser "conservador" |
| Constante de tempo | **≥ 10 s** | Impede o som de "respirar" |
| Unidade de análise | **por álbum**, nunca por faixa | Senão o timbre muda no meio do disco |
| Teste nulo | desligado ⇒ idêntico ao flat em **≤ −100 dBFS** | Prova que não vaza processamento |
| Explicabilidade | painel com motivo + confiança por banda | Exigência do spec |
| Preferir cortes a realces | sim | Não empurra picos contra o limiter |

**Critério de aceite mensurável:** num shuffle de 60 faixas, a correção aplicada muda
**no máximo uma vez por álbum** e **nunca excede 3 dB** (asserção automatizada).

Curva-alvo de fone (AutoEQ) fica como funcionalidade adicional, não como definição do v1.

## D4 — Escopo v1: **SOMENTE ÁUDIO/MÚSICA** _(superada no v0.2)_

`htmlVideoPlayer` usa elemento separado, exigiria um segundo grafo independente e traz
risco de sincronia A/V. A própria normalização do Jellyfin é só de áudio (0 filmes/
episódios têm LUFS, mesmo com `EnableLUFSScan=true`). Vídeo = v2.

## D9 — Vídeo v0.2: **SEGUNDO GRAFO, CAPTURA EM `loadstart`**

O v2 previsto em D4 começou no v0.2. O `htmlVideoPlayer` cria um
`<video class="htmlvideoplayer">` somente dentro de `play()` e o destrói ao sair. O
AudioLab observa essa criação, espera `loadstart` para validar a URL e a política CORS,
e só então chama `createMediaElementSource()`. O contexto de vídeo e o módulo do
limiter são preparados antes do gesto de Play, permitindo montar o grafo completo de
forma síncrona sem desconectar áudio ao vivo.

Regras desta primeira entrega:

- contexto separado com `latencyHint: "interactive"`; música continua usando
  `"playback"`;
- curva/estado de vídeo independentes dos de música e restaurados entre episódios;
- `AudioWorkletNode` com contagem dinâmica de canais, preservando centro/surround até
  o downmix do navegador;
- Safari/WebKit recusado antes da captura; cross-origin sem CORS também;
- normalização de filmes permanece neutra quando o Jellyfin não fornece LUFS;
- Dialogue Clarity é EQ sobre o mix final, não separação do canal central;
- Night Listening é apenas EQ; compressão de faixa dinâmica continua fora desta fase.

---

## Decisões tomadas por padrão (recomendação do plano, sem objeção do usuário)

- **D5 — Registrar como plugin frontend via `config.json`:** sim. Dá acesso ao
  `playbackManager` pelo próprio loader do Jellyfin, eliminando o hack de varredura de
  módulos webpack. Custo conhecido: `config.json` é conffile dpkg e **pode gerar prompt**
  no upgrade; o hook APT faz merge de volta.
- **D6 — Safari + HLS:** **recusar** conectar (não tentar e torcer). WebKit 180696
  produz **silêncio total**, e a ligação do elemento é irreversível — errar aí para a
  música do usuário até recarregar a página.
- **D7 — Mobile:** botão em `#/queue` apenas, sem brigar com o CSS da mini-barra.
- **D8 — FFmpeg server-side como fallback para cast:** **fora de escopo permanente**.
  As configurações de EQ não entram na chave de cache do transcode → o EQ de um usuário
  seria servido a outro. Documentado em `NON-GOALS.md`.

---

## Correções obrigatórias da crítica antes da Fase 2

Registradas aqui para não se perderem (ver `PLAN-CRITIQUE.md` para o detalhe):

1. **P0-1** Refazer o estudo do solver na topologia real (9 peaking + 1 highshelf), em
   44.1/48/96 kHz. Todos os números citados foram medidos em 10× peaking.
2. **P0-2/3** Declarar e testar a entrega das bandas de borda (20/25/31 Hz e 16/18/20 kHz).
   O peaking em 31 Hz entrega só ~+6.4 dB a 20 Hz com o slider em +12.
3. **P0-4** Reespecificar o envelope do limiter: peak-hold na janela de lookahead +
   ataque **moldado** que comprovadamente atinge a atenuação em 128 amostras; um polo
   só no release. Contar eventos de clamp como métrica.
4. **P0-5** Dizer sempre "teto de **pico de amostra** −1.0 dBFS; picos inter-amostra são
   medidos, não limitados". Não vender detecção de true-peak como garantia.
5. **P0-6** Especificar ou deletar o `makeupGain` (hoje está no diagrama sem dono).
6. **P0-7** Definir a entrega do `limiter-worklet.js` (`addModule()` exige URL) e o
   caminho de falha assíncrona.
7. **P0-8** Restaurar o predicado composto do watchdog (`currentTime avança && !paused &&
   !muted && volume>0 && ctx.state==='running' && peak === 0`). RMS > −60 dBFS dispara
   alarme falso em pianíssimo e fade-in.
8. **P1-9** Documentar que o Path B degrada: sem rampa, sem alvo selecionável, sem modo
   álbum. Mostrar "modo reduzido" na UI e testá-lo.
9. **P1-10** Empilhar as bandas verticalmente (um slider horizontal por linha) para a
   navegação em TV funcionar (Cima/Baixo navega, Esquerda/Direita ajusta).
10. **P1-12** Tratar troca de usuário sem reload (recarregar settings + reafirmar takeover).
11. **P1-13** Capturar o primeiro gesto em **fase de captura, síncrono** — o motivo de
    ganharmos a corrida é o build do grafo do Jellyfin estar dentro de um `.then()` de
    import dinâmico. Documentar isso.
