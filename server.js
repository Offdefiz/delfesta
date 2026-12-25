// Delfesta — servidor standalone (Node + Express, sem build step).
// Estado único da festa em memória, persistido em Postgres (DATABASE_URL)
// ou em data/state.json como cache local.
'use strict';
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'state.json');

// ---------- estado ----------
const NOTIFICATION_REPORT_STATUSES = new Set(['granted', 'denied', 'default', 'ios-install', 'unsupported', 'apk']);
function emptyState() {
  return {
    party: null, // { name, code, codeCustomized, phase, pinSalt, pinHash, createdAt }
    people: [], // { id, name, type, present, missionId, rosterId, house, note, role }
    // Lista oficial de convidados: a definição (nomes/casas) vive no código
    // (ROSTER); aqui ficam só os ajustes do anfitrião, persistidos, para
    // ele editar sem código: names/types/houses/notes por convidado,
    // added = convidados novos, removed = ids retirados da lista.
    roster: { types: {}, names: {}, houses: {}, notes: {}, added: [], removed: [] },
    housePoints: {}, // legado: casas NÃO são times (lista é só quem é quem)
    teams: { drawnAt: null, assignments: {}, points: { vermelho: 0, verde: 0 } }, // 2 grupos sorteados
    missionWave: null, // onda de missão secreta: só alguns têm missão
    dishes: null, // lista de pratos da ceia: quem leva o quê (null = semear a lista do Daniel)
    showCeiaTelao: false, // ceia fora da dinâmica: no telão só se o anfitrião mandar mostrar
    scoreEntries: [],
    pendingPoints: [], // ponto de quem não tem casa: NÃO descartado, aguarda o anfitrião
    moment: null, // { kind: 'quiz'|'poll'|'bugiganga', id } — um momento por vez
    missions: [], // { id, text, audience, personId, done }
    polls: [], // Quem é mais provável?
    decisionPoll: null, // votação de decisão da festa (presentes x leilão), fora do momento único { id, question, options:[{id,label,personId,house}], status, votes }
    rounds: [], // só quiz
    bugiganga: { gifts: [], order: { adultos: [], criancas: [] }, turn: { adultos: 0, criancas: 0 }, started: false },
    // Economia Delfins (moeda só da festa): saldo inicial 100 para todos,
    // ganhos automáticos com teto, gastos queimam moeda. Não compra ponto
    // de grupo — carteira individual e placar coletivo são trilhas separadas.
    economy: { enabled: true, showRanking: false },
    wallets: {}, // personId -> { balance, entries:[{id,at,delta,reason,otherId?,otherName?}] } (recentes primeiro, teto 50)
    shop: { items: [], seeded: [] }, // lojinha: { id, name, desc, img, link, price, stock:null|int, active, seedKey }
    // Leilão aberto ao vivo (23/12/2026, substitui o cego): itens com
    // foto cadastrados pelo anfitrião; um por vez no telão/celular,
    // lances públicos em ordem, VENDIDO debita só o vencedor.
    auctionItems: [], // { id,name,joke,photo(dataURL, só servidor),photoVersion,minPrice,status:waiting|live|sold,soldTo,soldFor }
    auction: null, // { id,itemId,item,joke,minPrice,status:open|sold|cancelled,bids:[{personId,personName,amount,at,seq}],result }
    karaoke: { queue: [], current: null, history: [], skipUsed: {} },
    // Fila de reprodução de música ambiente (24/12/2026, pedido do Daniel):
    // separada do karaokê, sem votação e SEM custar delfins. Nasce com a
    // playlist inicial de pagode semeada uma única vez (seeded).
    music: { queue: [], current: null, seeded: false },
    feed: [], // eventos públicos para o telão
    // Alerta de entrada (24/12/2026, festa rolando, pedido do Daniel):
    // primeira entrada de cada pessoa com o app liberado vira evento
    // aqui — telão mostra "(nome) entrou!" e o anfitrião recebe no
    // painel. Quem já estava dentro antes desta versão não gera
    // alerta retroativo; reabrir o app não redispara.
    entryAlerts: [], // { id, personId, rosterId, name, at } recentes primeiro, teto 20
    // Push: chaves VAPID + inscrições. PRIVADO — nunca sai em publicState
    // (só a contagem, e só para o anfitrião). Persiste junto do estado
    // (Supabase), então a chave não troca a cada restart/deploy.
    push: { vapid: null, subscriptions: [], fcmTokens: [] }, // subs web; fcmTokens: { token, personId, role, at }
    // Último estado de permissão reportado pelo aparelho de cada pessoa
    // (chave rosterId|personId). Sem endpoint/token: só o status, para o
    // anfitrião saber quem ativou, quem negou e quem ainda não abriu.
    notificationReports: {}, // chave -> { personId, rosterId, status, channel, at }
    // Missão pré-festa (23/12/2026): 3 respostas na espera, +10 uma vez.
    // Resposta individual é privada: só a própria pessoa e o anfitrião.
    prepartyMissions: {}, // chave onboarding -> { personId, rosterId, name, house, song, lateRosterId, lateName, story, at, updatedAt }
    stateVersion: 0, // sobe a cada mutação persistida (cliente evita redesenhar à toa)
    processedOps: {}, // opId -> resultado (idempotência de reenvio/duplo toque)
    hostUndo: null, // última ação do anfitrião que dá para desfazer com segurança
    onboardingRewards: {}, // chave pessoa/roster -> { dishAt, tourAt } (+10 ceia, +10 tour, uma vez)
    // Pré-lançamento (23/12/2026): app bloqueado para participantes até
    // o anfitrião liberar na festa (24/12/2026, 22h). Sem liberação automática.
    ceiaVersion: 0, // migração da lista da ceia (3 = lista de 23/12/2026, sem duplicata)
    appLocked: false,
    appUnlockedFor: {}, // chave rosterId|nome: -> true (liberação individual do anfitrião, só anfitrião vê)
    prelaunchVersion: 0, // migração única que liga o bloqueio na divulgação
    avatars: {}, // chave rosterId|personId -> { kind, style, seed, bg, photo, version } (foto fora do polling)
    contributions: {}, // chave rosterId|personId -> declaração voluntária p/ presentes (sem pagamento no app)
    // Fotos da família do carrossel da espera: dataURL só no servidor,
    // servidas só para quem entrou (nunca no polling, nunca públicas).
    familyPhotos: [], // { id, photo(dataURL jpeg), at }
    familyPhotosSeeded: false,
    // Bônus surpresa de 25/12/2026 (pedido do Daniel com a festa
    // rolando): cada participante dentro do app ganhou um valor
    // aleatório de 40 a 70 delfins, uma única vez. O registro
    // persistido impede creditar de novo em restart/deploy.
    surpriseBonus20261225: null, // { at, total, awards:[{personId,rosterId,name,amount}] }
    // Segundo bônus surpresa, mesma noite (25/12/2026): Daniel pediu
    // "entre 200 a 270 delfins pra todos" — aleatório de 200 a 270
    // por participante, uma única vez, separado do bônus de 40–70.
    surpriseBonus2_20261225: null, // { at, total, awards:[{personId,rosterId,name,amount}] }
  };
}
let state = emptyState();
// Código combinado para esta festa. A migração na carga aplica uma única
// vez (flag codeCustomized); troca posterior do anfitrião nunca é desfeita.
const DEFAULT_PARTY_CODE = 'natal';
// Sessões: tokens assinados (HMAC) com SESSION_SECRET — sobrevivem a restart
// do servidor e funcionam em qualquer plataforma, sem estado de sessão.
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET não definida: usando segredo temporário (sessões caem a cada restart). Defina no ambiente em produção.');
}
function makeToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 7 * 24 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(t) {
  if (!t || !t.includes('.')) return null;
  const [body, sig] = t.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.exp > Date.now() ? payload : null;
  } catch { return null; }
}

