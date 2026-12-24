# Delfesta

**A festa da família, conduzida pelo celular.**

Delfesta simples: o app faz só três coisas — **entrar** tocando no próprio nome, mostrar o **momento atual** (missão secreta, quiz, votação ou bugiganga) e o **telão** com o placar das casas. As casas da família são os times; nada de sorteio, central de jogos ou menu.

O nome vem da família que o estreou: **Del**fino + **festa**. Nasceu para o Natal de 2026 (24 pessoas em 7 casas, área gourmet, um telão e zero planilha de papel), mas foi desenhado para qualquer festa: aniversário, Réveillon, churrasco de domingo.

## Como funciona

Três modos, um só estado compartilhado:

| Modo | Quem usa | Para quê |
|---|---|---|
| **Anfitrião** | Quem conduz a festa (com PIN) | 4 botões: abrir quiz, abrir votação, bugiganga e dar ponto (configurações recolhidas) |
| **Participante** | Cada convidado, no celular | Uma tela só: a missão secreta, ou o quiz/votação que o anfitrião abriu |
| **Telão** | A TV da sala | Placar das casas, QR de entrada e o momento atual/resultado |

A entrada é simples: a entrada é um campo de código só: o convidado digita o **código da festa** e vê a **lista oficial** (24 pessoas, agrupadas nas Casas 1–7, com apelidos como tio Sid e tia Bia), tocando no próprio nome — busca rápida incluída; se o anfitrião digitar o **código próprio dele** no mesmo campo, cai direto no painel, sem lista de nomes. Participante não tem código pessoal: nome já usado volta tocando nele de novo, e se alguém pegou o nome errado o anfitrião **libera o nome** no painel. Ao entrar, a primeira janela é a da **ceia** (confirmar/adicionar o prato vale +10 delfins, uma vez) e depois um **tour guiado** curto (ver até o fim vale +10 delfins, uma vez; dá para rever na aba Eu). Daniel é o anfitrião e Leticia a cohost, identificados na Casa 1. Quem não está na lista entra pelo caminho discreto “Meu nome não está na lista”. O painel do anfitrião mostra, casa por casa, quem já entrou e quem falta, e permite marcar **adulto/criança** por convidado (isso alimenta o pool da bugiganga e as missões), corrigir o nome de exibição (Guilherme, namorado da Maria Luiza, já entra com o nome dele), **adicionar/remover convidado** da lista e liberar nome escolhido errado — tudo sem código. As crianças já vêm marcadas (Mariana, Matheus e Melissa); o Dom, quase um bebê, aparece na lista como "com a família, sem app" e só entra nas brincadeiras (pool das crianças) se o anfitrião incluir manualmente — Bianca e Max fazem por ele. Convidado que ainda não tocou no nome não é participante: não recebe missão nem vota. O telão mostra o placar das casas, a contagem de presentes por casa e o momento atual — nunca missão secreta.

## Duas experiências: celular e computador/TV

O Delfesta identifica como foi aberto — pela largura da tela, pelo tipo de ponteiro (toque ou mouse), pela orientação e pelo aparelho — e muda o visual e o fluxo conforme o caso. O selo no topo ("📱 Celular" ou "📺 Computador/TV") mostra o modo atual e permite trocar na mão se a detecção errar; a escolha fica salva no aparelho.

- **No celular**, uma tela só: entrar tocando no nome e depois só o momento atual — missão secreta coberta (revelar/esconder) ou o quiz/votação aberto. Sem abas, sem central de jogos. O anfitrião conduz com 4 botões grandes; presença, edição da lista, missões e avisos ficam em Configurações recolhidas.
- **No computador/TV**, a experiência é do telão: tema escuro de alto contraste, placar gigante legível do sofá, QR code e endereço de entrada em destaque para a família entrar pelo celular, painel do anfitrião em grade ampla e atalhos de teclado (1/2/3 na entrada, F para tela cheia no telão).

## Marca e instalação no celular

A logotipo é simples e feita à mão: um **D** serifado de convite impresso, varal de bandeirinhas e costura tracejada em verde-pinheiro, terracota e papel creme — sem gradiente nem brilho. O wordmark **Del**festa. (Del de Delfino, festa em terracota, pingo no fim) aparece no topo e na tela de entrada, e o símbolo vira favicon e ícone do aplicativo.

O Delfesta é instalável como aplicativo (PWA), sem loja:

- **Android (Chrome):** na tela de entrada aparece o botão **“Instalar o Delfesta”**, que dispara a instalação nativa e coloca o ícone na tela inicial.
- **Android (APK):** quem preferir o arquivo baixa o **“Baixar APK (Android)”** na tela de entrada (ou direto em [`/delfesta.apk`](https://delfesta.onrender.com/delfesta.apk)) e instala o `delfesta.apk`. É um APK assinado (pacote `com.delfesta.app`, versão 1.0) que abre o mesmo Delfesta em tela cheia, com o mesmo ícone. As notificações push continuam pelo aplicativo instalado pelo botão “Instalar o Delfesta” (PWA); dentro do APK os avisos ao vivo aparecem na própria tela do momento atual. Como é fora da Play Store, o Android pode pedir para **permitir a instalação de fonte desconhecida** e o Play Protect pode estranhar — é esperado para APK fora da loja; permita só se o arquivo veio deste endereço oficial. A chave de assinatura não fica neste repositório; futuras versões do APK precisam ser assinadas com a mesma chave para atualizar por cima.
- **iPhone (Safari):** a tela mostra o caminho em dois toques — **Compartilhar → Adicionar à Tela de Início**. iPhone não usa APK.
- Quem já instalou não vê o convite de novo, e o telão na TV nunca é poluído com ele. O service worker guarda só a casca visual; o estado da festa é sempre buscado ao vivo, nunca de cache.

## Notificações no celular

Depois de instalar/entrar, a pessoa toca em **“Ativar notificações”** e recebe na hora a de boas-vindas (“Você entrou pro Delfesta 🎉”) — a prova de que funcionou. No painel do anfitrião, o bloco **“Avisos no celular”** envia um aviso para todos os aparelhos inscritos (ex.: “A votação abriu!”), com confirmação antes e limpeza automática de inscrições mortas. No iPhone, push só funciona com o app na tela inicial (iOS 16.4+); no Android, funciona no navegador e no app instalado. Permissão negada = sem push, sem insistência. As chaves VAPID são geradas uma vez e guardadas no estado privado do Supabase (ou via `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` no ambiente); endpoints de inscrição nunca aparecem para telão nem participantes.

Na tela de espera do pré-lançamento, um banner pede a permissão de notificação (dispensável, sem travar o cadastro) e o aparelho reporta só o estado da permissão — sem endpoint/token. No painel, **Configurações → Avisos no celular** mostra, por nome, quem ativou, quem está pendente/negado, quem precisa pôr na tela inicial do iPhone e quem ainda está sem informação; inscrição Web Push ou aparelho Android registrado (APK) vinculado ao nome conta como ativada. Na mesma espera, a **missão pré-festa** (música que não pode faltar, palpite de quem chega atrasado e mico/frase da família) vale +10 delfins uma vez, é editável até liberar o app e as respostas aparecem só no painel do anfitrião, em **Missão pré-festa** — nada entra na fila do karaokê sozinho.

Na festa de 24/12/2026 às 22h, o workflow `.github/workflows/keep-alive-natal.yml` pinga o `/healthz` a cada 10 minutos só das 20h de 24/12 às 04h de 25/12 (São Paulo), para o Render gratuito não dormir no meio da festa — fora dessa janela, nenhum ping.

## O que tem dentro (4 brincadeiras, e só)

- **Missões secretas** — cada convidado recebe uma missão sutil e concreta no celular, sem saber que todo mundo tem uma. Aviso de cumprimento só o anfitrião vê; no telão o motivo é mascarado.
- **Quiz da Família** — o anfitrião lança a pergunta, todo mundo responde no celular e o acerto soma ponto pra casa da pessoa.
- **Quem é mais provável?** — votação rápida nos nomes de quem entrou, resultado no telão.
- **Leilão ao vivo** — o anfitrião cadastra itens com foto e piada no painel, abre um por vez no telão e no celular de todo mundo; lances públicos em delfins sobem ao vivo, quem oferta mais fica no topo e o VENDIDO (painel ou controle do telão) debita só o vencedor.
- **Amigo da Bugiganga** — o app controla ordem e roubos (máx. 2 por presente, crianças em pool separado); o resto é microfone e bagunça ao vivo.

As **casas são os times**: ponto de pessoa soma pra casa dela, e o anfitrião também dá ponto direto a uma casa (mímica, karaokê e prendas acontecem ao vivo, sem função no app). Um momento por vez: abrir quiz fecha a votação e vice-versa.

## Rodar localmente (notebook da festa ou desenvolvimento)

Pré-requisito: Node.js 20+.

```bash
npm install
npm start
# abra http://localhost:3000
```

Sem nenhuma configuração, o estado da festa fica em memória + `data/state.json`.
Para a festa na mesma casa, rode no notebook e os convidados acessam pelo IP
local no Wi-Fi (ex.: `http://192.168.0.10:3000`) — zero dependência de internet.

Teste rápido dos fluxos principais (sobe o servidor e exercita a API):

```bash
npm test
```

## Persistência com Supabase (recomendado em produção)

O estado da festa pode morar no Postgres do **Supabase** (plano gratuito),
para sobreviver a reinícios e ao sono dos planos free de hospedagem:

1. Crie um projeto em [supabase.com](https://supabase.com) (plano Free).
2. No painel do projeto, abra **SQL Editor**, cole o conteúdo de
   [`supabase/schema.sql`](supabase/schema.sql) e clique em **Run**
   (cria a tabela `delfesta_state`, chave/valor JSON, com RLS ligado).
   O servidor também cria a tabela sozinho na primeira subida — o SQL é
   para deixar pronto e auditável antes.
3. Em **Project Settings → Database → Connection string**, copie a string
   do **pooler** (porta **6543**) — é a indicada para Render/Railway/Fly.
4. Defina essa string como `DATABASE_URL` no ambiente da plataforma
   (e um `SESSION_SECRET` longo e aleatório).

Sem `DATABASE_URL`, volta automaticamente para o arquivo JSON local.

## Deploy — mesmo código, qualquer plataforma

O servidor escuta em `0.0.0.0:$PORT`, tem health check em `/healthz` e não
depende de nada específico de plataforma. Variáveis de ambiente:
`PORT`, `DATABASE_URL` (Supabase), `SESSION_SECRET` e, opcionalmente,
`DATABASE_SSL` (`require` | `strict` | `disable`). Veja `.env.example`.

| Plataforma | Como |
|---|---|
| **Render** | Conecte o repositório do GitHub; o [`render.yaml`](render.yaml) já configura o web service (plano free). Defina `DATABASE_URL` e `SESSION_SECRET` em Environment. |
| **Railway** | Novo projeto → Deploy from GitHub repo. O [`Procfile`](Procfile) (`web: npm start`) é detectado; defina as variáveis. |
| **Fly.io** | `fly launch` usa o [`Dockerfile`](Dockerfile); depois `fly secrets set DATABASE_URL=... SESSION_SECRET=...` e `fly deploy`. |
| **VPS / Oracle Cloud** | `docker build -t delfesta . && docker run -d -p 3000:3000 -e DATABASE_URL=... -e SESSION_SECRET=... delfesta`, ou direto com Node atrás de um proxy HTTPS (Caddy/Nginx). |
| **Notebook local** | `npm install && npm start` e todo mundo no Wi-Fi da festa. Plano de garantia para a noite. |

### ⚠️ Render free: disco efêmero e sono

No plano free do Render, **o disco é efêmero** (arquivos somem a cada
deploy/restart) e o serviço **dorme após ~15 min sem acesso**, levando
alguns segundos para acordar na primeira abertura. Na prática:

- **Use o Supabase** (`DATABASE_URL`): o estado da festa fica fora do
  Render e não se perde quando o serviço dorme ou reinicia.
- **Acorde o serviço antes da festa**: abra a URL do app uns 5 minutos
  antes dos convidados chegarem (e deixe o telão aberto — o polling do
  telão mantém o serviço acordado durante a festa).
- Sem Supabase no Render free, o estado vive só na memória: se o serviço
  dormir no meio, a festa recomeça do zero. Não arrisque.

## Documentação

- [Arquitetura](docs/arquitetura.md) — papéis, fluxos, ações/API e decisões de desenho
- [Modelo de dados](docs/modelo-de-dados.md) — entidades e estado da festa
- [Jogos e regras](docs/jogos-e-regras.md) — regras de cada dinâmica
- [Roteiro — Natal 2026](docs/roteiro-natal-2026.md) — a festa de estreia, do aquecimento à premiação
- [Implantação](docs/implantacao.md) — Supabase + Render/Railway/Fly/VPS/notebook, passo a passo

## Estado do projeto

**Código executável + documentação, independente de plataforma.**
Stack: Node.js (LTS) + Express, frontend HTML/CSS/JS puro servido pelo
próprio servidor, sem build step. Persistência primária no Postgres do
Supabase via `DATABASE_URL`, com arquivo JSON local como alternativa.

As 3 armadilhas da auditoria de 19/12/2026 estão corrigidas nesta versão:
PIN com confirmação dupla e trava após tentativas erradas; ponto de quem não tem casa fica **pendente com aviso** ao anfitrião (nunca
descartado em silêncio); as dinâmicas fecham com quem está presente, sem
exigir pré-cadastro de todo mundo.

## Pré-lançamento (divulgação antes do dia 24)

O app pode ser divulgado no grupo antes da festa: quem abre o link toca
no próprio nome (sem código), cria um mini avatar (DiceBear local ou foto
própria), confirma o prato da ceia e pode declarar uma contribuição
voluntária (sugestão de R$ 5 a R$ 20, aceita mais) para os presentes do leilão/lojinha — o app só
registra a declaração e soma o total; o recebimento é combinado por fora.
Enquanto bloqueado, o servidor nega as funções da festa; o anfitrião
libera (e pode bloquear de novo) pelo botão no cockpit do painel, no dia
da festa. Sem liberação automática por relógio. Avatar/foto aparece ao
lado de toda atualização gerada pelo usuário. Licenças dos avatares em
[THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

## Licença

Uso pessoal/familiar. Feito para a família Delfino — se a sua família adotar, que a festa seja boa. 🦾
