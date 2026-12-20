# Implantação — onde o Delfesta pode rodar

O Delfesta standalone é **portável**: um único código (Node + Express, sem
build step), escutando em `0.0.0.0:$PORT` com health check em `/healthz`,
e persistência primária no **Postgres do Supabase** via `DATABASE_URL`.
Trocar de plataforma é trocar onde o processo roda — o estado fica no
Supabase. Sem `DATABASE_URL`, o estado vai para `data/state.json` (dev e
notebook local).

## Passo 0 — Supabase (persistência)

1. Crie um projeto gratuito em [supabase.com](https://supabase.com).
2. **SQL Editor** → cole [`supabase/schema.sql`](../supabase/schema.sql) → **Run**
   (tabela `delfesta_state`, chave/valor JSON, RLS ligado sem policies: só o
   servidor acessa, via connection string; o navegador nunca fala com o banco).
3. **Project Settings → Database → Connection string**: copie a string do
   **pooler** (porta **6543**) para deploy em Render/Railway/Fly.
4. Defina `DATABASE_URL` com essa string e um `SESSION_SECRET` longo e
   aleatório no ambiente da plataforma. SSL já vem ligado fora de localhost
   (`DATABASE_SSL=strict` valida certificado; `disable` desliga).

## Opções de onde rodar o servidor

### Render (free)
Conecte o repo do GitHub — o `render.yaml` configura o web service.
**Atenção:** no free, o disco é efêmero e o serviço dorme após ~15 min sem
acesso. Com Supabase o estado sobrevive; acorde o serviço abrindo a URL
~5 min antes da festa e deixe o telão aberto (o polling mantém acordado).

### Railway
Deploy from GitHub repo; o `Procfile` (`web: npm start`) é detectado.
Defina `DATABASE_URL` e `SESSION_SECRET` nas variáveis do serviço.

### Fly.io
`fly launch` (usa o `Dockerfile`), `fly secrets set DATABASE_URL=... SESSION_SECRET=...`, `fly deploy`.

### VPS / Oracle Cloud Always Free
Docker ou Node direto atrás de proxy HTTPS (Caddy/Nginx + Let's Encrypt).
Detalhes da Oracle abaixo.

## Opção 1 — Notebook local no Wi-Fi da festa (garantia para o dia)

Para uma festa com todo mundo na mesma casa, **talvez nem precise de servidor externo**:

- O app roda no notebook do anfitrião; convidados acessam pelo Wi-Fi local; o telão vai na TV.
- Vantagens: zero custo, zero latência de internet, nenhum ponto de falha externo, funciona mesmo se a internet cair.
- Cuidados: notebook ligado na tomada, sem suspender/hibernar; IP local fixo ou nome mDNS fácil de digitar; testar com 2–3 celulares antes.
- Ideal como **plano de garantia** para a noite da festa.

## Opção 2 — Oracle Cloud Always Free (VPS gratuita permanente)

A única VPS gratuita generosa e sem prazo de validade encontrada:

- **Recursos**: instâncias ARM Always Free (até 4 OCPU / 24 GB RAM no total da conta, 200 GB de disco, 10 TB de tráfego/mês) — sobra máquina para o Delfesta. *(Confira os limites atuais no cadastro; a Oracle já ajustou cotas gratuitas no passado.)*
- **Poréns reais**:
  - Exige **cartão de crédito** no cadastro (verificação, sem cobrança no Always Free).
  - A capacidade gratuita **nem sempre está disponível** na região escolhida (ex.: São Paulo) — pode precisar tentar outra região ou repetir a criação.
  - Instância ociosa pode ser **recolhida** pela Oracle; manter uso mínimo ou converter a conta para pay-as-you-go (continua gratuito dentro dos limites Always Free) reduz o risco.
- **Uso**: subir o app (container ou serviço), HTTPS via proxy reverso (Caddy/Nginx + Let's Encrypt), domínio ou subdomínio apontado.
- Ideal se a ideia é o Delfesta **vivo depois do Natal**, para outras festas.

## Opção 3 — Cloudflare (gratuito, sem administrar servidor)

- **Workers** (100 mil requisições/dia no plano gratuito) + **D1** (banco SQLite, 5 GB) + Pages para o front.
- Vantagens: não dorme como os planos gratuitos tipo Render, escala sem esforço, HTTPS incluso.
- Custo: exige **adaptar o app** para o modelo Workers/D1 — não é só subir o código; o estado da festa precisa caber nesse desenho (o [modelo de dados](modelo-de-dados.md) já foi pensado para isso).
- Ideal para independência de longo prazo sem cuidar de servidor.

## O que descartar

- **Google Cloud free tier**: VM fraca (e2-micro, ~1 GB RAM), só em regiões dos EUA e o IP público ainda cobra alguns dólares por mês — o "grátis" vaza.
- **Planos gratuitos que dormem** (ex.: Render free): a primeira abertura da noite demora. Mitigação: estado no Supabase + acordar o serviço antes da festa + telão aberto mantendo polling.

## Recomendação registrada

1. **Supabase + Render** para ter URL pública sem custo, acordando o serviço antes da festa.
2. **Notebook local** como garantia da noite (mesma casa, mesmo Wi-Fi).
3. **Oracle/VPS ou Fly/Railway** se quiser sair do sono do plano free.

## Checklist de subida (qualquer opção)

- [ ] HTTPS ativo (celular de convidado não pode ver aviso de segurança).
- [ ] PIN do anfitrião criado e testado; código da festa visível.
- [ ] Teste de 10 minutos completo (ver [Roteiro](roteiro-natal-2026.md)).
- [ ] Telão testado na TV real da festa, em tela cheia.
- [ ] Backup do estado da festa antes de começar (exportar o documento de estado).
- [ ] Plano B impresso: cartões e roteiro em papel, se a tecnologia falhar.