// ---------- persistência ----------
let pgPool = null;
if (process.env.DATABASE_URL) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  // Supabase: use a connection string do pooler (porta 6543) em produção.
  // SSL: ligado por padrão fora de localhost; DATABASE_SSL=disable desliga,
  // DATABASE_SSL=strict valida o certificado.
  const sslMode = process.env.DATABASE_SSL || (local ? 'disable' : 'require');
  pgPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: sslMode === 'disable' ? false : { rejectUnauthorized: sslMode === 'strict' },
    max: 5,
  });
}
// Persistência serializada e coalescida: quem chama aguarda a
// confirmação antes de responder sucesso ao cliente, mas ações
// simultâneas (ex.: dois lances + karaokê) não enfileiram uma gravação
// integral do estado para cada uma — a gravação pendente é substituída
// pelo retrato mais novo, que já contém as mutações anteriores, e todos
// os aguardantes resolvem quando ela confirma. Sem isso, a resposta do
// lance esperava N gravações integrais no Supabase e a conexão caía no
// meio (RemoteDisconnected/IncompleteRead em 23/12/2026), embora o lance
// já estivesse registrado. Arquivo local é escrito de forma atômica
// (temporário + rename): queda no meio não corrompe o estado.
let persistenceBlocked = false; // carga do banco falhou: não sobrescrever às cegas
let saveInFlight = false;
let pendingSave = null; // { snapshot, waiters: [{ resolve, reject }] }
async function writeSnapshot(snapshot) {
  if (persistenceBlocked) throw new Error('Persistência bloqueada: a carga inicial do banco falhou.');
  if (pgPool) {
    await pgPool.query(
      `INSERT INTO delfesta_state (id, state, updated_at) VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [snapshot]
    );
  } else {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, DATA_FILE);
  }
}
function save() {
  state.stateVersion = (Number(state.stateVersion) || 0) + 1;
  const snapshot = JSON.stringify(state);
  return new Promise((resolve, reject) => {
    if (pendingSave) {
      // Retrato mais novo contém as mutações de quem já aguardava.
      pendingSave.snapshot = snapshot;
      pendingSave.waiters.push({ resolve, reject });
    } else {
      pendingSave = { snapshot, waiters: [{ resolve, reject }] };
    }
    if (saveInFlight) return;
    saveInFlight = true;
    (async () => {
      while (pendingSave) {
        const job = pendingSave;
        pendingSave = null;
        try {
          await writeSnapshot(job.snapshot);
          for (const w of job.waiters) w.resolve();
        } catch (e) {
          console.error('Erro ao persistir estado:', e.message);
          for (const w of job.waiters) w.reject(e);
        }
      }
      saveInFlight = false;
    })();
  });
}

// Catálogo da lojinha aprovado por Daniel em 23/12/2026: resgates da
// internet (no CPF/conta de quem compra), privilégios da festa e
// serviços dele — custo zero, pago em delfins. Imagens são ilustrações
// próprias em public/shop/*.svg (sem logo de terceiro, sem hotlink).
const SHOP_CATALOG = [
  { seedKey:'perfume-egeo', img:'perfume', name:'Mini perfume Egeo Juicy Mood 10 ml — O Boticário', price:80, stock:3,
    desc:'Vale-resgate da campanha oficial: você cadastra no seu CPF (18+, programa Beautybox gratuito), escolhe a loja e retira a miniatura com documento com foto. Emissão do vale até 05/01/2027, um por CPF, enquanto durar o estoque da loja.',
    link:'https://campanha.boticario.com.br/egeo-juicy-mood-17-2027/CADASTRO' },
  { seedKey:'kit-maggi', img:'kit-surpresa', name:'Kit surpresa Maggi (4 produtos)', price:60, stock:2,
    desc:'Vale-resgate no Eu Quero Nestlé: você pede no seu cadastro e recebe em casa, grátis. Atenção honesta: na conferência de 23/12 a página oficial já dizia que os produtos acabaram — pode voltar ou não; se não voltar, fala com o Daniel que ele troca por outro item da lojinha.',
    link:'https://amostras.euqueronestle.com.br/campanha/166' },
  { seedKey:'caca-cupom', img:'cupom', name:'Caça-cupom primeira compra', price:40, stock:5,
    desc:'O Daniel te passa os links e o passo a passo dos benefícios de primeira compra (Shopee, iFood, Magalu e afins) conferidos na hora. O cupom fica na sua conta/CPF e o valor varia por campanha — sem promessa de valor fixo.' },
  { seedKey:'sem-louca', img:'louca', name:'Não lavar louça no Natal', price:120, stock:2,
    desc:'Na noite de Natal, você está oficialmente dispensado(a) da pia. Mostra a compra no extrato e sai de fininho.' },
  { seedKey:'primeiro-pedaco', img:'sobremesa', name:'Primeiro pedaço da sobremesa', price:70, stock:3,
    desc:'Quando a sobremesa abrir, o primeiro pedaço é seu, antes de todo mundo. Vale para uma sobremesa à sua escolha.' },
  { seedKey:'repetir-prato', img:'repetir', name:'Repetir o prato sem pegar fila', price:50, stock:5,
    desc:'Uma repetição do prato furando a fila da ceia, com a bênção do anfitrião.' },
  { seedKey:'melhor-sofa', img:'sofa', name:'Melhor lugar do sofá por uma hora', price:60, stock:2,
    desc:'O canto nobre do sofá é seu por uma hora seguida. Quem estiver sentado, levanta.' },
  { seedKey:'controle-tv', img:'tv', name:'Controle da TV por quinze minutos', price:80, stock:2,
    desc:'Quinze minutos de poder absoluto sobre a TV (fora dos momentos do telão da festa).' },
  { seedKey:'imunidade-prenda', img:'imunidade', name:'Imunidade de prenda (uma vez)', price:90, stock:3,
    desc:'Caiu numa prenda? Gasta a imunidade e escapa uma vez, sem discussão.' },
  { seedKey:'busca-bebida', img:'bebida', name:'Alguém busca tua bebida a noite toda', price:100, stock:2,
    desc:'Serviço de garçom da família: sua bebida chega até você a noite toda, sem você levantar.' },
  { seedKey:'karaoke-frente', img:'karaoke', name:'Escolher a próxima música do karaokê na frente da fila', price:70, stock:3,
    desc:'Sua música entra como a próxima do karaokê, na frente de todo mundo. Vale uma vez.' },
  { seedKey:'foto-familia', img:'foto', name:'Foto da família editada (digital)', price:60, stock:5,
    desc:'O Daniel edita uma foto da família da noite e te entrega a versão caprichada, pronta para guardar e postar.' },
  { seedKey:'sticker', img:'sticker', name:'Sticker de WhatsApp com tua cara', price:40, stock:10,
    desc:'Uma figurinha de WhatsApp feita com a sua foto da festa, entregue no seu celular.' },
  { seedKey:'caricatura', img:'caricatura', name:'Caricatura de Natal', price:80, stock:3,
    desc:'Caricatura sua em clima de Natal, feita pelo Daniel e entregue digital.' },
  { seedKey:'video-retro', img:'video', name:'Vídeo retrospectiva de 30 segundos', price:120, stock:2,
    desc:'Um videozinho de 30 segundos com os melhores momentos seus na festa, editado pelo Daniel.' },
  { seedKey:'ajuda-celular', img:'celular', name:'Ajuda com pepino no celular', price:50, stock:5,
    desc:'O Daniel resolve um pepino do seu celular: app travado, foto sumida, configuração impossível. Um problema por compra.' },
  { seedKey:'serenata', img:'serenata', name:'Serenata dedicada no karaokê', price:100, stock:2,
    desc:'O Daniel canta uma música no karaokê dedicada a você, com plateia e tudo.' },
];
// Semeia o catálogo uma única vez por festa: seedKey gravada em
// shop.seeded impede duplicar e impede repor estoque de item comprado
// ou ressuscitar item que o anfitrião removeu. Item já existente com o
// mesmo nome é enriquecido (imagem/descrição) sem mexer preço/estoque.
function seedShopCatalog() {
  if (!state.shop || typeof state.shop !== 'object') state.shop = { items: [], seeded: [] };
  if (!Array.isArray(state.shop.items)) state.shop.items = [];
  if (!Array.isArray(state.shop.seeded)) state.shop.seeded = [];
  for (const c of SHOP_CATALOG) {
    if (state.shop.seeded.includes(c.seedKey)) continue;
    const existing = state.shop.items.find((i) => i.seedKey === c.seedKey || i.name === c.name);
    if (existing) {
      existing.seedKey = c.seedKey;
      if (!existing.desc) existing.desc = c.desc;
      if (!existing.img) existing.img = c.img;
      if (!existing.link && c.link) existing.link = c.link;
    } else {
      state.shop.items.push({ id: id(), seedKey: c.seedKey, name: c.name, desc: c.desc,
        img: c.img, link: c.link || null, price: c.price, stock: c.stock, active: true });
    }
    state.shop.seeded.push(c.seedKey);
  }
}

// Votação de decisão (Daniel, madrugada de 25/12/2026): "entrega de
// presentes endereçados primeiro ou o leilão?" — sobe aberta, resultado
// em tempo real na tela principal; fora do momento único para não
// interromper leilão/karaokê que estiver rolando. Votar não dá delfins.
const DECISION_POLL = {
  question: 'Entrega de presentes endereçados primeiro ou o leilão?',
  options: [
    { id: 'presentes', label: '🎁 Entrega de presentes endereçados primeiro' },
    { id: 'leilao', label: '🔨 O leilão primeiro' },
  ],
};
function ensureDecisionPoll() {
  if (!state.decisionPoll || typeof state.decisionPoll !== 'object') {
    state.decisionPoll = { question: DECISION_POLL.question, options: DECISION_POLL.options.map((o) => ({ ...o })),
      status: 'open', votes: {}, openedAt: Date.now(), closedAt: null };
    return state.decisionPoll;
  }
  const dp = state.decisionPoll;
  dp.question = DECISION_POLL.question;
  dp.options = DECISION_POLL.options.map((o) => ({ ...o }));
  dp.status = dp.status === 'closed' ? 'closed' : 'open';
  if (!dp.votes || typeof dp.votes !== 'object') dp.votes = {};
  for (const [pid, oid] of Object.entries(dp.votes)) {
    if (!dp.options.some((o) => o.id === oid)) delete dp.votes[pid];
  }
  return dp;
}
function decisionPollView(me, role) {
  const dp = ensureDecisionPoll();
  const counts = dp.options.map((o) => Object.values(dp.votes).filter((v) => v === o.id).length);
  return { question: dp.question, options: dp.options, status: dp.status,
    counts, totalVotes: Object.keys(dp.votes).length,
    myVote: me ? dp.votes[me.id] || null : null,
    ...(role === 'host' ? { votes: dp.votes } : {}) };
}

// Migração tolerante: estado antigo (times sorteados, impostor, jogos
// livres) entra sem quebrar. O que foi cortado some da experiência e do
// estado; pontos antigos com pessoa identificada migram para a casa dela.
function normalizeState() {
  const base = emptyState();
  for (const k of Object.keys(base)) if (state[k] === undefined) state[k] = base[k];
  for (const k of ['people','scoreEntries','pendingPoints','missions','polls','rounds','feed']) {
    if (!Array.isArray(state[k])) state[k] = [];
  }
  // Alertas de entrada: estado antigo não tem o campo (ninguém que já
  // estava dentro ganha alerta retroativo); saneia e limita a 20.
  state.entryAlerts = (Array.isArray(state.entryAlerts) ? state.entryAlerts : [])
    .filter((a) => a && a.id && a.personId && a.name)
    .map((a) => ({ id: String(a.id).slice(0, 80), personId: String(a.personId).slice(0, 80),
      rosterId: a.rosterId ? String(a.rosterId).slice(0, 80) : null,
      name: String(a.name).slice(0, 60), at: Math.max(0, Math.trunc(Number(a.at) || 0)) || null }))
    .slice(0, 20);
  if (!state.housePoints || typeof state.housePoints !== 'object') state.housePoints = {};
  if (!state.processedOps || typeof state.processedOps !== 'object') state.processedOps = {};
  if (state.hostUndo !== null && typeof state.hostUndo !== 'object') state.hostUndo = null;
  // Economia Delfins + karaokê: estado antigo (sem esses campos) entra
  // com os padrões; quem já estava na festa ganha os 100 ao criar a
  // carteira (join/operação), sem migração destrutiva.
  ensureEconomyShapes();
  for (const w of Object.values(state.wallets)) {
    w.balance = Math.max(0, Math.trunc(Number(w.balance) || 0));
    w.entries = (Array.isArray(w.entries) ? w.entries : []).slice(0, 50);
  }
  // Bônus surpresa 40–70 (25/12/2026): saneia o registro já aplicado
  // ou aplica agora, uma única vez, para quem já está dentro do app.
  if (state.surpriseBonus20261225 && typeof state.surpriseBonus20261225 === 'object') {
    const b = state.surpriseBonus20261225;
    const awards = (Array.isArray(b.awards) ? b.awards : [])
      .filter((a) => a && a.personId && a.name && Number(a.amount) >= 40 && Number(a.amount) <= 70)
      .map((a) => ({ personId: String(a.personId).slice(0, 80),
        rosterId: a.rosterId ? String(a.rosterId).slice(0, 80) : null,
        name: String(a.name).slice(0, 60), amount: Math.trunc(Number(a.amount)) }));
    state.surpriseBonus20261225 = {
      at: Math.max(0, Math.trunc(Number(b.at) || 0)) || null,
      total: awards.reduce((sum, a) => sum + a.amount, 0),
      awards,
    };
  } else {
    state.surpriseBonus20261225 = null;
  }
  const surpriseBonusApplied = applySurpriseBonus20261225();
  // Segundo bônus surpresa 200–270 (25/12/2026): mesmo saneamento e
  // mesma trava de idempotência, registro próprio.
  if (state.surpriseBonus2_20261225 && typeof state.surpriseBonus2_20261225 === 'object') {
    const b = state.surpriseBonus2_20261225;
    const awards = (Array.isArray(b.awards) ? b.awards : [])
      .filter((a) => a && a.personId && a.name && Number(a.amount) >= 200 && Number(a.amount) <= 270)
      .map((a) => ({ personId: String(a.personId).slice(0, 80),
        rosterId: a.rosterId ? String(a.rosterId).slice(0, 80) : null,
        name: String(a.name).slice(0, 60), amount: Math.trunc(Number(a.amount)) }));
    state.surpriseBonus2_20261225 = {
      at: Math.max(0, Math.trunc(Number(b.at) || 0)) || null,
      total: awards.reduce((sum, a) => sum + a.amount, 0),
      awards,
    };
  } else {
    state.surpriseBonus2_20261225 = null;
  }
  const surpriseBonus2Applied = applySurpriseBonus2_20261225();
  if (!state.shop || typeof state.shop !== 'object') state.shop = { items: [], seeded: [] };
  if (!Array.isArray(state.shop.items)) state.shop.items = [];
  state.shop.items = state.shop.items.filter((i) => i && i.id && i.name).map((i) => ({
    id: i.id, name: String(i.name).slice(0, 80),
    desc: String(i.desc || '').slice(0, 400),
    img: /^[a-z0-9-]+$/.test(String(i.img || '')) ? String(i.img) : null,
    link: /^https:\/\//.test(String(i.link || '')) ? String(i.link).slice(0, 300) : null,
    seedKey: i.seedKey ? String(i.seedKey).slice(0, 60) : null,
    price: Math.max(0, Math.trunc(Number(i.price) || 0)),
    stock: i.stock === null || i.stock === undefined ? null : Math.max(0, Math.trunc(Number(i.stock) || 0)),
    active: i.active !== false,
  }));
  ensureDecisionPoll();
  seedShopCatalog();
  const musicSeeded = seedMusicPlaylist();
  normalizeAuction();
  state.stateVersion = Number(state.stateVersion) || 0;
  // Rodada/missão já encerrada em estado antigo já pontuou: nunca de novo.
  for (const r of state.rounds) if (r.status === 'closed' && r.scored === undefined) r.scored = true;
  if (!Object.keys(state.housePoints).length && state.scoreEntries.length) {
    for (const e of state.scoreEntries) {
      const person = e.personId && state.people.find((x) => x.id === e.personId);
      const house = e.house || (person && person.house);
      if (house) state.housePoints[house] = (state.housePoints[house] || 0) + (Number(e.value) || 0);
    }
  }
  for (const person of state.people) { delete person.isImpostor; }
  delete state.impostor; delete state.truths;
  if (!state.teams || typeof state.teams !== 'object') state.teams = { drawnAt: null, assignments: {}, points: { vermelho: 0, verde: 0 } };
  if (!state.teams.assignments) state.teams.assignments = {};
  if (!state.teams.points) state.teams.points = { vermelho: 0, verde: 0 };
  const DISH_HOUSE = { 'Tia Sandra': 2, 'Tia Bia': 6, 'Tia Sônia': 1, 'Bianca': 5,
    'Sabrina e Lucas': 3, 'Daniel e Letícia': 1, 'Geovanna': 7, 'Geovana': 7, 'Tia Simone': 8 };
  if (!state.onboardingRewards || typeof state.onboardingRewards !== 'object') state.onboardingRewards = {};
  if (!state.avatars || typeof state.avatars !== 'object') state.avatars = {};
  for (const [k, a] of Object.entries(state.avatars)) {
    if (!a || typeof a !== 'object' || !['dicebear', 'photo'].includes(a.kind)) { delete state.avatars[k]; continue; }
    a.style = AVATAR_STYLES[a.style] ? a.style : 'lorelei';
    a.seed = String(a.seed || 'delfesta').slice(0, 60);
    a.bg = /^[0-9a-f]{6}$/i.test(String(a.bg || '')) ? String(a.bg).toLowerCase() : 'b6e3f4';
    a.photo = a.kind === 'photo' && validAvatarPhoto(a.photo) ? a.photo : null;
    if (a.kind === 'photo' && !a.photo) { delete state.avatars[k]; continue; }
    a.version = Math.max(1, Math.trunc(Number(a.version) || 1));
  }
  if (!state.contributions || typeof state.contributions !== 'object') state.contributions = {};
  for (const [k, c] of Object.entries(state.contributions)) {
    const amount = Math.round((Number(c && c.amount) || 0) * 100) / 100;
    if (!c || amount < 5 || amount > 20) { delete state.contributions[k]; continue; }
    c.amount = amount;
    c.name = String(c.name || '').slice(0, 40);
  }
  if (!state.notificationReports || typeof state.notificationReports !== 'object') state.notificationReports = {};
  for (const [k, rec] of Object.entries(state.notificationReports)) {
    if (!rec || typeof rec !== 'object' || !NOTIFICATION_REPORT_STATUSES.has(rec.status)) {
      delete state.notificationReports[k]; continue;
    }
    state.notificationReports[String(k).slice(0, 80)] = {
      personId: rec.personId ? String(rec.personId).slice(0, 80) : null,
      rosterId: rec.rosterId ? String(rec.rosterId).slice(0, 80) : null,
      status: rec.status,
      channel: ['web', 'android', 'ios'].includes(rec.channel) ? rec.channel : 'web',
      at: Math.max(0, Math.trunc(Number(rec.at) || 0)) || null,
    };
    if (String(k).length > 80) delete state.notificationReports[k];
  }
  if (!state.prepartyMissions || typeof state.prepartyMissions !== 'object') state.prepartyMissions = {};
  for (const [k, m] of Object.entries(state.prepartyMissions)) {
    if (!m || typeof m !== 'object' || !m.song || !m.lateRosterId || !m.story) {
      delete state.prepartyMissions[k]; continue;
    }
    state.prepartyMissions[String(k).slice(0, 100)] = {
      personId: m.personId ? String(m.personId).slice(0, 80) : null,
      rosterId: m.rosterId ? String(m.rosterId).slice(0, 80) : null,
      name: String(m.name || '').slice(0, 60),
      house: Math.trunc(Number(m.house)) || null,
      song: String(m.song).slice(0, 120),
      lateRosterId: String(m.lateRosterId).slice(0, 80),
      lateName: String(m.lateName || '').slice(0, 60),
      story: String(m.story).slice(0, 280),
      at: Math.max(0, Math.trunc(Number(m.at) || 0)) || null,
      updatedAt: Math.max(0, Math.trunc(Number(m.updatedAt) || 0)) || null,
    };
    if (String(k).length > 100) delete state.prepartyMissions[k];
  }
  // Migração única do pré-lançamento: na divulgação o app nasce
  // bloqueado para a família (nome/avatar/prato/contribuição/espera).
  // Quem libera é o anfitrião, na festa de 24/12 às 22h — nunca o relógio.
  if (Number(state.prelaunchVersion) < 1) {
    state.appLocked = true;
    state.prelaunchVersion = 2;
  }
  if (Number(state.prelaunchVersion) < 2) {
    // Limpeza única: prato de teste da prova de produção de 23/12/2026.
    if (Array.isArray(state.dishes)) {
      state.dishes = state.dishes.filter((d) => !/Prato de teste \(apagar\)/.test(String(d.dish || '')));
    }
    state.prelaunchVersion = 2;
  }
  state.appLocked = !!state.appLocked;
  if (!state.appUnlockedFor || typeof state.appUnlockedFor !== 'object' || Array.isArray(state.appUnlockedFor)) state.appUnlockedFor = {};
  for (const k of Object.keys(state.appUnlockedFor)) {
    if (k.length > 80 || state.appUnlockedFor[k] !== true) delete state.appUnlockedFor[k];
  }
  if (!Array.isArray(state.familyPhotos)) state.familyPhotos = [];
  state.familyPhotos = state.familyPhotos.filter((f) => f && f.id && validFamilyPhoto(f.photo)).slice(0, 12);
  state.familyPhotosSeeded = !!state.familyPhotosSeeded;
  if (Array.isArray(state.dishes)) {
    for (const d of state.dishes) if (d.house === undefined || d.house === null) d.house = DISH_HOUSE[d.who] || null;
    for (const d of state.dishes) if (d.who === 'Mamis') d.who = 'Tia Sandra';
    for (const d of state.dishes) {
      if (!Array.isArray(d.rosterIds) || (!d.rosterIds.length && DISH_ROSTER_IDS[d.who])) d.rosterIds = DISH_ROSTER_IDS[d.who] ? [...DISH_ROSTER_IDS[d.who]] : [];
    }
  }
  // Migração única da ceia (23/12/2026): lista nova do Daniel para a
  // festa de 24/12 às 22h. Item antigo que saiu some; confirmação já
  // feita (e o +10 já ganho, em onboardingRewards) é preservada e
  // transferida para o item novo da mesma pessoa; prato que alguém
  // adicionou por conta própria fica. Entradas, avatares, contribuições
  // e delfins não são tocados. Idempotente pela ceiaVersion.
  let ceiaMigrated = false;
  if (Number(state.ceiaVersion) < 3) {
    const OLD_CEIA = new Set([
      'Tia Sandra|Farofa', 'Tia Sandra|Pudim', 'Mamis|Farofa', 'Mamis|Pudim',
      'Tia Bia|Salada', 'Tia Bia|Bolo',
      'Tia Sônia|Arroz', 'Tia Sônia|Chester',
      'Bianca|Tutu de feijão', 'Bianca|Sobremesa',
      'Sabrina e Lucas|Lombo ou tender',
      'Daniel e Letícia|Sobremesa',
      'Tia Simone|Bebidas',
      'Geovanna|Batata gratinada', 'Geovanna|Mousse de maracujá',
      'Geovana|Batata gratinada', 'Geovana|Mousse de maracujá',
    ]);
    const canonWho = (w) => (w === 'Mamis' ? 'Tia Sandra' : w === 'Geovanna' ? 'Geovana' : w);
    const old = Array.isArray(state.dishes) ? state.dishes : [];
    // Prato adicionado pela própria pessoa que só repete o item novo
    // dela (ex.: "Salada e mousse de maracujá" da Geovana) é duplicata
    // da lista nova: sai, com a confirmação já transferida acima.
    const isDuplicateOfNew = (d) => {
      const who = canonWho(d.who);
      const mine = CEIA_LIST.filter(([w]) => w === who).map(([, dish]) => dish.toLowerCase());
      if (!mine.length) return false;
      const text = String(d.dish || '').toLowerCase();
      return mine.some((dish) => text.includes(dish));
    };
    const custom = old.filter((d) => (d.addedBy || !OLD_CEIA.has(`${d.who}|${d.dish}`)) && !isDuplicateOfNew(d));
    const seeded = CEIA_LIST.map(([who, dish]) => {
      const mine = old.filter((d) => canonWho(d.who) === who);
      const same = mine.find((d) => d.dish === dish);
      const confirmed = mine.find((d) => d.confirmedAt);
      const item = { id: same ? same.id : id(), who, dish,
        arrived: same ? !!same.arrived : false,
        house: DISH_HOUSE[who] || null,
        rosterIds: DISH_ROSTER_IDS[who] ? [...DISH_ROSTER_IDS[who]] : [] };
      if (confirmed) { item.confirmedBy = confirmed.confirmedBy; item.confirmedAt = confirmed.confirmedAt; }
      return item;
    });
    state.dishes = [...seeded, ...custom];
    state.ceiaVersion = 3;
    ceiaMigrated = true;
  }
  state.rounds = state.rounds.filter((r) => r.type === 'quiz');
  // Um momento por vez: se o estado antigo tinha vários abertos, fica o mais recente.
  const openRound = state.rounds.find((r) => r.status === 'open');
  const openPoll = state.polls.find((x) => x.status === 'open');
  if (!state.moment) {
    if (openRound) state.moment = { kind: 'quiz', id: openRound.id };
    else if (openPoll) state.moment = { kind: 'poll', id: openPoll.id };
    else if (state.bugiganga && state.bugiganga.started) state.moment = { kind: 'bugiganga', id: null };
  }
  if (state.moment) {
    for (const r of state.rounds) if (r.status === 'open' && !(state.moment.kind === 'quiz' && state.moment.id === r.id)) r.status = 'closed';
    for (const x of state.polls) if (x.status === 'open' && !(state.moment.kind === 'poll' && state.moment.id === x.id)) x.status = 'closed';
  }
  // Migração única do código da festa: estado antigo tinha código
  // aleatório de 6 dígitos e nenhuma forma de trocar. Sem a flag, fixa
  // natal e marca; com a flag (inclusive após troca do anfitrião), nunca
  // sobrescreve em reinícios.
  if (state.party && state.party.codeVersion !== 2) {
    // Daniel pediu em 21/12/2026: código da festa é "natal".
    state.party.code = DEFAULT_PARTY_CODE;
    state.party.codeCustomized = true;
    state.party.codeVersion = 2;
    return true;
  }
  return ceiaMigrated || musicSeeded || surpriseBonusApplied || surpriseBonus2Applied;
}
async function load() {
  try {
    if (pgPool) {
      await pgPool.query(
        'CREATE TABLE IF NOT EXISTS delfesta_state (id INT PRIMARY KEY, state JSONB NOT NULL)'
      );
      const r = await pgPool.query('SELECT state FROM delfesta_state WHERE id = 1');
      if (r.rows[0]) state = Object.assign(emptyState(), r.rows[0].state);
      console.log('Estado carregado do Postgres.');
    } else if (fs.existsSync(DATA_FILE)) {
      state = Object.assign(emptyState(), JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
      console.log('Estado carregado de', DATA_FILE);
    }
  } catch (e) {
    // Começar vazio em memória é ok para não derrubar o app, mas gravar
    // por cima destruiria a festa salva: bloqueia a persistência até
    // reiniciar com o banco acessível.
    persistenceBlocked = true;
    console.error('Erro ao carregar estado (persistência bloqueada para não sobrescrever):', e.message);
  }
  const migrated = normalizeState();
  if (migrated && !persistenceBlocked) {
    try { await save(); console.log('Migrações de estado aplicadas e persistidas.'); }
    catch (e) { console.error('Erro ao persistir migração de estado:', e.message); }
  }
}

// ---------- utilidades ----------
const id = () => crypto.randomBytes(6).toString('hex');
const token = () => crypto.randomBytes(24).toString('hex');
const digits = (n) => String(crypto.randomInt(0, 10 ** n)).padStart(n, '0');
const shuffle = (a) => {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}
// audience 'host' = só o anfitrião vê (ex.: missão secreta). O filtro de
// verdade acontece em publicState, na API — não é só esconder no CSS.
function feed(text, audience = 'public', personId = null) {
  state.feed.unshift({ id: id(), text, at: Date.now(), audience, ...(personId ? { personId } : {}) });
  state.feed = state.feed.slice(0, 30);
}
// Alerta de entrada: só na PRIMEIRA entrada da pessoa (criação dela no
// join) e só com o app liberado para ela — cadastro no pré-lançamento
// bloqueado não é "entrou na festa". Idempotente por personId: reenvio,
// polling e restart não duplicam; se o nome for liberado e outra pessoa
// entrar, é uma pessoa nova e dispara de novo.
function recordEntryAlert(person) {
  if (!Array.isArray(state.entryAlerts)) state.entryAlerts = [];
  if (state.entryAlerts.some((a) => a && a.personId === person.id)) return null;
  const alert = { id: id(), personId: person.id, rosterId: person.rosterId || null,
    name: person.name, at: Date.now() };
  state.entryAlerts.unshift(alert);
  state.entryAlerts = state.entryAlerts.slice(0, 20);
  return alert;
}
const SECRET_RE = /miss[aã]o secreta/i;
const personById = (pid) => state.people.find((p) => p.id === pid);

// ---------- lista oficial de convidados (Natal 2026) ----------
// 7 casas, 24 pessoas. Convidado NÃO é participante: só vira participante
// ao tocar no próprio nome na entrada (assim pré-cadastrar não trava jogo
// nenhum). Crianças: Melissa, Mariana e Matheus. Dom é quase um bebê:
// está na lista para o anfitrião e para os pools de criança, mas não entra
// pelo app (Bianca e Max fazem por ele). Daniel/Leticia são anfitrião e
// cohost, e também aparecem na Casa 1 para identificação.
const ROSTER = [
  { id: 'c1-sonia', name: 'Sonia', house: 1 },
  { id: 'c1-alexander', name: 'Alexander', house: 1 },
  { id: 'c1-daniel', name: 'Daniel', house: 1, note: 'anfitrião', role: 'anfitriao' },
  { id: 'c1-leticia', name: 'Leticia', house: 1, note: 'cohost', role: 'cohost' },
  { id: 'c1-ladson', name: 'Ladson', house: 1 },
  { id: 'c2-sandra', name: 'Sandra', house: 2 },
  { id: 'c2-izas', name: 'Izaias', house: 2, note: 'marido da Sandra' },
  { id: 'c3-sabrina', name: 'Sabrina', house: 3 },
  { id: 'c3-lucas', name: 'Lucas', house: 3 },
  { id: 'c4-lena', name: 'Lena', house: 4, note: 'Gislene' },
  { id: 'c4-sidney', name: 'Sidney', house: 4, note: 'tio Sid' },
  { id: 'c4-maria-luiza', name: 'Maria Luiza', house: 4 },
  // Nome ainda não informado: provisório, editável pelo anfitrião na lista.
  { id: 'c4-namorado-maria-luiza', name: 'Guilherme', house: 4, note: 'namorado da Maria Luiza' },
  { id: 'c4-mariana', name: 'Mariana', house: 4, type: 'crianca' },
  { id: 'c4-matheus', name: 'Matheus', house: 4, type: 'crianca' },
  { id: 'c5-bianca', name: 'Bianca', house: 5 },
  { id: 'c5-max', name: 'Max', house: 5 },
  { id: 'c5-dom', name: 'Dom', house: 5, type: 'crianca', noApp: true, note: 'quase um bebê — participa com a Bianca e o Max' },
  { id: 'c6-ester', name: 'Ester', house: 6 },
  { id: 'c6-sidclei', name: 'Sidclei', house: 6, note: 'tio Clei' },
  { id: 'c6-beatriz', name: 'Beatriz', house: 6, note: 'tia Bia' },
  { id: 'c6-melissa', name: 'Melissa', house: 6, type: 'crianca' },
  { id: 'c7-geovana', name: 'Geovana', house: 7 },
  { id: 'c7-natan', name: 'Natan', house: 7, note: 'marido da Geovana' },
  { id: 'c8-simone', name: 'Tia Simone', house: 8, note: 'banca as bebidas de longe' },
];
// Ceia pré-setada x lista oficial: o "who" da lista da família usa
// apelido/casal; aqui mora a correlação com quem entra pelo app.
const DISH_ROSTER_IDS = {
  'Tia Sandra': ['c2-sandra'],
  'Tia Bia': ['c6-beatriz'],
  'Tia Sônia': ['c1-sonia'],
  'Bianca': ['c5-bianca'],
  'Sabrina e Lucas': ['c3-sabrina', 'c3-lucas'],
  'Daniel e Letícia': ['c1-daniel', 'c1-leticia'],
  'Geovanna': ['c7-geovana'],
  'Geovana': ['c7-geovana'],
  'Tia Simone': ['c8-simone'],
};
// Lista oficial da ceia, atualizada por Daniel em 23/12/2026 (festa
// 24/12 às 22h). Tia Simone banca as bebidas de longe.
const CEIA_LIST = [
  ['Tia Sandra', 'Salpicão'],
  ['Tia Bia', 'Tutu'], ['Tia Bia', 'Bolo'],
  ['Tia Sônia', 'Arroz'], ['Tia Sônia', 'Chester'],
  ['Bianca', 'Farofa'], ['Bianca', 'Sobremesa'],
  ['Sabrina e Lucas', 'Lombo ou Tender'],
  ['Daniel e Letícia', 'Sobremesa'],
  ['Tia Simone', 'Bebidas'],
  ['Geovana', 'Salada'], ['Geovana', 'Mousse'],
];
function ensureRoster() {
  if (!state.roster || typeof state.roster !== 'object') state.roster = {};
  const r = state.roster;
  for (const k of ['types', 'names', 'houses', 'notes']) if (!r[k] || typeof r[k] !== 'object') r[k] = {};
  if (!Array.isArray(r.added)) r.added = [];
  if (!Array.isArray(r.removed)) r.removed = [];
  return r;
}
// Lista efetiva = ROSTER + ajustes do anfitrião, com quem já entrou.
function rosterGuests() {
  const r = ensureRoster();
  const base = [...ROSTER, ...r.added].filter((g) => !r.removed.includes(g.id));
  return base.map((g) => {
    const person = state.people.find((p) => p.rosterId === g.id);
    const claimed = !!(person && person.rosterClaimed);
    return {
      id: g.id,
      name: r.names[g.id] || g.name,
      house: r.houses[g.id] || g.house || 1,
      type: r.types[g.id] || g.type || 'adulto',
      note: r.notes[g.id] !== undefined ? r.notes[g.id] : (g.note || ''),
      role: g.role || null,
      noApp: !!g.noApp,
      claimed,
      ...(claimed ? { personId: person.id } : {}),
    };
  }).sort((a, b) => a.house - b.house);
}
const guestById = (gid) => rosterGuests().find((g) => g.id === gid);

const rosterEntry = (rid) => guestById(rid) || null;
const guestName = (g) => g.name; // já vem com ajuste do anfitrião (rosterGuests)
const guestType = (g) => (g.type === 'crianca' ? 'crianca' : 'adulto');
const personByRoster = (rid) => state.people.find((p) => p.rosterId === rid) || null;
// Visão da lista: quem já entrou, quem falta, agrupado por casa.
// Liberação individual (24/12/2026, pedido do Daniel): o anfitrião pode
// abrir o app só para uma pessoa específica antes da liberação geral.
// A chave é o rosterId (ou nome, fora da lista) — a mesma do onboarding —
// então sobrevive a sair/voltar, liberar nome e trocar de pessoa, e vale
// mesmo se a liberação vier antes de a pessoa se cadastrar. Quem foi
// liberado individualmente é segredo do anfitrião: nunca sai para
// participante/telão, nem na lista pública de nomes da entrada.
function appUnlockedIndividually(key) {
  return !!(key && state.appUnlockedFor && state.appUnlockedFor[key] === true);
}
function personAppUnlocked(person) {
  return !!person && appUnlockedIndividually(onboardingKey(person));
}
// Bloqueio efetivo para ESTA pessoa: global manda, individual fura.
function appLockedFor(person) {
  return !!state.appLocked && !personAppUnlocked(person);
}
function rosterView(forHost = false) {
  return rosterGuests().map((g) => {
    const person = personByRoster(g.id);
    return {
      ...g,
      note: g.note || null,
      type: person ? person.type : g.type,
      present: !!(person && person.present),
      inGames: !!(person && person.inGames),
      claimed: !!person,
      personId: person ? person.id : null,
      ...(forHost ? { appUnlocked: appUnlockedIndividually(g.id) } : {}),
    };
  });
}
function housesView() {
  const houses = [];
  const guests = rosterGuests();
  const maxHouse = Math.max(7, ...guests.map((g) => g.house || 1),
    ...Object.keys(state.housePoints || {}).map(Number));
  for (let h = 1; h <= maxHouse; h++) {
    const inHouse = rosterView().filter((g) => g.house === h);
    houses.push({
      house: h, total: inHouse.length,
      present: inHouse.filter((g) => g.present).length,
      points: Number((state.housePoints || {})[h] || 0),
      members: inHouse.map((g) => g.name),
    });
  }
  return houses;
}
function houseOf(person) {
  if (!person) return null;
  if (person.house) return Number(person.house);
  const guest = person.rosterId && guestById(person.rosterId);
  return guest ? Number(guest.house) : null;
}

const MISSION_POOL = [
  { text: 'Faça alguém dizer a palavra "abacaxi" sem você dizer antes.', audience: 'todos' },
  { text: 'Troque dois objetos de lugar na mesa sem ninguém perceber.', audience: 'todos' },
  { text: 'Consiga que alguém elogie sua roupa espontaneamente.', audience: 'todos' },
  { text: 'Faça alguém contar uma história da infância.', audience: 'adulto' },
  { text: 'Convença alguém a trocar de cadeira com você sem explicar o motivo.', audience: 'todos' },
  { text: 'Faça três pessoas rirem ao mesmo tempo com uma frase só.', audience: 'todos' },
  { text: 'Descubra o filme favorito de alguém e faça a pessoa imitar uma cena.', audience: 'todos' },
  { text: 'Faça alguém dizer "na minha época" sem você puxar o assunto.', audience: 'adulto' },
  { text: 'Entregue um copo de água para alguém sem a pessoa pedir.', audience: 'crianca' },
  { text: 'Faça um adulto imitar um animal.', audience: 'crianca' },
  { text: 'Consiga um abraço de alguém que você não abraçou hoje.', audience: 'todos' },
  { text: 'Faça alguém cantarolar um trecho de música sem perceber.', audience: 'todos' },
  { text: 'Troque de gorro/chapéu com alguém por pelo menos 5 minutos.', audience: 'todos' },
  { text: 'Faça alguém mostrar uma foto antiga no celular.', audience: 'adulto' },
  { text: 'Convença alguém a fazer um brinde improvisado.', audience: 'adulto' },
  { text: 'Esconda um guardanapo dobrado no bolso de alguém sem ser pego.', audience: 'todos' },
];

const TEAM_LABEL = { vermelho: 'Grupo Vermelho 🔴', verde: 'Grupo Verde 🟢' };
// Banco de sugestões do Quiz de Conhecimento Geral (25/12/2026, pedido de
// Daniel com a festa rolando): o anfitrião só seleciona/sorteia, a pergunta
// aparece no telão, o pessoal vota no celular e o time (Vermelho x Verde)
// com mais votos na resposta certa ganha +10 pontos de placar e 50
// delfins para cada integrante; quem acertou ganha +5 delfins
// (regra de Daniel, 25/12/2026). Gabarito só sai para
// o anfitrião (quizBank no estado) — telão/participante nunca veem.
const QUIZ_BANK = [
  ['Brasil','Qual é a capital do Brasil?',['Rio de Janeiro','Brasília','São Paulo','Salvador'],1],
  ['Brasil','Qual é o maior estado do Brasil em área?',['Pará','Mato Grosso','Amazonas','Minas Gerais'],2],
  ['Brasil','Em que ano o Brasil foi campeão da Copa do Mundo pela primeira vez?',['1950','1958','1962','1970'],1],
  ['Brasil','Qual rio é considerado o maior do Brasil?',['Rio São Francisco','Rio Paraná','Rio Amazonas','Rio Tocantins'],2],
  ['Geografia','Qual é a capital da França?',['Londres','Roma','Paris','Madri'],2],
  ['Geografia','Qual é o maior oceano do planeta?',['Atlântico','Índico','Ártico','Pacífico'],3],
  ['Geografia','O deserto do Saara fica em qual continente?',['Ásia','África','Oceania','América do Sul'],1],
  ['Geografia','Qual país tem formato de bota no mapa?',['Espanha','Grécia','Itália','Portugal'],2],
  ['História','Em que ano o homem pisou na Lua pela primeira vez?',['1959','1965','1969','1975'],2],
  ['História','Quem pintou a Mona Lisa?',['Michelangelo','Leonardo da Vinci','Rafael','Rembrandt'],1],
  ['História','A independência do Brasil foi proclamada em que ano?',['1808','1822','1889','1500'],1],
  ['Ciência','Qual planeta é conhecido como planeta vermelho?',['Vênus','Júpiter','Marte','Saturno'],2],
  ['Ciência','Quantos lados tem um hexágono?',['5','6','7','8'],1],
  ['Ciência','Qual é o símbolo químico da água?',['CO2','O2','H2O','NaCl'],2],
  ['Ciência','Qual animal é conhecido como o maior mamífero do mundo?',['Elefante africano','Baleia-azul','Girafa','Hipopótamo'],1],
  ['Esporte','Quantos jogadores de cada time entram em campo no futebol?',['9','10','11','12'],2],
  ['Esporte','De quantos em quantos anos acontecem os Jogos Olímpicos de verão?',['2 anos','3 anos','4 anos','5 anos'],2],
  ['Esporte','Qual país ganhou mais Copas do Mundo de futebol?',['Alemanha','Argentina','Itália','Brasil'],3],
  ['Cultura pop','Quem canta a música "Evidências" na versão mais famosa?',['Leandro & Leonardo','Chitãozinho & Xororó','Zezé Di Camargo & Luciano','Bruno & Marrone'],1],
  ['Cultura pop','Qual instrumento tem 88 teclas na versão completa?',['Violão','Piano','Violino','Flauta'],1],
  ['Natal','Em que dia se comemora o Natal?',['24 de dezembro','25 de dezembro','31 de dezembro','1º de janeiro'],1],
  ['Natal','Quantas renas puxam o trenó do Papai Noel na história clássica, contando o Rodolfo?',['6','7','8','9'],3],
  ['Brasil','Qual é a moeda oficial do Brasil?',['Peso','Real','Cruzeiro','Dólar'],1],
  ['Geografia','Qual é a montanha mais alta do mundo?',['K2','Monte Everest','Kilimanjaro','Aconcágua'],1],
  // +50 de Daniel (25/12/2026): 25 médias + 25 difíceis, gabarito conferido.
  ['Brasil','Qual é a capital de Minas Gerais?',['Ouro Preto','Belo Horizonte','Uberlândia','Contagem'],1,'médio'],
  ['Geografia','Qual é a capital da Argentina?',['Santiago','Lima','Buenos Aires','Montevidéu'],2,'médio'],
  ['Ciência','Qual é o maior planeta do Sistema Solar?',['Saturno','Júpiter','Netuno','Urano'],1,'médio'],
  ['Ciência','Qual é o símbolo químico do ouro?',['Ag','Au','Fe','Pb'],1,'médio'],
  ['História','Quem foi o primeiro presidente do Brasil?',['Getúlio Vargas','Deodoro da Fonseca','Prudente de Morais','Floriano Peixoto'],1,'médio'],
  ['Brasil','Curitiba é a capital de qual estado?',['Santa Catarina','Paraná','Rio Grande do Sul','São Paulo'],1,'médio'],
  ['Esporte','O torneio de Wimbledon é de qual esporte?',['Golfe','Tênis','Fórmula 1','Boxe'],1,'médio'],
  ['Natureza','Quantos corações tem um polvo?',['1','2','3','4'],2,'médio'],
  ['Cultura','Quem escreveu Dom Casmurro?',['José de Alencar','Machado de Assis','Clarice Lispector','Carlos Drummond de Andrade'],1,'médio'],
  ['Geografia','Qual é a maior ilha do mundo?',['Madagascar','Bornéu','Groenlândia','Sumatra'],2,'médio'],
  ['Ciência','Qual é o maior osso do corpo humano?',['Tíbia','Úmero','Fêmur','Rádio'],2,'médio'],
  ['História','Em que ano foi proclamada a República no Brasil?',['1822','1888','1889','1930'],2,'médio'],
  ['Geografia','Qual é a capital do Canadá?',['Toronto','Vancouver','Ottawa','Montreal'],2,'médio'],
  ['Esporte','Qual país sediou a Copa do Mundo de 2014?',['África do Sul','Brasil','Rússia','Catar'],1,'médio'],
  ['Natureza','Qual marsupial carrega o filhote numa bolsa na barriga?',['Coala','Canguru','Ornitorrinco','Equidna'],1,'médio'],
  ['Ciência','Qual é a unidade de força no Sistema Internacional?',['Joule','Watt','Newton','Pascal'],2,'médio'],
  ['Geografia','O rio Nilo fica em qual continente?',['Ásia','África','Europa','Oceania'],1,'médio'],
  ['Artes','Quem pintou o quadro Guernica?',['Salvador Dalí','Pablo Picasso','Joan Miró','Francisco Goya'],1,'médio'],
  ['Brasil','Qual é a maior planície inundável do Brasil?',['Amazônia','Cerrado','Pantanal','Caatinga'],2,'médio'],
  ['Ciência','Qual é aproximadamente a velocidade da luz no vácuo?',['150 mil km/s','300 mil km/s','30 mil km/s','1 milhão de km/s'],1,'médio'],
  ['Geografia','Qual é a moeda oficial do Japão?',['Won','Yuan','Iene','Ringgit'],2,'médio'],
  ['Cultura','Quantas cordas tem um violão comum?',['4','5','6','7'],2,'médio'],
  ['História','O avião 14-Bis foi construído por quem?',['Irmãos Wright','Santos Dumont','Louis Blériot','Charles Lindbergh'],1,'médio'],
  ['Natureza','Qual é a maior ave do mundo, que não voa?',['Ema','Avestruz','Quivi','Pinguim-imperador'],1,'médio'],
  ['Geografia','O Canal da Mancha separa o Reino Unido de qual país?',['Espanha','França','Bélgica','Holanda'],1,'médio'],
  ['Geografia','Qual é a capital da Austrália?',['Sydney','Melbourne','Camberra','Perth'],2,'difícil'],
  ['Geografia','Qual é a capital da Nova Zelândia?',['Auckland','Wellington','Christchurch','Hamilton'],1,'difícil'],
  ['Ciência','O símbolo químico W representa qual elemento?',['Vanádio','Tungstênio','Zinco','Estanho'],1,'difícil'],
  ['Ciência','Qual é o número atômico do carbono?',['4','6','8','12'],1,'difícil'],
  ['Cultura','Quem escreveu Grande Sertão: Veredas?',['Jorge Amado','Guimarães Rosa','Graciliano Ramos','Érico Veríssimo'],1,'difícil'],
  ['Geografia','Qual é o rio mais longo da Europa?',['Danúbio','Volga','Reno','Elba'],1,'difícil'],
  ['Geografia','Qual é atualmente o país mais populoso do mundo?',['China','Índia','Estados Unidos','Indonésia'],1,'difícil'],
  ['Geografia','Qual é o menor país do mundo?',['Mônaco','Vaticano','Malta','Liechtenstein'],1,'difícil'],
  ['Geografia','Qual é a moeda oficial da Suíça?',['Euro','Franco suíço','Coroa','Libra'],1,'difícil'],
  ['Geografia','Qual é o maior lago do mundo?',['Lago Vitória','Mar Cáspio','Lago Baikal','Grandes Lagos'],1,'difícil'],
  ['Ciência','Qual elemento compõe a maior parte do Sol?',['Hélio','Hidrogênio','Oxigênio','Carbono'],1,'difícil'],
  ['Ciência','Qual é aproximadamente a velocidade do som no ar?',['143 m/s','343 m/s','543 m/s','1.000 m/s'],1,'difícil'],
  ['Geografia','Qual é a capital da Turquia?',['Istambul','Ancara','Esmirna','Antália'],1,'difícil'],
  ['Brasil','Qual é o menor estado do Brasil em área?',['Alagoas','Sergipe','Amapá','Acre'],1,'difícil'],
  ['Geografia','Qual rio atravessa o Grand Canyon, nos Estados Unidos?',['Rio Mississippi','Rio Colorado','Rio Missouri','Rio Columbia'],1,'difícil'],
  ['Ciência','Qual órgão do corpo produz a insulina?',['Fígado','Pâncreas','Rim','Baço'],1,'difícil'],
  ['Cultura','Quem escreveu Os Lusíadas?',['Fernando Pessoa','Luís de Camões','Eça de Queirós','Gil Vicente'],1,'difícil'],
  ['Artes','Quem pintou A Noite Estrelada?',['Claude Monet','Vincent van Gogh','Paul Cézanne','Edgar Degas'],1,'difícil'],
  ['Ciência','Qual é aproximadamente a distância da Terra à Lua?',['184 mil km','384 mil km','584 mil km','1 milhão de km'],1,'difícil'],
  ['Geografia','Qual é a capital da Islândia?',['Oslo','Reiquiavique','Helsinque','Tallinn'],1,'difícil'],
  ['Esporte','Em que ano foi disputada a primeira Copa do Mundo de futebol?',['1926','1930','1934','1950'],1,'difícil'],
  ['Esporte','Qual país venceu a primeira Copa do Mundo de futebol?',['Brasil','Uruguai','Argentina','Itália'],1,'difícil'],
  ['Geografia','Qual é a montanha mais alta da África?',['Monte Quênia','Kilimanjaro','Atlas','Monte Sinai'],1,'difícil'],
  ['Geografia','Qual é a capital do Marrocos?',['Casablanca','Rabat','Marrakech','Fez'],1,'difícil'],
  ['Ciência','Qual é o elemento mais abundante na crosta terrestre?',['Silício','Oxigênio','Alumínio','Ferro'],1,'difícil'],
].map(([category, question, options, correctIndex, level], i) => ({ id: 'q' + (i + 1), category, question, options, correctIndex, level: level || 'fácil' }));
function quizTeamCorrect(round) {
  const out = { vermelho: 0, verde: 0 };
  for (const [personId, optionId] of Object.entries(round.answers || {})) {
    if (optionId !== round.correctOption) continue;
    const team = state.teams?.assignments?.[personId];
    if (team === 'vermelho' || team === 'verde') out[team]++;
  }
  return out;
}

function teamOf(person) { return person && state.teams ? state.teams.assignments[person.id] || null : null; }
function awardTeamPoints(team, points, reason, origin, opts = {}) {
  if (!state.teams.points) state.teams.points = { vermelho: 0, verde: 0 };
  state.teams.points[team] = Number(state.teams.points[team] || 0) + points;
  const person = opts.person || null;
  state.scoreEntries.unshift({ id: id(), team, personId: person ? person.id : null, value: points, reason, origin, at: Date.now() });
  const who = person ? `${person.name} fez` : TEAM_LABEL[team] + ':';
  if (opts.secret) {
    feed(`${who} ${points} ponto(s) para o ${TEAM_LABEL[team]} — ${reason}`, 'host', person ? person.id : null);
    feed(`${TEAM_LABEL[team]} ganhou ${points} ponto(s) — conquista da festa 🎉`);
  } else feed(`${who} ${points} ponto(s) para o ${TEAM_LABEL[team]} — ${reason}`, 'public', person ? person.id : null);
  return { pending: false, team, points: state.teams.points[team] };
}
function awardPoints(person, points, reason, origin, opts = {}) {
  const team = teamOf(person);
  if (team) return awardTeamPoints(team, points, reason, origin, { ...opts, person });
  const house = houseOf(person);
  if (!house) {
    const pending = { id: id(), personId: person.id, personName: person.name, points, reason, origin, at: Date.now() };
    state.pendingPoints.push(pending);
    return { pending: true, warning: `${person.name} não tem casa definida: ${points} ponto(s) ficaram PENDENTES para o anfitrião atribuir uma casa e aplicar. Nada foi descartado.` };
  }
  return awardHousePoints(house, points, reason, origin, { ...opts, person });
}
function awardHousePoints(house, points, reason, origin, opts = {}) {
  house = Number(house);
  if (!state.housePoints) state.housePoints = {};
  state.housePoints[house] = Number(state.housePoints[house] || 0) + points;
  const person = opts.person || null;
  state.scoreEntries.unshift({
    id: id(), house, personId: person ? person.id : null,
    value: points, reason, origin, at: Date.now(),
  });
  const who = person ? `${person.name} fez` : 'Casa ' + house + ':';
  if (opts.secret) {
    feed(`${who} ${points} ponto(s) para a Casa ${house} — ${reason}`, 'host', person ? person.id : null);
    feed(`${who} ${points} ponto(s) para a Casa ${house} — conquista da festa 🎉`);
  } else {
    feed(`${who} ${points} ponto(s) para a Casa ${house} — ${reason}`, 'public', person ? person.id : null);
  }
  return { pending: false, house, points: state.housePoints[house] };
}
function closeOpenMoment(exceptKind, exceptId) {
  for (const r of state.rounds) if (r.status === 'open' && !(exceptKind === 'quiz' && exceptId === r.id)) r.status = 'closed';
  for (const x of state.polls) if (x.status === 'open' && !(exceptKind === 'poll' && exceptId === x.id)) x.status = 'closed';
}

// ---------- economia Delfins + karaokê ----------
// Catálogo curado de clássicos de festa brasileira com karaokê do YouTube
// verificado em 23/12/2026 (20 iniciais) e ampliado em 24/12/2026 com mais
// 50, total 70: oEmbed 200 nos 70 (incorporação permitida pelo
// dono; 401 seria bloqueio) e canais de karaokê com letra/playback. O erro
// 153 visto no Fire Stick era o Referrer-Policy same-origin do servidor
// escondendo a origem do player, não bloqueio dos vídeos. Clicar no telão toca o
// embed dentro do app; pedir pelo celular já entra na fila com o vídeo.
const KARAOKE_CATALOG = [
  ['Evidências', 'Chitãozinho & Xororó', 'sertanejo', 'FEKcoaW2E2s', 'Ponto do Karaokê 2'],
  ['Pense em Mim', 'Leandro & Leonardo', 'sertanejo', '2qFAS_9NYrQ', 'Karaokê Line'],
  ['É o Amor', 'Zezé Di Camargo & Luciano', 'sertanejo', '9M8cr3nhYrg', 'PARTY TYME KARAOKE em português'],
  ['Boate Azul', 'Bruno & Marrone', 'sertanejo', 'whTADS3tplA', 'Ponto do Karaokê 2'],
  ['Infiel', 'Marília Mendonça', 'sertanejo', '8scz0n_26Ck', 'KaraFun Karaoke'],
  ['Dormi na Praça', 'Bruno & Marrone', 'sertanejo', 'XE4Y2dyUntE', 'Karaokê Viny Teclas'],
  ['Cheia de Manias', 'Raça Negra', 'pagode', '_o-LS5yz5tE', 'Karaokê Viny Teclas'],
  ['Deixa Acontecer', 'Grupo Revelação', 'pagode', 'Q0Lr4BZLixg', 'Karaokê Show Oficial'],
  ['Deixa a Vida Me Levar', 'Zeca Pagodinho', 'samba', 'hC_zmWZZ8_4', 'Samba-Okê'],
  ['Telegrama', 'Exaltasamba', 'pagode', '54yc1rchRCI', 'PARTY TYME KARAOKE em português'],
  ['Tempo Perdido', 'Legião Urbana', 'rock', '6r2mzyBOUGA', 'LiveSing Karaokê'],
  ['Eduardo e Mônica', 'Legião Urbana', 'rock', 'l4preSy0hvw', 'Sua Voz e Violão'],
  ['Anna Júlia', 'Los Hermanos', 'rock', 'd_sQIBh01GQ', 'Sfalsin Produções Karaokê'],
  ['Pintura Íntima', 'Kid Abelha', 'pop', 'R4A061sNqBQ', 'Karaokê Show Oficial'],
  ['Malandragem', 'Cássia Eller', 'mpb', '1NNm7C0sMm0', 'LiveSing Karaokê'],
  ['País Tropical + Arerê', 'Ivete Sangalo (medley)', 'mpb', 'L5SvWhmZUQo', 'Karaoke Ample'],
  ['Não Quero Dinheiro', 'Tim Maia', 'soul', 'wILoQyKYxiU', 'Clubinho do Karaokê'],
  ['Olhos Coloridos', 'Sandra de Sá', 'soul', 'T4n5qaRVoRU', 'Alysson Peña Karaokê'],
  ['Garçom', 'Reginaldo Rossi', 'brega', 'paEuuY8hyXs', 'Singer! Karaokê'],
  ['Fogo e Paixão', 'Wando', 'brega', 'm7LUThIhxlQ', 'Cante Karaokê'],
  ['Fio de Cabelo', 'Chitãozinho & Xororó', 'sertanejo', 'AbrHOFCLGwM', 'Clubinho do Karaokê'],
  ['Menino da Porteira', 'Sérgio Reis', 'sertanejo', 'iyqPhElObUE', 'JJ Karaokê'],
  ['Telefone Mudo', 'Trio Parada Dura', 'sertanejo', '3N1mWapRMtk', 'G G karaokê Show'],
  ['Chalana', 'Almir Sater', 'sertanejo', 'mh9QKNshupg', 'JJ Karaokê'],
  ['Tocando em Frente', 'Almir Sater', 'sertanejo', 'D5Gw7cUujjM', 'Karaokê Show Oficial'],
  ['Ai Se Eu Te Pego', 'Michel Teló', 'sertanejo', 'bTQra9RZez8', 'Chanson Karaoke - Solte sua voz!'],
  ['Balada', 'Gusttavo Lima', 'sertanejo', 'AVocBaI4CdI', 'Karaokê Club'],
  ['Camaro Amarelo', 'Munhoz & Mariano', 'sertanejo', '03YfJcv-j_c', 'Muramatsu Karaoke'],
  ['Amante Não Tem Lar', 'Marília Mendonça', 'sertanejo', '_ggMLqJU5QE', 'Sfalsin Produções Karaokê'],
  ['Todo Mundo Vai Sofrer', 'Marília Mendonça', 'sertanejo', 'ydishYbo28U', 'Sfalsin Produções Karaokê'],
  ['Regime Fechado', 'Simone & Simaria', 'sertanejo', 'teA5EJajt3g', 'Karaokê das Dez'],
  ['Tá Escrito', 'Grupo Revelação', 'pagode', 'lkyQj8Y7qU4', 'GOOD HOPE BRAZIL'],
  ['Conselho', 'Almir Guineto', 'samba', 'nbgX861AxXg', 'Yan Figueiredo'],
  ['Verdade', 'Zeca Pagodinho', 'samba', 'R8f0HoKBbhI', 'DOM Produções e Eventos'],
  ['Vou Festejar', 'Beth Carvalho', 'samba', 'nfmJ8-WiTUs', 'Karaokê Line'],
  ['Trem das Onze', 'Adoniran Barbosa', 'samba', 'CbKlYe6nszw', 'DOM Produções e Eventos'],
  ['O Show Tem Que Continuar', 'Fundo de Quintal', 'samba', 'aRpHRgaTBZM', 'Karaokê Club'],
  ['Meu Lugar', 'Arlindo Cruz', 'samba', 'oFtg2i0UsCY', 'Alysson Peña Karaokê'],
  ['Mas Que Nada', 'Jorge Ben Jor', 'samba', 'JW3etkazP-c', 'Karaokê Club'],
  ['O Que É O Que É', 'Gonzaguinha', 'mpb', '6NxeIEjjYS0', 'DOM Produções e Eventos'],
  ['Como Nossos Pais', 'Elis Regina', 'mpb', 'f0zT_JwTYt4', 'Clubinho do Karaokê'],
  ['Romaria', 'Elis Regina', 'mpb', 'GUoqJC4wEEY', 'Karaokê Club'],
  ['Águas de Março', 'Tom Jobim', 'mpb', 'f53KY6OO1E4', 'Runy Karaoke & Lyrics'],
  ['Sozinho', 'Caetano Veloso', 'mpb', 'gktA6xDOnx0', 'Sua Voz e Violão'],
  ['Aquele Abraço', 'Gilberto Gil', 'mpb', 'JYL3B98397Q', 'Karaokê Club'],
  ['Flor de Lis', 'Djavan', 'mpb', 'CWNiLnjJbt0', 'Karaokê Club'],
  ['Gostava Tanto de Você', 'Tim Maia', 'soul', 'dcFlNfHHzGs', 'Clubinho do Karaokê'],
  ['Pais e Filhos', 'Legião Urbana', 'rock', 'HycjqQvu7pM', 'Singer! Karaokê'],
  ['Pro Dia Nascer Feliz', 'Barão Vermelho', 'rock', 'z0lRJs-PAa0', 'Projeto Ac4'],
  ['Exagerado', 'Cazuza', 'rock', 'j3ddfgRtBCY', 'Singer! Karaokê'],
  ['Primeiros Erros', 'Capital Inicial', 'rock', 'TDsQiQuxo_o', 'Viguiba Karaokê'],
  ['Lanterna dos Afogados', 'Paralamas do Sucesso', 'rock', 'wBDqr6jwoQE', 'Clubinho do Karaokê'],
  ['Pelados em Santos', 'Mamonas Assassinas', 'rock', '_vvsLBBBP_U', 'Singer! Karaokê'],
  ['Vira-Vira', 'Mamonas Assassinas', 'rock', 'tgQWn7LslP8', 'Viguiba Karaokê'],
  ['Whisky a Go Go', 'Roupa Nova', 'pop', 'yLi0bxyvJuI', 'Clubinho do Karaokê'],
  ['Trem-Bala', 'Ana Vilela', 'pop', 'ImZHX73t75c', 'Karaokê Viny Teclas'],
  ['Fico Assim Sem Você', 'Claudinho & Buchecha', 'pop', 'TrHy-kPp4zI', 'PARTY TYME KARAOKE em português'],
  ['Ragatanga', 'Rouge', 'pop', 'ITeucU2ysB0', 'Karaokê Show Oficial'],
  ['Ilariê', 'Xuxa', 'pop', 'CH0uNaI-mCg', 'Xuxa\'s Karaokê'],
  ['Segura o Tchan', 'É o Tchan', 'axé', '-cXK9eyZOkk', 'Karaokê Club'],
  ['Festa', 'Ivete Sangalo', 'axé', 'DhoZ8wbbXkU', 'Clubinho do Karaokê'],
  ['Eva', 'Banda Eva', 'axé', 'au6pl4bL_e0', 'Singer! Karaokê'],
  ['Prefixo de Verão', 'Banda Mel', 'axé', 'pSPKGdL4aLA', 'KbooréOkê'],
  ['Asa Branca', 'Luiz Gonzaga', 'forró', 'HO8AZPOrJqQ', 'Viguiba Karaokê'],
  ['Eu Só Quero Um Xodó', 'Dominguinhos', 'forró', 'sF1F6GS0ngs', 'Viguiba Karaokê'],
  ['Rindo à Toa', 'Falamansa', 'forró', 'QDD_zhqG7VI', 'Clubinho do Karaokê'],
  ['Esperando na Janela', 'Gilberto Gil', 'forró', 'SZxlfv0yRZY', 'Clubinho do Karaokê'],
  ['Fuscão Preto', 'Almir Rogério', 'brega', '1svunBmw7h8', 'Clubinho do Karaokê'],
  ['Secretária', 'Amado Batista', 'brega', 'kePBS4bCDvs', 'Karaokê no Tom'],
  ['Emoções', 'Roberto Carlos', 'romântico', 'nAqt134UnvE', 'Clubinho do Karaokê'],
].map(([title, artist, genre, videoId, channel]) => ({
  title, artist, genre, videoId, channel, searchQuery: `${title} ${artist} karaoke`,
}));
// Playlist inicial de pagode da fila de reprodução (24/12/2026):
// versões originais conferidas no oEmbed do YouTube na mesma data
// (200 = incorporação permitida) — nenhum videoId inventado e nada de
// playback de karaokê: é música ambiente de verdade tocando no telão.
const MUSIC_PLAYLIST = [
  ['Cheia de Manias', 'Raça Negra', 'lxNd6LRi-PQ', 'Raça Negra'],
  ['Deixa Acontecer', 'Grupo Revelação', 'wo4pWZApd2Y', 'Deck'],
  ['Telegrama', 'Exaltasamba', 'hBPjx0QF2xo', 'ExaltasambaVEVO'],
  ['Tá Escrito', 'Grupo Revelação', '23XUdiSPQao', 'Deck'],
  ['Deixa a Vida Me Levar', 'Zeca Pagodinho', 'oTREAvZbmME', 'ZecaPagodinhoVEVO'],
  ['Vou Festejar', 'Beth Carvalho', 'KGcn2rxWJAo', 'BethCarvalhoVEVO'],
  ['O Show Tem Que Continuar', 'Fundo de Quintal', 'O10pmTE6hwk', 'Grupo Fundo De Quintal - Topic'],
  ['Meu Lugar', 'Arlindo Cruz', 'vNK58tL6J70', 'ArlindoCruzVEVO'],
  ['Conselho', 'Almir Guineto', 'CTIvQ4KGtKM', 'Almir Guineto - Topic'],
  ['Verdade', 'Zeca Pagodinho', '3pIWGTx8WFs', 'Universal Music'],
].map(([title, artist, videoId, channel]) => ({ title, artist, videoId, channel }));
const MUSIC_LIMIT_PER_PERSON = 3;
// Pedido do Daniel (24/12/2026, festa rolando): o Alexander pode
// adicionar quantas músicas quiser, sem o limite por pessoa. A exceção
// é amarrada no rosterId (sobrevive a sair/voltar e a liberar nome),
// não no nome digitado — homônimo sem roster não ganha a exceção.
const MUSIC_UNLIMITED_ROSTER_IDS = new Set(['c1-alexander']);
function musicUnlimitedFor(person) {
  return !!(person && person.rosterId && MUSIC_UNLIMITED_ROSTER_IDS.has(person.rosterId));
}
function ensureMusicShapes() {
  if (!state.music || typeof state.music !== 'object') state.music = { queue: [], current: null, seeded: false };
  if (!Array.isArray(state.music.queue)) state.music.queue = [];
  if (state.music.current !== null && typeof state.music.current !== 'object') state.music.current = null;
  state.music.seeded = !!state.music.seeded;
}
// Semeia a playlist de pagode UMA vez: a flag seeded impede duplicar em
// restart/deploy e impede ressuscitar se o anfitrião limpar a fila.
// Retorna true quando semeou agora (para o load persistir a flag).
function seedMusicPlaylist() {
  ensureMusicShapes();
  if (state.music.seeded) return false;
  state.music.seeded = true;
  const have = new Set([...state.music.queue, ...(state.music.current ? [state.music.current] : [])]
    .map((q) => q.videoId));
  for (const m of MUSIC_PLAYLIST) {
    if (have.has(m.videoId)) continue;
    state.music.queue.push({
      id: id(), personId: null, personName: 'Playlist da festa',
      title: m.title, artist: m.artist, videoId: m.videoId, channel: m.channel,
      seed: true, requestedAt: Date.now(),
    });
  }
  return true;
}
// Começa a tocar um item da fila de músicas (sai da fila, vira atual).
function startMusicItem(item) {
  ensureMusicShapes();
  state.music.queue = state.music.queue.filter((q) => q.id !== item.id);
  state.music.current = { ...item, startedAt: Date.now() };
  feed(`🎵 Tocando agora: ${item.title}${item.artist ? ' — ' + item.artist : ''}`
    + (item.personId ? ` (pedido de ${item.personName})` : ''), 'public', item.personId || null);
  return state.music.current;
}
// Terminou/pulou: a próxima da fila entra sozinha; fila vazia, para.
function advanceMusic() {
  ensureMusicShapes();
  const next = state.music.queue[0] || null;
  state.music.current = null;
  return next ? startMusicItem(next) : null;
}
function catalogVideoFor(title, artist) {
  const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const hit = KARAOKE_CATALOG.find((c) => c.videoId && norm(c.title) === norm(title)
    && (!artist || norm(c.artist) === norm(artist)));
  return hit ? hit.videoId : null;
}

// ---------- karaokê: vídeo incorporável ou reserva no app oficial ----------
// oEmbed do YouTube responde 200 só quando o dono permite incorporação
// (401/403 = bloqueado). É a checagem feita ANTES de tocar, para o telão
// nunca cair em erro na frente da família. Busca sem chave paga: página
// pública de resultados do YouTube, candidatos conferidos um a um no oEmbed.
const embedCache = new Map();
async function youtubeOembed(videoId) {
  if (!videoId) return null;
  if (embedCache.has(videoId)) return embedCache.get(videoId);
  let out = null;
  try {
    const r = await fetch('https://www.youtube.com/oembed?url='
      + encodeURIComponent('https://www.youtube.com/watch?v=' + videoId) + '&format=json',
      { signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const d = await r.json();
      out = { embeddable: true, title: d.title || '', author: d.author_name || '' };
    } else if (r.status === 401 || r.status === 403) {
      out = { embeddable: false, title: '', author: '' };
    }
  } catch { out = null; }
  if (out) embedCache.set(videoId, out);
  return out;
}
// Busca inteligente de karaokê: entende acento, ordem das palavras e
// erro comum de ortografia. Só devolve karaokê com letra — clipe, áudio
// oficial e música original com vocal nunca viram opção.
function karaokeNormText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' e ').replace(/[^a-z0-9]+/g, ' ').trim();
}
function karaokePhoneticText(value) {
  return karaokeNormText(value)
    .replace(/\bch/g, 'x').replace(/ph/g, 'f').replace(/y/g, 'i')
    .replace(/c(?=[ei])/g, 's').replace(/z/g, 's').replace(/qu/g, 'k')
    .replace(/(.)\1+/g, '$1');
}
function karaokeEditDistance(a, b) {
  const rows = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = rows[0];
    rows[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const old = rows[j];
      rows[j] = Math.min(rows[j] + 1, rows[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = old;
    }
  }
  return rows[b.length];
}
function karaokeFuzzyScore(query, text) {
  const stop = new Set(['a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na']);
  const qTokens = karaokePhoneticText(query).split(' ').filter((t) => t && !stop.has(t));
  const tTokens = karaokePhoneticText(text).split(' ').filter((t) => t && !stop.has(t));
  if (!qTokens.length || !tTokens.length) return 0;
  const scores = qTokens.map((q) => Math.max(...tTokens.map((t) => {
    if (q === t) return 1;
    if (q.length > 3 && (t.startsWith(q) || q.startsWith(t))) return 0.88;
    return 1 - karaokeEditDistance(q, t) / Math.max(q.length, t.length);
  })));
  return scores.reduce((sum, n) => sum + n, 0) / scores.length;
}
function isKaraokeVideo(title, channel) {
  const text = karaokeNormText(`${title || ''} ${channel || ''}`);
  return /\bkaraoke\b|\bkaraok\b|sing king|playback com letra|instrumental com letra/.test(text);
}
function cleanKaraokeTitle(title) {
  return String(title || '')
    .replace(/\s*[\[(][^\])]*(karaok|letra|playback)[^\])]*[\])]\s*/gi, ' ')
    .replace(/\s*[-|–—]\s*(karaok[eê].*|com letra.*)$/i, '')
    .replace(/^\s*karaok[eê]\s*[-:|–—]?\s*/i, '')
    .replace(/\s+/g, ' ').trim().slice(0, 80) || 'Karaokê';
}
function catalogKaraokeMatches(query) {
  return KARAOKE_CATALOG.map((c, catalogIndex) => ({
    ...c,
    catalogIndex,
    score: Math.max(
      karaokeFuzzyScore(query, c.title),
      karaokeFuzzyScore(query, `${c.title} ${c.artist}`) * 0.96,
    ),
  })).sort((a, b) => b.score - a.score || a.catalogIndex - b.catalogIndex);
}
async function youtubeCandidates(searchQuery) {
  let html = '';
  try {
    const r = await fetch('https://www.youtube.com/results?search_query='
      + encodeURIComponent(searchQuery),
      { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
          'Accept-Language': 'pt-BR' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return [];
    html = await r.text();
  } catch { return []; }
  const candidates = [];
  for (const part of html.split('"videoRenderer":{').slice(1, 35)) {
    const videoId = (part.match(/"videoId":"([\w-]{11})"/) || [])[1];
    if (!videoId || candidates.some((c) => c.videoId === videoId)) continue;
    const rawTitle = (part.match(/"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/) || [])[1] || '';
    const rawChannel = (part.match(/"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/) || [])[1] || '';
    let title = rawTitle, channel = rawChannel;
    try { title = JSON.parse('"' + rawTitle + '"'); } catch {}
    try { channel = JSON.parse('"' + rawChannel + '"'); } catch {}
    candidates.push({ videoId, title, channel });
  }
  return candidates;
}
async function youtubeKaraokeCandidates(query) {
  return (await youtubeCandidates(query + ' karaoke com letra'))
    .filter((c) => isKaraokeVideo(c.title, c.channel));
}
// Busca da fila de músicas: música de verdade (clipe/áudio/ao vivo),
// nunca playback de karaokê, e só o que toca incorporado no telão
// (oEmbed conferido antes de oferecer). Playlist de pagode entra como
// sugestão quando o nome bate.
async function searchMusicOptions(query, limit = 6) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { options: [], correctedQuery: '' };
  // Igual ao karaokê: corrige a escrita antes de ir ao YouTube. O nome
  // certo sai das músicas conhecidas (playlist de pagode + catálogo de
  // clássicos, só título/artista — o vídeo oferecido continua sendo
  // música de verdade, nunca o playback de karaokê do catálogo).
  // "xeia de manias", "deixa acontecerr" e "evidensias" viram o nome
  // certo e a busca no YouTube já nasce corrigida.
  const known = [...MUSIC_PLAYLIST, ...KARAOKE_CATALOG]
    .map((m) => ({ title: m.title, artist: m.artist,
      score: Math.max(karaokeFuzzyScore(q, m.title),
        karaokeFuzzyScore(q, `${m.title} ${m.artist}`) * 0.96) }))
    .sort((a, b) => b.score - a.score);
  const bestKnown = known[0];
  const correctedQuery = bestKnown && bestKnown.score >= 0.62
    ? `${bestKnown.title} ${bestKnown.artist}` : '';
  const searchQuery = correctedQuery || q;
  const options = [];
  const seen = new Set();
  MUSIC_PLAYLIST.forEach((m, playlistIndex) => {
    const score = Math.max(karaokeFuzzyScore(q, m.title),
      karaokeFuzzyScore(q, `${m.title} ${m.artist}`) * 0.96);
    if (score >= 0.62 && !seen.has(m.videoId)) {
      seen.add(m.videoId);
      options.push({ videoId: m.videoId, title: m.title, artist: m.artist,
        channel: m.channel, playlistIndex, source: 'playlist', embeddable: true, score });
    }
  });
  options.sort((a, b) => b.score - a.score);
  let candidates = (await youtubeCandidates(searchQuery))
    .filter((c) => !isKaraokeVideo(c.title, c.channel))
    .map((c) => ({ ...c, score: Math.max(karaokeFuzzyScore(searchQuery, c.title),
      karaokeFuzzyScore(q, c.title) * 0.96) }))
    .filter((c) => c.score >= 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  // Corrigida não achou nada tocável: tenta o texto como foi escrito.
  if (!candidates.length && correctedQuery) {
    candidates = (await youtubeCandidates(q))
      .filter((c) => !isKaraokeVideo(c.title, c.channel))
      .map((c) => ({ ...c, score: karaokeFuzzyScore(q, c.title) }))
      .filter((c) => c.score >= 0.3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);
  }
  const checked = await Promise.all(candidates.map(async (c) => ({ ...c, oembed: await youtubeOembed(c.videoId) })));
  for (const c of checked) {
    if (options.length >= limit) break;
    if (!c.oembed?.embeddable || seen.has(c.videoId)) continue;
    if (isKaraokeVideo(c.oembed.title || c.title, c.oembed.author || c.channel)) continue;
    seen.add(c.videoId);
    options.push({ videoId: c.videoId,
      title: String(c.oembed.title || c.title).replace(/\s+/g, ' ').trim().slice(0, 80),
      artist: '', channel: c.oembed.author || c.channel || '',
      playlistIndex: null, source: 'youtube', embeddable: true });
  }
  return { options: options.slice(0, limit).map(({ score, ...o }) => o), correctedQuery };
}
async function searchKaraokeOptions(query, limit = 6) {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return { options: [], suggestions: [], correctedQuery: '' };
  const catalogMatches = catalogKaraokeMatches(q);
  const bestCatalog = catalogMatches[0];
  const correctedQuery = bestCatalog && bestCatalog.score >= 0.62
    ? `${bestCatalog.title} ${bestCatalog.artist}` : '';
  const searchQuery = correctedQuery || q;
  const options = [];
  const seen = new Set();
  for (const c of catalogMatches.filter((x) => x.score >= 0.62)) {
    if (seen.has(c.videoId)) continue;
    seen.add(c.videoId);
    options.push({
      videoId: c.videoId, title: c.title, artist: c.artist, channel: c.channel,
      catalogIndex: c.catalogIndex, source: 'catalogo', kind: 'karaoke-com-letra', embeddable: true,
    });
  }
  const candidates = (await youtubeKaraokeCandidates(searchQuery))
    .map((c) => ({ ...c, score: karaokeFuzzyScore(searchQuery, cleanKaraokeTitle(c.title)) }))
    .filter((c) => c.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 14);
  const checked = await Promise.all(candidates.map(async (c) => {
    const o = await youtubeOembed(c.videoId);
    return { ...c, oembed: o };
  }));
  for (const c of checked) {
    if (options.length >= limit) break;
    if (!c.oembed?.embeddable || seen.has(c.videoId)) continue;
    const title = cleanKaraokeTitle(c.oembed.title || c.title);
    const channel = c.oembed.author || c.channel || '';
    if (!isKaraokeVideo(c.oembed.title || c.title, channel)) continue;
    seen.add(c.videoId);
    options.push({
      videoId: c.videoId, title, artist: '', channel,
      catalogIndex: null, source: 'youtube', kind: 'karaoke-com-letra', embeddable: true,
    });
  }
  const suggestions = catalogMatches
    .filter((c) => c.score >= 0.38 && !options.some((o) => o.videoId === c.videoId))
    .slice(0, 4)
    .map((c) => ({
      videoId: c.videoId, title: c.title, artist: c.artist, channel: c.channel,
      catalogIndex: c.catalogIndex, source: 'catalogo', kind: 'karaoke-com-letra', embeddable: true,
    }));
  return { options: options.slice(0, limit), suggestions, correctedQuery };
}
async function searchKaraokeVideo(query) {
  const { options } = await searchKaraokeOptions(query, 1);
  return options[0] ? { ...options[0], embeddable: true } : null;
}

const START_BALANCE = 100;
// Furar fila do karaokê: 40 delfins (25/12/2026, pedido do Daniel;
// era 30). Pedir música é grátis; delfins novos só por missão secreta.
const SKIP_QUEUE_PRICE = 40;
function ensureEconomyShapes() {
  if (!state.economy || typeof state.economy !== 'object') state.economy = { enabled: true, showRanking: false };
  state.economy.enabled = state.economy.enabled !== false;
  state.economy.showRanking = !!state.economy.showRanking;
  if (!state.wallets || typeof state.wallets !== 'object') state.wallets = {};
  if (!state.shop || typeof state.shop !== 'object') state.shop = { items: [], seeded: [] };
  if (!Array.isArray(state.shop.items)) state.shop.items = [];
  if (!Array.isArray(state.shop.seeded)) state.shop.seeded = [];
  if (state.auction !== null && typeof state.auction !== 'object') state.auction = null;
  if (!Array.isArray(state.auctionItems)) state.auctionItems = [];
  if (!state.karaoke || typeof state.karaoke !== 'object') state.karaoke = { queue: [], current: null, history: [], skipUsed: {} };
  if (!Array.isArray(state.karaoke.queue)) state.karaoke.queue = [];
  if (!Array.isArray(state.karaoke.history)) state.karaoke.history = [];
  if (!state.karaoke.skipUsed || typeof state.karaoke.skipUsed !== 'object') state.karaoke.skipUsed = {};
  // Daniel mandou zerar a fila do karaokê em 25/12/2026, com a festa
  // rolando: na primeira subida desta versão a fila de espera zera uma
  // única vez (flag persistida; restart não zera de novo). Música
  // tocando/votação (current) não é cortada.
  if (!state.karaokeQueueZeroed20261225) {
    state.karaoke.queue = [];
    state.karaokeQueueZeroed20261225 = true;
  }
  if (state.karaoke.current !== null && typeof state.karaoke.current !== 'object') state.karaoke.current = null;
  // Pedido antigo do catálogo (sem vídeo gravado) ganha o karaokê verificado.
  for (const q of state.karaoke.queue) if (!q.videoId) q.videoId = catalogVideoFor(q.title, q.artist);
  if (state.karaoke.current && !state.karaoke.current.videoId) {
    state.karaoke.current.videoId = catalogVideoFor(state.karaoke.current.title, state.karaoke.current.artist);
  }
}
const economyOn = () => { ensureEconomyShapes(); return state.economy.enabled; };
// Carteira nasce com 100 delfins (adulto e criança igual), uma vez só:
// no join e lazily em qualquer operação de quem entrou antes da economia.
function ensureWallet(personOrId) {
  ensureEconomyShapes();
  const person = typeof personOrId === 'string' ? personById(personOrId) : personOrId;
  if (!person) return null;
  if (!state.wallets[person.id]) {
    state.wallets[person.id] = {
      balance: START_BALANCE, cents: 0,
      entries: [{ id: id(), at: Date.now(), delta: START_BALANCE, reason: 'Saldo inicial da festa' }],
    };
  }
  return state.wallets[person.id];
}
// Saldo efetivo sem criar carteira (ranking/resumo do anfitrião não
// criam carteira de quem ainda não entrou de verdade, ex.: Dom).
function effectiveBalance(personId) {
  ensureEconomyShapes();
  const w = state.wallets[personId];
  return w ? Math.max(0, Math.trunc(Number(w.balance) || 0)) : START_BALANCE;
}
function pushEntry(wallet, delta, reason, other) {
  wallet.entries.unshift({
    id: id(), at: Date.now(), delta, reason,
    ...(other ? { otherId: other.id, otherName: other.name } : {}),
  });
  wallet.entries = wallet.entries.slice(0, 50);
}
// Centavos de delfin (karaokê): fração acumula na carteira e a cada
// 100 centavos vira 1 delfin inteiro. Saldo inteiro nunca quebra.
function creditCents(personId, cents, reason) {
  cents = Math.round(Number(cents) || 0);
  const wallet = ensureWallet(personId);
  if (!wallet || cents <= 0) return wallet;
  wallet.cents = (Math.trunc(Number(wallet.cents) || 0) + cents);
  const whole = Math.floor(wallet.cents / 100);
  if (whole > 0) { wallet.cents -= whole * 100; wallet.balance += whole; }
  wallet.entries.unshift({ id: id(), at: Date.now(), delta: whole, centsDelta: cents, reason });
  wallet.entries = wallet.entries.slice(0, 50);
  return wallet;
}
function credit(personId, amount, reason, other) {
  amount = Math.trunc(Number(amount) || 0);
  const wallet = ensureWallet(personId);
  if (!wallet || amount <= 0) return wallet;
  wallet.balance += amount;
  pushEntry(wallet, amount, reason, other);
  return wallet;
}
// Bônus surpresa do anfitrião (25/12/2026, festa rolando): Daniel
// pediu "aumenta entre 40 e 70 aleatoriamente entre os participantes
// individualmente" — cada pessoa dentro do app sorteia um inteiro de
// 40 a 70 delfins, creditado uma única vez com origem no extrato. O
// registro em state.surpriseBonus20261225 é a trava de idempotência:
// restart/deploy/reset não credita de novo, e quem entrar depois não
// recebe retroativo. Retorna true se aplicou agora (persistir).
function applySurpriseBonus20261225() {
  if (state.surpriseBonus20261225) return false;
  const awards = [];
  for (const person of state.people || []) {
    const amount = crypto.randomInt(40, 71); // 40..70 inclusive
    credit(person.id, amount, 'Bônus surpresa do anfitrião');
    awards.push({ personId: person.id, rosterId: person.rosterId || null,
      name: person.name, amount });
  }
  state.surpriseBonus20261225 = {
    at: Date.now(),
    total: awards.reduce((sum, a) => sum + a.amount, 0),
    awards,
  };
  return true;
}
// Segundo bônus surpresa (25/12/2026, festa rolando): Daniel pediu
// "entre 200 a 270 delfins pra todos" — cada pessoa dentro do app
// sorteia um inteiro de 200 a 270 delfins, creditado uma única vez
// com origem no extrato, separado do bônus de 40–70. O registro em
// state.surpriseBonus2_20261225 é a trava: restart/deploy não
// credita de novo e quem entrar depois não recebe retroativo.
function applySurpriseBonus2_20261225() {
  if (state.surpriseBonus2_20261225) return false;
  const awards = [];
  for (const person of state.people || []) {
    const amount = crypto.randomInt(200, 271); // 200..270 inclusive
    credit(person.id, amount, 'Bônus surpresa do anfitrião');
    awards.push({ personId: person.id, rosterId: person.rosterId || null,
      name: person.name, amount });
  }
  state.surpriseBonus2_20261225 = {
    at: Date.now(),
    total: awards.reduce((sum, a) => sum + a.amount, 0),
    awards,
  };
  return true;
}
// Nunca saldo negativo: sem saldo, retorna false e nada muda.
// Boas-vindas: confirmar o prato da ceia (+10) e ver o tour até o fim
// (+10), uma vez só por pessoa. A chave é o rosterId (ou nome, fora da
// lista) e sobrevive a liberar/trocar de pessoa: sair e voltar não
// farmar delfins. Nova festa zera junto com o resto.
function onboardingKey(person) {
  return person.rosterId || ('nome:' + String(person.name || '').trim().toLowerCase());
}
function onboardingRecord(person) {
  if (!state.onboardingRewards || typeof state.onboardingRewards !== 'object') state.onboardingRewards = {};
  const key = onboardingKey(person);
  if (!state.onboardingRewards[key]) state.onboardingRewards[key] = {};
  return state.onboardingRewards[key];
}
function myPresetDishes(person) {
  return (state.dishes || []).filter((d) =>
    (person.rosterId && Array.isArray(d.rosterIds) && d.rosterIds.includes(person.rosterId)) ||
    d.confirmedBy === person.id ||
    String(d.who || '').trim().toLowerCase() === String(person.name || '').trim().toLowerCase());
}
function debit(personId, amount, reason, other) {
  amount = Math.trunc(Number(amount) || 0);
  const wallet = ensureWallet(personId);
  if (!wallet || amount <= 0 || wallet.balance < amount) return false;
  wallet.balance -= amount;
  pushEntry(wallet, -amount, reason, other);
  return wallet;
}
const isIntIn = (v, min, max) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;
// Extrai o videoId de link do YouTube (watch, youtu.be, shorts, embed,
// live) ou aceita o próprio id. Qualquer outra coisa: null.
function extractVideoId(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtube\.com\/(?:watch\?[^#]*\bv=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/);
  return m ? m[1] : null;
}
const KARAOKE_VOTING_MS = 30000; // 30s para votar, contagem no telão e no celular
function karaokeEligibleVoters(cur) {
  return state.people.filter((x) => x.present && x.id !== cur.personId).length;
}
function openKaraokeVoting(cur) {
  cur.status = 'voting';
  cur.votingStartedAt = Date.now();
  cur.votingEndsAt = cur.votingStartedAt + KARAOKE_VOTING_MS;
  cur.eligibleVoters = karaokeEligibleVoters(cur);
  pushToAll({ title: 'Delfesta: hora de votar ⭐', body: `Nota de 0 a 5 para ${cur.personName}`, url: '/' }).catch(() => {});
}
// Fecha sozinha: tempo esgotado ou maioria dos presentes já votou.
function maybeAutoCloseKaraokeVoting() {
  const cur = state.karaoke && state.karaoke.current;
  if (!cur || cur.status !== 'voting') return null;
  const votes = Object.keys(cur.votes || {}).length;
  const eligible = Number(cur.eligibleVoters) || 0;
  const majority = eligible > 0 && votes > eligible / 2;
  const expired = cur.votingEndsAt && Date.now() >= cur.votingEndsAt;
  if (!majority && !expired) return null;
  const result = closeKaraokeVoting();
  if (result) save();
  return result;
}
// Fecha a votação do karaokê: nota média de 0 a 5; cantor ganha a média
// × 5 centavos de delfin (5,0 = 25 centavos), fração na carteira.
function closeKaraokeVoting() {
  ensureEconomyShapes();
  const cur = state.karaoke.current;
  if (!cur || cur.status !== 'voting') return null;
  const stars = Object.values(cur.votes || {});
  const avg = stars.length ? Math.round((stars.reduce((a, b) => a + b, 0) / stars.length) * 10) / 10 : 0;
  // Delfins novos só por missão secreta (Daniel, 25/12/2026): cantar
  // não credita mais centavos. Nota e votação seguem valendo.
  const singerEarnedCents = 0;
  const result = { avg, votes: stars.length, singerEarned: 0, singerEarnedCents };
  state.karaoke.history.unshift({ ...cur, status: 'done', result, finishedAt: Date.now() });
  state.karaoke.history = state.karaoke.history.slice(0, 20);
  state.karaoke.current = null;
  feed(stars.length
    ? `🎤 ${cur.personName} tirou ${String(avg).replace('.', ',')}★ no karaokê (${stars.length} voto${stars.length === 1 ? '' : 's'})!`
    : `🎤 ${cur.personName} cantou "${cur.title}" no karaokê!`, 'public', cur.personId);
  return result;
}

// ---------- leilão aberto ao vivo ----------
// Foto do item: dataURL comprimida no celular do anfitrião, guardada no
// estado (Supabase) mas NUNCA no polling de 1s — sai por rota própria
// com cache, então 24 celulares não baixam a foto a cada segundo.
const AUCTION_PHOTO_MAX = 280000; // ~210 KB binários, teto por item
function validAuctionPhoto(photo) {
  return typeof photo === 'string' && photo.length <= AUCTION_PHOTO_MAX &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo);
}
function auctionPhotoUrl(item) {
  return item && item.photo ? `/api/auction-photo/${item.id}?v=${item.photoVersion || 1}` : null;
}
function auctionItemById(itemId) {
  ensureEconomyShapes();
  return state.auctionItems.find((i) => i.id === itemId) || null;
}
// Migração do leilão cego antigo: bids objeto -> lista; closed -> sold.
function normalizeAuction() {
  ensureEconomyShapes();
  state.auctionItems = state.auctionItems.filter((i) => i && i.id && i.name).map((i) => ({
    id: i.id, name: String(i.name).slice(0, 80),
    joke: String(i.joke || '').slice(0, 200),
    photo: validAuctionPhoto(i.photo) ? i.photo : null,
    photoVersion: Math.max(1, Math.trunc(Number(i.photoVersion) || 1)),
    minPrice: Math.max(1, Math.trunc(Number(i.minPrice) || 10)),
    status: ['waiting', 'live', 'sold'].includes(i.status) ? i.status : 'waiting',
    soldTo: i.soldTo || null, soldFor: i.soldFor || null,
    createdAt: i.createdAt || Date.now(),
  }));
  const a = state.auction;
  if (!a || !a.item || !['open', 'closed', 'sold', 'cancelled'].includes(a.status)) {
    state.auction = null;
    for (const i of state.auctionItems) if (i.status === 'live') i.status = 'waiting';
    return;
  }
  if (a.bids && !Array.isArray(a.bids)) {
    a.bids = Object.entries(a.bids).map(([personId, b]) => ({
      personId, personName: personById(personId)?.name || '?',
      amount: Math.trunc(Number(b.amount) || 0), at: b.at || 0, seq: b.seq || 0,
    })).sort((x, y) => x.seq - y.seq || x.at - y.at);
  }
  if (!Array.isArray(a.bids)) a.bids = [];
  if (a.status === 'closed') a.status = a.result ? 'sold' : 'cancelled';
  a.joke = String(a.joke || '').slice(0, 200);
  a.minPrice = Math.max(1, Math.trunc(Number(a.minPrice) || 10));
  a.seq = Math.max(Number(a.seq) || 0, ...a.bids.map((b) => b.seq || 0), 0);
}
function auctionLeader(a) {
  if (!a || !a.bids.length) return null;
  return a.bids.reduce((top, b) => (b.amount > top.amount ? b : top), a.bids[0]);
}
function auctionView(me) {
  const a = state.auction;
  if (!a) return null;
  const item = a.itemId ? auctionItemById(a.itemId) : null;
  const leader = auctionLeader(a);
  const myBids = me ? a.bids.filter((b) => b.personId === me.id) : [];
  return {
    id: a.id, itemId: a.itemId || null, item: a.item, joke: a.joke || '',
    photoUrl: auctionPhotoUrl(item), minPrice: a.minPrice, status: a.status,
    bidCount: a.bids.length,
    currentBid: leader ? leader.amount : null,
    leaderId: leader ? leader.personId : null,
    leaderName: leader ? leader.personName : null,
    nextBid: leader ? leader.amount + 1 : a.minPrice,
    myBid: myBids.length ? Math.max(...myBids.map((b) => b.amount)) : null,
    iAmLeader: !!(me && leader && leader.personId === me.id),
    bids: a.bids.slice(-30).map((b) => {
      const idx = a.bids.indexOf(b);
      const prev = idx > 0 ? a.bids[idx - 1].amount : a.minPrice;
      return {
        personId: b.personId, personName: b.personName, amount: b.amount, at: b.at, seq: b.seq,
        delta: Number(b.delta) || Math.max(0, b.amount - prev),
      };
    }),
    lastBid: a.bids.length ? (() => { const b = a.bids[a.bids.length - 1];
      const prev = a.bids.length > 1 ? a.bids[a.bids.length - 2].amount : a.minPrice;
      return { personId: b.personId, personName: b.personName, amount: b.amount,
        delta: Number(b.delta) || Math.max(0, b.amount - prev), at: b.at, seq: b.seq }; })() : null,
    result: a.status === 'sold' ? (a.result || null) : null,
    openedAt: a.openedAt || null, closedAt: a.closedAt || null,
  };
}
function auctionItemsView() {
  ensureEconomyShapes();
  return state.auctionItems.map((i) => ({
    id: i.id, name: i.name, joke: i.joke, photoUrl: auctionPhotoUrl(i),
    minPrice: i.minPrice, status: i.status, soldTo: i.soldTo, soldFor: i.soldFor,
  }));
}
function startAuction(item) {
  if (state.auction && state.auction.status === 'open') {
    return { error: 'Já tem um leilão rolando. Venda ou cancele antes de abrir outro.' };
  }
  item.status = 'live';
  state.auction = {
    id: id(), itemId: item.id, item: item.name, joke: item.joke || '',
    minPrice: item.minPrice, status: 'open', bids: [], seq: 0,
    result: null, openedAt: Date.now(), closedAt: null,
  };
  feed(`🔨 Leilão aberto: "${item.name}" — lances a partir de ${item.minPrice} delfins, no celular!`);
  return { auction: auctionView(null) };
}
// VENDIDO: debita o valor inteiro do maior lance, só do vencedor.
// Sem lance, não fecha. Se o líder ficou sem saldo desde o lance,
// aquele lance é anulado e o leilão segue com o próximo maior.
function sellAuction() {
  const a = state.auction;
  if (!a || a.status !== 'open') return { error: 'Nenhum leilão aberto para vender.' };
  let leader = auctionLeader(a);
  if (!leader) return { error: 'Nenhum lance ainda — vendido não fecha sem lance. Cancele ou espere a família ofertar.' };
  const annulled = [];
  while (leader && effectiveBalance(leader.personId) < leader.amount) {
    annulled.push(leader);
    a.bids = a.bids.filter((b) => b.seq !== leader.seq);
    feed(`🔨 Lance de ${leader.personName} (${leader.amount} delfins) anulado: saldo insuficiente na hora de pagar.`);
    leader = auctionLeader(a);
  }
  if (!leader) return { annulled: annulled.length, auction: auctionView(null),
    warning: 'Todos os lances foram anulados por saldo insuficiente. Leilão segue aberto, sem lance.' };
  const person = personById(leader.personId);
  if (!person || !debit(leader.personId, leader.amount, `Leilão: comprou ${a.item}`)) {
    return { error: 'Não consegui debitar o vencedor agora. Tente de novo.' };
  }
  a.status = 'sold';
  a.closedAt = Date.now();
  a.result = { winnerId: person.id, winnerName: person.name, paid: leader.amount };
  const item = a.itemId ? auctionItemById(a.itemId) : null;
  if (item) { item.status = 'sold'; item.soldTo = person.name; item.soldFor = leader.amount; }
  feed(`🔨 VENDIDO! ${person.name} levou "${a.item}" por ${leader.amount} delfins!`, 'public', person.id);
  return { result: a.result, annulled: annulled.length, auction: auctionView(null) };
}
function cancelAuction() {
  const a = state.auction;
  if (!a || a.status !== 'open') return { error: 'Nenhum leilão aberto para cancelar.' };
  a.status = 'cancelled';
  a.closedAt = Date.now();
  const item = a.itemId ? auctionItemById(a.itemId) : null;
  if (item && item.status === 'live') item.status = 'waiting';
  feed(`🔨 Leilão de "${a.item}" cancelado — ninguém pagou nada.`);
  return { auction: auctionView(null) };
}

// Estatísticas agregadas para a dashboard do telão (23/12/2026).
// Só números da festa inteira: nenhum saldo individual (ranking segue
// dependendo do anfitrião ligar), nenhum lance de leilão, nenhuma
// missão secreta. Ganhos/gastos vêm dos extratos guardados (teto de
// 50 lançamentos por carteira) — é o histórico que o estado tem.
function partyStats() {
  ensureEconomyShapes();
  const s = state;
  let earned = 0, spent = 0, transfers = 0, transferVolume = 0;
  for (const p of s.people) {
    const w = s.wallets[p.id];
    if (!w) continue;
    for (const e of w.entries || []) {
      const reason = String(e.reason || '');
      const delta = Math.trunc(Number(e.delta) || 0);
      if (/^Pix da festa para /.test(reason) && delta < 0) { transfers += 1; transferVolume += -delta; }
      else if (/^Pix da festa de /.test(reason)) { /* entrada de transferência: não é ganho novo */ }
      else if (reason === 'Saldo inicial da festa') { /* ponto de partida, não é ganho */ }
      else if (delta > 0) earned += delta;
      else if (delta < 0) spent += -delta;
    }
  }
  const sung = (s.karaoke.history || []).filter((h) => h.result);
  const sungVotes = sung.reduce((a, h) => a + (Number(h.result.votes) || 0), 0);
  const sungAvg = sung.length
    ? Math.round((sung.reduce((a, h) => a + (Number(h.result.avg) || 0), 0) / sung.length) * 10) / 10 : 0;
  const waveResults = s.missionWave && s.missionWave.revealedAt
    ? Object.values(s.missionWave.assignments || {}).filter((a) => a.role === 'missao') : [];
  return {
    present: s.people.filter((p) => p.present).length,
    expected: housesView().reduce((a, h) => a + h.total, 0),
    delfins: {
      circulation: s.people.reduce((a, p) => a + effectiveBalance(p.id), 0),
      earned, spent, transfers, transferVolume,
    },
    quiz: {
      rounds: s.rounds.length,
      answers: s.rounds.reduce((a, r) => a + Object.keys(r.answers || {}).length, 0),
    },
    polls: {
      count: s.polls.length,
      votes: s.polls.reduce((a, p) => a + Object.keys(p.votes || {}).length, 0),
    },
    missions: {
      total: s.missions.length + waveResults.length,
      done: s.missions.filter((m) => m.done).length + waveResults.filter((a) => a.done).length,
      waveActive: !!(s.missionWave && !s.missionWave.revealedAt),
    },
    karaoke: {
      queued: s.karaoke.queue.length,
      sung: sung.length, avg: sungAvg, votes: sungVotes,
      best: sung.length ? sung.slice().sort((a, b) => (b.result.avg || 0) - (a.result.avg || 0))
        .slice(0, 3).map((h) => ({ personName: h.personName, title: h.title, avg: h.result.avg, votes: h.result.votes })) : [],
    },
    shop: { items: s.shop.items.filter((i) => i.active).length },
    music: {
      queued: (s.music?.queue || []).length,
      playing: s.music?.current ? s.music.current.title : null,
    },
    auction: s.auction ? (() => {
      const leader = auctionLeader(s.auction);
      return {
        item: s.auction.item, status: s.auction.status,
        bidCount: (s.auction.bids || []).length,
        currentBid: leader ? leader.amount : null,
        leaderName: leader ? leader.personName : null,
        result: s.auction.status === 'sold' ? (s.auction.result || null) : null,
      };
    })() : null,
    dishes: {
      total: (s.dishes || []).length,
      arrived: (s.dishes || []).filter((d) => d.arrived).length,
    },
    bugiganga: {
      gifts: s.bugiganga.gifts.length,
      opened: s.bugiganga.gifts.filter((g) => g.opened).length,
      steals: s.bugiganga.gifts.reduce((a, g) => a + (Number(g.steals) || 0), 0),
    },
  };
}

// ---------- avatar (DiceBear local) + contribuição declarada ----------
// DiceBear (github.com/dicebear/dicebear): código MIT, estilos de
// design CC0 (Lorelei, Notionists, Open Peeps, Pixel Art). Geração no
// próprio servidor — nenhum nome da família sai para API de terceiro.
// Licenças registradas em THIRD-PARTY-LICENSES.md.
const AVATAR_STYLES = {
  lorelei: '@dicebear/lorelei',
  notionists: '@dicebear/notionists',
  openPeeps: '@dicebear/open-peeps',
  pixelArt: '@dicebear/pixel-art',
};
const AVATAR_PHOTO_MAX = 200000; // dataURL comprimida no aparelho (~150 KB)
const FAMILY_PHOTO_MAX = 420000;
function validFamilyPhoto(photo) {
  return typeof photo === 'string' && photo.length <= FAMILY_PHOTO_MAX &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo);
}
// Semente única das fotos enviadas pelo Daniel em 23/12/2026: o token
// em si não mora no código (só o hash); depois da carga o endpoint
// morre para sempre. Gestão depois é só pelo painel do anfitrião.
const FAMILY_SEED_HASH = '46433516f22eddb9ef51c5e0ac79ba5e6ea494b3672a809fe803d1505b06d533';
function validAvatarPhoto(photo) {
  return typeof photo === 'string' && photo.length <= AVATAR_PHOTO_MAX &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo);
}
const avatarKey = (person) => person.rosterId || person.id;
function avatarOf(person) {
  if (!person || !state.avatars) return null;
  return state.avatars[avatarKey(person)] || null;
}
function avatarView(person) {
  const a = avatarOf(person);
  if (!a) return null;
  return { kind: a.kind, style: a.style || null, seed: a.seed || null, bg: a.bg || null,
    version: a.version || 1, url: `/api/avatar/${person.id}?v=${a.version || 1}` };
}
let dicebearModules = null;
async function renderAvatarSvg(style, seed, bg) {
  if (!dicebearModules) {
    const [core, lorelei, notionists, openPeeps, pixelArt] = await Promise.all([
      import('@dicebear/core'), import('@dicebear/lorelei'), import('@dicebear/notionists'),
      import('@dicebear/open-peeps'), import('@dicebear/pixel-art'),
    ]);
    dicebearModules = { core, styles: { lorelei, notionists, openPeeps, pixelArt } };
  }
  const styleMod = dicebearModules.styles[style] || dicebearModules.styles.lorelei;
  return dicebearModules.core.createAvatar(styleMod, {
    seed: String(seed || 'delfesta').slice(0, 60),
    backgroundColor: [/^[0-9a-f]{6}$/i.test(String(bg || '')) ? String(bg).toLowerCase() : 'b6e3f4'],
    size: 256,
  }).toString();
}
// Contribuição voluntária declarada (sugestão R$ 5–20, aceita mais) para os presentes do
// leilão/lojinha. O app só registra a declaração e soma o total —
// nenhum pagamento, QR ou chave passa por aqui.
function contributionsView() {
  const list = Object.values(state.contributions || {})
    .filter((c) => c && Number(c.amount) >= 5)
    .sort((a, b) => (a.at || 0) - (b.at || 0))
    .map((c) => {
      const person = c.personId ? personById(c.personId) : null;
      return { personId: c.personId || null, rosterId: c.rosterId || null,
        name: person ? person.name : c.name, amount: c.amount, at: c.at || null,
        avatar: person ? avatarView(person) : null };
    });
  return { list, total: Math.round(list.reduce((a, c) => a + Number(c.amount || 0), 0) * 100) / 100,
    count: list.length };
}

// ---------- status de notificação por pessoa (só anfitrião) ----------
// O aparelho reporta a permissão local; a inscrição vinculada
// (Web Push ou token FCM com personId) é a prova de que o aviso tem
// para onde ir. Token FCM sozinho não prova a permissão visual do
// Android, por isso o rótulo é "aparelho Android registrado".
function notificationReportKey(person) { return person.rosterId || person.id; }
function recordNotificationReport(person, status) {
  if (!state.notificationReports || typeof state.notificationReports !== 'object') state.notificationReports = {};
  const channel = status === 'apk' ? 'android' : status === 'ios-install' ? 'ios' : 'web';
  state.notificationReports[notificationReportKey(person)] = {
    personId: person.id, rosterId: person.rosterId || null, status, channel, at: Date.now(),
  };
}
function notificationStatusView() {
  const subs = state.push?.subscriptions || [];
  const fcm = state.push?.fcmTokens || [];
  const people = (state.people || []).map((person) => {
    const web = subs.filter((x) => x.personId === person.id);
    const android = fcm.filter((x) => x.personId === person.id);
    const report = (state.notificationReports || {})[notificationReportKey(person)] || null;
    const channels = [...(web.length ? ['web'] : []), ...(android.length ? ['android'] : [])];
    const devices = web.length + android.length;
    const stamps = [...web, ...android].map((x) => Number(x.at) || 0);
    if (report?.at) stamps.push(Number(report.at) || 0);
    const updatedAt = Math.max(0, ...stamps) || null;
    let status, detail;
    if (devices > 0) {
      status = 'active';
      detail = web.length && android.length ? 'Ativada no navegador e aparelho Android registrado'
        : android.length ? 'Aparelho Android registrado (APK)'
        : 'Ativada neste aparelho';
    } else if (!report) {
      status = 'unknown'; detail = 'Sem informação — ainda não abriu depois desta versão ou não reportou';
    } else if (report.status === 'denied') {
      status = 'denied'; detail = 'Permissão negada/bloqueada no aparelho';
    } else if (report.status === 'ios-install') {
      status = 'ios-install'; detail = 'iPhone: precisa adicionar à tela inicial e ativar por lá';
    } else if (report.status === 'unsupported') {
      status = 'unsupported'; detail = 'Aparelho/navegador não suporta notificação aqui';
    } else if (report.status === 'granted') {
      status = 'pending'; detail = 'Permissão concedida, mas a inscrição ainda não chegou';
    } else if (report.status === 'apk') {
      status = 'pending'; detail = 'Abriu pelo APK, mas o aparelho Android ainda não registrou';
    } else {
      status = 'pending'; detail = 'Ainda não ativou';
    }
    return {
      personId: person.id, rosterId: person.rosterId || null, name: person.name,
      house: person.house || null, present: !!person.present,
      status, detail, channels, devices, updatedAt,
      reportedStatus: report ? report.status : null,
    };
  }).sort((a, b) => (a.house || 99) - (b.house || 99) || a.name.localeCompare(b.name, 'pt-BR'));
  const count = (st) => people.filter((x) => x.status === st).length;
  return {
    total: people.length,
    active: count('active'),
    web: people.filter((x) => x.channels.includes('web')).length,
    android: people.filter((x) => x.channels.includes('android')).length,
    denied: count('denied'), pending: count('pending'),
    iosInstall: count('ios-install'), unsupported: count('unsupported'),
    unknown: count('unknown'),
    devices: subs.length + fcm.length,
    people,
  };
}

function prepartyMissionView(m) {
  if (!m) return null;
  const person = m.personId ? personById(m.personId) : null;
  return {
    personId: m.personId || null, rosterId: m.rosterId || null,
    name: person ? person.name : m.name, house: person ? (person.house || null) : (m.house || null),
    song: m.song, lateRosterId: m.lateRosterId, lateName: m.lateName, story: m.story,
    at: m.at || null, updatedAt: m.updatedAt || null,
  };
}
function prepartyMissionsView() {
  return Object.values(state.prepartyMissions || {})
    .map(prepartyMissionView).filter(Boolean)
    .sort((a, b) => (a.house || 99) - (b.house || 99) || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- visibilidade por papel ----------
function publicState(role, personId) {
  const s = state;
  const me = personId ? personById(personId) : null;
  const out = {
    version: Number(s.stateVersion) || 0,
    appVersion: APP_VERSION, apkTelao: APK_TELAO,
    appLocked: !!s.appLocked,
    contributions: contributionsView(),
    familyPhotos: (role === 'participant' || role === 'host')
      ? (s.familyPhotos || []).map((f) => f.id) : [],
    party: s.party ? { name: s.party.name, phase: s.party.phase, code: role === 'host' ? s.party.code : undefined, joinCode: role === 'telao' ? s.party.code : undefined } : null,
    people: s.people.map((p) => ({
      id: p.id, name: p.name, type: p.type, present: p.present,
      rosterId: p.rosterId || null, house: p.house || null, note: p.note || null, role: p.role || null,
      avatar: avatarView(p),
      ...(role === 'host' ? { preRegistered: p.preRegistered, missionDone: p.missionDone, appUnlocked: personAppUnlocked(p) } : {}),
    })),
    // Telão/participante: só a contagem de presentes por casa (sem lista
    // de quem falta, sem nada privado). Anfitrião recebe a lista inteira.
    houses: housesView(),
    teams: {
      drawnAt: s.teams?.drawnAt || null,
      points: s.teams?.points || { vermelho: 0, verde: 0 },
      members: {
        vermelho: s.people.filter((x) => s.teams?.assignments?.[x.id] === 'vermelho').map((x) => x.name),
        verde: s.people.filter((x) => s.teams?.assignments?.[x.id] === 'verde').map((x) => x.name),
      },
    },
    dishes: (s.dishes || []).map((d) => ({ id: d.id, who: d.who, dish: d.dish, arrived: !!d.arrived, house: d.house || null, confirmed: !!d.confirmedAt })),
    showCeiaTelao: !!s.showCeiaTelao,
    stats: partyStats(),
    missionWave: s.missionWave ? {
      active: !s.missionWave.revealedAt, revealedAt: s.missionWave.revealedAt || null,
      results: s.missionWave.revealedAt ? Object.entries(s.missionWave.assignments)
        .filter(([, a]) => a.role === 'missao')
        .map(([pid, a]) => ({ name: personById(pid)?.name, text: a.text, done: !!a.done, points: a.points })) : [],
    } : null,
    ...(role === 'host' ? { roster: rosterView(true) } : {}),
    // Opções do palpite da missão pré-festa: só quem entrou (nunca telão).
    ...((role === 'participant' || role === 'host')
      ? { prepartyLateOptions: rosterGuests().map((g) => ({ id: g.id, name: g.name, house: g.house })) } : {}),
    moment: s.moment || null,
    // Motivo de missão secreta nunca sai para telão/participante (inclusive
    // registros antigos já persistidos): vira texto neutro, contagem intacta.
    scoreEntries: s.scoreEntries.slice(0, 30).map((e) =>
      role === 'host' || !SECRET_RE.test(e.reason || '') ? e : { ...e, reason: 'Conquista da festa' }),
    // Feed: evento 'host' e qualquer texto legado de missão secreta só
    // aparecem para o anfitrião autenticado.
    feed: s.feed.filter((f) => role === 'host' || (f.audience !== 'host' && !SECRET_RE.test(f.text || ''))),
    // Alerta de entrada: nome de quem entrou é público na festa —
    // telão e anfitrião mostram "(nome) entrou!"; participante comum
    // também recebe a lista (sem nada privado nela).
    entryAlerts: (s.entryAlerts || []).slice(0, 20),
    // Bônus surpresa 40–70 (25/12/2026): nome e valor sorteado são da
    // brincadeira (saldo de cada um continua privado, só no extrato).
    surpriseBonus: s.surpriseBonus20261225 ? {
      at: s.surpriseBonus20261225.at, total: s.surpriseBonus20261225.total,
      awards: (s.surpriseBonus20261225.awards || [])
        .map((a) => ({ name: a.name, amount: a.amount })),
    } : null,
    // Segundo bônus surpresa 200–270 (25/12/2026): idem, registro próprio.
    surpriseBonus2: s.surpriseBonus2_20261225 ? {
      at: s.surpriseBonus2_20261225.at, total: s.surpriseBonus2_20261225.total,
      awards: (s.surpriseBonus2_20261225.awards || [])
        .map((a) => ({ name: a.name, amount: a.amount })),
    } : null,
    decisionPoll: decisionPollView(me, role),
    polls: (role === 'host' ? s.polls.slice(0, 5) : s.polls.filter((x) => s.moment && s.moment.kind === 'poll' && s.moment.id === x.id)).map((poll) => ({
      id: poll.id, question: poll.question, options: poll.options, status: poll.status,
      counts: poll.options.map((o) => Object.values(poll.votes).filter((v) => v === o.id).length),
      totalVotes: Object.keys(poll.votes).length,
      myVote: me ? poll.votes[me.id] || null : null,
      ...(role === 'host' ? { votes: poll.votes } : {}),
    })),
    rounds: (role === 'host' ? s.rounds.slice(0, 5) : s.rounds.filter((x) => s.moment && s.moment.kind === 'quiz' && s.moment.id === x.id)).map((r) => ({
      id: r.id, type: r.type, title: r.title, question: r.question, options: r.options,
      status: r.status, totalAnswers: Object.keys(r.answers).length, points: r.points,
      scoring: r.scoring || 'perPerson', bankId: r.bankId || null,
      myAnswer: me ? r.answers[me.id] || null : null,
      correctOption: r.status === 'closed' || role === 'host' ? r.correctOption : undefined,
      counts: r.options.map((o) => Object.values(r.answers).filter((v) => v === o.id).length),
      // Acertos por time e vencedor só na revelação (ou pro anfitrião):
      // durante a votação o telão mostra votos, nunca quem está ganhando.
      result: r.status === 'closed' || role === 'host' ? (r.result || null) : null,
    })),
    // Banco de perguntas prontas: só o anfitrião recebe (tem gabarito).
    ...(role === 'host' ? { quizBank: QUIZ_BANK.map((q) => ({
      id: q.id, category: q.category, level: q.level, question: q.question, options: q.options,
      correctIndex: q.correctIndex, correctLabel: q.options[q.correctIndex],
      used: s.rounds.some((r) => r.bankId === q.id),
    })) } : {}),
    bugiganga: {
      started: s.bugiganga.started,
      gifts: s.bugiganga.gifts.map((g) => ({
        id: g.id, pool: g.pool, broughtBy: g.broughtBy, ownerId: g.ownerId,
        description: g.opened ? g.description : null, opened: g.opened, steals: g.steals,
      })),
      order: s.bugiganga.order, turn: s.bugiganga.turn,
    },
    // Economia Delfins: saldo individual só aparece em me.wallet (o meu)
    // e no resumo do anfitrião. Telão/participante só veem o ranking
    // top 3 se o anfitrião ligar — nunca o saldo de todo mundo.
    economy: (() => {
      ensureEconomyShapes();
      return {
        enabled: s.economy.enabled, showRanking: false,
        // Sem ranking de saldo público (auditoria UX aprovada por Daniel):
        // saldo é de cada um; telão/participante nunca veem o dos outros.
        ranking: [],
      };
    })(),
    shop: {
      items: (role === 'host' ? s.shop.items : s.shop.items.filter((i) => i.active))
        .map((i) => ({ id: i.id, name: i.name, desc: i.desc || '', img: i.img || null, link: i.link || null, price: i.price, stock: i.stock, active: i.active })),
    },
    // Leilão aberto: lances são públicos ao vivo (quem ofertou quanto),
    // foto vai por rota própria com cache, nunca neste polling.
    auction: auctionView(me),
    // Lista de itens (com os próximos presentes) só para o anfitrião:
    // surpresa não vaza para participante nem telão.
    ...(role === 'host' ? { auctionItems: auctionItemsView() } : {}),
    karaokeCatalog: KARAOKE_CATALOG,
    karaoke: {
      queue: s.karaoke.queue.map((q) => ({
        id: q.id, personId: q.personId, personName: q.personName,
        title: q.title, artist: q.artist || '', hasVideo: !!q.videoId, embeddable: q.embeddable !== false, skipPaid: !!q.skipPaid,
      })),
      current: s.karaoke.current ? {
        id: s.karaoke.current.id, personId: s.karaoke.current.personId,
        personName: s.karaoke.current.personName, title: s.karaoke.current.title,
        artist: s.karaoke.current.artist || '', videoId: s.karaoke.current.videoId || null, embeddable: s.karaoke.current.embeddable !== false,
        status: s.karaoke.current.status, startedAt: s.karaoke.current.startedAt || null,
        voteCount: Object.keys(s.karaoke.current.votes || {}).length,
        votingEndsAt: s.karaoke.current.votingEndsAt || null,
        eligibleVoters: s.karaoke.current.eligibleVoters || 0,
        myVote: me ? (s.karaoke.current.votes?.[me.id] ?? null) : null,
        result: s.karaoke.current.result || null,
      } : null,
      history: s.karaoke.history.slice(0, 5).map((h) => ({
        personName: h.personName, title: h.title, artist: h.artist || '',
        result: h.result || null, finishedAt: h.finishedAt || null,
      })),
      catalog: KARAOKE_CATALOG,
    },
    // Fila de reprodução de música: pública para participante e telão
    // (o que vai tocar, quem pediu). Sem delfins, sem dado privado.
    music: (() => {
      ensureMusicShapes();
      const view = (q) => ({
        id: q.id, personId: q.personId || null, personName: q.personName,
        title: q.title, artist: q.artist || '', channel: q.channel || '',
        seed: !!q.seed,
      });
      return {
        queue: s.music.queue.map(view),
        current: s.music.current ? {
          ...view(s.music.current),
          videoId: s.music.current.videoId || null,
          startedAt: s.music.current.startedAt || null,
        } : null,
        playlist: MUSIC_PLAYLIST,
        limitPerPerson: MUSIC_LIMIT_PER_PERSON,
        unlimitedNames: ['Alexander'], // sem limite na fila (pedido do Daniel)
      };
    })(),
  };
  if (role === 'host') {
    out.missions = s.missions.map((m) => ({ ...m, personName: personById(m.personId)?.name }));
    out.pendingPoints = s.pendingPoints;
    out.pushSubscribers = (s.push?.subscriptions || []).length + (s.push?.fcmTokens || []).length; // só a contagem
    out.notificationStatus = notificationStatusView(); // nomes/status, sem endpoint/token
    out.prepartyMissions = prepartyMissionsView(); // respostas só do anfitrião
    out.hostUndo = s.hostUndo ? { label: s.hostUndo.label } : null;
    // Resumo de carteiras só para o anfitrião ajustar delfins.
    out.wallets = s.people.map((x) => ({ personId: x.id, name: x.name, balance: effectiveBalance(x.id) }));
  }
  if (me) {
    const wave = s.missionWave && !s.missionWave.revealedAt ? s.missionWave.assignments[me.id] : null;
    const mission = s.missions.find((m) => m.personId === me.id);
    out.me = {
      id: me.id, name: me.name, type: me.type,
      avatar: avatarView(me),
      prelaunch: (() => {
        const rec = (s.onboardingRewards || {})[onboardingKey(me)] || {};
        const contrib = (s.contributions || {})[avatarKey(me)] || null;
        return { avatarDone: !!avatarOf(me), dishDone: !!rec.dishAt,
          contribution: contrib ? contrib.amount : null,
          contributionSeen: !!rec.contributionAt || !!contrib };
      })(),
      rosterId: me.rosterId || null, house: me.house || null, note: me.note || null, role: me.role || null,
      musicUnlimited: musicUnlimitedFor(me),
      appUnlocked: personAppUnlocked(me), appLockedForMe: appLockedFor(me),
      prepartyMission: prepartyMissionView((s.prepartyMissions || {})[onboardingKey(me)] || null),
      notification: (() => {
        const rec = (s.notificationReports || {})[notificationReportKey(me)] || null;
        return rec ? { status: rec.status, channel: rec.channel, at: rec.at } : null;
      })(),
      team: s.teams?.assignments?.[me.id] || null,
      karaokeSkipUsed: !!(s.karaoke.skipUsed && s.karaoke.skipUsed[me.id]),
      mission: wave ? { role: wave.role, text: wave.text || null, done: !!wave.done, claimed: !!wave.claimed, points: wave.points || 10 }
        : mission ? { role: 'missao', text: mission.text, done: mission.done } : null,
      onboarding: (() => {
        const rec = (s.onboardingRewards || {})[onboardingKey(me)] || {};
        return {
          dishDone: !!rec.dishAt, tourDone: !!rec.tourAt,
          myDishIds: myPresetDishes(me).map((d) => d.id),
        };
      })(),
      // Minha carteira: saldo + extrato (20 recentes). Só a minha.
      wallet: (() => {
        const w = ensureWallet(me);
        return { balance: w.balance, cents: Math.trunc(Number(w.cents) || 0), entries: w.entries.slice(0, 20) };
      })(),
    };
  }
  return out;
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  // strict-origin-when-cross-origin: o player do YouTube exige Referer para
  // identificar quem incorpora (sem ele, erro 153 no telão/Fire Stick).
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (['/', '/index.html', '/telao', '/anfitriao', '/sw.js'].includes(req.path)) {
    res.set('Cache-Control', 'no-cache, must-revalidate');
  }
  next();
});
app.use(express.json({ limit: '640kb' })); // foto de item do leilão (comprimida) cabe aqui
// Ícones PNG embutidos (ver icons.js): servidos antes do estático para a
// produção funcionar mesmo sem os arquivos .png no repositório.
const ICONS = require('./icons');
app.get(Object.keys(ICONS), (req, res) => {
  res.type('image/png').set('Cache-Control', 'public, max-age=86400')
    .send(Buffer.from(ICONS[req.path], 'base64'));
});
app.use(express.static(path.join(__dirname, 'public')));

// APK Android assinado (com.delfesta.app) que abre este site em tela cheia.
// O binário vai embutido em base64 em apk.js — mesmo truque dos ícones —
// porque o push para o GitHub é por snapshot de texto, sem binários.
// A chave de assinatura NÃO fica neste repositório.
app.get('/delfesta.apk', (req, res) => {
  let apk;
  try { apk = require('./apk'); } catch { return res.status(404).json({ error: 'APK ainda não publicado.' }); }
  res.type('application/vnd.android.package-archive')
    .set('Content-Disposition', 'attachment; filename="delfesta.apk"')
    .set('Cache-Control', 'no-cache, must-revalidate')
    .send(Buffer.from(apk, 'base64'));
});
// APK do telão (com.delfesta.telao) para Fire Stick/TV: abre direto /telao.
// Bastidor do anfitrião — este link NÃO aparece na tela da família.
app.get('/delfesta-telao.apk', (req, res) => {
  let apk;
  try { apk = require('./apk-telao'); } catch { return res.status(404).json({ error: 'APK do telão ainda não publicado.' }); }
  res.type('application/vnd.android.package-archive')
    .set('Content-Disposition', 'attachment; filename="delfesta-telao.apk"')
    .set('Cache-Control', 'no-cache, must-revalidate')
    .send(Buffer.from(Array.isArray(apk) ? apk.join('') : apk, 'base64'));
});
// Digital Asset Links: prova que o APK com.delfesta.app é deste site,
// para o TWA abrir em tela cheia, sem barra do navegador.
app.get('/.well-known/assetlinks.json', (req, res) => {
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.delfesta.app',
      sha256_cert_fingerprints: ['0B:A7:45:BB:07:6F:DE:B1:FE:B2:A4:83:76:34:8F:13:E5:DD:7F:06:B1:DB:0B:A8:30:58:26:07:28:E2:3B:CA'],
    },
  }]);
});

// Foto do item do leilão: fora do polling, com cache longo (a versão
// na URL muda quando o anfitrião troca a foto).
app.get('/api/auction-photo/:itemId', (req, res) => {
  const item = auctionItemById(String(req.params.itemId || ''));
  if (!item || !item.photo) return res.status(404).json({ error: 'Foto não encontrada.' });
  const m = item.photo.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!m) return res.status(404).json({ error: 'Foto inválida.' });
  res.type(m[1]).set('Cache-Control', 'public, max-age=86400, immutable')
    .send(Buffer.from(m[2], 'base64'));
});

// Avatar da pessoa: foto própria ou SVG DiceBear gerado aqui, fora do
// polling de 1s e com cache (a versão na URL muda ao trocar).
app.get('/api/avatar/:personId', async (req, res) => {
  const person = personById(String(req.params.personId || ''));
  const a = person && avatarOf(person);
  if (!a) return res.status(404).json({ error: 'Sem avatar.' });
  if (a.kind === 'photo' && a.photo) {
    const m = a.photo.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
    if (!m) return res.status(404).json({ error: 'Foto inválida.' });
    return res.type(m[1]).set('Cache-Control', 'public, max-age=86400, immutable')
      .send(Buffer.from(m[2], 'base64'));
  }
  try {
    const svg = await renderAvatarSvg(a.style, a.seed, a.bg);
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400, immutable').send(svg);
  } catch (e) {
    console.error('Erro ao gerar avatar:', e.message);
    res.status(503).json({ error: 'Não consegui gerar o avatar agora.' });
  }
});
// Prévia do criador de avatar: estilo/seed/fundo validados, geração
// local. Seed é escolha da pessoa no aparelho, nunca o nome dela.
app.get('/api/avatar-preview', async (req, res) => {
  const style = AVATAR_STYLES[req.query.style] ? String(req.query.style) : 'lorelei';
  const seed = String(req.query.seed || 'delfesta').slice(0, 60);
  const bg = /^[0-9a-f]{6}$/i.test(String(req.query.bg || '')) ? String(req.query.bg).toLowerCase() : 'b6e3f4';
  try {
    const svg = await renderAvatarSvg(style, seed, bg);
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
  } catch (e) {
    console.error('Erro ao gerar prévia de avatar:', e.message);
    res.status(503).json({ error: 'Não consegui gerar a prévia agora.' });
  }
});

app.get('/healthz', (req, res) => res.json({ ok: true, persistence: persistenceBlocked ? 'blocked' : (pgPool ? 'postgres' : 'file'), version: Number(state.stateVersion) || 0 }));
app.get('/api/status', (req, res) => res.json({ partyExists: !!state.party }));
// Versão do front: o telão (Fire Stick) compara e recarrega sozinho quando
// sai versão nova — sem depender de fechar/abrir o app nem de cache.
const APP_VERSION = '2026-12-25-bonus-200-270';
// APK do telão mais novo publicado: o app instalado compara com a própria
// versão (User-Agent DelfestaTelao/x.y) e oferece "Atualizar app" por dentro.
const APK_TELAO = { versionName: '1.4', versionCode: 5, url: '/delfesta-telao.apk' };
app.get('/api/version', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ version: APP_VERSION, apkTelao: APK_TELAO });
});

function auth(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  return verifyToken(t);
}
function hostCodeVersion() { return Number(state.party?.hostCodeVersion) || 0; }
function requireHost(req, res) {
  const a = auth(req);
  // Token antigo (sem cv) vale enquanto o código nunca foi trocado:
  // a sessão já logada do anfitrião não cai com esta formalização.
  // Depois de uma troca, só token emitido com a versão nova entra.
  if (!a || a.role !== 'host' || (Number(a.cv) || 0) !== hostCodeVersion()) {
    res.status(401).json({ error: 'Sessão de anfitrião inválida. Entre com seu código próprio de anfitrião.' });
    return null;
  }
  return a;
}
function requireParticipant(req, res) {
  const a = auth(req);
  if (!a || a.role !== 'participant' || !personById(a.personId)) {
    res.status(401).json({ error: 'Sessão de participante inválida. Entre de novo com o código da festa.' });
    return null;
  }
  return a;
}

// ---------- notificações push (Web Push / VAPID) ----------
// Chaves: variáveis de ambiente têm prioridade; senão, geradas uma única
// vez e guardadas no estado privado persistido (Supabase). Se a chave
// trocasse, todas as inscrições antigas morreriam — por isso persistência.
const webpush = require('web-push');
function ensurePush() {
  if (!state.push || typeof state.push !== 'object') state.push = { vapid: null, subscriptions: [] };
  if (!Array.isArray(state.push.subscriptions)) state.push.subscriptions = [];
  if (!Array.isArray(state.push.fcmTokens)) state.push.fcmTokens = [];
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    state.push.vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else if (!state.push.vapid) {
    state.push.vapid = webpush.generateVAPIDKeys();
    save();
    console.log('Chaves VAPID geradas e persistidas no estado privado.');
  }
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'https://delfesta.onrender.com/',
    state.push.vapid.publicKey,
    state.push.vapid.privateKey
  );
}
// Envio isolado para teste: com PUSH_MOCK_FILE definido, grava o que
// enviaria num arquivo em vez de falar com o serviço de push real.
// Endpoint contendo "gone" simula inscrição morta (410) no mock.
const pushMockSeen = new Map();
async function sendPush(sub, payload) {
  if (process.env.PUSH_MOCK_FILE) {
    // "gone" no endpoint: primeira entrega ok, depois 410 (inscrição morta).
    const seen = (pushMockSeen.get(sub.endpoint) || 0) + 1;
    pushMockSeen.set(sub.endpoint, seen);
    if (String(sub.endpoint).includes('gone') && seen > 1) {
      const err = new Error('Gone'); err.statusCode = 410; throw err;
    }
    fs.appendFileSync(process.env.PUSH_MOCK_FILE,
      JSON.stringify({ endpoint: sub.endpoint, payload }) + '\n');
    return { statusCode: 201 };
  }
  return webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys },
    JSON.stringify(payload),
    { TTL: 3600, urgency: 'high' }
  );
}
// ---------- push nativo Android (Firebase Cloud Messaging) ----------
// O APK nao suporta Web Push (WebView); o aviso nativo vai pelo FCM.
// Credencial: FCM_SERVICE_ACCOUNT_JSON (JSON da conta de servico, ou o
// mesmo JSON em base64) nas variaveis de ambiente. Sem ela, FCM fica
// desligado e so o Web Push funciona. A chave NUNCA vai para o repo.
function fcmServiceAccount() {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON || '';
  if (!raw) return null;
  try {
    const json = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const sa = JSON.parse(json);
    return sa.project_id && sa.client_email && sa.private_key ? sa : null;
  } catch { return null; }
}
let fcmAccessToken = null; // { token, exp }
async function fcmToken(sa) {
  if (fcmAccessToken && fcmAccessToken.exp > Date.now() + 60000) return fcmAccessToken.token;
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
    iss: sa.client_email, sub: sa.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    iat: now, exp: now + 3600,
  });
  const sig = crypto.createSign('RSA-SHA256').update(unsigned)
    .sign(sa.private_key.replace(/\\n/g, '\n'), 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + sig,
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error('FCM auth falhou: ' + r.status);
  fcmAccessToken = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return fcmAccessToken.token;
}
async function sendFcm(token, payload) {
  if (process.env.PUSH_MOCK_FILE) {
    fs.appendFileSync(process.env.PUSH_MOCK_FILE,
      JSON.stringify({ fcmToken: token, payload }) + '\n');
    return { statusCode: 200 };
  }
  const sa = fcmServiceAccount();
  if (!sa) { const e = new Error('FCM nao configurado'); e.code = 'fcm-off'; throw e; }
  const access = await fcmToken(sa);
  const r = await fetch(
    `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        token,
        notification: { title: payload.title, body: payload.body },
        data: { url: payload.url || '/' },
        android: { priority: 'high', notification: { channel_id: 'delfesta' } },
      } }),
    });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    const status = data?.error?.status || '';
    const err = new Error('FCM ' + r.status + ' ' + status);
    if (r.status === 404 || status === 'UNREGISTERED' || status === 'INVALID_ARGUMENT') err.statusCode = 410;
    throw err;
  }
  return { statusCode: 200 };
}
async function pushToAll(payload) {
  ensurePush();
  let sent = 0, failed = 0;
  const dead = [];
  for (const sub of state.push.subscriptions) {
    try { await sendPush(sub, payload); sent += 1; }
    catch (e) {
      failed += 1;
      if (e.statusCode === 404 || e.statusCode === 410) dead.push(sub.endpoint);
    }
  }
  if (dead.length) {
    state.push.subscriptions = state.push.subscriptions.filter((s) => !dead.includes(s.endpoint));
    save();
  }
  // APK Android (FCM): mesmo aviso, canal nativo.
  const deadFcm = [];
  for (const rec of state.push.fcmTokens) {
    try { await sendFcm(rec.token, payload); sent += 1; }
    catch (e) {
      if (e.code !== 'fcm-off') failed += 1;
      if (e.statusCode === 410) deadFcm.push(rec.token);
    }
  }
  if (deadFcm.length) {
    state.push.fcmTokens = state.push.fcmTokens.filter((t) => !deadFcm.includes(t.token));
    save();
  }
  return {
    sent, failed, removed: dead.length + deadFcm.length,
    total: state.push.subscriptions.length + state.push.fcmTokens.length,
  };
}

