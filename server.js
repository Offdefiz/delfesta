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
function emptyState() {
  return {
    party: null, // { name, code, codeCustomized, phase, pinSalt, pinHash, createdAt }
    people: [], // { id, name, type, personalCode, present, missionId, rosterId, house, note, role }
    // Lista oficial de convidados: a definição (nomes/casas) vive no código
    // (ROSTER); aqui ficam só os ajustes do anfitrião, persistidos, para
    // ele editar sem código: names/types/houses/notes por convidado,
    // added = convidados novos, removed = ids retirados da lista.
    roster: { types: {}, names: {}, houses: {}, notes: {}, added: [], removed: [] },
    housePoints: {}, // legado: casas NÃO são times (lista é só quem é quem)
    teams: { drawnAt: null, assignments: {}, points: { vermelho: 0, verde: 0 } }, // 2 grupos sorteados
    missionWave: null, // onda de missão secreta: só alguns têm missão
    dishes: null, // lista de pratos da ceia: quem leva o quê (null = semear a lista do Daniel)
    scoreEntries: [],
    pendingPoints: [], // ponto de quem não tem casa: NÃO descartado, aguarda o anfitrião
    moment: null, // { kind: 'quiz'|'poll'|'bugiganga', id } — um momento por vez
    missions: [], // { id, text, audience, personId, done }
    polls: [], // Quem é mais provável? { id, question, options:[{id,label,personId,house}], status, votes }
    rounds: [], // só quiz
    bugiganga: { gifts: [], order: { adultos: [], criancas: [] }, turn: { adultos: 0, criancas: 0 }, started: false },
    feed: [], // eventos públicos para o telão
    // Push: chaves VAPID + inscrições. PRIVADO — nunca sai em publicState
    // (só a contagem, e só para o anfitrião). Persiste junto do estado
    // (Supabase), então a chave não troca a cada restart/deploy.
    push: { vapid: null, subscriptions: [], fcmTokens: [] }, // subs web; fcmTokens: { token, personId, role, at }
    stateVersion: 0, // sobe a cada mutação persistida (cliente evita redesenhar à toa)
    processedOps: {}, // opId -> resultado (idempotência de reenvio/duplo toque)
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
// Persistência serializada: cada gravação entra numa fila com o retrato
// do estado daquele instante; uma gravação antiga nunca sobrescreve uma
// nova, e quem chama pode aguardar a confirmação antes de responder
// sucesso ao cliente. Arquivo local é escrito de forma atômica
// (temporário + rename): queda no meio não corrompe o estado.
let saveQueue = Promise.resolve();
let persistenceBlocked = false; // carga do banco falhou: não sobrescrever às cegas
function save() {
  state.stateVersion = (Number(state.stateVersion) || 0) + 1;
  const snapshot = JSON.stringify(state);
  const run = async () => {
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
  };
  saveQueue = saveQueue.then(run, run);
  saveQueue.catch((e) => console.error('Erro ao persistir estado:', e.message));
  return saveQueue;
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
  if (!state.housePoints || typeof state.housePoints !== 'object') state.housePoints = {};
  if (!state.processedOps || typeof state.processedOps !== 'object') state.processedOps = {};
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
    'Sabrina e Lucas': 3, 'Daniel e Letícia': 1, 'Geovanna': 7 };
  if (Array.isArray(state.dishes)) {
    for (const d of state.dishes) if (d.house === undefined) d.house = DISH_HOUSE[d.who] || null;
    for (const d of state.dishes) if (d.who === 'Mamis') d.who = 'Tia Sandra';
  }
  if (!Array.isArray(state.dishes)) {
    state.dishes = [
      ['Tia Sandra', 'Farofa'], ['Tia Sandra', 'Pudim'],
      ['Tia Bia', 'Salada'], ['Tia Bia', 'Bolo'],
      ['Tia Sônia', 'Arroz'], ['Tia Sônia', 'Chester'],
      ['Bianca', 'Tutu de feijão'], ['Bianca', 'Sobremesa'],
      ['Sabrina e Lucas', 'Lombo ou tender'],
      ['Daniel e Letícia', 'Sobremesa'],
      ['Tia Simone', 'Bebidas'],
      ['Geovanna', 'Batata gratinada'], ['Geovanna', 'Mousse de maracujá'],
    ].map(([who, dish]) => ({ id: id(), who, dish, arrived: false, house: DISH_HOUSE[who] || null }));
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
  return false;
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
  const migratedPartyCode = normalizeState();
  if (migratedPartyCode && !persistenceBlocked) {
    try { await save(); console.log('Código da festa migrado para o padrão combinado.'); }
    catch (e) { console.error('Erro ao persistir migração do código da festa:', e.message); }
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
function feed(text, audience = 'public') {
  state.feed.unshift({ id: id(), text, at: Date.now(), audience });
  state.feed = state.feed.slice(0, 30);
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
function rosterView() {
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
function teamOf(person) { return person && state.teams ? state.teams.assignments[person.id] || null : null; }
function awardTeamPoints(team, points, reason, origin, opts = {}) {
  if (!state.teams.points) state.teams.points = { vermelho: 0, verde: 0 };
  const DISH_HOUSE = { 'Tia Sandra': 2, 'Tia Bia': 6, 'Tia Sônia': 1, 'Bianca': 5,
    'Sabrina e Lucas': 3, 'Daniel e Letícia': 1, 'Geovanna': 7 };
  if (Array.isArray(state.dishes)) {
    for (const d of state.dishes) if (d.house === undefined) d.house = DISH_HOUSE[d.who] || null;
    for (const d of state.dishes) if (d.who === 'Mamis') d.who = 'Tia Sandra';
  }
  if (!Array.isArray(state.dishes)) {
    state.dishes = [
      ['Tia Sandra', 'Farofa'], ['Tia Sandra', 'Pudim'],
      ['Tia Bia', 'Salada'], ['Tia Bia', 'Bolo'],
      ['Tia Sônia', 'Arroz'], ['Tia Sônia', 'Chester'],
      ['Bianca', 'Tutu de feijão'], ['Bianca', 'Sobremesa'],
      ['Sabrina e Lucas', 'Lombo ou tender'],
      ['Daniel e Letícia', 'Sobremesa'],
      ['Tia Simone', 'Bebidas'],
      ['Geovanna', 'Batata gratinada'], ['Geovanna', 'Mousse de maracujá'],
    ].map(([who, dish]) => ({ id: id(), who, dish, arrived: false, house: DISH_HOUSE[who] || null }));
  }
  state.teams.points[team] = Number(state.teams.points[team] || 0) + points;
  const person = opts.person || null;
  state.scoreEntries.unshift({ id: id(), team, personId: person ? person.id : null, value: points, reason, origin, at: Date.now() });
  const who = person ? `${person.name} fez` : TEAM_LABEL[team] + ':';
  if (opts.secret) {
    feed(`${who} ${points} ponto(s) para o ${TEAM_LABEL[team]} — ${reason}`, 'host');
    feed(`${TEAM_LABEL[team]} ganhou ${points} ponto(s) — conquista da festa 🎉`);
  } else feed(`${who} ${points} ponto(s) para o ${TEAM_LABEL[team]} — ${reason}`);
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
    feed(`${who} ${points} ponto(s) para a Casa ${house} — ${reason}`, 'host');
    feed(`${who} ${points} ponto(s) para a Casa ${house} — conquista da festa 🎉`);
  } else {
    feed(`${who} ${points} ponto(s) para a Casa ${house} — ${reason}`);
  }
  return { pending: false, house, points: state.housePoints[house] };
}
function closeOpenMoment(exceptKind, exceptId) {
  for (const r of state.rounds) if (r.status === 'open' && !(exceptKind === 'quiz' && exceptId === r.id)) r.status = 'closed';
  for (const x of state.polls) if (x.status === 'open' && !(exceptKind === 'poll' && exceptId === x.id)) x.status = 'closed';
}

// ---------- visibilidade por papel ----------
function publicState(role, personId) {
  const s = state;
  const me = personId ? personById(personId) : null;
  const out = {
    version: Number(s.stateVersion) || 0,
    party: s.party ? { name: s.party.name, phase: s.party.phase, code: role === 'host' ? s.party.code : undefined } : null,
    people: s.people.map((p) => ({
      id: p.id, name: p.name, type: p.type, present: p.present,
      rosterId: p.rosterId || null, house: p.house || null, note: p.note || null, role: p.role || null,
      ...(role === 'host' ? { personalCode: p.personalCode, preRegistered: p.preRegistered, missionDone: p.missionDone } : {}),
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
    dishes: s.dishes || [],
    missionWave: s.missionWave ? {
      active: !s.missionWave.revealedAt, revealedAt: s.missionWave.revealedAt || null,
      results: s.missionWave.revealedAt ? Object.entries(s.missionWave.assignments)
        .filter(([, a]) => a.role === 'missao')
        .map(([pid, a]) => ({ name: personById(pid)?.name, text: a.text, done: !!a.done, points: a.points })) : [],
    } : null,
    ...(role === 'host' ? { roster: rosterView() } : {}),
    moment: s.moment || null,
    // Motivo de missão secreta nunca sai para telão/participante (inclusive
    // registros antigos já persistidos): vira texto neutro, contagem intacta.
    scoreEntries: s.scoreEntries.slice(0, 30).map((e) =>
      role === 'host' || !SECRET_RE.test(e.reason || '') ? e : { ...e, reason: 'Conquista da festa' }),
    // Feed: evento 'host' e qualquer texto legado de missão secreta só
    // aparecem para o anfitrião autenticado.
    feed: s.feed.filter((f) => role === 'host' || (f.audience !== 'host' && !SECRET_RE.test(f.text || ''))),
    polls: (role === 'host' ? s.polls.slice(0, 5) : s.polls.filter((x) => s.moment && s.moment.kind === 'poll' && s.moment.id === x.id)).map((poll) => ({
      id: poll.id, question: poll.question, options: poll.options, status: poll.status,
      counts: poll.options.map((o) => Object.values(poll.votes).filter((v) => v === o.id).length),
      totalVotes: Object.keys(poll.votes).length,
      myVote: me ? poll.votes[me.id] || null : null,
      ...(role === 'host' ? { votes: poll.votes } : {}),
    })),
    rounds: (role === 'host' ? s.rounds.slice(0, 5) : s.rounds.filter((x) => s.moment && s.moment.kind === 'quiz' && s.moment.id === x.id)).map((r) => ({
      id: r.id, type: r.type, title: r.title, question: r.question, options: r.options,
      status: r.status, totalAnswers: Object.keys(r.answers).length,
      myAnswer: me ? r.answers[me.id] || null : null,
      correctOption: r.status === 'closed' || role === 'host' ? r.correctOption : undefined,
      counts: r.options.map((o) => Object.values(r.answers).filter((v) => v === o.id).length),
    })),
    bugiganga: {
      started: s.bugiganga.started,
      gifts: s.bugiganga.gifts.map((g) => ({
        id: g.id, pool: g.pool, broughtBy: g.broughtBy, ownerId: g.ownerId,
        description: g.opened ? g.description : null, opened: g.opened, steals: g.steals,
      })),
      order: s.bugiganga.order, turn: s.bugiganga.turn,
    },
  };
  if (role === 'host') {
    out.missions = s.missions.map((m) => ({ ...m, personName: personById(m.personId)?.name }));
    out.pendingPoints = s.pendingPoints;
    out.pushSubscribers = (s.push?.subscriptions || []).length + (s.push?.fcmTokens || []).length; // só a contagem
  }
  if (me) {
    const wave = s.missionWave && !s.missionWave.revealedAt ? s.missionWave.assignments[me.id] : null;
    const mission = s.missions.find((m) => m.personId === me.id);
    out.me = {
      id: me.id, name: me.name, type: me.type,
      rosterId: me.rosterId || null, house: me.house || null, note: me.note || null, role: me.role || null,
      team: s.teams?.assignments?.[me.id] || null,
      mission: wave ? { role: wave.role, text: wave.text || null, done: !!wave.done, claimed: !!wave.claimed, points: wave.points || 10 }
        : mission ? { role: 'missao', text: mission.text, done: mission.done } : null,
    };
  }
  return out;
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  if (req.path === '/' || req.path === '/index.html' || req.path === '/sw.js') {
    res.set('Cache-Control', 'no-cache');
  }
  next();
});
app.use(express.json({ limit: '256kb' }));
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
    .set('Cache-Control', 'public, max-age=3600')
    .send(Buffer.from(apk, 'base64'));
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

app.get('/healthz', (req, res) => res.json({ ok: true, persistence: persistenceBlocked ? 'blocked' : (pgPool ? 'postgres' : 'file'), version: Number(state.stateVersion) || 0 }));
app.get('/api/status', (req, res) => res.json({ partyExists: !!state.party }));

function auth(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  return verifyToken(t);
}
function requireHost(req, res) {
  const a = auth(req);
  if (!a || a.role !== 'host') { res.status(401).json({ error: 'Sessão de anfitrião inválida. Entre com o PIN.' }); return null; }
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
    save();
    return res.json({ ok: true, already: true });
  }
  const record = {
    endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth },
    personId, role: a ? a.role : 'guest', at: Date.now(),
  };
  state.push.subscriptions.push(record);
  save();
  // Boas-vindas na hora: a prova de que funcionou, logo após instalar/ativar.
  let welcomeSent = false;
  try {
    await sendPush(record, {
      title: 'Você entrou pro Delfesta 🎉',
      body: 'Pronto! Os avisos da festa chegam por aqui. Até o dia 25!',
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
    save();
    return res.json({ ok: true, already: true, fcmConfigured: !!fcmServiceAccount() || !!process.env.PUSH_MOCK_FILE });
  }
  const record = { token, personId, role: a ? a.role : 'guest', at: Date.now() };
  state.push.fcmTokens.push(record);
  save();
  let welcomeSent = false;
  try {
    await sendFcm(token, {
      title: 'Você entrou pro Delfesta 🎉',
      body: 'Pronto! Os avisos da festa chegam por aqui. Até o dia 25!',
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
  if (state.party) return res.status(409).json({ error: 'A festa já existe. Entre com o PIN.' });
  const { pin, pinConfirm, partyName } = req.body || {};
  if (!/^\d{4,8}$/.test(String(pin || ''))) return res.status(400).json({ error: 'PIN deve ter de 4 a 8 dígitos.' });
  // Correção da armadilha nº 1: confirmação dupla do PIN na criação.
  if (String(pin) !== String(pinConfirm)) return res.status(400).json({ error: 'PIN e confirmação não batem. Digite de novo.' });
  const salt = crypto.randomBytes(16).toString('hex');
  state.party = {
    name: String(partyName || 'Festa da família').slice(0, 80),
    code: DEFAULT_PARTY_CODE, codeCustomized: true, codeVersion: 2, phase: 'preparacao',
    pinSalt: salt, pinHash: hashPin(pin, salt), createdAt: Date.now(),
  };
  feed(`Festa "${state.party.name}" criada!`);
  save();
  res.json({ token: makeToken({ role: 'host' }), partyCode: state.party.code });
});

app.post('/api/host/login', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'Nenhuma festa criada ainda. Crie a festa primeiro.' });
  const now = Date.now();
  const ip = req.ip || 'local';
  const attempts = (loginAttempts.get(ip) || []).filter((ts) => now - ts < 60_000);
  if (attempts.length >= 10 || now < hostLockUntil) {
    return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto e tente de novo.' });
  }
  const { pin } = req.body || {};
  const ok = crypto.timingSafeEqual(
    Buffer.from(hashPin(pin || '', state.party.pinSalt)),
    Buffer.from(state.party.pinHash)
  );
  if (!ok) {
    attempts.push(now);
    loginAttempts.set(ip, attempts);
    hostFailures += 1;
    if (hostFailures >= 5) { hostLockUntil = now + 60_000; hostFailures = 0; }
    return res.status(401).json({ error: 'PIN incorreto.' });
  }
  hostFailures = 0;
  loginAttempts.delete(ip);
  res.json({ token: makeToken({ role: 'host' }), partyCode: state.party.code });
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
// Lista oficial para a tela de entrada: exige o código da festa (a lista
// de nomes da família não fica pública para a internet inteira). Devolve
// nome/casa/apelido e quem já entrou — nunca código pessoal de ninguém.
app.post('/api/roster', (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  if (joinRateLimited(req)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
  const { partyCode } = req.body || {};
  if (String(partyCode || '').trim().toLowerCase() !== String(state.party.code).toLowerCase()) {
    noteJoinFailure(req);
    return res.status(401).json({ error: 'Código da festa incorreto.' });
  }
  res.json({ guests: rosterView(), houses: housesView() });
});

app.post('/api/join', async (req, res) => {
  if (!state.party) return res.status(404).json({ error: 'A festa ainda não foi criada pelo anfitrião.' });
  if (joinRateLimited(req)) return res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
  const { partyCode, name, type, personalCode, rosterId } = req.body || {};
  if (String(partyCode || '').trim().toLowerCase() !== String(state.party.code).toLowerCase()) {
    noteJoinFailure(req);
    return res.status(401).json({ error: 'Código da festa incorreto.' });
  }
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
  if (person) {
    // Nome já entrou: aviso + código pessoal. Ninguém pega o nome de
    // outro sem o código (missão secreta é privada); se a pessoa errou
    // de nome, volta e escolhe o dela; se travou, o anfitrião libera.
    if (person.personalCode && String(personalCode || '') !== person.personalCode) {
      noteJoinFailure(req);
      return res.status(401).json({
        error: `"${person.name}" já entrou na festa. Se é você voltando, informe seu código pessoal de 4 dígitos. Se não é você, volte e escolha o seu nome. Travou? O anfitrião libera o nome no painel.`,
        needsPersonalCode: true, taken: true,
      });
    }
  } else if (guest) {
    person = {
      id: id(), name: guestName(guest), type: guestType(guest),
      personalCode: digits(4), preRegistered: true, present: true,
      missionId: null, missionDone: false,
      rosterId: guest.id, house: guest.house, note: guest.note || null, role: guest.role || null, rosterClaimed: true,
    };
    state.people.push(person);
    feed(`${person.name} (Casa ${guest.house}) entrou na festa 🎉`);
  } else {
    person = {
      id: id(), name: cleanName, type: type === 'crianca' ? 'crianca' : 'adulto',
      personalCode: digits(4), preRegistered: false, present: true,
      missionId: null, missionDone: false,
      rosterId: null, house: null, note: null, role: null,
    };
    state.people.push(person);
    feed(`${person.name} entrou na festa 🎉`);
  }
  person.present = true;
  try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar sua entrada agora. Tente de novo em instantes.' }); }
  res.json({ token: makeToken({ role: 'participant', personId: person.id }), personId: person.id, personalCode: person.personalCode });
});

app.get('/api/state', (req, res) => {
  const a = auth(req);
  const role = a ? a.role : 'telao';
  res.json(publicState(role, a && a.personId));
});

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
  const done = async (extra = {}) => {
    rememberOp(opId, extra);
    try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora. Confira a conexão e tente de novo — nada foi confirmado.' }); }
    res.json({ ok: true, ...extra });
  };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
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
        personalCode: digits(4), preRegistered: true, present: false,
        missionId: null, missionDone: false,
        rosterId: guest ? guest.id : null, house: guest ? guest.house : null,
        note: guest ? (guest.note || null) : null, role: guest ? (guest.role || null) : null, rosterClaimed: false,
      };
      state.people.push(person);
      return done({ person: { id: person.id, personalCode: person.personalCode } });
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
      if (person) { person.rosterId = null; person.rosterClaimed = false; }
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
          personalCode: digits(4), preRegistered: true, present: false,
          missionId: null, missionDone: false,
          rosterId: guest.id, house: guest.house, note: guest.note || null,
          role: guest.role || null, rosterClaimed: false, inGames: true,
        };
        state.people.push(person);
      } else {
        person.inGames = p.include !== false;
      }
      return done({ inGames: !!person.inGames, personId: person.id });
    }
    case 'releaseGuest': {
      // Libera um nome da lista: apaga a entrada atual (pessoa + missão)
      // para o convidado certo entrar de novo com código pessoal novo.
      const guest = rosterEntry(String(p.rosterId || ''));
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!person) return fail('Esse nome ainda não entrou — nada para liberar.');
      state.people = state.people.filter((x) => x.id !== person.id);
      state.missions = state.missions.filter((m) => m.personId !== person.id);
      if (state.push) {
        for (const sub of state.push.subscriptions || []) {
          if (sub.personId === person.id) sub.personId = null;
        }
      }
      feed(`${person.name} saiu da lista de presentes (nome liberado pelo anfitrião).`, 'host');
      return done({ released: person.name });
    }
    case 'removePerson': {
      state.people = state.people.filter((x) => x.id !== p.personId);
      state.missions = state.missions.filter((m) => m.personId !== p.personId);
      return done();
    }
    case 'setGuestHouse': {
      const guest = p.rosterId ? rosterEntry(String(p.rosterId)) : null;
      const person = p.personId ? personById(p.personId) : (guest ? personByRoster(guest.id) : null);
      if (!guest && !person) return fail('Pessoa não encontrada.');
      const house = Math.min(99, Math.max(1, Math.trunc(Number(p.house) || 0)));
      if (!house) return fail('Informe a casa.');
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
      state.dishes.push({ id: id(), who, dish, arrived: false, house: Math.trunc(Number(p.house)) || null });
      return done({ dishes: state.dishes.length });
    }
    case 'removeDish': {
      state.dishes = state.dishes.filter((d) => d.id !== p.dishId);
      return done();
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
      let awarded = 0;
      for (const [pid, a] of Object.entries(state.missionWave.assignments)) {
        if (a.role === 'missao' && (a.done || a.claimed)) {
          const person = personById(pid);
          if (person) { awardPoints(person, a.points || 10, 'Missão secreta cumprida', 'anfitriao'); awarded += 1; }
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
      return done({ roundId: round.id });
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
      if (round.type === 'quiz' && round.correctOption && !round.scored) {
        round.scored = true;
        for (const [personId, optionId] of Object.entries(round.answers)) {
          if (optionId === round.correctOption) {
            const person = personById(personId);
            if (person) results.push({ person: person.name, ...awardPoints(person, round.points, `Quiz da Família`, 'anfitriao') });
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
      feed(`🎁 ${person.name} abriu: ${gift.description}`);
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
      closeOpenMoment();
      state.moment = null;
      return done();
    }
    case 'setPartyCode': {
      const code = String(p.code || '').trim().toLowerCase();
      if (!/^[a-z0-9]{4,12}$/.test(code)) return fail('Código da festa deve ter de 4 a 12 letras ou números.');
      state.party.code = code;
      state.party.codeCustomized = true;
      return done({ partyCode: state.party.code });
    }
    case 'resetParty': {
      const party = state.party;
      const push = state.push; // inscrições e chaves VAPID sobrevivem à nova festa
      const roster = ensureRoster(); // marcações adulto/criança e nomes corrigidos também
      state = emptyState();
      state.push = push;
      state.roster = roster;
      // Reset preserva PIN e código da festa (inclusive troca do
      // anfitrião): nada de código aleatório quebrando o combinado.
      state.party = { ...party, phase: 'preparacao' };
      feed('Nova festa, mesmo código. Bora! 🎉');
      return done({ partyCode: state.party.code });
    }
    default:
      return fail('Ação desconhecida.');
  }
});

// ---------- ações do participante ----------
app.post('/api/participant/action', async (req, res) => {
  const a = requireParticipant(req, res);
  if (!a) return;
  const me = personById(a.personId);
  const { action, opId, ...p } = req.body || {};
  const replay = replayOp(opId ? me.id + ':' + opId : null);
  if (replay) return res.json({ ok: true, ...replay, replayed: true });
  const done = async (extra = {}) => {
    rememberOp(opId ? me.id + ':' + opId : null, extra);
    try { await save(); } catch { return res.status(503).json({ error: 'Não consegui salvar agora. Confira a conexão e tente de novo — nada foi confirmado.' }); }
    res.json({ ok: true, ...extra });
  };
  const fail = (msg) => res.status(400).json({ error: msg });

  switch (action) {
    case 'vote': {
      const poll = state.polls.find((x) => x.id === p.pollId);
      if (!poll || poll.status !== 'open') return fail('Votação fechada ou inexistente.');
      if (!poll.options.some((o) => o.id === p.optionId)) return fail('Opção inválida.');
      poll.votes[me.id] = p.optionId;
      return done();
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
      state.dishes.push({ id: id(), who: me.name, dish, arrived: false });
      return done({ message: 'Prato na lista. Obrigado!' });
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
  app.listen(PORT, '0.0.0.0', () => console.log(`Delfesta rodando em http://0.0.0.0:${PORT}`));
});
