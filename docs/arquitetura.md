# Arquitetura do Delfesta

## Visão geral

O Delfesta é um web app de festa com **um único estado compartilhado no servidor** e três superfícies de uso sobre ele. Não há instalação para convidados: tudo roda no navegador do celular e da TV.

```
┌──────────────┐   ┌──────────────────┐   ┌──────────────┐
│  Anfitrião   │   │     Servidor     │   │  Participante│
│ (PIN, comanda│──▶│  estado da festa │◀──│ (código da   │
│  a festa)    │   │  pessoas, times, │   │  festa + nome│
└──────────────┘   │  placar, missões,│   │  ou código   │
┌──────────────┐   │  votações, jogos │   │  pessoal)    │
│    Telão     │◀──│                  │   └──────────────┘
│ (TV, só lê)  │   └──────────────────┘
└──────────────┘
```

Princípios de desenho:

1. **O anfitrião é a fonte da verdade operacional.** Só ele (autenticado por PIN) cadastra pessoas, sorteia times, lança pontos e abre/fecha dinâmicas.
2. **Participante vê só o que é dele.** Missão secreta e código pessoal nunca aparecem para outros convidados nem no telão.
3. **Telão é somente leitura.** Qualquer pessoa pode abrir o modo Telão na TV sem credencial; ele nunca expõe segredo (missões, impostor, votos individuais).
4. **Estado salvo no servidor.** Fechar o navegador, trocar de celular ou reiniciar a TV não perde a festa.

## Papéis e autenticação

### Anfitrião
- Acesso protegido por **PIN** definido no primeiro uso: o primeiro PIN digitado vira o PIN oficial da festa.
- Pode haver cohost (no Natal 2026, Daniel + Ceci) usando o mesmo PIN.
- O **código da festa** aparece no topo do modo Anfitrião e é o que os convidados usam para entrar.

### Participante
- Entra com **código da festa + nome**.
- Quem o anfitrião **pré-cadastrou** só entra com o **código pessoal de 4 dígitos** gerado na aba Pessoas — isso impede entrar com o nome de outro e espiar a missão alheia.
- Vê: própria missão secreta, time, placar, votações abertas e a central de jogos de celular.

### Telão
- Sem login. Mostra placar, times, contagem de votos, resultados revelados e premiação.
- Pensado para TV em tela cheia, legível de longe.

## Ações / API

A comunicação cliente→servidor se resume a cinco ações:

| Ação | Quem chama | O que faz |
|---|---|---|
| `getstate` | Todos os modos | Lê o estado atual da festa (filtrado por papel: participante não recebe missões alheias; telão não recebe segredos) |
| `hostlogin` | Anfitrião | Valida o PIN (ou define o PIN no primeiro uso) e abre a sessão de comando |
| `hostaction` | Anfitrião autenticado | Todas as operações de comando: cadastrar/remover pessoas, sortear times, lançar/retirar pontos, distribuir missões, abrir/fechar votações, revelar impostor, controlar jogos e premiação |
| `join` | Participante | Entra na festa com código da festa + nome, ou com código pessoal se pré-cadastrado |
| `participantaction` | Participante | Votar, responder quiz, jogar os jogos de celular e demais interações do convidado |

Notas de desenho:

- `hostaction` e `participantaction` são **ações nomeadas com payload**, não endpoints por recurso — o servidor valida papel e estado antes de aplicar (ex.: voto só conta com votação aberta; ponto de jogo só entra com times sorteados).
- `getstate` é a única leitura; os clientes atualizam por polling curto, suficiente para uma festa em rede local ou nuvem.
- Nenhuma ação de participante pode alterar placar diretamente: pontos de jogos de celular são calculados/validados no servidor.

## Fluxos principais

### Preparação (antes da festa)
1. Anfitrião abre o modo Anfitrião e cria o PIN.
2. Cadastra as pessoas (ou só o núcleo, deixando o resto entrar pelo código da festa).
3. Testa o Telão na TV e um participante no celular.

> ⚠️ Não pré-cadastrar todo mundo antes do teste: na auditoria de 19/12, pré-cadastrar os 23 travou o fechamento do Emoji Filme. Cadastre o núcleo, teste, depois complete.

### Durante a festa
1. Convidados entram pelo código da festa (projetado/anunciado pelo anfitrião).
2. Anfitrião sorteia os times **antes** dos jogos de celular valerem ponto.
3. Missões secretas são distribuídas em silêncio — ninguém sabe que todos têm uma.
4. Dinâmicas conduzidas (quiz, mímica, karaokê, votações) alternam com jogos livres de celular.
5. Amigo da Bugiganga pós-ceia; premiação final no telão.

## Armadilhas conhecidas (auditoria de 19/12/2026)

Três problemas reais encontrados em teste, a corrigir em qualquer reconstrução:

1. **PIN abaixo da dobra e sem rede de segurança.** A tela inicial põe Participante antes do Anfitrião e o campo de PIN fica abaixo da dobra no celular. O PIN não tem confirmação nem recuperação: o primeiro digitado vira o oficial — errar na criação tranca o anfitrião para fora.
   - *Correção sugerida:* confirmação dupla do PIN na criação, recuperação pelo código da festa + pergunta, e Anfitrião em destaque na tela inicial.
2. **Pontos de jogo descartados em silêncio.** Sem times sorteados, jogo de celular mostra "+X pontos" mas descarta o ponto, com placar em 0 — o convidado acha que pontuou.
   - *Correção sugerida:* bloquear jogos que valem ponto até haver times, ou avisar explicitamente "sem times, sem ponto" antes de jogar.
3. **Pré-cadastro total trava jogo.** Pré-cadastrar os 23 convidados antes do teste travou o fechamento do Emoji Filme.
   - *Correção sugerida:* jogos devem fechar com quem está presente/ativo, não com o cadastro inteiro.

## Implementação standalone (este repositório)

Este repositório contém a **versão executável e portável** do Delfesta:
Node.js + Express (`server.js`), frontend HTML/CSS/JS puro (`public/`),
persistência primária no Postgres do Supabase via `DATABASE_URL`
(tabela chave/valor JSON, ver `supabase/schema.sql`) e arquivo JSON local
como alternativa. Deploy em Render (`render.yaml`), Railway (`Procfile`),
Fly.io/VPS (`Dockerfile`) ou notebook local — ver [Implantação](implantacao.md).

As 3 armadilhas da auditoria estão corrigidas: confirmação dupla do PIN +
trava após tentativas erradas; ponto de jogo sem times fica pendente com
aviso ao anfitrião; jogos usam quem está presente, sem pré-cadastro total.