app.get('/api/push/public-key', (req, res) => {
  ensurePush();
  res.json({ publicKey: state.push.vapid.publicKey });
});

app.post('/api/push/subscribe', async (req, res) => {
  ensurePush();
  const sub = (req.body || {}).subscription || {};
  const endpoint = String(sub.endpoint || '');
  const keys = sub.keys || {};
  let url;
  try { url = new URL(endpoint); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || endpoint.length > 1024 ||
      typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string' ||
      keys.p256dh.length > 256 || keys.auth.length > 128) {
    return res.status(400).json({ error: 'Inscrição de notificação inválida.' });
  }
  const a = auth(req);
  const personId = a && a.role === 'participant' ? a.personId : null;
  const existing = state.push.subscriptions.find((s) => s.endpoint === endpoint);
  if (existing) {
    if (personId) existing.personId = personId;
    existing.at = Date.now();
    const person = personId ? personById(personId) : null;
    if (person) recordNotificationReport(person, 'granted');
    save();
    return res.json({ ok: true, already: true });
  }
  const record = {
    endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth },
    personId, role: a ? a.role : 'guest', at: Date.now(),
  };
  state.push.subscriptions.push(record);
  const subscribedPerson = personId ? personById(personId) : null;
  if (subscribedPerson) recordNotificationReport(subscribedPerson, 'granted');
  save();
  // Boas-vindas na hora: a prova de que funcionou, logo após instalar/ativar.
  let welcomeSent = false;
  try {
    await sendPush(record, {
      title: 'Você entrou pro Delfesta 🎉',
      body: 'Pronto! Os avisos da festa chegam por aqui. Até o dia 24, às 22h!',
      url: '/',
    });
    welcomeSent = true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) {
      state.push.subscriptions = state.push.subscriptions.filter((s) => s.endpoint !== endpoint);
      save();
    }
    console.error('Push de boas-vindas falhou:', e.statusCode || e.message);
  }
  res.json({ ok: true, welcomeSent });
});

