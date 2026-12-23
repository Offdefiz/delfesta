# Arquitetura do Delfesta

## Visão geral

O Delfesta é um web app de festa com **um único estado compartilhado no servidor** e três superfícies de uso sobre ele. Não há instalação para convidados: tudo roda no navegador do celular e da TV.

```
┌──────────────┐   ┌──────────────────┐   ┌──────────────┐
│  Anfitrião   │   │     Servidor     │   │  Participante│
│ (PIN, comanda│──▶│  estado da festa │◀──│ (código da   │
│  a festa)    │   │  pessoas, casas, │   │  festa + nome│
└──────────────┘   │  placar, missões,│   │  ou código   │
┌──────────────┐   │  momento único  │   │  pessoal)    │
│    Telão     │◀──│                  │   └──────────────┘
│ (TV, só lê)  │   └──────────────────┘
└──────────────┘
```

Princípios de desenho:

1. **O anfitrião é a fonte da verdade operacional.** Só ele (autenticado por PIN) edita a lista oficial, lança pontos e abre/fecha o momento coletivo. As casas são os times; não há sorteio.
2. **Participante vê só o que é dele.** Missão secreta nunca aparece para outros convidados nem no telão.
3. **Telão é somente leitura.** Qualquer pessoa pode abrir o modo Telão na TV sem credencial; ele nunca expõe segredo (missões, votos individuais).
4. **Estado salvo no servidor.** Fechar o navegador, trocar de celular ou reiniciar a TV não perde a festa.

## Papéis e autenticação

### Anfitrião
- Acesso protegido por **PIN** definido no primeiro uso: o primeiro PIN digitado vira o PIN oficial da festa.
- Pode haver cohost (no Natal 2026, Leticia, com Daniel de anfitrião) usando o mesmo PIN.
- O **código da festa** (padrão **2512**) aparece no topo do modo Anfitrião, é o que os convidados usam para entrar e pode ser trocado em Configurações (4 a 8 dígitos, ação `setPartyCode` protegida no servidor). Estado antigo sem a flag `codeCustomized` é migrado uma única vez para 2512 na carga; troca do anfitrião nunca é sobrescrita em reinícios nem no reset.

### Participante
- Entra com **código da festa** e toca no próprio nome na lista oficial agrupada por casa (24 convidados, Casas 1–7).
- Entrada por um campo de código só: código da festa abre a lista de nomes; código próprio do anfitrião abre o painel direto. Participante não tem código pessoal; o anfitrião pode liberar nome escolhido errado.
- Vê uma tela só: a própria missão secreta coberta ou o momento aberto (quiz/votação), e o placar das casas. Sem catálogo de jogos.

### Telão
- Sem login. Mostra placar das casas, QR de entrada, quem já chegou (contagem), momento atual/resultado e premiação. Nunca missão secreta nem voto individual.
- Pensado para TV em tela cheia, legível de longe.

## Ações / API

A comunicação cliente→servidor se resume a cinco ações:

| Ação | Quem chama | O que faz |
|---|---|---|
| `getstate` | Todos os modos | Lê o estado atual da festa (filtrado por papel: participante não recebe missões alheias; telão não recebe segredos) |
| `hostlogin` | Anfitrião | Valida o PIN (ou define o PIN no primeiro uso) e abre a sessão de comando |
| `hostaction` | Anfitrião autenticado | Todas as operações de comando: abrir quiz/votação, controlar a bugiganga, dar ponto às casas, distribuir missões, editar a lista e mandar avisos |
| `join` | Participante | Entra na festa com código da festa + nome da lista (sem código pessoal) |
| `participantaction` | Participante | Votar, responder o quiz e avisar missão cumprida (aviso só para o anfitrião) |

Notas de desenho:

