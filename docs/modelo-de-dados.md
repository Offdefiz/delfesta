# Modelo de dados

O estado da festa é um documento único no servidor, lido por `getstate` (com filtro por papel) e alterado por `hostaction`/`participantaction`. As entidades abaixo descrevem esse estado de forma independente de banco: funciona em SQLite, Postgres, D1 ou até um JSON com escrita serializada — a escala é uma festa (dezenas de pessoas).

## Festa (party)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | Identificador interno |
| `nome` | string | Ex.: "Natal da família Delfino 2026" |
| `codigo_festa` | string | Código que os convidados usam para entrar; visível no modo Anfitrião |
| `pin_anfitriao` | hash | Definido no primeiro uso; nunca em texto puro |
| `fase` | enum | `preparacao` · `em_andamento` · `premiacao` · `encerrada` |
| `criada_em` | timestamp | |

## Pessoa (participant)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `nome` | string | Como aparece no placar e no telão |
| `tipo` | enum | `adulto` · `crianca` (crianças têm pool separado na Bugiganga e missões adequadas) |
| `time_id` | string? | Nulo até o sorteio de times |
| `codigo_pessoal` | string? | 4 dígitos, gerado para pré-cadastrados; exigido no `join` |
| `pre_cadastrado` | boolean | Se true, `join` só com código pessoal |
| `presente` | boolean | Entrou na festa / está ativo (jogos fecham com presentes, não com o cadastro) |
| `missao_id` | string? | Missão secreta atribuída — **nunca** exposta a outros nem ao telão |
| `eh_impostor` | boolean | **Segredo absoluto** até a revelação pelo anfitrião |

## Time (team)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `nome` | string | Nome divertido sorteado/editável |
| `cor` | string | Identidade visual no placar/telão |
| `pontos` | inteiro | Soma dos lançamentos e dos jogos de celular validados |

## Lançamento de pontos (score_entry)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `time_id` / `pessoa_id` | string | Destino do ponto |
| `valor` | inteiro | Pode ser negativo (prenda) |
| `motivo` | string | Ex.: "Quiz — rodada 3", "Emoji Filme" |
| `origem` | enum | `anfitriao` · `jogo_celular` |
| `criado_em` | timestamp | Histórico auditável do placar |

> Regra aprendida na auditoria: lançamento de `jogo_celular` sem times sorteados **não** pode ser descartado em silêncio — ou o jogo bloqueia antes, ou o ponto fica pendente e visível.

## Missão secreta (mission)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `texto` | string | Sutil e concreta (nada de "descubra quem fez/com comeu") |
| `publico` | enum | `adulto` · `crianca` · `todos` |
| `cumprida` | boolean | Marcada pelo anfitrião ao ser descoberta/concluída |

## Votação (poll)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `pergunta` | string | |
| `opcoes` | lista | Pessoas ou alternativas, conforme a dinâmica |
| `estado` | enum | `aberta` · `fechada` · `revelada` |
| `votos` | mapa pessoa→opção | Voto individual é segredo; telão mostra só contagem/resultado |

## Jogo de celular (phone_game_session)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `jogo` | enum | `quem_sou_eu` · `tabu` · `mais_provavel` · `duas_verdades` · `emoji_filme` · `bingo` · `reacao` · `caca_foto` |
| `estado` | enum | `aguardando` · `jogando` · `encerrado` |
| `participantes` | lista de pessoa_id | Só presentes ativos |
| `resultado` | objeto | Pontos por time/pessoa, validados no servidor antes de virar `score_entry` |

## Amigo da Bugiganga (gift_exchange)

| Campo | Tipo | Notas |
|---|---|---|
| `pool` | enum | `adultos` · `criancas` (separados) |
| `presentes` | lista | Quem trouxe, descrição após abertura |
| `roubos_por_presente` | mapa | Máximo de **2 roubos** por presente |
| `votacao_final` | poll_id | Bugiganga mais inútil e mais disputada |

## Regras de visibilidade (resumo)

| Dado | Anfitrião | Participante | Telão |
|---|---|---|---|
| Placar e times | ✅ | ✅ | ✅ |
| Própria missão | ✅ | ✅ (só a sua) | ❌ |
| Missão alheia | ✅ | ❌ | ❌ |
| Quem é o impostor | ✅ | ❌ | ❌ até revelar |
| Votos individuais | ✅ | ❌ | ❌ |
| Código pessoal alheio | ✅ | ❌ | ❌ |