// Registro do token FCM do APK Android. O app chama isto (via ponte
// JavaScript) ao abrir e quando o token gira; boas-vindas na primeira vez.
app.post('/api/push/fcm-register', async (req, res) => {
  ensurePush();
  const token = String((req.body || {}).token || '');
  if (!/^[A-Za-z0-9_\-:.]{20,512}$/.test(token)) {
    return res.status(400).json({ error: 'Token de notificação inválido.' });
  }
  const a = auth(req);
  const personId = a && a.role === 'participant' ? a.personId : null;
  const existing = state.push.fcmTokens.find((t) => t.token === token);
  if (existing) {
    if (personId) existing.personId = personId;
    existing.at = Date.now();
    const person = personId ? personById(personId) : null;
    if (person) recordNotificationReport(person, 'apk');
    save();
    return res.json({ ok: true, already: true, fcmConfigured: !!fcmServiceAccount() || !!process.env.PUSH_MOCK_FILE });
  }
  const record = { token, personId, role: a ? a.role : 'guest', at: Date.now() };
  state.push.fcmTokens.push(record);
  const fcmPerson = personId ? personById(personId) : null;
  if (fcmPerson) recordNotificationReport(fcmPerson, 'apk');
  save();
  let welcomeSent = false;
  try {
    await sendFcm(token, {
      title: 'Você entrou pro Delfesta 🎉',
      body: 'Pronto! Os avisos da festa chegam por aqui. Até o dia 24, às 22h!',
      url: '/',
    });
    welcomeSent = true;
  } catch (e) {
    if (e.statusCode === 410) {
      state.push.fcmTokens = state.push.fcmTokens.filter((t) => t.token !== token);
      save();
    }
    if (e.code !== 'fcm-off') console.error('FCM boas-vindas falhou:', e.message);
  }
  res.json({ ok: true, welcomeSent, fcmConfigured: !!fcmServiceAccount() || !!process.env.PUSH_MOCK_FILE });
});