- `hostaction` e `participantaction` são **ações nomeadas com payload**, não endpoints por recurso — o servidor valida papel e estado antes de aplicar (ex.: voto só conta com votação aberta; ponto de pessoa soma para a casa dela; sem casa, fica pendente visível).
- `getstate` é a única leitura; os clientes atualizam por polling curto, suficiente para uma festa em rede local ou nuvem.
- Nenhuma ação de participante altera placar diretamente: pontos são calculados/validados no servidor ao fechar o quiz ou confirmar missão.

## Fluxos principais

### Preparação (antes da festa)
1. Anfitrião abre o modo Anfitrião e cria o PIN (confirmação dupla).
2. Confere a lista oficial (24 convidados, Casas 1–7) e ajusta nomes/crianças se precisar.
3. Testa o Telão na TV e um participante no celular.

> Convidado da lista só vira participante ao tocar no próprio nome; quem falta não trava nada.

### Durante a festa
1. Convidados entram pelo código da festa (projetado/anunciado pelo anfitrião).
2. As casas já são os times desde o início; ponto de pessoa soma para a casa dela.
3. Missões secretas são distribuídas em silêncio — ninguém sabe que todos têm uma.
4. Um momento por vez (quiz, votação ou bugiganga); sem momento aberto, o celular mostra só a missão secreta.
5. Amigo da Bugiganga pós-ceia; premiação final no telão.

## Armadilhas conhecidas (auditoria de 19/12/2026)

Três problemas reais encontrados em teste, a corrigir em qualquer reconstrução:

1. **PIN abaixo da dobra e sem rede de segurança.** A tela inicial põe Participante antes do Anfitrião e o campo de PIN fica abaixo da dobra no celular. O PIN não tem confirmação nem recuperação: o primeiro digitado vira o oficial — errar na criação tranca o anfitrião para fora.
   - *Correção sugerida:* confirmação dupla do PIN na criação, recuperação pelo código da festa + pergunta, e Anfitrião em destaque na tela inicial.
2. **Ponto descartado em silêncio.** Sem casa definida, o ponto ficaria perdido.
   - *Correção aplicada:* fica pendente e visível para o anfitrião atribuir uma casa e aplicar; nunca some.
3. **Pré-cadastro não trava**: lista oficial é referência; participante é quem tocou no nome.
   - *Correção aplicada:* dinâmicas fecham com quem está presente/ativo, não com o cadastro inteiro.

## Implementação standalone (este repositório)

Este repositório contém a **versão executável e portável** do Delfesta:
Node.js + Express (`server.js`), frontend HTML/CSS/JS puro (`public/`),
persistência primária no Postgres do Supabase via `DATABASE_URL`
(tabela chave/valor JSON, ver `supabase/schema.sql`) e arquivo JSON local
como alternativa. Deploy em Render (`render.yaml`), Railway (`Procfile`),
Fly.io/VPS (`Dockerfile`) ou notebook local — ver [Implantação](implantacao.md).

As 3 armadilhas da auditoria estão corrigidas: confirmação dupla do PIN +
trava após tentativas erradas; ponto sem casa fica pendente com aviso ao
anfitrião; dinâmicas usam quem está presente, sem pré-cadastro total.

## Confiabilidade (refinamento de 20/12/2026)

- **Persistência serializada e aguardada:** cada mutação entra numa fila de
  gravação com o retrato do estado; a resposta de sucesso só sai depois de
  persistir (Postgres ou arquivo atômico temporário+rename). Gravação antiga
  nunca sobrescreve uma nova.
- **Idempotência:** ações de anfitrião/participante carregam `opId`; reenvio
  ou duplo toque devolve o resultado original sem reaplicar. Fechar quiz e
  confirmar missão também são idempotentes no servidor.
- **Carga protegida:** se o banco falhar na subida, o app abre mas bloqueia
  a persistência em vez de sobrescrever a festa salva com estado vazio.
- **Cliente:** polling com backoff em falha, banner de conexão, atualização
  imediata ao voltar o foco/reconectar e redesenho só quando o estado muda.
- **Privacidade na origem:** `publicState` filtra por papel no servidor —
  missão secreta, aviso de cumprimento, votos individuais e
  inscrições push nunca saem para telão/participantes.
