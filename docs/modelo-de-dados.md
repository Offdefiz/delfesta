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
| `casa` | número | Casa 1–7 da lista oficial — as casas são os times |
| `codigo_pessoal` | string? | 4 dígitos, gerado para pré-cadastrados; exigido no `join` |
| `pre_cadastrado` | boolean | Pré-cadastrado pelo anfitrião; entra tocando no nome, sem código pessoal |
| `presente` | boolean | Entrou na festa / está ativo (jogos fecham com presentes, não com o cadastro) |
| `missao_id` | string? | Missão secreta atribuída — **nunca** exposta a outros nem ao telão |

## Casa (time)

Não há entidade time separada: as **Casas 1–7 da lista oficial são os
times**. O placar é `housePoints` (casa → pontos); ponto de pessoa soma
para a casa dela e o anfitrião também pontua direto numa casa.

## Lançamento de pontos (score_entry)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | |
| `casa` / `pessoa_id` | número/string | Destino do ponto (casa; pessoa quando individual) |
| `valor` | inteiro | Pode ser negativo (prenda) |
| `motivo` | string | Ex.: "Quiz da Família", "Mímica ao vivo" (missão secreta é mascarado fora do anfitrião) |
| `origem` | enum | `anfitriao` |
| `criado_em` | timestamp | Histórico auditável do placar |

> Ponto de pessoa sem casa definida não é descartado: fica pendente e visível até o anfitrião atribuir uma casa e aplicar.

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

## Momento coletivo (moment)

Um por vez: `quiz`, `poll` ou `bugiganga`. Abrir um fecha o outro; sem
momento aberto, o celular do participante mostra só a missão secreta.
Rodadas de quiz guardam `scored` para fechar duas vezes nunca pontuar
duas vezes; missões guardam `claimed`/`done` pelo mesmo motivo.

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
| Placar das casas | ✅ | ✅ | ✅ |
| Própria missão | ✅ | ✅ (só a sua) | ❌ |
| Missão alheia | ✅ | ❌ | ❌ |
| Votos individuais | ✅ | ❌ | ❌ |
| Código pessoal alheio | ✅ | ❌ | ❌ |

| `stateVersion` | inteiro | Sobe a cada mutação persistida |
| `processedOps` | mapa opId→resultado | Idempotência de reenvio/duplo toque (últimas 300 operações) |