// O aparelho reporta só o estado da permissão (sem endpoint/token).
// A pessoa vem da sessão autenticada: ninguém escreve status de outro.
app.post('/api/push/status-report', async (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  const body = req.body || {};
  if (JSON.stringify(body).length > 512) {
    return res.status(400).json({ error: 'Relatório de notificação grande demais.' });
  }
  if (body.personId !== undefined && String(body.personId) !== a.personId) {
    return res.status(400).json({ error: 'Só dá para reportar a notificação da própria sessão.' });
  }
  const status = String(body.status || '');
  if (!NOTIFICATION_REPORT_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Status de notificação inválido.' });
  }
  const person = personById(a.personId);
  recordNotificationReport(person, status);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, status });
});

app.post('/api/push/unsubscribe', (req, res) => {
  ensurePush();
  const endpoint = String((req.body || {}).endpoint || '');
  state.push.subscriptions = state.push.subscriptions.filter((s) => s.endpoint !== endpoint);
  save();
  res.json({ ok: true });
});

// Broadcast: só o anfitrião dispara aviso para todos os inscritos.
app.post('/api/host/push-broadcast', async (req, res) => {
  if (!requireHost(req, res)) return;
  const title = String((req.body || {}).title || 'Delfesta 🎉').slice(0, 80);
  const body = String((req.body || {}).body || '').trim().slice(0, 240);
  if (!body) return res.status(400).json({ error: 'Escreva o texto do aviso.' });
  const result = await pushToAll({ title, body, url: '/' });
  res.json({ ok: true, ...result });
});

// rate limit simples de login do anfitrião (por IP + trava global)
const loginAttempts = new Map();
let hostLockUntil = 0;
let hostFailures = 0;

app.post('/api/host/setup', (req, res) => {
  if (state.party) return res.status(409).json({ error: 'A festa já existe. Entre com seu código próprio de anfitrião.' });
  const pin = (req.body || {}).code ?? (req.body || {}).pin;
  const pinConfirm = (req.body || {}).codeConfirm ?? (req.body || {}).pinConfirm;
  const { partyName } = req.body || {};
  if (!/^\d{4,8}$/.test(String(pin || ''))) return res.status(400).json({ error: 'Seu código de anfitrião deve ter de 4 a 8 dígitos.' });
  // Correção da armadilha nº 1: confirmação dupla do PIN na criação.
  if (String(pin) !== String(pinConfirm)) return res.status(400).json({ error: 'Código e confirmação não batem. Digite de novo.' });
  const salt = crypto.randomBytes(16).toString('hex');
  state.party = {
    name: String(partyName || 'Festa da família').slice(0, 80),
    code: DEFAULT_PARTY_CODE, codeCustomized: true, codeVersion: 2, phase: 'preparacao',
    pinSalt: salt, pinHash: hashPin(pin, salt), hostCodeVersion: 0, createdAt: Date.now(),
  };
  feed(`Festa "${state.party.name}" criada!`);
  save();
  res.json({ token: makeToken({ role: 'host', cv: hostCodeVersion() }), partyCode: state.party.code });
});

app.post('/api/host/login', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'Nenhuma festa criada ainda. Crie a festa primeiro.' });
  const now = Date.now();
  const ip = req.ip || 'local';
  const attempts = (loginAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (attempts.length >= 10 || now < hostLockUntil) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
  }
  const pin = (req.body || {}).code ?? (req.body || {}).pin;
  const ok = crypto.timingSafeEqual(
    Buffer.from(hashPin(pin || '', state.party.pinSalt)),
    Buffer.from(state.party.pinHash)
  );
  if (!ok) {
    attempts.push(now);
    loginAttempts.set(ip, attempts);
    hostFailures += 1;
    if (hostFailures >= 5) { hostLockUntil = now + 60_000; hostFailures = 0; }
    return res.status(401).json({ error: 'Código de anfitrião incorreto. O código da festa não entra aqui.' });
  }
  hostFailures = 0;
  loginAttempts.delete(ip);
  res.json({ token: makeToken({ role: 'host', cv: hostCodeVersion() }), partyCode: state.party.code });
});

// Troca do código próprio do anfitrião: exige sessão de anfitrião E o
// código atual. O código nunca sai em estado público/telão/QR (só o
// hash com salt fica no estado privado). Ao trocar, a versão sobe e
// sessões antigas de anfitrião caem; quem trocou recebe token novo e
// continua logado sem interrupção.
app.post('/api/host/change-code', async (req, res) => {
  if (!requireHost(req, res)) return;
  if (!state.party) return res.status(404).json({ error: 'Nenhuma festa criada ainda.' });
  const now = Date.now();
  const ip = req.ip || 'local';
  const attempts = (loginAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (attempts.length >= 10 || now < hostLockUntil) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
  }
  const current = String((req.body || {}).currentCode ?? (req.body || {}).currentPin ?? '');
  const next = String((req.body || {}).newCode ?? (req.body || {}).newPin ?? '');
  const confirm = String((req.body || {}).newCodeConfirm ?? (req.body || {}).newPinConfirm ?? '');
  const currentOk = crypto.timingSafeEqual(
    Buffer.from(hashPin(current, state.party.pinSalt)),
    Buffer.from(state.party.pinHash)
  );
  if (!currentOk) {
    attempts.push(now);
    loginAttempts.set(ip, attempts);
    hostFailures += 1;
    if (hostFailures >= 5) { hostLockUntil = now + 60_000; hostFailures = 0; }
    return res.status(401).json({ error: 'Código atual incorreto. Nada foi trocado.' });
  }
  if (!/^\d{4,8}$/.test(next)) return res.status(400).json({ error: 'O código novo deve ter de 4 a 8 dígitos.' });
  if (next !== confirm) return res.status(400).json({ error: 'Código novo e confirmação não batem. Nada foi trocado.' });
  if (next === current) return res.status(400).json({ error: 'O código novo é igual ao atual. Escolha outro.' });
  if (next.toLowerCase() === String(state.party.code).toLowerCase()) {
    return res.status(400).json({ error: 'Seu código de anfitrião não pode ser o código da festa.' });
  }
  const before = { pinSalt: state.party.pinSalt, pinHash: state.party.pinHash, hostCodeVersion: state.party.hostCodeVersion };
  const salt = crypto.randomBytes(16).toString('hex');
  state.party.pinSalt = salt;
  state.party.pinHash = hashPin(next, salt);
  state.party.hostCodeVersion = hostCodeVersion() + 1;
  hostFailures = 0;
  loginAttempts.delete(ip);
  try { await save(); } catch {
    Object.assign(state.party, before);
    return res.status(503).json({ error: 'Não consegui salvar agora. Confira a conexão e tente de novo — nada foi trocado.' });
  }
  res.json({ ok: true, token: makeToken({ role: 'host', cv: hostCodeVersion() }) });
});

// Trava simples contra força bruta no código da festa/pessoal.
const joinAttempts = new Map();
function joinRateLimited(req) {
  const ip = req.ip || 'local';
  const now = Date.now();
  const list = (joinAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  joinAttempts.set(ip, list);
  return list.length >= 30;
}
function noteJoinFailure(req) {
  const ip = req.ip || 'local';
  const list = joinAttempts.get(ip) || [];
  list.push(Date.now());
  joinAttempts.set(ip, list);
}
function hostCodeMatches(code) {
  if (!state.party || !state.party.pinSalt || !state.party.pinHash) return false;
  const given = Buffer.from(hashPin(String(code || ''), state.party.pinSalt));
  const stored = Buffer.from(state.party.pinHash);
  return given.length === stored.length && crypto.timingSafeEqual(given, stored);
}
// Entrada única por código (23/12/2026, pedido do Daniel): um campo só.
// Código da festa -> lista de nomes. Código próprio do anfitrião ->
// direto no painel, sem passar pela lista. Participante não tem código
// pessoal: só o código da festa. Erro é genérico, sem dizer qual errou.
app.post('/api/entry', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  if (joinRateLimited(req)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
  const code = String((req.body || {}).code ?? (req.body || {}).partyCode ?? '').trim();
  if (code.toLowerCase() === String(state.party.code).toLowerCase()) {
    return res.json({ kind: 'guest', guests: rosterView(), houses: housesView() });
  }
  const now = Date.now();
  const ip = req.ip || 'local';
  const attempts = (loginAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (attempts.length >= 10 || now < hostLockUntil) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
  }
  if (hostCodeMatches(code)) {
    hostFailures = 0;
    loginAttempts.delete(ip);
    return res.json({ kind: 'host', token: makeToken({ role: 'host', cv: hostCodeVersion() }), partyCode: state.party.code });
  }
  attempts.push(now);
  loginAttempts.set(ip, attempts);
  noteJoinFailure(req);
  hostFailures += 1;
  if (hostFailures >= 5) { hostLockUntil = now + 60_000; hostFailures = 0; }
  return res.status(401).json({ error: 'Código incorreto. Tente de novo.' });
});
// Lista oficial para a tela de entrada. Pré-lançamento (23/12/2026,
// decisão do Daniel): convidado NÃO digita código — o link que ele
// divulga no grupo abre direto na lista de nomes. Código continua
// existindo só para anfitrião/telão, fora do caminho da família.
app.post('/api/roster', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  res.json({ guests: rosterView(), houses: housesView(), appLocked: !!state.appLocked });
});

app.post('/api/join', async (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  if (joinRateLimited(req)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
  const { name, type, rosterId } = req.body || {};
  // Sem código para convidado (pré-lançamento): tocar no próprio nome
  // identifica a pessoa. O bloqueio até a festa (24/12, 22h) é do app, não da
  // identificação — avatar, prato e contribuição acontecem antes.
  // Caminho principal: escolher o próprio nome na lista oficial. Nome
  // digitado que bate com um convidado da lista cai no mesmo caminho,
  // para não duplicar a pessoa fora da lista.
  let guest = rosterId ? rosterEntry(String(rosterId)) : null;
  if (rosterId && !guest) return res.status(400).json({ error: 'Convidado não encontrado na lista.' });
  const cleanName = String(name || '').trim().slice(0, 40);
  if (!guest && cleanName) {
    guest = rosterGuests().find((g) => g.name.toLowerCase() === cleanName.toLowerCase()) || null;
  }
  if (!guest && !cleanName) return res.status(400).json({ error: 'Escolha seu nome na lista (ou informe seu nome).' });
  if (guest && guest.noApp) {
    return res.status(400).json({ error: `${guest.name} participa com a Bianca e o Max — não precisa entrar pelo app. 👶` });
  }

  let person = guest
    ? personByRoster(guest.id)
    : state.people.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
  const isNewPerson = !person;
  if (person) {
    // Nome já entrou: entra de novo só com o código da festa (decisão do
    // Daniel em 23/12/2026 — participante não tem código pessoal). Se
    // tocou no nome errado, "Não sou eu" na aba Eu conserta; o anfitrião
    // também pode liberar o nome no painel.
  } else if (guest) {
    person = {
      id: id(), name: guestName(guest), type: guestType(guest),
      preRegistered: true, present: true,
      missionId: null, missionDone: false,
      rosterId: guest.id, house: guest.house, note: guest.note || null, role: guest.role || null, rosterClaimed: true,
    };
    state.people.push(person);
    feed(appLockedFor(person) ? `${person.name} (Casa ${guest.house}) chegou no Delfesta 🎄`
      : `${person.name} (Casa ${guest.house}) entrou na festa 🎉`, 'public', person.id);
  } else {
    person = {
      id: id(), name: cleanName, type: type === 'crianca' ? 'crianca' : 'adulto',
      preRegistered: false, present: true,
      missionId: null, missionDone: false,
      rosterId: null, house: null, note: null, role: null,
    };
    state.people.push(person);
    feed(appLockedFor(person) ? `${person.name} chegou no Delfesta 🎄`
      : `${person.name} entrou na festa 🎉`, 'public', person.id);
  }
  person.present = true;
  // Alerta "(nome) entrou!" no telão + painel do anfitrião: só pessoa
  // nova e com o app liberado para ela. Quem já estava dentro (ou só
  // reabre o app / lê o QR de novo) não redispara.
  if (isNewPerson && !appLockedFor(person)) recordEntryAlert(person);
  // Avatar/contribuição sobrevivem a reset e a troca de aparelho:
  // religam à pessoa atual pela chave da lista oficial.
  const aKey = avatarKey(person);
  if (state.avatars && state.avatars[aKey]) {
    state.avatars[aKey].personId = person.id;
    state.avatars[aKey].name = person.name;
  }
  if (state.contributions && state.contributions[aKey]) {
    state.contributions[aKey].personId = person.id;
    state.contributions[aKey].name = person.name;
  }
  ensureWallet(person); // 100 delfins ao entrar (uma vez; criança igual)
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar sua entrada agora. Tente de novo em instantes.' }); }
  res.json({ token: makeToken({ role: 'participant', personId: person.id }), personId: person.id,
    appLocked: appLockedFor(person), appUnlocked: personAppUnlocked(person) });
});

// Foto da família: só para quem entrou (participante/anfitrião),
// cache privado no aparelho, fora do polling.
app.get('/api/family-photo/:id', (req, res) => {
  const a = auth(req);
  if (!a || (a.role !== 'participant' && a.role !== 'host')) {
    return res.status(401).json({ error: 'Entre no Delfesta para ver as fotos da família.' });
  }
  const f = (state.familyPhotos || []).find((x) => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: 'Foto não encontrada.' });
  const buf = Buffer.from(f.photo.split(',')[1], 'base64');
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  res.send(buf);
});

// Carga única das fotos que o Daniel enviou (23/12/2026). Token fora
// do código, só o hash acima; ao fechar (final) o endpoint morre.
app.post('/api/seed-family-photos', async (req, res) => {
  if (state.familyPhotosSeeded) return res.status(410).json({ error: 'Carga de fotos já encerrada.' });
  const { token, photo, final } = req.body || {};
  const hash = crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const ok = hash.length === FAMILY_SEED_HASH.length &&
    crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(FAMILY_SEED_HASH));
  if (!ok) return res.status(401).json({ error: 'Token inválido.' });
  if (photo) {
    if (!validFamilyPhoto(photo)) return res.status(400).json({ error: 'Foto inválida ou grande demais.' });
    if ((state.familyPhotos || []).length >= 12) return res.status(400).json({ error: 'Carrossel cheio.' });
    state.familyPhotos.push({ id: id(), photo, at: Date.now() });
  }
  if (final) state.familyPhotosSeeded = true;
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, familyPhotos: state.familyPhotos.length, seeded: state.familyPhotosSeeded });
});

// Leilão ao vivo instantâneo (25/12/2026, pedido do Daniel): rota leve
// só com o leilão, para telão/celular buscarem a cada ~300ms durante o
// leilão aberto — clicou +10, apareceu no telão, sem baixar o estado
// inteiro (catálogo, lojinha etc.) nessa cadência.
app.get('/api/auction-live', (req, res) => {
  const a = auth(req);
  const me = a && a.personId ? personById(a.personId) : null;
  res.set('Cache-Control', 'no-store');
  res.json({ auction: auctionView(me), version: Number(state.stateVersion) || 0 });
});

app.get('/api/state', (req, res) => {
  const a = auth(req);
  // Sessão de anfitrião de código antigo não lê estado de anfitrião:
  // cai para a visão pública do telão.
  const role = a && a.role === 'host' && (Number(a.cv) || 0) !== hostCodeVersion()
    ? 'telao' : (a ? a.role : 'telao');
  res.json(publicState(role, a && a.personId));
});

// Apaga a entrada de uma pessoa (nome liberado / trocou de pessoa):
// pessoa, missão, carteira, lances e pedidos saem; o nome volta a
// poder ser tocado por quem é de verdade. Sessão do aparelho cai no
// próximo polling porque o token aponta para uma pessoa que não existe.
function removePersonData(person) {
  // Trocar de pessoa/liberar nome apaga também avatar e declaração
  // feitos naquela identidade — a pessoa certa começa do zero.
  if (state.avatars) delete state.avatars[avatarKey(person)];
  if (state.contributions) {
    delete state.contributions[avatarKey(person)];
    for (const [k, c] of Object.entries(state.contributions)) {
      if (c && c.personId === person.id) delete state.contributions[k];
    }
  }
  state.people = state.people.filter((x) => x.id !== person.id);
  // Prato que a própria pessoa adicionou pelo app sai junto com a
  // entrada dela; prato pré-setado da ceia nunca é tocado.
  if (Array.isArray(state.dishes)) {
    state.dishes = state.dishes.filter((d) => d.addedBy !== person.id);
  }
  state.missions = state.missions.filter((m) => m.personId !== person.id);
  ensureEconomyShapes();
  delete state.wallets[person.id];
  if (state.auction?.bids) state.auction.bids = state.auction.bids.filter((b) => b.personId !== person.id);
  state.karaoke.queue = state.karaoke.queue.filter((q) => q.personId !== person.id);
  ensureMusicShapes();
  state.music.queue = state.music.queue.filter((q) => q.personId !== person.id);
  if (state.karaoke.skipUsed) delete state.karaoke.skipUsed[person.id];
  if (state.decisionPoll?.votes) delete state.decisionPoll.votes[person.id];
  if (state.prepartyMissions) {
    delete state.prepartyMissions[onboardingKey(person)];
    for (const [k, m] of Object.entries(state.prepartyMissions)) {
      if (m && m.personId === person.id) delete state.prepartyMissions[k];
    }
  }
  if (state.notificationReports) {
    delete state.notificationReports[notificationReportKey(person)];
    for (const [k, rec] of Object.entries(state.notificationReports)) {
      if (rec && rec.personId === person.id) delete state.notificationReports[k];
    }
  }
  if (state.push) {
    for (const sub of state.push.subscriptions || []) {
      if (sub.personId === person.id) sub.personId = null;
    }
    for (const rec of state.push.fcmTokens || []) {
      if (rec.personId === person.id) rec.personId = null;
    }
  }
}
// Desfazer do anfitrião: só ações com inverso seguro e imediato.
// Qualquer outra ação do anfitrião limpa o desfazer pendente.
const UNDOABLE = new Set(['auctionCancel', 'auctionSold', 'auctionClose', 'karaokeRemove', 'karaokeClearQueue', 'musicRemove', 'musicClearQueue', 'clearMoment']);
function recordUndo(label, data) { state.hostUndo = { label, ...data, at: Date.now() }; }

// ---------- ações do anfitrião ----------
function replayOp(opId) {
  if (!opId || typeof opId !== 'string' || opId.length > 80) return null;
  return state.processedOps[opId] || null;
}
function rememberOp(opId, result) {
  if (!opId || typeof opId !== 'string' || opId.length > 80) return;
  state.processedOps[opId] = result;
  const keys = Object.keys(state.processedOps);
  if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete state.processedOps[k];
}
app.post('/api/host/action', async (req, res) => {
  if (!requireHost(req, res)) return;
  const { action, opId, ...p } = req.body || {};
  const replay = replayOp(opId);
  if (replay) return res.json({ ok: true, ...replay, replayed: true });
  if (!UNDOABLE.has(action) && action !== 'hostUndo') state.hostUndo = null;
  const done = async (extra = {}) => {
    rememberOp(opId, extra);
    try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora. Confira a conexão e tente de novo — nada foi confirmado.' }); }
    res.json({ ok: true, ...extra });
  };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
    case 'addFamilyPhoto': {
      if (!validFamilyPhoto(p.photo)) return fail('Foto grande demais ou inválida. Tenta outra.');
      if ((state.familyPhotos || []).length >= 12) return fail('Carrossel cheio: no máximo 12 fotos.');
      state.familyPhotos.push({ id: id(), photo: p.photo, at: Date.now() });
      state.familyPhotosSeeded = true;
      return done({ familyPhotos: state.familyPhotos.length, message: 'Foto da família no carrossel! 📸' });
    }
    case 'removeFamilyPhoto': {
      state.familyPhotos = (state.familyPhotos || []).filter((f) => f.id !== p.photoId);
      return done({ familyPhotos: state.familyPhotos.length });
    }
    case 'clearFamilyPhotos': {
      state.familyPhotos = [];
      return done({ familyPhotos: 0 });
    }
    case 'setAppLocked': {
      // Liberação do pré-lançamento: só o anfitrião, na festa de 24/12 às 22h.
      // Bloquear de novo segura as funções da festa na hora.
      const locked = p.locked !== false;
      const was = !!state.appLocked;
      state.appLocked = locked;
      state.prelaunchVersion = 2;
      if (was && !locked) {
        feed('🎉 O Delfesta foi liberado! A festa começou no celular de todo mundo.');
        pushToAll({ title: 'Delfesta liberado 🎉', body: 'O app abriu! Entra aí que a festa começou.', url: '/' }).catch(() => {});
      } else if (!was && locked) {
        feed('🔒 O Delfesta foi bloqueado pelo anfitrião por enquanto.', 'host');
      }
      return done({ appLocked: state.appLocked, message: state.appLocked ? '🔒 Aplicativo bloqueado de novo. A família voltou para a tela de espera.' : '🎉 Aplicativo liberado! A família já caiu direto na festa.' });
    }
    case 'setPersonAppUnlocked': {
      // Liberar/bloquear o app só para uma pessoa específica, sem abrir
      // para todo mundo. Vale para quem já entrou e para quem ainda vai
      // se cadastrar (chave = rosterId). Só o anfitrião; o feed é só dele.
      const guest = p.rosterId ? rosterEntry(String(p.rosterId)) : null;
      if (p.rosterId && !guest) return fail('Convidado não encontrado na lista.');
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (p.personId && !person) return fail('Pessoa não encontrada.');
      if (!guest && !person) return fail('Escolha uma pessoa da lista para liberar.');
      const unlocked = p.unlocked !== false;
      const name = guest ? guest.name : person.name;
      if (unlocked && guest && guest.noApp) {
        return fail(`${name} não entra pelo app — não há o que liberar para ele(a).`);
      }
      if (!state.appUnlockedFor || typeof state.appUnlockedFor !== 'object') state.appUnlockedFor = {};
      const key = guest ? guest.id : onboardingKey(person);
      if (unlocked) state.appUnlockedFor[key] = true;
      else delete state.appUnlockedFor[key];
      feed(unlocked
        ? `🔓 App liberado só para ${name} pelo anfitrião (o resto segue no pré-lançamento).`
        : `🔒 Liberação individual de ${name} revogada pelo anfitrião.`, 'host');
      return done({
        rosterId: guest ? guest.id : (person.rosterId || null),
        personId: person ? person.id : null,
        appUnlocked: unlocked,
        message: unlocked
          ? `🔓 App liberado só para ${name}! ${person ? 'No próximo instante o celular dele(a) cai direto na festa.' : 'Quando entrar pelo nome, já cai direto na festa.'} O resto continua na espera.`
          : `🔒 ${name} voltou para a tela de espera${state.appLocked ? '' : ' quando o app for bloqueado de novo (agora está liberado para todo mundo)'}.`,
      });
    }
    case 'setPhase': {
      if (!['preparacao', 'em_andamento', 'premiacao', 'encerrada'].includes(p.phase)) return fail('Fase inválida.');
      state.party.phase = p.phase;
      if (p.phase === 'premiacao') feed('🏆 Hora da premiação!');
      return done();
    }
    case 'addPerson': {
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome.');
      if (state.people.some((x) => x.name.toLowerCase() === name.toLowerCase())) return fail('Já existe alguém com esse nome.');
      // Nome que é da lista oficial entra vinculado à casa dela.
      const guest = rosterGuests().find((g) => g.name.toLowerCase() === name.toLowerCase()) || null;
      const person = {
        id: id(), name: guest ? guestName(guest) : name,
        type: guest ? guestType(guest) : (p.type === 'crianca' ? 'crianca' : 'adulto'),
        preRegistered: true, present: false,
        missionId: null, missionDone: false,
        rosterId: guest ? guest.id : null, house: guest ? guest.house : null,
        note: guest ? (guest.note || null) : null, role: guest ? (guest.role || null) : null, rosterClaimed: false,
      };
      state.people.push(person);
      return done({ person: { id: person.id } });
    }
    case 'setGuestType': {
      // Adulto/criança editável pelo anfitrião (Daniel ainda vai dizer
      // quem são as crianças). Vale antes ou depois de a pessoa entrar e
      // alimenta pool da bugiganga e missões.
      const guest = rosterEntry(String(p.rosterId || ''));
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!guest && !person) return fail('Convidado não encontrado.');
      const type = p.type === 'crianca' ? 'crianca' : 'adulto';
      if (guest) ensureRoster().types[guest.id] = type;
      if (person) {
        person.type = type;
        // Presente já cadastrado muda de pool junto.
        for (const gift of state.bugiganga.gifts) {
          if (gift.broughtBy === person.id) gift.pool = type === 'crianca' ? 'criancas' : 'adultos';
        }
      }
      return done({ type });
    }
    case 'setGuestName': {
      // Corrige o nome de exibição de um convidado da lista (ex.: quando
      // souberem o nome do namorado da Maria Luiza), sem novo deploy.
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome.');
      ensureRoster().names[guest.id] = name;
      const person = personByRoster(guest.id);
      if (person) person.name = name;
      return done({ name });
    }
    case 'addGuest': {
      // Daniel ainda vai conferir se falta alguém: anfitrião adiciona
      // convidado à lista oficial sem precisar de código/deploy.
      const name = String(p.name || '').trim().slice(0, 40);
      if (!name) return fail('Informe o nome do convidado.');
      if (rosterGuests().some((g) => g.name.toLowerCase() === name.toLowerCase())) {
        return fail('Já existe um convidado com esse nome na lista.');
      }
      const house = Math.min(99, Math.max(1, Math.trunc(Number(p.house) || 1)));
      const guest = {
        id: 'extra-' + id(), name, house,
        type: p.type === 'crianca' ? 'crianca' : 'adulto',
        note: String(p.note || '').trim().slice(0, 60),
        noApp: !!p.noApp,
      };
      ensureRoster().added.push(guest);
      return done({ guest });
    }
    case 'removeGuest': {
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      const r = ensureRoster();
      r.added = r.added.filter((g) => g.id !== guest.id);
      if (!r.removed.includes(guest.id)) r.removed.push(guest.id);
      // Quem já tinha entrado continua na festa como participante comum.
      const person = personByRoster(guest.id);
      if (person) {
        // Liberação individual acompanha a pessoa fora da lista.
        if (appUnlockedIndividually(guest.id)) {
          delete state.appUnlockedFor[guest.id];
          state.appUnlockedFor[onboardingKey({ ...person, rosterId: null })] = true;
        }
        person.rosterId = null; person.rosterClaimed = false;
      }
      return done({ removed: guest.name });
    }
    case 'includeGuestInGames': {
      // Dom (bebê sem app) só entra nas brincadeiras se o anfitrião
      // incluir manualmente: vira pessoa do pool de criança da
      // bugiganga, sem present (não conta como "entrou", sem missão).
      const guest = rosterEntry(String(p.rosterId || ''));
      if (!guest) return fail('Convidado não encontrado.');
      let person = personByRoster(guest.id);
      if (!person) {
        person = {
          id: id(), name: guest.name, type: guest.type,
          preRegistered: true, present: false,
          missionId: null, missionDone: false,
          rosterId: guest.id, house: guest.house, note: guest.note || null,
          role: guest.role || null, rosterClaimed: false, inGames: p.include !== false,
        };
        state.people.push(person);
      } else {
        person.inGames = p.include !== false;
      }
      return done({ inGames: !!person.inGames, personId: person.id });
    }
    case 'releaseGuest': {
      // Libera um nome da lista: apaga a entrada atual (pessoa + missão)
      // para o convidado certo entrar de novo tocando no nome.
      const guest = rosterEntry(String(p.rosterId || ''));
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!person) return fail('Esse nome ainda não entrou — nada para liberar.');
      removePersonData(person);
      feed(`${person.name} saiu da lista de presentes (nome liberado pelo anfitrião).`, 'host');
      return done({ released: person.name });
    }
    case 'removePerson': {
      const person = personById(p.personId);
      if (!person) return fail('Pessoa não encontrada.');
      removePersonData(person);
      return done({ removed: person.name });
    }
    case 'setGuestHouse': {
      const guest = p.rosterId ? rosterEntry(String(p.rosterId)) : null;
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!guest && !person) return fail('Pessoa não encontrada.');
      const house = (p.house === '' || p.house == null) ? null
        : Math.min(99, Math.max(1, Math.trunc(Number(p.house) || 0)));
      if (p.house !== '' && p.house != null && !house) return fail('Informe a casa.');
      if (guest) ensureRoster().houses[guest.id] = house;
      if (person) person.house = house;
      return done({ house });
    }
    case 'addPoints': {
      const value = Math.trunc(Number(p.value) || 0);
      if (!value) return fail('Informe o valor (pode ser negativo).');
      const reason = String(p.reason || 'Lançamento do anfitrião').slice(0, 80);
      if (p.personId) {
        const person = personById(p.personId);
        if (!person) return fail('Pessoa não encontrada.');
        return done(awardPoints(person, value, reason, 'anfitriao'));
      }
      if (p.team === 'vermelho' || p.team === 'verde') return done(awardTeamPoints(p.team, value, reason, 'anfitriao'));
      const house = Math.trunc(Number(p.house) || 0);
      if (!house) return fail('Escolha um grupo ou uma pessoa.');
      return done(awardHousePoints(house, value, reason, 'anfitriao'));
    }
    case 'applyPendingPoints': {
      const pending = state.pendingPoints.find((x) => x.id === p.pendingId);
      if (!pending) return fail('Ponto pendente não encontrado.');
      const person = personById(pending.personId);
      if (!person || !houseOf(person)) return fail('A pessoa ainda não tem casa. Atribua uma casa antes de aplicar.');
      state.pendingPoints = state.pendingPoints.filter((x) => x.id !== pending.id);
      const r = awardPoints(person, pending.points, pending.reason, pending.origin, { secret: SECRET_RE.test(pending.reason || '') });
      return done(r);
    }
    case 'discardPendingPoints': {
      state.pendingPoints = state.pendingPoints.filter((x) => x.id !== p.pendingId);
      return done();
    }
    case 'addDish': {
      const who = String(p.who || '').trim().slice(0, 60);
      const dish = String(p.dish || '').trim().slice(0, 80);
      if (!who || !dish) return fail('Informe quem leva e o prato.');
      state.dishes.push({ id: id(), who, dish, arrived: false, house: Math.trunc(Number(p.house)) || null, rosterIds: DISH_ROSTER_IDS[who] ? [...DISH_ROSTER_IDS[who]] : [] });
      return done({ dishes: state.dishes.length });
    }
    case 'removeDish': {
      state.dishes = state.dishes.filter((d) => d.id !== p.dishId);
      return done();
    }
    case 'toggleCeiaTelao': {
      state.showCeiaTelao = !!p.show;
      return done({ showCeiaTelao: state.showCeiaTelao });
    }
    case 'toggleDishArrived': {
      const d = state.dishes.find((x) => x.id === p.dishId);
      if (!d) return fail('Prato não encontrado.');
      d.arrived = !d.arrived;
      return done({ arrived: d.arrived });
    }
    case 'drawTeams': {
      const present = state.people.filter((x) => x.present);
      if (present.length < 2) return fail('Precisa de pelo menos 2 pessoas na festa para sortear os grupos.');
      const assignments = {};
      for (const type of ['adulto', 'crianca']) {
        shuffle(present.filter((x) => x.type === type)).forEach((person, i) => {
          assignments[person.id] = i % 2 === 0 ? 'vermelho' : 'verde';
        });
      }
      state.teams = { drawnAt: Date.now(), assignments, points: { vermelho: 0, verde: 0 } };
      feed('🎲 Grupos sorteados! 🔴 Grupo Vermelho × 🟢 Grupo Verde — olhem no celular de vocês!');
      pushToAll({ title: 'Grupos sorteados! 🎲', body: 'Toque aqui para ver de qual grupo você é.', url: '/' }).catch(() => {});
      return done({ teams: state.teams });
    }
    case 'startMissionWave': {
      const present = state.people.filter((x) => x.present);
      if (present.length < 3) return fail('Precisa de pelo menos 3 pessoas na festa para a missão secreta.');
      const shuffled = shuffle(present);
      const missionCount = Math.max(1, Math.round(present.length / 3));
      const chosen = new Set(shuffled.slice(0, missionCount).map((x) => x.id));
      const used = new Set();
      const assignments = {};
      for (const person of present) {
        if (chosen.has(person.id)) {
          const pool = shuffle(MISSION_POOL.filter((m) => (m.audience === 'todos' || m.audience === person.type) && !used.has(m.text)));
          const pick = pool[0] || shuffle(MISSION_POOL)[0];
          used.add(pick.text);
          assignments[person.id] = { role: 'missao', text: pick.text, points: 10, done: false, claimed: false };
        } else {
          assignments[person.id] = { role: 'observador', text: null, points: 5, done: false, claimed: false };
        }
      }
      state.missionWave = { id: id(), startedAt: Date.now(), revealedAt: null, assignments };
      // Todo mundo recebe a MESMA notificação: comentar não entrega quem tem missão.
      pushToAll({ title: 'Você foi sorteado 👀', body: 'Clique aqui. Só você pode ver o que é.', url: '/' }).catch(() => {});
      feed('🔔 Todo mundo recebeu uma notificação… 👀');
      return done({ missionCount, total: present.length });
    }
    case 'revealMissionWave': {
      if (!state.missionWave || state.missionWave.revealedAt) return fail('Nenhuma onda de missão ativa para revelar.');
      state.missionWave.revealedAt = Date.now();
      // Delfins: missão cumprida +30, uma vez (flag paid; economia
      // desligada pausa o ganho automático, ponto de grupo segue).
      const payCoins = economyOn() && !state.missionWave.paid;
      state.missionWave.paid = true;
      let awarded = 0;
      for (const [pid, a] of Object.entries(state.missionWave.assignments)) {
        if (a.role === 'missao' && (a.done || a.claimed)) {
          const person = personById(pid);
          if (person) {
            awardPoints(person, a.points || 10, 'Missão secreta cumprida', 'anfitriao');
            if (payCoins) credit(person.id, 30, 'Missão cumprida');
            awarded += 1;
          }
        }
      }
      feed('🕶️ Revelação das missões secretas no telão!');
      return done({ awarded });
    }
    case 'distributeMissions': {
      const targets = state.people.filter((x) => x.present && !state.missions.some((m) => m.personId === x.id));
      if (!targets.length) return fail('Ninguém presente sem missão. Convidados precisam entrar no app primeiro.');
      const used = new Set(state.missions.map((m) => m.text));
      let count = 0;
      for (const person of targets) {
        const pool = shuffle(MISSION_POOL.filter((m) =>
          (m.audience === 'todos' || m.audience === person.type) && !used.has(m.text)));
        const chosen = pool[0] || shuffle(MISSION_POOL.filter((m) => m.audience === 'todos' || m.audience === person.type))[0];
        if (!chosen) continue;
        used.add(chosen.text);
        const mission = { id: id(), text: chosen.text, audience: chosen.audience, personId: person.id, done: false };
        state.missions.push(mission);
        person.missionId = mission.id;
        count += 1;
      }
      // Silêncio: nada no feed/telão — ninguém sabe que todo mundo tem uma.
      return done({ distributed: count });
    }
    case 'markMissionDone': {
      const mission = state.missions.find((m) => m.id === p.missionId);
      if (!mission) return fail('Missão não encontrada.');
      if (mission.done) return done({ already: true }); // duplo toque não pontua de novo
      mission.done = true;
      const person = personById(mission.personId);
      if (person) {
        person.missionDone = true;
        const points = Math.trunc(Number(p.points ?? 10));
        if (points) return done(awardPoints(person, points, 'Missão secreta cumprida', 'anfitriao', { secret: true }));
      }
      return done();
    }
    case 'decisionPollControl': {
      const dp = ensureDecisionPoll();
      if (p.reset) dp.votes = {};
      if (p.status === 'closed') { dp.status = 'closed'; dp.closedAt = Date.now(); }
      else { dp.status = 'open'; dp.openedAt = Date.now(); dp.closedAt = null; }
      feed(dp.status === 'open' ? '🗳️ Votação aberta: presentes endereçados ou leilão primeiro?' : '🗳️ Votação encerrada!');
      return done({ decisionPoll: decisionPollView(null, 'host') });
    }
    case 'createPoll': {
      const question = String(p.question || '').trim().slice(0, 120);
      if (!question) return fail('Escreva a pergunta: quem é mais provável de...?');
      let options;
      if (Array.isArray(p.options) && p.options.length >= 2) {
        options = p.options.map((o) => ({ id: id(), label: String(o).slice(0, 60) })).filter((o) => o.label);
      } else {
        const present = state.people.filter((x) => x.present);
        const pool = present.length >= 2 ? present
          : rosterGuests().filter((g) => !g.noApp);
        options = pool.map((x) => ({
          id: id(),
          label: x.house ? `${x.name} (Casa ${x.house})` : x.name,
          personId: x.rosterId ? (personByRoster(x.rosterId) || {}).id || null : x.id,
          house: x.house || null,
        }));
      }
      if (options.length < 2) return fail('Precisa de pelo menos 2 pessoas na festa para votar.');
      closeOpenMoment();
      const poll = { id: id(), question, options, status: 'open', votes: {} };
      state.polls.unshift(poll);
      state.moment = { kind: 'poll', id: poll.id };
      feed(`👉 Quem é mais provável? ${question}`);
      pushToAll({ title: 'Delfesta: votação aberta 👉', body: question, url: '/' }).catch(() => {});
      return done({ pollId: poll.id });
    }
    case 'closePoll': {
      const poll = state.polls.find((x) => x.id === p.pollId);
      if (!poll) return fail('Votação não encontrada.');
      poll.status = p.reveal ? 'revealed' : 'closed';
      state.moment = { kind: 'poll', id: poll.id }; // resultado fica no telão até o próximo momento
      if (p.reveal) feed(`👉 Resultado: ${poll.question}`);
      return done();
    }
    case 'createRound': {
      const options = (Array.isArray(p.options) ? p.options : []).map((o) => String(o).slice(0, 60)).filter(Boolean);
      if (!String(p.question || '').trim() || options.length < 2) return fail('Quiz precisa de pergunta e pelo menos 2 opções.');
      if (p.correctIndex == null || !options[p.correctIndex]) return fail('Informe o número da opção certa do quiz.');
      if (!(Math.trunc(Number(p.points ?? 10)) > 0)) return fail('Informe quantos pontos o quiz vale (1 ou mais).');
      closeOpenMoment();
      const round = {
        id: id(), type: 'quiz', title: String(p.title || 'Quiz da Família').slice(0, 80),
        question: String(p.question).slice(0, 200),
        options: options.map((label) => ({ id: id(), label })),
        correctOption: null, status: 'open', answers: {}, scored: false, points: Math.min(1000, Math.max(0, Math.trunc(Number(p.points ?? 10)) || 0)),
      };
      if (p.correctIndex != null && round.options[p.correctIndex]) {
        round.correctOption = round.options[p.correctIndex].id;
      }
      state.rounds.unshift(round);
      state.moment = { kind: 'quiz', id: round.id };
      feed(`🧠 Quiz aberto: ${round.question}`);
      pushToAll({ title: 'Delfesta: quiz aberto 🧠', body: round.question, url: '/' }).catch(() => {});
      return done({ roundId: round.id });
    }
    case 'launchQuizQuestion': {
      // Quiz de Conhecimento Geral: anfitrião seleciona do banco (ou sorteia
      // uma ainda não usada); na revelação, time com mais acertos ganha
      // +10 de placar e 50 delfins por integrante; acerto individual +5.
      let q = QUIZ_BANK.find((x) => x.id === p.bankId);
      if (!q && p.random) {
        const fresh = QUIZ_BANK.filter((x) => !state.rounds.some((r) => r.bankId === x.id));
        const pool = fresh.length ? fresh : QUIZ_BANK;
        q = pool[Math.floor(Math.random() * pool.length)];
      }
      if (!q) return fail('Pergunta do banco não encontrada.');
      closeOpenMoment();
      const round = {
        id: id(), type: 'quiz', title: 'Quiz de Conhecimento Geral', bankId: q.id,
        category: q.category, question: q.question,
        options: q.options.map((label) => ({ id: id(), label })),
        correctOption: null, status: 'open', answers: {}, scored: false,
        points: 10, scoring: 'teamWinner', result: null,
      };
      round.correctOption = round.options[q.correctIndex].id;
      state.rounds.unshift(round);
      state.moment = { kind: 'quiz', id: round.id };
      feed(`🧠 Quiz de Conhecimento Geral: ${round.question}`);
      pushToAll({ title: 'Delfesta: quiz aberto 🧠', body: round.question, url: '/' }).catch(() => {});
      return done({ roundId: round.id, bankId: q.id });
    }
    case 'closeRound': {
      const round = state.rounds.find((x) => x.id === p.roundId);
      if (!round) return fail('Rodada não encontrada.');
      if (round.status === 'closed' && round.scored) {
        state.moment = { kind: 'quiz', id: round.id };
        return done({ results: [], already: true }); // fechar de novo não pontua de novo
      }
      round.status = 'closed';
      const results = [];
      if (round.type === 'quiz' && round.scoring === 'teamWinner' && round.correctOption && !round.scored) {
        round.scored = true;
        const correct = quizTeamCorrect(round);
        const winner = correct.vermelho === correct.verde ? null
          : (correct.vermelho > correct.verde ? 'vermelho' : 'verde');
        // Regra de Daniel (25/12/2026): grupo com mais acertos ganha 50
        // delfins para cada integrante e quem acertou ganha 5 delfins,
        // independente do time. Exceção expressa à regra de delfins novos
        // só por missão secreta — vale só para este quiz. O +10 de placar
        // coletivo continua como estava. round.scored (acima) garante que
        // revelar/encerrar de novo não credita outra vez, e pergunta já
        // revelada antes desta regra não credita retroativo.
        const correctPersonIds = Object.entries(round.answers || {})
          .filter(([, optionId]) => optionId === round.correctOption)
          .map(([personId]) => personId)
          .filter((personId) => personById(personId));
        for (const personId of correctPersonIds) credit(personId, 5, 'Quiz: acertou a pergunta');
        const winnerMembers = winner
          ? state.people.filter((x) => state.teams?.assignments?.[x.id] === winner)
          : [];
        for (const member of winnerMembers) credit(member.id, 50, 'Quiz: seu grupo venceu');
        round.result = {
          vermelho: correct.vermelho, verde: correct.verde, winner,
          points: winner ? round.points : 0,
          delfinsTeam: winner ? 50 : 0, delfinsCorrect: 5,
          correctCount: correctPersonIds.length,
        };
        if (winner) {
          awardTeamPoints(winner, round.points, 'Quiz de Conhecimento Geral', 'anfitriao');
          feed(`🧠 Quiz: ${TEAM_LABEL[winner]} teve mais acertos (${correct[winner]} × ${correct[winner === 'vermelho' ? 'verde' : 'vermelho']}) — ${round.points} pontos pro grupo, 50 delfins pra cada integrante e 5 delfins pra quem acertou!`);
        } else {
          feed(`🧠 Quiz: empate nos acertos (${correct.vermelho} × ${correct.verde}) — ninguém ganhou os 50 delfins do grupo, mas quem acertou levou 5 delfins.`);
        }
        results.push({ teamWinner: winner, ...round.result });
      } else if (round.type === 'quiz' && round.correctOption && !round.scored) {
        round.scored = true;
        for (const [personId, optionId] of Object.entries(round.answers)) {
          if (optionId === round.correctOption) {
            const person = personById(personId);
            if (person) {
              results.push({ person: person.name, ...awardPoints(person, round.points, `Quiz da Família`, 'anfitriao') });
              // Delfins novos só por missão secreta (Daniel, 25/12/2026):
              // quiz segue valendo ponto de grupo, sem creditar moeda.
            }
          }
        }
      }
      state.moment = { kind: 'quiz', id: round.id };
      feed(`🧠 Quiz encerrado: ${round.title}`);
      return done({ results });
    }
    case 'bugigangaAddGift': {
      const broughtBy = personById(p.broughtBy);
      if (!broughtBy) return fail('Informe quem trouxe o presente.');
      state.bugiganga.gifts.push({
        id: id(), pool: broughtBy.type === 'crianca' ? 'criancas' : 'adultos',
        broughtBy: broughtBy.id, description: String(p.description || 'Bugiganga misteriosa').slice(0, 80),
        opened: false, ownerId: null, steals: 0,
      });
      return done();
    }
    case 'bugigangaStart': {
      const b = state.bugiganga;
      for (const pool of ['adultos', 'criancas']) {
        const type = pool === 'adultos' ? 'adulto' : 'crianca';
        b.order[pool] = shuffle(state.people.filter((x) => (x.present || x.inGames) && x.type === type).map((x) => x.id));
        b.turn[pool] = 0;
      }
      b.started = true;
      closeOpenMoment();
      state.moment = { kind: 'bugiganga', id: null };
      feed('🎁 Amigo da Bugiganga começou! Teto de R$ 20, máximo de 2 roubos por presente.');
      return done();
    }
    case 'bugigangaPick': {
      const gift = state.bugiganga.gifts.find((g) => g.id === p.giftId);
      const person = personById(p.personId);
      if (!gift || !person) return fail('Presente ou pessoa não encontrado.');
      if (gift.opened) return fail('Esse presente já foi aberto — use roubar.');
      gift.opened = true;
      gift.ownerId = person.id;
      feed(`🎁 ${person.name} abriu: ${gift.description}`, 'public', person.id);
      return done();
    }
    case 'bugigangaSteal': {
      const gift = state.bugiganga.gifts.find((g) => g.id === p.giftId);
      const person = personById(p.personId);
      if (!gift || !person) return fail('Presente ou pessoa não encontrado.');
      if (!gift.opened) return fail('Presente fechado não se rouba — se escolhe.');
      if (gift.ownerId === person.id) return fail('Não dá para roubar o próprio presente.');
      if (gift.steals >= 2) return fail('Esse presente já foi roubado 2 vezes: fica com o dono atual.');
      const previous = personById(gift.ownerId);
      gift.ownerId = person.id;
      gift.steals += 1;
      feed(`🎁 ${person.name} ROUBOU "${gift.description}" de ${previous ? previous.name : '?'} (${gift.steals}/2 roubos)`);
      return done();
    }
    case 'bugigangaNextTurn': {
      const pool = p.pool === 'criancas' ? 'criancas' : 'adultos';
      state.bugiganga.turn[pool] = Math.min(state.bugiganga.turn[pool] + 1, state.bugiganga.order[pool].length);
      return done();
    }
    case 'clearMoment': {
      const prevMoment = state.moment ? { ...state.moment } : null;
      const prevStatuses = [
        ...state.polls.map((x) => ['poll', x.id, x.status]),
        ...state.rounds.map((x) => ['round', x.id, x.status]),
      ];
      closeOpenMoment();
      state.moment = null;
      if (prevMoment) recordUndo('encerramento do momento', { kind: 'clearMoment', moment: prevMoment, statuses: prevStatuses });
      return done();
    }
    case 'setPartyCode': {
      const code = String(p.code || '').trim().toLowerCase();
      if (!/^[a-z0-9]{4,12}$/.test(code)) return fail('Código da festa deve ter de 4 a 12 letras ou números.');
      if (hostCodeMatches(code)) return fail('O código da festa não pode ser o seu código de anfitrião.');
      state.party.code = code;
      state.party.codeCustomized = true;
      return done({ partyCode: state.party.code });
    }
    case 'resetParty': {
      const party = state.party;
      const push = state.push; // inscrições e chaves VAPID sobrevivem à nova festa
      const roster = ensureRoster(); // marcações adulto/criança e nomes corrigidos também
      // Itens do leilão com foto são preparo do anfitrião: sobrevivem ao
      // reset de teste, todos de volta para "aguardando".
      const auctionItems = (state.auctionItems || []).map((i) => ({ ...i, status: 'waiting', soldTo: null, soldFor: null }));
      // Pré-lançamento sobrevive ao reset: bloqueio, avatares,
      // contribuições declaradas e recompensas de boas-vindas não são
      // teste — são a família já se preparando para a festa de 24/12 às 22h.
      const prelaunch = {
        appLocked: !!state.appLocked, appUnlockedFor: state.appUnlockedFor || {}, avatars: state.avatars || {},
        notificationReports: state.notificationReports || {},
        prepartyMissions: state.prepartyMissions || {},
        contributions: state.contributions || {},
        onboardingRewards: state.onboardingRewards || {},
        familyPhotos: state.familyPhotos || [],
        familyPhotosSeeded: !!state.familyPhotosSeeded,
      };
      state = emptyState();
      state.push = push;
      state.roster = roster;
      state.auctionItems = auctionItems;
      state.appLocked = prelaunch.appLocked;
      state.appUnlockedFor = prelaunch.appUnlockedFor;
      state.prelaunchVersion = 2;
      state.avatars = prelaunch.avatars;
      state.notificationReports = prelaunch.notificationReports;
      state.prepartyMissions = prelaunch.prepartyMissions;
      state.contributions = prelaunch.contributions;
      state.onboardingRewards = prelaunch.onboardingRewards;
      state.familyPhotos = prelaunch.familyPhotos;
      state.familyPhotosSeeded = prelaunch.familyPhotosSeeded;
      // Reset preserva PIN e código da festa (inclusive troca do
      // anfitrião): nada de código aleatório quebrando o combinado.
      state.party = { ...party, phase: 'preparacao' };
      // Carteiras/loja/leilão/karaokê já nascem zerados no emptyState;
      // normalize resemeia os pratos da ceia na hora (sem esperar restart).
      normalizeState();
      feed('Nova festa, mesmo código. Bora! 🎉');
      return done({ partyCode: state.party.code });
    }
    // ---------- economia Delfins (anfitrião) ----------
    case 'economyToggle': {
      ensureEconomyShapes();
      state.economy.enabled = p.enabled !== false;
      feed(state.economy.enabled ? '🪙 Economia Delfins ligada!' : '🪙 Economia Delfins desligada por enquanto.');
      return done({ enabled: state.economy.enabled });
    }
    case 'economyRanking': {
      ensureEconomyShapes();
      // Ranking de saldo público saiu do produto (auditoria aprovada).
      state.economy.showRanking = false;
      return done({ showRanking: false });
    }
    case 'adjustCoins': {
      const person = personById(p.personId);
      if (!person) return fail('Pessoa não encontrada.');
      if (!isIntIn(p.amount, -10000, 10000) || Number(p.amount) === 0) {
        return fail('Informe um valor inteiro de delfins (pode ser negativo).');
      }
      const amount = Number(p.amount);
      const wallet = ensureWallet(person);
      if (wallet.balance + amount < 0) {
        return fail(`${person.name} só tem ${wallet.balance} delfins — não dá para tirar ${-amount}.`);
      }
      wallet.balance += amount;
      pushEntry(wallet, amount, `Anfitrião: ${String(p.reason || 'ajuste').trim().slice(0, 60) || 'ajuste'}`);
      return done({ personId: person.id, balance: wallet.balance });
    }
    case 'resetCoins': {
      // Só saldos: todo mundo volta a 100 com lançamento no extrato.
      // Lojinha, leilão e fila do karaokê não são mexidos.
      ensureEconomyShapes();
      for (const person of state.people) {
        const wallet = ensureWallet(person);
        if (wallet.balance !== START_BALANCE || wallet.cents) {
          pushEntry(wallet, START_BALANCE - wallet.balance, 'Moedas zeradas pelo anfitrião');
          wallet.balance = START_BALANCE;
          wallet.cents = 0;
        }
      }
      for (const pid of Object.keys(state.wallets)) {
        if (!personById(pid)) delete state.wallets[pid];
      }
      feed('🪙 Delfins zerados: todo mundo com 100 de novo!');
      return done();
    }
    case 'shopAddItem': {
      ensureEconomyShapes();
      const name = String(p.name || '').trim().slice(0, 80);
      if (!name) return fail('Informe o nome do item da lojinha.');
      if (!isIntIn(p.price, 1, 10000)) return fail('Preço deve ser um inteiro de delfins (1 ou mais).');
      let stock = null;
      if (p.stock !== undefined && p.stock !== null && p.stock !== '') {
        if (!isIntIn(p.stock, 0, 10000)) return fail('Estoque deve ser um inteiro (0 ou mais) ou vazio para ilimitado.');
        stock = Number(p.stock);
      }
      const item = { id: id(), name, desc: String(p.desc || '').trim().slice(0, 400), img: null, link: null, seedKey: null, price: Number(p.price), stock, active: p.active !== false };
      state.shop.items.push(item);
      return done({ item });
    }
    case 'shopToggleItem': {
      ensureEconomyShapes();
      const item = state.shop.items.find((i) => i.id === p.itemId);
      if (!item) return fail('Item não encontrado.');
      item.active = p.active !== undefined ? !!p.active : !item.active;
      return done({ item: { id: item.id, active: item.active } });
    }
    case 'shopUpdateItem': {
      ensureEconomyShapes();
      const item = state.shop.items.find((i) => i.id === p.itemId);
      if (!item) return fail('Item não encontrado.');
      if (p.price !== undefined) {
        if (!isIntIn(p.price, 1, 10000)) return fail('Preço deve ser um inteiro de delfins (1 ou mais).');
        item.price = Number(p.price);
      }
      if (p.stock !== undefined) {
        if (p.stock === null || p.stock === '') item.stock = null;
        else if (!isIntIn(p.stock, 0, 10000)) return fail('Estoque deve ser um inteiro (0 ou mais) ou vazio para ilimitado.');
        else item.stock = Number(p.stock);
      }
      if (p.desc !== undefined) item.desc = String(p.desc || '').trim().slice(0, 400);
      return done({ item: { id: item.id, price: item.price, stock: item.stock } });
    }
    case 'shopRemoveItem': {
      ensureEconomyShapes();
      const before = state.shop.items.length;
      state.shop.items = state.shop.items.filter((i) => i.id !== p.itemId);
      if (state.shop.items.length === before) return fail('Item não encontrado.');
      return done();
    }
    case 'auctionItemAdd': {
      ensureEconomyShapes();
      const name = String(p.name || '').trim().slice(0, 80);
      if (!name) return fail('Informe o nome do item do leilão.');
      if (!isIntIn(p.minPrice, 1, 10000)) return fail('Lance inicial deve ser um inteiro de delfins (1 ou mais).');
      if (p.photo && !validAuctionPhoto(p.photo)) return fail('Foto grande demais ou inválida. Tire de novo, mais de perto do presente.');
      if (state.auctionItems.length >= 40) return fail('Lista de itens cheia (40). Remova algum item antes.');
      const item = {
        id: id(), name, joke: String(p.joke || '').trim().slice(0, 200),
        photo: p.photo || null, photoVersion: 1,
        minPrice: Number(p.minPrice), status: 'waiting',
        soldTo: null, soldFor: null, createdAt: Date.now(),
      };
      state.auctionItems.push(item);
      return done({ item: auctionItemsView().find((i) => i.id === item.id) });
    }
    case 'auctionItemUpdate': {
      ensureEconomyShapes();
      const item = auctionItemById(p.itemId);
      if (!item) return fail('Item não encontrado.');
      if (item.status === 'live') return fail('Esse item está em leilão agora. Venda ou cancele antes de editar.');
      const name = String(p.name || '').trim().slice(0, 80);
      if (!name) return fail('Informe o nome do item do leilão.');
      if (!isIntIn(p.minPrice, 1, 10000)) return fail('Lance inicial deve ser um inteiro de delfins (1 ou mais).');
      if (p.photo && !validAuctionPhoto(p.photo)) return fail('Foto grande demais ou inválida. Tire de novo, mais de perto do presente.');
      item.name = name;
      item.joke = String(p.joke || '').trim().slice(0, 200);
      item.minPrice = Number(p.minPrice);
      if (p.photo) { item.photo = p.photo; item.photoVersion = (item.photoVersion || 1) + 1; }
      if (p.removePhoto) { item.photo = null; item.photoVersion = (item.photoVersion || 1) + 1; }
      return done({ item: auctionItemsView().find((i) => i.id === item.id) });
    }
    case 'auctionItemRemove': {
      ensureEconomyShapes();
      const item = auctionItemById(p.itemId);
      if (!item) return fail('Item não encontrado.');
      if (item.status === 'live') return fail('Esse item está em leilão agora. Venda ou cancele antes de remover.');
      state.auctionItems = state.auctionItems.filter((i) => i.id !== item.id);
      return done();
    }
    case 'auctionStart': {
      ensureEconomyShapes();
      const item = auctionItemById(p.itemId);
      if (!item) return fail('Item não encontrado.');
      if (item.status === 'sold') return fail('Esse item já foi vendido.');
      const r = startAuction(item);
      if (r.error) return fail(r.error);
      pushToAll({ title: 'Delfesta: leilão ao vivo 🔨', body: `"${item.name}" em leilão. Dá teu lance!`, url: '/' }).catch(() => {});
      return done(r);
    }
    case 'auctionOpen': {
      ensureEconomyShapes();
      const name = String(p.item || '').trim().slice(0, 80);
      if (!name) return fail('Informe o item do leilão.');
      if (!isIntIn(p.minPrice, 1, 10000)) return fail('Lance inicial deve ser um inteiro de delfins (1 ou mais).');
      if (p.photo && !validAuctionPhoto(p.photo)) return fail('Foto grande demais ou inválida.');
      const item = {
        id: id(), name, joke: String(p.joke || '').trim().slice(0, 200),
        photo: p.photo || null, photoVersion: 1, minPrice: Number(p.minPrice),
        status: 'waiting', soldTo: null, soldFor: null, createdAt: Date.now(),
      };
      state.auctionItems.push(item);
      const r = startAuction(item);
      if (r.error) { state.auctionItems = state.auctionItems.filter((i) => i.id !== item.id); return fail(r.error); }
      return done(r);
    }
    case 'auctionSold':
    case 'auctionClose': {
      ensureEconomyShapes();
      const before = state.auction && state.auction.status === 'open'
        ? { auctionId: state.auction.id, itemId: state.auction.itemId } : null;
      // currentBid/leaderId são campos da VIEW (auctionView), não do
      // estado guardado — comparar com state.auction.currentBid
      // (undefined) fazia todo VENDIDO pelo painel falhar sem debitar
      // (bug reportado por Daniel em 25/12/2026, festa rolando).
      // A conferência certa é contra o líder calculado dos lances.
      if (p.expectedBid != null && state.auction && state.auction.status === 'open') {
        const leader = auctionLeader(state.auction);
        if (!leader || Number(p.expectedBid) !== leader.amount ||
            (p.expectedLeaderId && p.expectedLeaderId !== leader.personId)) {
          return fail('Entrou lance novo enquanto você confirmava. Confira o líder atual e toque em VENDIDO de novo.');
        }
      }
      const r = sellAuction();
      if (r.error) return fail(r.error);
      if (before && r.result && r.result.winnerId) recordUndo(`VENDIDO de "${state.auction.item}"`, {
        kind: 'auctionSold', ...before, winnerId: r.result.winnerId, paid: r.result.paid,
      });
      return done(r);
    }
    case 'auctionCancel': {
      ensureEconomyShapes();
      const before = state.auction && state.auction.status === 'open'
        ? { auctionId: state.auction.id, itemId: state.auction.itemId, item: state.auction.item } : null;
      const r = cancelAuction();
      if (r.error) return fail(r.error);
      if (before) recordUndo(`cancelamento do leilão de "${before.item}"`, { kind: 'auctionCancel', ...before });
      return done(r);
    }
    // ---------- karaokê (anfitrião) ----------
    case 'karaokeNext': {
      ensureEconomyShapes();
      if (state.karaoke.current?.status === 'playing') {
        return fail('Tem música tocando. Encerre a música (abrir votação) antes de chamar a próxima.');
      }
      const next = state.karaoke.queue[0];
      // Valida a próxima ANTES de fechar a votação: erro aqui não pode
      // encerrar a votação que está rolando.
      let nextVideoId = next ? (next.videoId || catalogVideoFor(next.title, next.artist)) : null;
      if (next && (p.url || p.videoId)) {
        nextVideoId = extractVideoId(p.videoId || p.url);
        if (!nextVideoId) return fail('Link do YouTube inválido. Cole o link do vídeo (watch, youtu.be, shorts ou embed).');
      }
      if (next && !nextVideoId) {
        return fail(`"${next.title}" está sem vídeo. Cole o link do YouTube para tocar.`);
      }
      let closedVoting = null;
      if (state.karaoke.current?.status === 'voting') closedVoting = closeKaraokeVoting();
      if (!next) {
        if (closedVoting) return done({ closedVoting, current: null });
        return fail('Fila do karaokê vazia.');
      }
      next.videoId = nextVideoId;
      state.karaoke.queue.shift();
      state.karaoke.current = { ...next, startedAt: Date.now(), status: 'playing', votes: {} };
      feed(`🎤 Agora no karaokê: ${next.personName} — ${next.title}`);
      return done({
        closedVoting,
        current: {
          id: next.id, personName: next.personName, title: next.title,
          artist: next.artist || '', videoId: next.videoId, status: 'playing',
        },
      });
    }
    case 'karaokeFinish': {
      ensureEconomyShapes();
      const cur = state.karaoke.current;
      if (!cur || cur.status !== 'playing') return fail('Nenhuma música tocando para encerrar.');
      openKaraokeVoting(cur);
      feed(`⭐ Votação aberta: nota de 0 a 5 para ${cur.personName}?`);
      return done({ status: 'voting' });
    }
    case 'karaokeCloseVoting': {
      const result = closeKaraokeVoting();
      if (!result) return fail('Nenhuma votação de karaokê aberta.');
      return done({ result });
    }
    case 'karaokeRemove': {
      ensureEconomyShapes();
      const idx = state.karaoke.queue.findIndex((q) => q.id === p.queueId);
      if (idx < 0) return fail('Pedido não encontrado na fila.');
      const [item] = state.karaoke.queue.splice(idx, 1);
      recordUndo(`remoção de "${item.title}" da fila`, { kind: 'karaokeRemove', item, index: idx });
      return done({ removed: item.title });
    }
    case 'karaokeClearQueue': {
      ensureEconomyShapes();
      const removedItems = state.karaoke.queue;
      state.karaoke.queue = [];
      if (removedItems.length) recordUndo('limpeza da fila do karaokê', { kind: 'karaokeClearQueue', items: removedItems });
      return done({ removed: removedItems.length });
    }
    // ---------- fila de músicas (anfitrião) ----------
    case 'musicNext': {
      // Tocar a próxima / pular a atual: sem votação, sem delfins.
      ensureMusicShapes();
      if (!state.music.current && !state.music.queue.length) return fail('Fila de músicas vazia.');
      const cur = advanceMusic();
      return done({ current: cur ? { id: cur.id, title: cur.title, artist: cur.artist || '' } : null,
        queueLength: state.music.queue.length,
        message: cur ? `🎵 Tocando: ${cur.title}` : 'Fila de músicas acabou.' });
    }
    case 'musicStart': {
      ensureMusicShapes();
      const item = state.music.queue.find((q) => q.id === p.queueId);
      if (!item) return fail('Essa música não está mais na fila.');
      const cur = startMusicItem(item);
      return done({ current: { id: cur.id, title: cur.title, artist: cur.artist || '' },
        queueLength: state.music.queue.length, message: `🎵 Tocando: ${cur.title}` });
    }
    case 'musicStop': {
      // Parar sem perder a vez: a atual volta pra frente da fila.
      ensureMusicShapes();
      if (!state.music.current) return fail('Nenhuma música tocando agora.');
      const { startedAt, ...item } = state.music.current;
      state.music.current = null;
      state.music.queue.unshift(item);
      return done({ queueLength: state.music.queue.length,
        message: `⏹ "${item.title}" parou e voltou pra frente da fila.` });
    }
    case 'musicRemove': {
      ensureMusicShapes();
      const idx = state.music.queue.findIndex((q) => q.id === p.queueId);
      if (idx < 0) return fail('Música não encontrada na fila.');
      const [item] = state.music.queue.splice(idx, 1);
      recordUndo(`remoção de "${item.title}" da fila de músicas`, { kind: 'musicRemove', item, index: idx });
      return done({ removed: item.title });
    }
    case 'musicClearQueue': {
      ensureMusicShapes();
      const removedItems = state.music.queue;
      state.music.queue = [];
      if (removedItems.length) recordUndo('limpeza da fila de músicas', { kind: 'musicClearQueue', items: removedItems });
      return done({ removed: removedItems.length });
    }
    case 'hostUndo': {
      const u = state.hostUndo;
      if (!u) return fail('Nada para desfazer agora.');
      state.hostUndo = null;
      if (u.kind === 'auctionCancel') {
        if (!state.auction || state.auction.id !== u.auctionId || state.auction.status !== 'cancelled') {
          return fail('Não dá mais para desfazer esse cancelamento.');
        }
        state.auction.status = 'open'; state.auction.result = null;
        const item = auctionItemById(u.itemId); if (item) item.status = 'live';
        feed(`🔨 Leilão de "${state.auction.item}" reaberto pelo anfitrião.`);
        return done({ undone: u.label });
      }
      if (u.kind === 'auctionSold') {
        if (!state.auction || state.auction.id !== u.auctionId || state.auction.status !== 'sold') {
          return fail('Não dá mais para desfazer esse VENDIDO.');
        }
        const winner = personById(u.winnerId);
        if (winner && u.paid) credit(winner.id, u.paid, 'Desfazer VENDIDO (anfitrião)');
        state.auction.status = 'open'; state.auction.result = null;
        const item = auctionItemById(u.itemId);
        if (item) { item.status = 'live'; item.soldTo = null; item.soldFor = null; }
        feed(`🔨 VENDIDO desfeito: "${state.auction.item}" volta ao leilão, ninguém pagou.`);
        return done({ undone: u.label });
      }
      if (u.kind === 'karaokeRemove') {
        if (!state.karaoke.queue.some((q) => q.id === u.item.id)) {
          state.karaoke.queue.splice(Math.min(u.index, state.karaoke.queue.length), 0, u.item);
        }
        return done({ undone: u.label });
      }
      if (u.kind === 'karaokeClearQueue') {
        const ids = new Set(state.karaoke.queue.map((q) => q.id));
        state.karaoke.queue = [...(u.items || []).filter((q) => !ids.has(q.id)), ...state.karaoke.queue];
        return done({ undone: u.label });
      }
      if (u.kind === 'musicRemove') {
        ensureMusicShapes();
        if (!state.music.queue.some((q) => q.id === u.item.id)) {
          state.music.queue.splice(Math.min(u.index, state.music.queue.length), 0, u.item);
        }
        return done({ undone: u.label });
      }
      if (u.kind === 'musicClearQueue') {
        ensureMusicShapes();
        const ids = new Set(state.music.queue.map((q) => q.id));
        state.music.queue = [...(u.items || []).filter((q) => !ids.has(q.id)), ...state.music.queue];
        return done({ undone: u.label });
      }
      if (u.kind === 'clearMoment') {
        if (state.moment) return fail('Já tem outro momento aberto — não dá para desfazer.');
        for (const [kind, oid, status] of u.statuses || []) {
          const obj = kind === 'poll' ? state.polls.find((x) => x.id === oid) : state.rounds.find((x) => x.id === oid);
          if (obj) obj.status = status;
        }
        state.moment = u.moment;
        return done({ undone: u.label });
      }
      return fail('Nada para desfazer agora.');
    }
    default:
      return fail('Ação desconhecida.');
  }
});

// Telão avisa que o vídeo acabou (player do YouTube): abre a votação
// com timer sem precisar do anfitrião. Só aceita a música que está
// tocando agora, pelo id dela.
app.post('/api/telao/karaoke-ended', async (req, res) => {
  ensureEconomyShapes();
  const cur = state.karaoke.current;
  if (!cur || cur.status !== 'playing' || String(req.body?.currentId || '') !== String(cur.id)) {
    return res.json({ ok: false });
  }
  openKaraokeVoting(cur);
  feed(`⭐ Votação aberta: nota de 0 a 5 para ${cur.personName}?`);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, votingEndsAt: cur.votingEndsAt });
});
setInterval(() => { try { maybeAutoCloseKaraokeVoting(); } catch (e) { console.error(e); } }, 1000);

// Anfitrião trocou de página no telão: a música para limpo, SEM
// votação (corte manual, igual trocar de música no karaoke-start),
// fila intacta para iniciar de novo quando ele voltar ao Karaokê.
app.post('/api/telao/karaoke-stop', async (req, res) => {
  ensureEconomyShapes();
  const cur = state.karaoke.current;
  if (!cur || cur.status !== 'playing' || String(req.body?.currentId || '') !== String(cur.id)) {
    return res.json({ ok: false });
  }
  state.karaoke.history.unshift({ ...cur, status: 'interrupted', result: null, finishedAt: Date.now() });
  state.karaoke.history = state.karaoke.history.slice(0, 20);
  state.karaoke.current = null;
  feed(`🎤 Karaokê parado pelo anfitrião: ${cur.personName} — ${cur.title}. A fila continua guardada.`);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, queueLength: state.karaoke.queue.length });
});

// Poder de anfitrião no telão (Daniel fica no controle o tempo todo):
// selecionar QUALQUER música da fila na tela principal e iniciar na
// hora, mesmo fora de ordem. A escolhida sai da fila e vira a atual;
// as outras mantêm a ordem. Com música tocando, exige confirmação
// (confirmReplace) e a anterior encerra SEM votação (foi cortada pelo
// anfitrião, não cantada até o fim). Com votação aberta, fecha a
// votação contando os votos já dados e aí troca.
app.post('/api/telao/karaoke-start', async (req, res) => {
  ensureEconomyShapes();
  const queueId = String(req.body?.queueId || '');
  const idx = state.karaoke.queue.findIndex((q) => q.id === queueId);
  if (idx < 0) return res.status(404).json({ error: 'Essa música não está mais na fila.' });
  const item = state.karaoke.queue[idx];
  if (!item.videoId) item.videoId = catalogVideoFor(item.title, item.artist);
  if (!item.videoId) return res.status(400).json({ error: `"${item.title}" está sem vídeo. Cole o link no painel do anfitrião.` });
  const cur = state.karaoke.current;
  if (cur && !req.body?.confirmReplace) {
    return res.status(409).json({ ok: false, needsConfirm: true,
      current: { personName: cur.personName, title: cur.title, status: cur.status } });
  }
  let closedVoting = null;
  if (cur && cur.status === 'voting') closedVoting = closeKaraokeVoting();
  else if (cur && cur.status === 'playing') {
    state.karaoke.history.unshift({ ...cur, status: 'interrupted', result: null, finishedAt: Date.now() });
    state.karaoke.history = state.karaoke.history.slice(0, 20);
    state.karaoke.current = null;
    feed(`🎤 ${cur.personName} foi interrompido pelo anfitrião no karaokê.`);
  }
  state.karaoke.queue.splice(idx, 1);
  state.karaoke.current = { ...item, startedAt: Date.now(), status: 'playing', votes: {} };
  feed(`🎤 Agora no karaokê: ${item.personName} — ${item.title}`);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, closedVoting, current: {
    id: item.id, personName: item.personName, title: item.title,
    artist: item.artist || '', videoId: item.videoId, status: 'playing',
  }, queueLength: state.karaoke.queue.length });
});

// Poder de anfitrião no telão: VENDIDO e cancelar pelo controle remoto,
// só para o leilão que está aberto agora (pelo id dele).
app.post('/api/telao/auction-sold', async (req, res) => {
  ensureEconomyShapes();
  if (!state.auction || state.auction.status !== 'open' ||
      String(req.body?.auctionId || '') !== String(state.auction.id)) {
    return res.status(409).json({ error: 'Esse leilão não está mais aberto.' });
  }
  const r = sellAuction();
  if (r.error) return res.status(400).json({ error: r.error });
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, ...r });
});
app.post('/api/telao/auction-cancel', async (req, res) => {
  ensureEconomyShapes();
  if (!state.auction || state.auction.status !== 'open' ||
      String(req.body?.auctionId || '') !== String(state.auction.id)) {
    return res.status(409).json({ error: 'Esse leilão não está mais aberto.' });
  }
  const r = cancelAuction();
  if (r.error) return res.status(400).json({ error: r.error });
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, ...r });
});

// Fila de músicas no telão (mesmo padrão do karaokê: o controle do
// anfitrião manda pelo id do item que está na tela).
app.post('/api/telao/music-start', async (req, res) => {
  ensureMusicShapes();
  const queueId = String(req.body?.queueId || '');
  const item = state.music.queue.find((q) => q.id === queueId);
  if (!item) return res.status(404).json({ error: 'Essa música não está mais na fila.' });
  const cur = state.music.current;
  if (cur && String(cur.id) !== queueId && !req.body?.confirmReplace) {
    return res.status(409).json({ ok: false, needsConfirm: true,
      current: { title: cur.title, personName: cur.personName } });
  }
  const started = startMusicItem(item);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, current: { id: started.id, title: started.title },
    queueLength: state.music.queue.length });
});
// Vídeo acabou (ou anfitrião pulou): a próxima entra sozinha.
app.post('/api/telao/music-ended', async (req, res) => {
  ensureMusicShapes();
  const cur = state.music.current;
  if (!cur || String(req.body?.currentId || '') !== String(cur.id)) {
    return res.json({ ok: false });
  }
  const next = advanceMusic();
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, current: next ? { id: next.id, title: next.title } : null,
    queueLength: state.music.queue.length });
});
// Trocou de página no telão: a música para e volta pra frente da fila
// (nada tocando escondido atrás de outra função, igual ao karaokê).
app.post('/api/telao/music-stop', async (req, res) => {
  ensureMusicShapes();
  const cur = state.music.current;
  if (!cur || String(req.body?.currentId || '') !== String(cur.id)) {
    return res.json({ ok: false });
  }
  const { startedAt, ...item } = cur;
  state.music.current = null;
  state.music.queue.unshift(item);
  feed(`🎵 Música parada pelo anfitrião: "${item.title}" voltou pra frente da fila.`);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, queueLength: state.music.queue.length });
});
app.post('/api/telao/music-remove', async (req, res) => {
  ensureMusicShapes();
  const idx = state.music.queue.findIndex((q) => q.id === String(req.body?.queueId || ''));
  if (idx < 0) return res.status(404).json({ error: 'Essa música não está mais na fila.' });
  const [item] = state.music.queue.splice(idx, 1);
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, removed: item.title, queueLength: state.music.queue.length });
});
app.post('/api/telao/music-clear', async (req, res) => {
  ensureMusicShapes();
  const removed = state.music.queue.length;
  state.music.queue = [];
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora.' }); }
  res.json({ ok: true, removed });
});

// Busca da fila de músicas: opções que tocam incorporadas no telão,
// sem gravar nada. A pessoa escolhe e aí sim entra na fila (grátis).
app.post('/api/participant/music-search', async (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  if (appLockedFor(personById(a.personId))) {
    return res.status(423).json({ error: 'O Delfesta abre no dia 24, às 22h, quando o anfitrião liberar. 🎄' });
  }
  const query = String(req.body?.query || '').trim().slice(0, 120);
  if (query.length < 2) return res.status(400).json({ error: 'Escreve o nome da música para buscar.' });
  const result = await searchMusicOptions(query, 6);
  res.json({ ok: true, query, ...result });
});

// Busca inteligente do botão Adicionar música: não grava nada na festa,
// só apresenta opções de karaokê com letra já conferidas como
// incorporáveis. A pessoa escolhe uma e aí sim entra na fila.
app.post('/api/participant/karaoke-search', async (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  if (appLockedFor(personById(a.personId))) {
    return res.status(423).json({ error: 'O Delfesta abre no dia 24, às 22h, quando o anfitrião liberar. 🎄' });
  }
  const query = String(req.body?.query || '').trim().slice(0, 120);
  if (query.length < 2) return res.status(400).json({ error: 'Escreve o nome da música para buscar.' });
  const result = await searchKaraokeOptions(query, 6);
  res.json({ ok: true, query, ...result });
});

// ---------- ações do participante ----------
app.post('/api/participant/action', async (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  const me = personById(a.personId);
  const { action, opId, ...p } = req.body || {};
  // Bloqueio do pré-lançamento é do servidor, não só da tela: enquanto
  // bloqueado, só identificação/avatar/prato/contribuição/troca passam.
  const LOCKED_ALLOWED = new Set(['leaveParty', 'confirmDish', 'addDish',
    'setAvatar', 'declareContribution', 'skipContribution', 'prepartyMission']);
  if (appLockedFor(me) && !LOCKED_ALLOWED.has(action)) {
    return res.status(423).json({ error: 'O Delfesta abre no dia 24, às 22h, quando o anfitrião liberar. 🎄' });
  }
  const replay = replayOp(opId ? me.id + ':' + opId : null);
  if (replay) return res.json({ ok: true, ...replay, replayed: true });
  const done = async (extra = {}) => {
    rememberOp(opId ? me.id + ':' + opId : null, extra);
    try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora. Confira a conexão e tente de novo — nada foi confirmado.' }); }
    res.json({ ok: true, ...extra });
  };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
    case 'setAvatar': {
      // Mini avatar DiceBear (estilo/seed/fundo) ou foto própria
      // comprimida no aparelho. Vale no pré-lançamento e depois, na
      // página de configuração — trocar reflete em toda notificação.
      const key = avatarKey(me);
      const prev = state.avatars[key] || null;
      let avatar;
      if (p.kind === 'photo') {
        if (!validAvatarPhoto(p.photo)) {
          return fail('Foto grande demais ou inválida. Tenta outra foto.');
        }
        avatar = { kind: 'photo', photo: p.photo, style: null, seed: null, bg: null };
      } else {
        const style = AVATAR_STYLES[p.style] ? String(p.style) : null;
        if (!style) return fail('Escolhe um estilo de avatar.');
        const seed = String(p.seed || '').trim().slice(0, 60);
        if (!seed) return fail('Sorteia um avatar primeiro.');
        const bg = /^[0-9a-f]{6}$/i.test(String(p.bg || '')) ? String(p.bg).toLowerCase() : 'b6e3f4';
        avatar = { kind: 'dicebear', style, seed, bg, photo: null };
      }
      avatar.version = (prev ? Math.trunc(Number(prev.version) || 1) : 0) + 1;
      avatar.personId = me.id;
      avatar.name = me.name;
      avatar.updatedAt = Date.now();
      state.avatars[key] = avatar;
      if (!prev) feed(`🎨 ${me.name} criou o avatar dele(a) no Delfesta!`, 'public', me.id);
      return done({ avatar: avatarView(me), message: prev ? 'Avatar atualizado!' : 'Avatar criado! 🎨' });
    }
    case 'declareContribution': {
      // Declaração voluntária (sugestão R$ 5 a R$ 20, aceita mais) para os presentes do
      // leilão/lojinha. Só registra e soma — pagamento é por fora,
      // combinado no grupo. Editar e retirar são permitidos.
      const key = avatarKey(me);
      const rec = onboardingRecord(me);
      if (p.amount === null || p.amount === '' || p.amount === 0) {
        delete state.contributions[key];
        rec.contributionAt = Date.now();
        return done({ contribution: null, contributions: contributionsView(),
          message: 'Declaração retirada. Sem problema nenhum!' });
      }
      const amount = Math.round((Number(String(p.amount).replace(',', '.')) || 0) * 100) / 100;
      if (!(amount >= 5) || !Number.isFinite(amount)) {
        return fail('A contribuição começa em R$ 5 (sugestão de R$ 5 a R$ 20, pode ser mais) — ou pula, que participa igual.');
      }
      const prev = state.contributions[key] || null;
      state.contributions[key] = {
        personId: me.id, rosterId: me.rosterId || null, name: me.name,
        amount, at: prev ? prev.at : Date.now(), updatedAt: Date.now(),
      };
      rec.contributionAt = Date.now();
      feed(`🎁 ${me.name} declarou R$ ${amount.toFixed(2).replace('.', ',')} para os presentes da festa!`,
        'public', me.id);
      return done({ contribution: amount, contributions: contributionsView(),
        message: `Obrigado! R$ ${amount.toFixed(2).replace('.', ',')} declarados para os presentes. 🎁` });
    }
    case 'skipContribution': {
      const rec = onboardingRecord(me);
      rec.contributionAt = Date.now();
      return done({ contribution: null, message: 'Sem problema — você participa igual!' });
    }
    case 'leaveParty': {
      // "Não sou eu / trocar de pessoa": apaga esta entrada para o nome
      // voltar a ficar livre e a pessoa certa tocar no nome dela.
      const name = me.name;
      removePersonData(me);
      feed(`${name} saiu pelo próprio aparelho (troca de pessoa).`, 'host');
      return done({ left: name, message: 'Você saiu. Agora toque no seu nome de verdade.' });
    }
    case 'decisionVote': {
      const dp = ensureDecisionPoll();
      if (dp.status !== 'open') return fail('Votação encerrada. O resultado está na tela principal.');
      if (!dp.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      dp.votes[me.id] = p.optionId; // um voto por pessoa; tocar na outra opção move o voto
      return done({ myVote: p.optionId, earned: 0 }); // votar não dá delfins
    }
    case 'vote': {
      const poll = state.polls.find((x) => x.id === p.pollId);
      if (!poll || poll.status !== 'open') return fail('Votação fechada ou inexistente.');
      if (!poll.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      poll.votes[me.id] = p.optionId;
      // Delfins novos só por missão secreta (Daniel, 25/12/2026):
      // votar não credita mais moeda.
      const earned = 0;
      return done({ earned, balance: effectiveBalance(me.id) });
    }
    case 'answerRound': {
      const round = state.rounds.find((x) => x.id === p.roundId);
      if (!round || round.status !== 'open') return fail('Rodada fechada ou inexistente.');
      if (!round.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      round.answers[me.id] = p.optionId;
      return done();
    }
    case 'addDish': {
      const dish = String(p.dish || '').trim().slice(0, 80);
      if (!dish) return fail('Escreva o prato que você vai levar.');
      state.dishes.push({ id: id(), who: me.name, dish, arrived: false, addedBy: me.id,
        house: me.house || null, rosterIds: me.rosterId ? [me.rosterId] : [] });
      return done({ message: 'Prato na lista. Obrigado!' });
    }
    case 'confirmDish': {
      // Primeira coisa ao entrar: confirmar o prato pré-setado, adicionar
      // o seu ou dizer que não traz nada. +10 delfins uma vez só.
      const rec = onboardingRecord(me);
      if (rec.dishAt) {
        return done({ already: true, earned: 0, balance: effectiveBalance(me.id),
          message: 'Prato já confirmado antes.' });
      }
      const mode = ['confirm', 'add', 'none'].includes(p.mode) ? p.mode : 'confirm';
      const mine = myPresetDishes(me);
      if (mode === 'confirm') {
        if (!mine.length) return fail('Você não tem prato pré-setado: adiciona o seu ou diz que não vai trazer nada.');
        for (const d of mine) { d.confirmedBy = me.id; d.confirmedAt = Date.now(); }
      } else if (mode === 'add') {
        const dish = String(p.dish || '').trim().slice(0, 80);
        if (!dish) return fail('Escreva o prato que você vai levar.');
        state.dishes.push({ id: id(), who: me.name, dish, arrived: false,
          house: me.house || null, rosterIds: me.rosterId ? [me.rosterId] : [],
          confirmedBy: me.id, confirmedAt: Date.now() });
        for (const d of mine) { d.confirmedBy = me.id; d.confirmedAt = Date.now(); }
      }
      rec.dishAt = Date.now();
      rec.dishMode = mode;
      // Sem crédito novo: delfins só por missão secreta (25/12/2026).
      feed(mode === 'none'
        ? `🍽️ ${me.name} confirmou a ceia (não traz prato desta vez).`
        : `🍽️ ${me.name} confirmou o prato da ceia!`, 'public', me.id);
      return done({ earned: 0, balance: effectiveBalance(me.id),
        message: mode === 'none' ? 'Tudo bem! A gente se vê na festa!' : 'Prato confirmado!' });
    }
    case 'prepartyMission': {
      // Missão pré-festa: música + palpite de atraso + mico/frase.
      // +10 uma vez por pessoa/roster (flag em onboardingRewards, que
      // sobrevive a liberar nome); editar na espera não paga de novo.
      if (p.personId !== undefined && String(p.personId) !== me.id) {
        return fail('Só dá para responder a missão da própria sessão.');
      }
      const key = onboardingKey(me);
      const existing = (state.prepartyMissions || {})[key] || null;
      if (existing && !appLockedFor(me)) {
        return fail('A missão pré-festa já fechou com a liberação do app — suas respostas ficaram guardadas.');
      }
      const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
      const song = clean(p.song, 120);
      const story = clean(p.story, 280);
      if (song.length < 2) return fail('Conta qual música não pode faltar amanhã.');
      if (story.length < 3) return fail('Conta um mico leve ou uma frase clássica da família.');
      const late = guestById(String(p.lateRosterId || ''));
      if (!late) return fail('Escolhe quem da família vai chegar mais atrasado.');
      if (!state.prepartyMissions || typeof state.prepartyMissions !== 'object') state.prepartyMissions = {};
      const now = Date.now();
      state.prepartyMissions[key] = {
        personId: me.id, rosterId: me.rosterId || null, name: me.name, house: me.house || null,
        song, lateRosterId: late.id, lateName: late.name, story,
        at: existing ? existing.at : now, updatedAt: now,
      };
      const rec = onboardingRecord(me);
      const earned = 0; // delfins só por missão secreta (25/12/2026)
      if (!rec.prepartyAt) {
        rec.prepartyAt = now;
        feed(`🎯 ${me.name} completou a missão pré-festa!`, 'public', me.id);
      }
      return done({ earned, balance: effectiveBalance(me.id),
        prepartyMission: prepartyMissionView(state.prepartyMissions[key]),
        message: 'Missão pré-festa registrada! 🎯' });
    }
    case 'completeTour': {
      // Tour guiado até o fim: +10 uma vez só. Pular não chama isto;
      // rever pela aba Eu chama de novo e não credita outra vez.
      const rec = onboardingRecord(me);
      if (rec.tourAt) {
        return done({ already: true, earned: 0, balance: effectiveBalance(me.id),
          message: 'Tour já visto.' });
      }
      rec.tourAt = Date.now(); // sem crédito: delfins só por missão secreta
      return done({ earned: 0, balance: effectiveBalance(me.id),
        message: 'Tour completo! Boa festa!' });
    }
    case 'missionDone': {
      const wave = state.missionWave && !state.missionWave.revealedAt ? state.missionWave.assignments[me.id] : null;
      if (wave) {
        if (wave.role !== 'missao') return fail('Nesta onda você é observador: descubra quem tem a missão!');
        if (wave.claimed) return done({ message: 'Já avisado! O ponto entra na revelação. 🕶️', already: true });
        wave.claimed = true;
        feed(`🕶️ ${me.name} diz que cumpriu a missão secreta.`, 'host');
        return done({ message: 'Avisado! O ponto entra na revelação. 🕶️' });
      }
      const mission = state.missions.find((m) => m.personId === me.id);
      if (!mission) return fail('Você não tem missão (ainda).');
      if (mission.done) return done({ message: 'Missão já confirmada pelo anfitrião. ✅', already: true });
      if (mission.claimed) return done({ message: 'Já avisado! O anfitrião confirma e lança os pontos.', already: true });
      mission.claimed = true;
      // Só o anfitrião vê: ninguém mais pode saber que missão secreta existe.
      feed(`🕶️ ${me.name} diz que cumpriu a missão secreta. Anfitrião, confirma aí!`, 'host');
      return done({ message: 'Avisado! O anfitrião confirma e lança os pontos.' });
    }
    // ---------- economia Delfins (participante) ----------
    // Idempotência: o handler já faz replay por personId:opId antes do
    // switch, então reenvio/duplo toque nunca debita duas vezes.
    case 'transfer': {
      if (!economyOn()) return fail('A economia Delfins está desligada agora.');
      const to = personById(p.toPersonId);
      if (!to) return fail('Pessoa não encontrada.');
      if (to.id === me.id) return fail('Não dá para mandar delfins para você mesmo.');
      if (!isIntIn(p.amount, 1, 10000)) return fail('Informe um valor inteiro de delfins (1 ou mais).');
      const amount = Number(p.amount);
      ensureWallet(me); ensureWallet(to);
      if (!debit(me.id, amount, `Pix da festa para ${to.name}`, to)) {
        return fail(`Saldo insuficiente: você tem ${effectiveBalance(me.id)} delfins.`);
      }
      credit(to.id, amount, `Pix da festa de ${me.name}`, me);
      // Transferência NÃO vai pro feed público (privacidade).
      return done({ balance: effectiveBalance(me.id), toName: to.name, amount });
    }
    case 'buyShopItem': {
      if (!economyOn()) return fail('A economia Delfins está desligada agora.');
      ensureEconomyShapes();
      const item = state.shop.items.find((i) => i.id === p.itemId);
      if (!item || !item.active) return fail('Item não disponível na lojinha.');
      if (item.stock !== null && item.stock <= 0) return fail(`"${item.name}" esgotou na lojinha.`);
      if (!debit(me.id, item.price, `Lojinha: ${item.name}`)) {
        return fail(`Saldo insuficiente: "${item.name}" custa ${item.price} e você tem ${effectiveBalance(me.id)} delfins.`);
      }
      if (item.stock !== null) item.stock -= 1;
      feed(`🛍️ ${me.name} comprou "${item.name}" na lojinha!`, 'public', me.id);
      return done({ balance: effectiveBalance(me.id), item: { id: item.id, name: item.name, desc: item.desc || '', link: item.link || null, price: item.price, stock: item.stock } });
    }
    case 'auctionBid': {
      if (!economyOn()) return fail('A economia Delfins está desligada agora.');
      ensureEconomyShapes();
      const auction = state.auction;
      if (!auction || auction.status !== 'open') return fail('Nenhum leilão aberto agora.');
      const leader = auctionLeader(auction);
      // Lance rápido +10/+20 (25/12/2026, pedido do Daniel): um toque
      // no celular soma sobre o valor vigente NO SERVIDOR — cliques
      // simultâneos serializam aqui, cada um soma sobre o anterior,
      // ninguém gera valor errado. Sem líder, soma sobre o lance
      // inicial (o botão mostra o valor que vai ficar).
      let amount, delta = null;
      if (p.increment !== undefined && p.increment !== null) {
        if (![10, 20].includes(Number(p.increment))) return fail('Lance rápido é +10 ou +20 delfins.');
        delta = Number(p.increment);
        amount = (leader ? leader.amount : auction.minPrice) + delta;
      } else {
        if (!isIntIn(p.amount, 1, 10000)) return fail('Lance deve ser um inteiro de delfins.');
        amount = Number(p.amount);
        delta = amount - (leader ? leader.amount : auction.minPrice);
      }
      if (leader && leader.personId === me.id) {
        return fail(`Você já está ganhando com ${leader.amount} delfins. Espera alguém cobrir!`);
      }
      const minimum = leader ? leader.amount + 1 : auction.minPrice;
      if (amount < minimum) {
        return fail(leader
          ? `${leader.personName} está ganhando com ${leader.amount}. Seu lance precisa ser pelo menos ${minimum} delfins.`
          : `O lance inicial é ${auction.minPrice} delfins.`);
      }
      if (amount > effectiveBalance(me.id)) {
        return fail(`Lance maior que seu saldo (${effectiveBalance(me.id)} delfins). Ninguém oferta além do que tem.`);
      }
      auction.seq = (auction.seq || 0) + 1;
      auction.bids.push({ personId: me.id, personName: me.name, amount, delta, at: Date.now(), seq: auction.seq });
      return done({ myBid: amount, currentBid: amount, delta, leaderId: me.id, leaderName: me.name,
        seq: auction.seq, bidCount: auction.bids.length, balance: effectiveBalance(me.id),
        auction: auctionView(me),
        message: `BUM! +${delta} — você está ganhando com ${amount} delfins! 👑` });
    }
    // ---------- karaokê (participante) ----------
    case 'karaokeRequest': {
      ensureEconomyShapes();
      // Limite aprovado na auditoria UX: no máximo 2 pedidos na fila por
      // pessoa (cantando agora não conta como pedido na fila). A fila é
      // da família inteira, não de quem pede mais.
      const myQueued = state.karaoke.queue.filter((q) => q.personId === me.id).length;
      if (myQueued >= 2) {
        return fail('Você já tem 2 músicas na fila — esse é o limite por pessoa. '
          + 'Quando uma tocar, pode pedir outra.');
      }
      let videoId = null, embeddable = null, swapped = false, channel = '';
      const catalogItem = Number.isInteger(p.catalogIndex) ? KARAOKE_CATALOG[p.catalogIndex] : null;
      if (catalogItem) {
        p.title = catalogItem.title; p.artist = catalogItem.artist;
        videoId = catalogItem.videoId || null; embeddable = true; channel = catalogItem.channel || '';
      }
      // Pedido por nome (música/artista) fora do catálogo: busca um karaokê
      // incorporável de verdade; se não achar, avisa já no celular.
      const query = String(p.query || '').trim().slice(0, 120);
      if (!videoId && query && !p.url && !p.videoId) {
        videoId = catalogVideoFor(query, '');
        if (videoId) { embeddable = true; }
        else {
          const found = await searchKaraokeVideo(query);
          if (!found) return fail('Não achei um karaokê dessa música que toque no telão. '
            + 'Tenta escrever título + artista, escolhe do catálogo ou cola um link do YouTube.');
          videoId = found.videoId; embeddable = true; channel = found.channel || '';
          p.title = found.title || query;
          if (found.artist) p.artist = found.artist;
        }
      }
      if (p.url || p.videoId) {
        videoId = extractVideoId(p.videoId || p.url);
        if (!videoId) return fail('Link do YouTube inválido. Cole o link do vídeo (watch, youtu.be, shorts ou embed).');
        const o = await youtubeOembed(videoId);
        if (p.selectedKaraoke) {
          // Opção da busca inteligente: o servidor confere de novo para
          // nunca aceitar clipe/música original disfarçado de karaokê.
          if (!o?.embeddable || !isKaraokeVideo(o.title, o.author)) {
            return fail('Essa opção não é um karaokê que toque no telão. Busca de novo e escolhe outra.');
          }
          embeddable = true;
          p.title = cleanKaraokeTitle(o.title || p.title);
          channel = o.author || String(p.channel || '').slice(0, 80);
        } else if (o) {
          embeddable = o.embeddable;
          if (!p.title && o.title) p.title = o.title;
          channel = o.author || '';
          if (!o.embeddable) {
            // Dono bloqueou incorporação: troca sozinho por karaokê da mesma
            // música que toca dentro do app. Se não houver, o pedido entra
            // marcado e o telão abre no app oficial do YouTube da TV.
            const alt = await searchKaraokeVideo(p.title || query);
            if (alt && alt.videoId !== videoId) {
              videoId = alt.videoId; embeddable = true; swapped = true; channel = alt.channel || '';
            }
          }
        }
      }
      if (!videoId && !p.url && !p.videoId && !query) videoId = catalogVideoFor(p.title, p.artist);
      if (videoId && embeddable === null) embeddable = true;
      const title = String(p.title || '').trim().slice(0, 80) || (videoId ? 'Música do link' : '');
      if (!title) return fail('Informe a música (título, busca ou link do YouTube).');
      const item = {
        id: id(), personId: me.id, personName: me.name, title,
        artist: String(p.artist || '').trim().slice(0, 60),
        videoId, embeddable: embeddable !== false, channel,
        requestedAt: Date.now(), skipPaid: false,
      };
      state.karaoke.queue.push(item);
      feed(`🎤 ${me.name} pediu "${title}" no karaokê`, 'public', me.id);
      return done({ position: state.karaoke.queue.length, queueId: item.id,
        hasVideo: !!videoId, embeddable: item.embeddable, swapped,
        message: swapped
          ? 'Esse vídeo não toca dentro do app, então troquei por um karaokê da mesma música que toca no telão. Pedido na fila!'
          : item.embeddable
            ? 'Pedido na fila! O karaokê já está pronto pro telão.'
            : 'Pedido na fila! Esse vídeo só abre no app do YouTube da TV — o telão abre sozinho na sua vez.' });
    }
    case 'karaokeSkipQueue': {
      if (!economyOn()) return fail('A economia Delfins está desligada agora.');
      ensureEconomyShapes();
      // Furar fila: 40 delfins, 1 vez por pessoa na festa (Daniel, 25/12/2026).
      if (state.karaoke.skipUsed && state.karaoke.skipUsed[me.id]) {
        return fail('Você já usou seu furo de fila nesta festa — é 1 vez por pessoa. '
          + 'Sua música segue na fila na ordem normal.');
      }
      const idx = p.queueId
        ? state.karaoke.queue.findIndex((q) => q.id === p.queueId && q.personId === me.id)
        : state.karaoke.queue.findIndex((q, i) => q.personId === me.id && i > 0);
      if (idx < 0) return fail('Esse pedido não está na fila para furar. Peça uma música primeiro!');
      if (idx === 0) return fail('Essa música já é a próxima da fila — sem precisar pagar!');
      if (!debit(me.id, SKIP_QUEUE_PRICE, 'Furar fila do karaokê')) {
        return fail(`Furar a fila custa ${SKIP_QUEUE_PRICE} delfins e você tem ${effectiveBalance(me.id)}.`);
      }
      const [item] = state.karaoke.queue.splice(idx, 1);
      item.skipPaid = true;
      if (!state.karaoke.skipUsed) state.karaoke.skipUsed = {};
      state.karaoke.skipUsed[me.id] = true;
      state.karaoke.queue.unshift(item); // frente da fila, atrás da current
      feed(`🎤 ${me.name} furou a fila do karaokê com "${item.title}"!`, 'public', me.id);
      return done({ balance: effectiveBalance(me.id), position: 1, queueId: item.id, title: item.title,
        message: `"${item.title}" furou a fila por ${SKIP_QUEUE_PRICE} delfins e agora é a nº 1. Saldo: ${effectiveBalance(me.id)} delfins.` });
    }
    case 'karaokeRemoveOwn': {
      ensureEconomyShapes();
      const idx = state.karaoke.queue.findIndex((q) => q.id === p.queueId);
      if (idx < 0) return fail('Essa música já saiu da fila.');
      if (state.karaoke.queue[idx].personId !== me.id) {
        return fail('Você só pode tirar da fila uma música pedida por você.');
      }
      const [removed] = state.karaoke.queue.splice(idx, 1);
      feed(`🎤 ${me.name} tirou "${removed.title}" da fila do karaokê`, 'public', me.id);
      return done({ queueId: removed.id, title: removed.title,
        message: `"${removed.title}" saiu da fila.` });
    }
    // ---------- fila de músicas (participante): grátis, sem delfins ----------
    case 'musicRequest': {
      ensureMusicShapes();
      const myQueued = state.music.queue.filter((q) => q.personId === me.id).length;
      if (!musicUnlimitedFor(me) && myQueued >= MUSIC_LIMIT_PER_PERSON) {
        return fail(`Você já tem ${MUSIC_LIMIT_PER_PERSON} músicas na fila — esse é o limite por pessoa. `
          + 'Quando uma tocar, pode pedir outra.');
      }
      let videoId = null, title = '', artist = '', channel = '';
      const playlistItem = Number.isInteger(p.playlistIndex) ? MUSIC_PLAYLIST[p.playlistIndex] : null;
      if (playlistItem) {
        ({ title, artist, videoId, channel } = playlistItem);
      } else if (p.url || p.videoId) {
        videoId = extractVideoId(p.videoId || p.url);
        if (!videoId) return fail('Link do YouTube inválido. Cole o link do vídeo (watch, youtu.be, shorts ou embed).');
        const o = await youtubeOembed(videoId);
        if (!o || !o.embeddable) {
          return fail('Esse vídeo não toca dentro do app do telão. Escolhe outro na busca ou cola outro link.');
        }
        title = String(p.title || o.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        artist = String(p.artist || '').trim().slice(0, 60);
        channel = o.author || String(p.channel || '').slice(0, 80);
      } else if (String(p.query || '').trim()) {
        const { options } = await searchMusicOptions(String(p.query).trim(), 1);
        if (!options.length) {
          return fail('Não achei essa música tocável no telão. Tenta título + artista, escolhe da playlist de pagode ou cola um link do YouTube.');
        }
        ({ title, artist, videoId, channel } = options[0]);
      }
      if (!videoId || !title) return fail('Informe a música (busca, playlist de pagode ou link do YouTube).');
      const dup = [...state.music.queue, ...(state.music.current ? [state.music.current] : [])]
        .some((q) => q.videoId === videoId);
      if (dup) return fail(`"${title}" já está na fila (ou tocando agora). Pede outra!`);
      const item = {
        id: id(), personId: me.id, personName: me.name, title, artist, videoId, channel,
        seed: false, requestedAt: Date.now(),
      };
      state.music.queue.push(item);
      feed(`🎵 ${me.name} adicionou "${title}" na fila de músicas`, 'public', me.id);
      return done({ position: state.music.queue.length, queueId: item.id,
        message: `"${title}" entrou na fila de músicas, na posição ${state.music.queue.length}. Sem custo de delfins! 🎵` });
    }
    case 'musicRemoveOwn': {
      ensureMusicShapes();
      const idx = state.music.queue.findIndex((q) => q.id === p.queueId);
      if (idx < 0) return fail('Essa música já saiu da fila.');
      if (state.music.queue[idx].personId !== me.id) {
        return fail('Você só pode tirar da fila uma música pedida por você.');
      }
      const [removed] = state.music.queue.splice(idx, 1);
      feed(`🎵 ${me.name} tirou "${removed.title}" da fila de músicas`, 'public', me.id);
      return done({ queueId: removed.id, title: removed.title,
        message: `"${removed.title}" saiu da fila de músicas.` });
    }
    case 'karaokeVote': {
      ensureEconomyShapes();
      const cur = state.karaoke.current;
      if (!cur || cur.status !== 'voting') return fail('Nenhuma votação de karaokê aberta agora.');
      if (cur.personId === me.id) return fail('Cantor não vota na própria performance!');
      if (!isIntIn(p.stars, 0, 5)) return fail('Nota de 0 a 5.');
      const stars = Number(p.stars);
      if (!cur.votes || typeof cur.votes !== 'object') cur.votes = {};
      const first = !(me.id in cur.votes);
      cur.votes[me.id] = stars; // trocar a nota pode, pagar de novo não
      const earnedCents = 0; // votar não credita mais (25/12/2026)
      const closed = maybeAutoCloseKaraokeVoting(); // maioria votou: resultado já sai
      const w = ensureWallet(me);
      return done({ stars, earned: 0, earnedCents, balance: effectiveBalance(me.id),
        cents: w ? Math.trunc(Number(w.cents) || 0) : 0, closedVoting: closed || undefined });
    }
    default:
      return fail('Ação desconhecida.');
  }
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Rota não encontrada.' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

load().then(() => {
  ensurePush();
  const server = app.listen(PORT, '0.0.0.0', () => console.log(`Delfesta rodando em http://0.0.0.0:${PORT}`));
  // Keep-alive maior que o do proxy (Render/Cloudflare): o padrão do
  // Node (5s) fecha o socket ocioso antes do proxy e a próxima
  // requisição reusada morre no meio da resposta — foi o que derrubou
  // a resposta dos lances em 23/12/2026, com o lance já registrado.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
});
