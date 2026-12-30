import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Users, Shuffle, Trophy, ClipboardList, Plus, Trash2, Waves,
  ChevronDown, ChevronUp, RotateCcw, Check, Medal, Sun, ListOrdered,
  Swords, Crown, Coffee, Star, X as XIcon, ArrowLeft, Loader2, AlertCircle, Calendar, Search
} from "lucide-react";
import {
  listTournaments, createTournament, loadTournament,
  saveTournamentData, deleteTournament, fetchAllTournamentsFull, setTournamentStatus,
} from "./lib/tournaments";
import { findOrCreateAthlete, createAthletesBulk, searchAthletes, fetchAllAthletes } from "./lib/athletes";
import { fetchRankingSetup, enrollAthletes, unenrollAthletes, resetRanking } from "./lib/ranking";
import { signIn, signOut, getSession, onAuthChange } from "./lib/auth";

/* ---------------------------------------------------------------
   HELPERS — geral
----------------------------------------------------------------*/
const uid = () => Math.random().toString(36).slice(2, 10);
const CATEGORIES = ["A", "B", "C", "D"];
const GENDERS = { masculino: "Masculino", feminino: "Feminino" };

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const key2 = (a, b) => [a, b].sort().join("_");

function nameOf(athletes, id) {
  return athletes.find((a) => a.id === id)?.name || "?";
}
function athleteOf(athletes, id) {
  return athletes.find((a) => a.id === id);
}
function nameWithCategory(athletes, id) {
  const a = athleteOf(athletes, id);
  if (!a) return "?";
  return a.category ? `${a.name} (${a.category})` : a.name;
}

const CATEGORY_META = {
  A: { class: "bt-chip-gold" },
  B: { class: "bt-chip-turquoise" },
  C: { class: "bt-chip-coral" },
  D: { class: "bt-chip-neutral" },
};
function CategoryBadge({ category }) {
  if (!category) return null;
  const meta = CATEGORY_META[category] || CATEGORY_META.D;
  return <span className={`bt-chip ${meta.class}`}>{category}</span>;
}

/* ---------------------------------------------------------------
   HELPERS — sorteio de chaves (duplas fixas)
----------------------------------------------------------------*/
function circleRoundRobin(ids) {
  let arr = [...ids];
  if (arr.length % 2 !== 0) arr.push(null);
  const n = arr.length;
  const rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const roundPairs = [];
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i];
      const b = arr[n - 1 - i];
      if (a != null && b != null) roundPairs.push([a, b]);
    }
    rounds.push(roundPairs);
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  return rounds;
}

function chunkPairs(ids) {
  const pairs = [];
  for (let i = 0; i < ids.length; i += 2) {
    if (ids[i + 1]) pairs.push([ids[i], ids[i + 1]]);
  }
  return pairs;
}

// Categorias "cabeça de chave" ativas no torneio (ex.: ["A", "D"]).
// Torneios antigos só tinham o flag seedCategoryA — nesse caso vale só a categoria A.
function getSeedCats(config) {
  if (Array.isArray(config?.seedCategories)) return config.seedCategories;
  return config?.seedCategoryA ? ["A"] : [];
}

// Forma duplas sem juntar dois atletas da mesma categoria "cabeça de chave"
// (A com A, D com D...). A com D, ou qualquer um com não-cabeça, pode.
function formDuplasAvoidingSeedPairs(memberIds, athletesMap, seedCats) {
  const forbidden = computeForbiddenSeedPairs(memberIds, athletesMap, seedCats);
  const matched = tryMatchPartners(memberIds, forbidden, { n: 20000 });
  return matched || chunkPairs(shuffle(memberIds));
}

// Distribui entidades (duplas ou jogadores) pelas chaves, espalhando primeiro
// as entidades "cabeça de chave" (categoria A) para evitar concentração.
// Calcula o tamanho de cada chave a partir do total disponível, distribuindo o
// mais igualmente possível — quando não divide exato, as primeiras chaves ficam
// com 1 a mais em vez de deixar gente de fora.
function computeGroupSizes(total, numGroups) {
  if (numGroups <= 0) return [];
  const base = Math.floor(total / numGroups);
  const remainder = total % numGroups;
  return Array.from({ length: numGroups }, (_, i) => base + (i < remainder ? 1 : 0));
}

// seedKeysOf(entidade) devolve as categorias cabeça de chave da entidade (ex.: ["A"]).
// Cada categoria é espalhada separadamente: o próximo atleta A vai para a chave com
// menos A's, o próximo D para a chave com menos D's, e assim por diante.
function distributeWithSeeding(entities, numGroups, seedKeysOf = () => []) {
  const capacities = computeGroupSizes(entities.length, numGroups);
  const groups = Array.from({ length: numGroups }, () => []);
  const keyCount = Array.from({ length: numGroups }, () => ({}));
  const placed = new Set();

  const place = (item, keys) => {
    const open = groups.map((_, i) => i).filter((i) => groups[i].length < capacities[i]);
    const score = (i) => keys.reduce((sum, k) => sum + (keyCount[i][k] || 0), 0);
    const best = Math.min(...open.map((i) => score(i) * 1000 + groups[i].length));
    const ties = open.filter((i) => score(i) * 1000 + groups[i].length === best);
    const gi = ties[Math.floor(Math.random() * ties.length)];
    groups[gi].push(item);
    keys.forEach((k) => { keyCount[gi][k] = (keyCount[gi][k] || 0) + 1; });
    placed.add(item);
  };

  const allKeys = [...new Set(entities.flatMap((e) => seedKeysOf(e)))];
  allKeys.forEach((key) => {
    shuffle(entities.filter((e) => !placed.has(e) && seedKeysOf(e).includes(key)))
      .forEach((e) => place(e, seedKeysOf(e)));
  });
  shuffle(entities.filter((e) => !placed.has(e))).forEach((e) => place(e, []));
  return groups;
}

// Pares da mesma categoria cabeça de chave (A x A, D x D...) que nunca podem formar
// dupla entre si — usado tanto no sorteio de duplas fixas quanto no rotativo.
function computeForbiddenSeedPairs(ids, athletesMap, seedCats) {
  const forbidden = new Set();
  (seedCats || []).forEach((cat) => {
    const catIds = ids.filter((id) => athletesMap[id]?.category === cat);
    for (let i = 0; i < catIds.length; i++) {
      for (let j = i + 1; j < catIds.length; j++) {
        forbidden.add(key2(catIds[i], catIds[j]));
      }
    }
  });
  return forbidden;
}

/* ---------------------------------------------------------------
   HELPERS — sorteio de chaves (rotativo / todos contra todos)
----------------------------------------------------------------*/
function tryMatchPartners(players, usedPairs, callBudget) {
  function backtrack(list, budget) {
    if (budget.n <= 0) return null;
    budget.n -= 1;
    if (list.length === 0) return [];
    const [first, ...rest] = list;
    for (let i = 0; i < rest.length; i++) {
      const partner = rest[i];
      if (usedPairs.has(key2(first, partner))) continue;
      const remaining = rest.filter((_, idx) => idx !== i);
      const sub = backtrack(remaining, budget);
      if (sub !== null) return [[first, partner], ...sub];
    }
    return null;
  }
  return backtrack(shuffle(players), callBudget);
}

function generateRotationScheduleOnce(playerIds, forbiddenPairs = new Set()) {
  const N = playerIds.length;
  if (N < 4) return [];
  const active = 4 * Math.floor(N / 4);
  const byesPerRound = N - active;
  const totalPossiblePairs = (N * (N - 1)) / 2;
  const totalPairsNeeded = Math.max(0, totalPossiblePairs - forbiddenPairs.size);
  const pairsPerRound = 2 * Math.floor(N / 4);
  const estRounds = pairsPerRound > 0 ? Math.ceil(totalPairsNeeded / pairsPerRound) : 0;
  const safetyRounds = estRounds + 30;

  const usedPairs = new Set(forbiddenPairs);
  const byeCount = {};
  playerIds.forEach((id) => (byeCount[id] = 0));
  const rounds = [];
  let remainingPairs = totalPairsNeeded;

  while (remainingPairs > 0 && rounds.length < safetyRounds) {
    let matched = null;
    let byeSet = [];
    let tries = 0;

    while (matched === null && tries < 50) {
      const ordered = shuffle(playerIds).sort((a, b) => byeCount[a] - byeCount[b]);
      byeSet = byesPerRound > 0 ? ordered.slice(0, byesPerRound) : [];
      const activePlayers = playerIds.filter((id) => !byeSet.includes(id));
      matched = tryMatchPartners(activePlayers, usedPairs, { n: 400 });
      tries++;
    }

    if (matched === null) break;

    byeSet.forEach((id) => (byeCount[id] += 1));
    matched.forEach(([a, b]) => usedPairs.add(key2(a, b)));
    remainingPairs -= matched.length;

    const shuffledDuplas = shuffle(matched);
    const matches = [];
    for (let i = 0; i < shuffledDuplas.length; i += 2) {
      matches.push({ side1: shuffledDuplas[i], side2: shuffledDuplas[i + 1] });
    }
    rounds.push({ matches, byes: byeSet });
  }

  return { rounds, remainingPairs };
}


// O gerador guloso às vezes empaca numa rodada (sobra uma combinação que já não fecha
// duplas) e para antes de formar todas as duplas. Quando isso acontece, recomeça do zero
// com outro sorteio, até fechar todas — ou devolve a melhor tentativa se não houver jeito.
function generateRotationSchedule(playerIds, forbiddenPairs = new Set()) {
  let best = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    const result = generateRotationScheduleOnce(playerIds, forbiddenPairs);
    if (!best || result.remainingPairs < best.remainingPairs) best = result;
    if (best.remainingPairs === 0) break;
  }
  return best ? best.rounds : [];
}

function estimateRotationRounds(n) {
  if (n < 4) return 0;
  const totalPairsNeeded = (n * (n - 1)) / 2;
  const pairsPerRound = 2 * Math.floor(n / 4);
  return Math.ceil(totalPairsNeeded / pairsPerRound);
}

/* ---------------------------------------------------------------
   HELPERS — estatísticas e classificação
----------------------------------------------------------------*/
// dropExtra (padrão: ligado): quando as chaves têm tamanhos diferentes (ex: 5+5+4+4), os
// atletas das chaves maiores jogam mais partidas. Para comparar de forma justa, desses
// atletas descarta-se o PIOR resultado (menor saldo de games na partida; empate: menos
// games ganhos) até igualar o número de jogos da menor chave. Só descarta depois que o
// atleta terminou todos os seus jogos. A comparação é feita entre chaves da mesma categoria.
function computeStandings(athletes, groups, dropExtra = true) {
  const stats = {};
  athletes.forEach((a) => {
    stats[a.id] = { id: a.id, name: a.name, gamesWon: 0, gamesLost: 0, matches: 0, wins: 0, dropped: 0 };
  });
  const results = {}; // pid -> [{gf, ga, group}]
  const scheduled = {}; // pid -> nº de jogos programados
  const scope = {}; // pid -> chave de comparação
  groups.forEach((g) => {
    (g.matches || []).forEach((m) => {
      const bothSides = [[m.side1Ids, m.side2Ids, 1], [m.side2Ids, m.side1Ids, 2]];
      bothSides.forEach(([mine, , side]) => {
        mine.forEach((pid) => {
          scheduled[pid] = (scheduled[pid] || 0) + 1;
          scope[pid] = g.category || "_";
          if (!m.played) return;
          const g1 = Number(m.games1), g2 = Number(m.games2);
          const gf = side === 1 ? g1 : g2, ga = side === 1 ? g2 : g1;
          (results[pid] = results[pid] || []).push({ gf, ga });
        });
      });
    });
  });
  const minBy = {};
  Object.keys(scheduled).forEach((pid) => {
    const k = scope[pid];
    minBy[k] = minBy[k] === undefined ? scheduled[pid] : Math.min(minBy[k], scheduled[pid]);
  });
  Object.keys(results).forEach((pid) => {
    if (!stats[pid]) return;
    let list = [...results[pid]];
    const extra = scheduled[pid] - minBy[scope[pid]];
    if (dropExtra && extra > 0 && list.length === scheduled[pid]) {
      list.sort((a, b) => (a.gf - a.ga) - (b.gf - b.ga) || a.gf - b.gf);
      list = list.slice(extra);
      stats[pid].dropped = extra;
    }
    list.forEach(({ gf, ga }) => {
      stats[pid].gamesWon += gf;
      stats[pid].gamesLost += ga;
      stats[pid].matches += 1;
      if (gf > ga) stats[pid].wins += 1;
    });
  });
  return stats;
}

function metricValue(entry, key) {
  if (key === "saldo") return entry.gamesWon - entry.gamesLost;
  if (key === "wins") return entry.wins;
  return entry.gamesWon; // "gamesWon" (soma de games) — padrão
}

// Ordem de critérios: o escolhido (sortBy) primeiro, os outros dois como desempate,
// nessa ordem fixa de prioridade.
function criteriaOrder(sortBy) {
  const all = ["gamesWon", "saldo", "wins"];
  return [sortBy, ...all.filter((k) => k !== sortBy)];
}

// Tie-break por confronto direto — só se aplica quando dá pra identificar exatamente
// os dois lados de uma partida já jogada entre as duas duplas empatadas (modo "duplas
// fixas"). No modo rotativo os parceiros mudam a cada jogo, então não existe um
// "confronto direto" único entre dois jogadores — nesse caso o empate vai pro critério
// alfabético mesmo.
function headToHeadCompare(a, b, matches) {
  if (!matches || !a.playerIds || !b.playerIds) return 0;
  const sameSide = (ids, side) => ids.length === side.length && ids.every((id) => side.includes(id));
  const match = matches.find((m) => {
    if (!m.played) return false;
    const s1 = m.side1Ids || [];
    const s2 = m.side2Ids || [];
    return (sameSide(a.playerIds, s1) && sameSide(b.playerIds, s2)) || (sameSide(a.playerIds, s2) && sameSide(b.playerIds, s1));
  });
  if (!match) return 0;
  const aIsSide1 = sameSide(a.playerIds, match.side1Ids || []);
  const g1 = Number(match.games1), g2 = Number(match.games2);
  const aGames = aIsSide1 ? g1 : g2;
  const bGames = aIsSide1 ? g2 : g1;
  return bGames - aGames;
}

function rankPlayers(list, sortBy = "gamesWon", matches = null) {
  const order = criteriaOrder(sortBy);
  return [...list].sort((a, b) => {
    for (const key of order) {
      const diff = metricValue(b, key) - metricValue(a, key);
      if (diff !== 0) return diff;
    }
    const h2h = headToHeadCompare(a, b, matches);
    if (h2h !== 0) return h2h;
    return a.name.localeCompare(b.name, "pt-BR");
  });
}

const SORT_LABELS = { gamesWon: "Soma de games", saldo: "Saldo de games", wins: "Vitórias" };

/* ---------------------------------------------------------------
   HELPERS — ranking geral (soma resultados de todos os campeonatos,
   por id global do atleta — ver src/lib/athletes.js)
----------------------------------------------------------------*/
function computeGlobalRanking(tournamentsFull, { gender, resetAt, enrolledIds } = {}) {
  const stats = {};

  const bump = (pid, name, gamesFor, gamesAgainst, tournamentId) => {
    if (!pid) return;
    if (enrolledIds && !enrolledIds.has(pid)) return; // só inscritos pontuam
    if (!stats[pid]) {
      stats[pid] = { id: pid, name: name || "—", gamesWon: 0, gamesLost: 0, matches: 0, wins: 0, tournamentIds: new Set() };
    }
    if (name) stats[pid].name = name;
    stats[pid].gamesWon += gamesFor;
    stats[pid].gamesLost += gamesAgainst;
    stats[pid].matches += 1;
    if (gamesFor > gamesAgainst) stats[pid].wins += 1;
    stats[pid].tournamentIds.add(tournamentId);
  };

  tournamentsFull.forEach((t) => {
    const d = t.data || {};
    if (gender && (d.gender || "masculino") !== gender) return;
    if (resetAt && new Date(t.created_at) < new Date(resetAt)) return;
    const athletesById = Object.fromEntries((d.athletes || []).map((a) => [a.id, a]));

    (d.groups || []).forEach((g) => {
      (g.matches || []).forEach((m) => {
        if (!m.played) return;
        const g1 = Number(m.games1), g2 = Number(m.games2);
        (m.side1Ids || []).forEach((pid) => bump(pid, athletesById[pid]?.name, g1, g2, t.id));
        (m.side2Ids || []).forEach((pid) => bump(pid, athletesById[pid]?.name, g2, g1, t.id));
      });
    });

    const playoffRounds = [
      ...(d.playoff?.rounds || []),
      ...Object.values(d.catPlayoff || {}).flatMap((c) => c?.playoff?.rounds || []),
    ];
    playoffRounds.forEach((round) => {
      (round.matches || []).forEach((m) => {
        if (!m.played || m.isBye) return;
        const g1 = Number(m.games1), g2 = Number(m.games2);
        (m.side1?.playerIds || []).forEach((pid) => bump(pid, athletesById[pid]?.name, g1, g2, t.id));
        (m.side2?.playerIds || []).forEach((pid) => bump(pid, athletesById[pid]?.name, g2, g1, t.id));
      });
    });
  });

  return Object.values(stats).map((s) => ({
    ...s,
    saldo: s.gamesWon - s.gamesLost,
    tournamentsPlayed: s.tournamentIds.size,
  }));
}

function rankDuplasInGroup(group, stats, athletes, sortBy = "gamesWon") {
  const list = (group.pairs || []).map((p) => {
    const s = stats[p.playerIds[0]] || { gamesWon: 0, gamesLost: 0, wins: 0, matches: 0 };
    return {
      id: p.id,
      name: p.playerIds.map((id) => nameOf(athletes, id)).join(" / "),
      playerIds: p.playerIds,
      gamesWon: s.gamesWon,
      gamesLost: s.gamesLost,
      wins: s.wins,
      matches: s.matches,
    };
  });
  return rankPlayers(list, sortBy, group.matches);
}

function computeQualifiers(athletes, groups, classConfig) {
  const stats = computeStandings(athletes, groups, classConfig.dropExtra !== false);
  const sortBy = classConfig.sortBy || "gamesWon";
  const groupRankings = groups.map((g) => {
    const ranked =
      g.mode === "fixed"
        ? rankDuplasInGroup(g, stats, athletes, sortBy)
        : rankPlayers(g.memberAthleteIds.map((id) => stats[id]).filter(Boolean), sortBy, g.matches);
    return { group: g, ranked };
  });

  // Ranking geral: todos os inscritos (ou duplas) juntos, numa lista só, ignorando
  // a fronteira de chave — usado tanto pra exibir quanto, se escolhido, pra extrair
  // os classificados.
  const allWithGroupInfo = groupRankings.flatMap(({ group, ranked }) =>
    ranked.map((p, i) => ({ ...p, groupName: group.name, groupPosition: i + 1 }))
  );
  const overallRanking = rankPlayers(allWithGroupInfo, sortBy);

  let direct = [];
  let extras = [];

  if (classConfig.source === "geral") {
    const n = Math.max(0, classConfig.geralCount || 0);
    direct = overallRanking.slice(0, n).map((p) => ({ ...p, position: p.groupPosition }));
  } else if (classConfig.source === "top2_terceiro") {
    // Os N melhores do ranking geral (classConfig.topPerGroup) classificam direto.
    // Nas chaves de onde eles saíram, a posição extra (classConfig.extraPosition)
    // também classifica — e se mais de um "direto" veio da MESMA chave, essa chave
    // sozinha fornece posições sucessivas (ex: 3º e 4º) em vez de só uma, até
    // completar classConfig.extraCount vagas no total.
    const topN = Math.max(0, classConfig.topPerGroup || 0);
    direct = overallRanking.slice(0, topN).map((p) => ({ ...p, position: p.groupPosition }));

    const extraPos = Math.max(1, classConfig.extraPosition || 1);
    const extraCount = Math.max(0, classConfig.extraCount || 0);

    const orderedGroups = [];
    const directCountByGroup = {};
    direct.forEach((p) => {
      if (!(p.groupName in directCountByGroup)) orderedGroups.push(p.groupName);
      directCountByGroup[p.groupName] = (directCountByGroup[p.groupName] || 0) + 1;
    });

    const bonusCandidates = [];
    let remaining = extraCount;
    const directIds = new Set(direct.map((p) => p.id));
    orderedGroups.forEach((gName) => {
      if (remaining <= 0) return;
      const gr = groupRankings.find(({ group }) => group.name === gName);
      if (!gr) return;
      const slotsForThisGroup = Math.min(directCountByGroup[gName], remaining);
      for (let k = 0; k < slotsForThisGroup; k++) {
        const idx = extraPos - 1 + k;
        const candidate = gr.ranked[idx];
        // evita duplicar alguém que já classificou direto (pode acontecer se
        // "quantos melhores do geral" for grande o suficiente pra alcançar a
        // posição extra dentro da própria chave)
        if (candidate && !directIds.has(candidate.id)) {
          bonusCandidates.push({ ...candidate, groupName: gName, position: idx + 1 });
        }
      }
      remaining -= slotsForThisGroup;
    });
    extras = rankPlayers(bonusCandidates, sortBy);
  } else {
    const topN = classConfig.topPerGroup;
    const tiers = [];
    for (let pos = 0; pos < topN; pos++) {
      const tierEntries = [];
      groupRankings.forEach(({ group, ranked }) => {
        if (ranked[pos]) tierEntries.push({ ...ranked[pos], groupName: group.name, position: pos + 1 });
      });
      tiers.push(rankPlayers(tierEntries, sortBy));
    }
    direct = tiers.flat();

    const posIdx = classConfig.extraPosition - 1;
    if (classConfig.extraPosition > topN && classConfig.extraCount > 0) {
      const candidates = groupRankings
        .map(({ group, ranked }) =>
          ranked[posIdx] ? { ...ranked[posIdx], groupName: group.name, position: posIdx + 1 } : null
        )
        .filter(Boolean);
      extras = rankPlayers(candidates, sortBy).slice(0, classConfig.extraCount);
    }
  }

  return { direct, extras, combinedSeeded: [...direct, ...extras], groupRankings, overallRanking, stats };
}

/* ---------------------------------------------------------------
   HELPERS — modalidade "Categorias A e B separadas"
   A só joga com A, B só joga com B (chaves rotativas, sem repetir duplas).
   Chaves e classificados por chave são definidos na hora do sorteio e ficam
   gravados em cada chave. No mata-mata, o 1º A forma dupla com o 1º B, o 2º A
   com o 2º B, e assim por diante.
----------------------------------------------------------------*/
const SPLIT_CATS = ["A", "B"];
const DEFAULT_SPLIT = { A: { numGroups: 2, qualPerGroup: 2 }, B: { numGroups: 2, qualPerGroup: 2 } };

function getSplitCfg(config) {
  const sp = config?.split || {};
  const out = {};
  SPLIT_CATS.forEach((cat) => {
    out[cat] = { ...DEFAULT_SPLIT[cat], ...(sp[cat] || {}) };
  });
  return out;
}

// Regra de classificação da modalidade A e B separadas:
//  - "chave" (padrão): os N melhores de cada chave (N definido no sorteio);
//  - "geral": os N melhores colocados da categoria inteira, somando todas as chaves dela
//    (um 3º colocado de uma chave pode passar um 1º de outra). N por categoria em counts.
function splitQualSettings(classConfig) {
  return { mode: classConfig?.splitQualMode === "geral" ? "geral" : "chave", counts: classConfig?.splitGeralCount || {} };
}

function computeQualifiersSplit(athletes, groups, sortBy = "gamesWon", dropExtra = true, qual = { mode: "chave", counts: {} }) {
  const stats = computeStandings(athletes, groups, dropExtra);
  const groupRankings = groups.map((g) => ({
    group: g,
    ranked: rankPlayers(g.memberAthleteIds.map((id) => stats[id]).filter(Boolean), sortBy, g.matches),
  }));

  const byCat = {};
  SPLIT_CATS.forEach((cat) => {
    const catRankings = groupRankings.filter(({ group }) => group.category === cat);
    if (qual.mode === "geral") {
      const all = catRankings.flatMap(({ group, ranked }) =>
        ranked.map((p, i) => ({ ...p, groupName: group.name, position: i + 1, category: cat }))
      );
      const defaultN = catRankings.reduce((sum, { group }) => sum + (group.qualifiers || 0), 0);
      const n = Math.max(0, qual.counts[cat] ?? defaultN);
      byCat[cat] = rankPlayers(all, sortBy).slice(0, n);
      return;
    }
    const maxQ = Math.max(0, ...catRankings.map(({ group }) => group.qualifiers || 0));
    const list = [];
    // todos os 1ºs colocados da categoria rankeados entre si, depois todos os 2ºs, etc.
    for (let pos = 0; pos < maxQ; pos++) {
      const tier = [];
      catRankings.forEach(({ group, ranked }) => {
        if (pos < (group.qualifiers || 0) && ranked[pos]) {
          tier.push({ ...ranked[pos], groupName: group.name, position: pos + 1, category: cat });
        }
      });
      list.push(...rankPlayers(tier, sortBy));
    }
    byCat[cat] = list;
  });

  const pairCount = Math.min(byCat.A.length, byCat.B.length);
  const interleaved = [];
  for (let i = 0; i < pairCount; i++) interleaved.push(byCat.A[i], byCat.B[i]);
  return {
    byCat, interleaved, pairCount, groupRankings,
    leftover: { A: byCat.A.slice(pairCount), B: byCat.B.slice(pairCount) },
  };
}

/* ---------------------------------------------------------------
   HELPERS — fase eliminatória (mata-mata)
----------------------------------------------------------------*/
function nextPow2(n) {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function seedOrder(size) {
  if (size <= 1) return [1];
  let seeds = [1, 2];
  while (seeds.length < size) {
    const s = seeds.length * 2 + 1;
    const next = [];
    seeds.forEach((sd) => {
      next.push(sd);
      next.push(s - sd);
    });
    seeds = next;
  }
  return seeds;
}

function roundNameFor(playersRemaining) {
  switch (playersRemaining) {
    case 2: return "Final";
    case 4: return "Semifinal";
    case 8: return "Quartas de final";
    case 16: return "Oitavas de final";
    case 32: return "16-avos de final";
    case 64: return "32-avos de final";
    default: return `Rodada de ${playersRemaining}`;
  }
}

// Sorteia as duplas do mata-mata SEPARADAMENTE dentro de cada chave de origem
// (não mistura classificados de chaves diferentes). Se uma chave classificar
// número ímpar de jogadores, quem sobra de cada chave é pareado entre si ao
// final. Retorna a ordem final de ids já pronta para parear sequencialmente
// (0,1), (2,3)... — mesmo formato usado pelo modo "draw" já existente.
function drawOrderWithinGroups(combinedSeeded) {
  const byGroup = {};
  combinedSeeded.forEach((p) => {
    const key = p.groupName || "—";
    if (!byGroup[key]) byGroup[key] = [];
    byGroup[key].push(p);
  });
  const paired = [];
  const strays = [];
  Object.values(byGroup).forEach((list) => {
    const shuffled = shuffle(list);
    for (let i = 0; i < shuffled.length - 1; i += 2) {
      paired.push(shuffled[i], shuffled[i + 1]);
    }
    if (shuffled.length % 2 !== 0) strays.push(shuffled[shuffled.length - 1]);
  });
  return [...paired, ...shuffle(strays)].map((p) => p.id);
}

// Os 2 melhores "primeiros colocados" (entre as chaves) formam uma dupla fixa
// automaticamente — como o "direct" já vem ordenado por posição (todos os 1ºs
// primeiro, já rankeados entre si), os 2 primeiros itens de combinedSeeded já
// SÃO exatamente esses dois. O restante dos classificados é sorteado livremente
// entre as chaves, mas nunca formando dupla entre dois cabeças de chave (categoria A).
function drawOrderTop2ThenAA(combinedSeeded, athletesMap, seedCats = ["A"]) {
  if (combinedSeeded.length < 2) return combinedSeeded.map((p) => p.id);
  const topTwo = combinedSeeded.slice(0, 2);
  const pool = shuffle(combinedSeeded.slice(2));

  // número ímpar: sobra 1, de preferência alguém que não seja cabeça de chave
  const stray = [];
  if (pool.length % 2 !== 0) {
    const idx = pool.findIndex((p) => !seedCats.includes(athletesMap[p.id]?.category));
    stray.push(pool.splice(idx >= 0 ? idx : pool.length - 1, 1)[0]);
  }

  const ids = pool.map((p) => p.id);
  const forbidden = computeForbiddenSeedPairs(ids, athletesMap, seedCats);
  const matched = tryMatchPartners(ids, forbidden, { n: 20000 });
  const pairedIds = matched ? matched.flat() : ids;

  return [...topTwo.map((p) => p.id), ...pairedIds, ...stray.map((p) => p.id)];
}

// Pote 1 = 1ºs e 2ºs colocados de cada chave; Pote 2 = 3ºs e 4ºs colocados.
// Sorteia duplas SEPARADAMENTE dentro de cada pote (1º pode formar dupla com
// 2º de outra chave, mas nunca com alguém do pote 2, e vice-versa).
function poteOf(p) {
  if (!p.position) return 2;
  return p.position <= 2 ? 1 : 2;
}
// Sorteio geral: todos os classificados (de qualquer chave, qualquer posição)
// entram num único sorteio livre, sem regra de pote, chave ou categoria.
function drawOrderGeral(combinedSeeded) {
  return shuffle(combinedSeeded).map((p) => p.id);
}

function drawOrderPotes(combinedSeeded) {
  const pote1 = shuffle(combinedSeeded.filter((p) => poteOf(p) === 1));
  const pote2 = shuffle(combinedSeeded.filter((p) => poteOf(p) === 2));
  const pairUp = (list) => {
    const pairs = [];
    for (let i = 0; i < list.length - 1; i += 2) pairs.push(list[i], list[i + 1]);
    const stray = list.length % 2 !== 0 ? [list[list.length - 1]] : [];
    return { pairs, stray };
  };
  const r1 = pairUp(pote1);
  const r2 = pairUp(pote2);
  return [...r1.pairs, ...r2.pairs, ...shuffle([...r1.stray, ...r2.stray])].map((p) => p.id);
}

function formPlayoffEntries(combinedSeeded, mode, rotationPairing) {
  if (mode === "fixed") {
    return { entries: combinedSeeded.map((d) => ({ id: d.id, name: d.name, playerIds: d.playerIds })), odd: null, unpaired: [] };
  }

  const pairMode = rotationPairing?.pairMode || "seed";

  if (pairMode === "manual") {
    const manualPairs = rotationPairing?.manualPairs || [];
    const byId = new Map(combinedSeeded.map((p) => [p.id, p]));
    const entries = [];
    const usedIds = new Set();
    manualPairs.forEach((pair) => {
      const p1 = byId.get(pair.playerIds[0]);
      const p2 = byId.get(pair.playerIds[1]);
      if (p1 && p2) {
        entries.push({ id: pair.id, name: `${p1.name} / ${p2.name}`, playerIds: [p1.id, p2.id] });
        usedIds.add(p1.id);
        usedIds.add(p2.id);
      }
    });
    const unpaired = combinedSeeded.filter((p) => !usedIds.has(p.id));
    return { entries, odd: unpaired.length === 1 ? unpaired[0] : null, unpaired };
  }

  let ordered = combinedSeeded;
  if (pairMode === "draw") {
    const order = rotationPairing?.drawOrder;
    const valid = order && order.length === combinedSeeded.length && order.every((id) => combinedSeeded.some((p) => p.id === id));
    if (valid) {
      const byId = new Map(combinedSeeded.map((p) => [p.id, p]));
      ordered = order.map((id) => byId.get(id));
    }
  }

  const entries = [];
  let odd = null;
  for (let i = 0; i < ordered.length; i += 2) {
    if (ordered[i + 1]) {
      const sameGroup = ordered[i].groupName && ordered[i].groupName === ordered[i + 1].groupName;
      const pote = poteOf(ordered[i]) === poteOf(ordered[i + 1]) ? poteOf(ordered[i]) : null;
      entries.push({
        id: uid(),
        name: `${ordered[i].name} / ${ordered[i + 1].name}`,
        playerIds: [ordered[i].id, ordered[i + 1].id],
        groupName: sameGroup ? ordered[i].groupName : null,
        pote,
      });
    } else {
      odd = ordered[i];
    }
  }
  return { entries, odd, unpaired: odd ? [odd] : [] };
}

function buildPlayoffBracket(entries) {
  const M = entries.length;
  if (M < 2) return null;
  const size = nextPow2(M);
  const order = seedOrder(size);
  const slots = order.map((seedNum) => entries[seedNum - 1] || null);
  const matches = [];
  for (let i = 0; i < slots.length; i += 2) {
    const p1 = slots[i], p2 = slots[i + 1];
    let winnerId = null, played = false, isBye = false;
    if (p1 && !p2) { winnerId = p1.id; played = true; isBye = true; }
    if (p2 && !p1) { winnerId = p2.id; played = true; isBye = true; }
    matches.push({ id: uid(), side1: p1, side2: p2, games1: "", games2: "", played, winnerId, isBye });
  }
  return { size, rounds: [{ name: roundNameFor(size), matches }] };
}

// Monta a 1ª rodada a partir de confrontos escolhidos manualmente pelo organizador
// (quem enfrenta quem), em vez da distribuição automática por classificação.
// "manualMatchups" segue o mesmo formato do ManualPairBuilder: [{ id, playerIds: [entryIdA, entryIdB] }]
function buildPlayoffBracketManual(entries, manualMatchups) {
  if (entries.length < 2) return null;
  const byId = new Map(entries.map((e) => [e.id, e]));
  const matches = [];
  const usedIds = new Set();

  (manualMatchups || []).forEach((mm) => {
    const s1 = byId.get(mm.playerIds[0]);
    const s2 = byId.get(mm.playerIds[1]);
    if (!s1 && !s2) return;
    if (s1) usedIds.add(s1.id);
    if (s2) usedIds.add(s2.id);
    let winnerId = null, played = false, isBye = false;
    if (s1 && !s2) { winnerId = s1.id; played = true; isBye = true; }
    if (s2 && !s1) { winnerId = s2.id; played = true; isBye = true; }
    matches.push({ id: uid(), side1: s1 || null, side2: s2 || null, games1: "", games2: "", played, winnerId, isBye });
  });

  // quem ficou de fora dos confrontos definidos avança direto (bye), pra não travar o torneio
  entries.filter((e) => !usedIds.has(e.id)).forEach((e) => {
    matches.push({ id: uid(), side1: e, side2: null, games1: "", games2: "", played: true, winnerId: e.id, isBye: true });
  });

  if (matches.length === 0) return null;
  const size = nextPow2(entries.length);
  return { size, rounds: [{ name: roundNameFor(size), matches }] };
}

// Monta a 1ª rodada cruzando: cada dupla do Pote 1 (1ºs/2ºs colocados) enfrenta
// uma dupla do Pote 2 (3ºs/4ºs colocados), sorteado. Sobras de um pote sem par
// no outro avançam direto (bye), pra não travar o torneio.
function buildPlayoffBracketPotes(entries) {
  if (entries.length < 2) return null;
  const pote1 = shuffle(entries.filter((e) => e.pote === 1));
  const pote2 = shuffle(entries.filter((e) => e.pote === 2));
  const outros = entries.filter((e) => e.pote !== 1 && e.pote !== 2);
  const matches = [];
  const maxLen = Math.max(pote1.length, pote2.length);
  for (let i = 0; i < maxLen; i++) {
    const p1 = pote1[i] || null;
    const p2 = pote2[i] || null;
    let winnerId = null, played = false, isBye = false;
    if (p1 && !p2) { winnerId = p1.id; played = true; isBye = true; }
    if (p2 && !p1) { winnerId = p2.id; played = true; isBye = true; }
    matches.push({ id: uid(), side1: p1, side2: p2, games1: "", games2: "", played, winnerId, isBye });
  }
  outros.forEach((e) => {
    matches.push({ id: uid(), side1: e, side2: null, games1: "", games2: "", played: true, winnerId: e.id, isBye: true });
  });
  if (matches.length === 0) return null;
  const size = nextPow2(entries.length);
  return { size, rounds: [{ name: roundNameFor(size), matches }] };
}

/* ---------------------------------------------------------------
   THEME
----------------------------------------------------------------*/
const Theme = () => (
  <style>{`
    @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Archivo+Black&family=Inter:wght@400;500;600;700&display=swap');

    .bt-root { font-family: 'Inter', sans-serif; background: var(--sand); color: var(--ink); min-height: 100%; }
    :root {
      --sand: #F2F5F9;
      --sand-deep: #DCE4EE;
      --ocean-deep: #123E72;
      --ocean: #1C57A5;
      --turquoise: #E8952E;
      --coral: #D1451A;
      --ink: #1A2530;
      --white: #FFFFFF;
    }
    .font-display { font-family: 'Space Grotesk', sans-serif; }
    .font-score { font-family: 'Archivo Black', sans-serif; }

    .bt-bg-sand { background: var(--sand); }
    .bt-bg-sand-deep { background: var(--sand-deep); }
    .bt-bg-ocean-deep { background: var(--ocean-deep); }
    .bt-bg-ocean { background: var(--ocean); }
    .bt-bg-turquoise { background: var(--turquoise); }
    .bt-bg-coral { background: var(--coral); }
    .bt-bg-white { background: var(--white); }
    .bt-text-ocean-deep { color: var(--ocean-deep); }
    .bt-text-ocean { color: var(--ocean); }
    .bt-text-coral { color: var(--coral); }
    .bt-text-turquoise { color: var(--turquoise); }
    .bt-text-ink { color: var(--ink); }
    .bt-border-ocean { border-color: var(--ocean); }
    .bt-border-sand-deep { border-color: var(--sand-deep); }

    .bt-card { background: var(--white); border: 1px solid var(--sand-deep); border-radius: 18px; }

    .bt-wave-divider {
      height: 28px; background: var(--ocean-deep);
      -webkit-mask-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 20' preserveAspectRatio='none'><path d='M0 10 C 10 0, 20 0, 30 10 C 40 20, 50 20, 60 10 C 70 0, 80 0, 90 10 C 100 20, 110 20, 120 10 L120 20 L0 20 Z'/></svg>");
      mask-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 20' preserveAspectRatio='none'><path d='M0 10 C 10 0, 20 0, 30 10 C 40 20, 50 20, 60 10 C 70 0, 80 0, 90 10 C 100 20, 110 20, 120 10 L120 20 L0 20 Z'/></svg>");
      -webkit-mask-size: 100% 100%; mask-size: 100% 100%;
    }

    .bt-tab {
      display: flex; align-items: center; gap: 6px; padding: 10px 16px; border-radius: 999px;
      font-weight: 600; font-size: 14px; white-space: nowrap; transition: all .15s ease;
      cursor: pointer; border: 2px solid transparent;
    }
    .bt-tab-active { background: var(--coral); color: var(--white); }
    .bt-tab-inactive { background: var(--white); color: var(--ocean-deep); border-color: var(--sand-deep); }
    .bt-tab-inactive:hover { border-color: var(--turquoise); }

    .bt-input {
      border: 2px solid var(--sand-deep); border-radius: 10px; padding: 8px 12px;
      background: var(--white); color: var(--ink); font-family: 'Inter', sans-serif;
      outline: none; transition: border-color .15s ease;
    }
    .bt-input:focus { border-color: var(--turquoise); }
    .bt-input:disabled { opacity: 0.5; }
    .bt-input[type=number]::-webkit-inner-spin-button,
    .bt-input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    .bt-input[type=number] { -moz-appearance: textfield; appearance: textfield; }

    .bt-btn {
      display: inline-flex; align-items: center; gap: 8px; justify-content: center;
      padding: 10px 18px; border-radius: 12px; font-weight: 700; font-size: 14px;
      cursor: pointer; transition: transform .1s ease, opacity .15s ease; border: none;
      font-family: 'Space Grotesk', sans-serif;
    }
    .bt-btn:active { transform: scale(0.97); }
    .bt-btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .bt-btn-primary { background: var(--ocean-deep); color: var(--white); }
    .bt-btn-primary:hover:not(:disabled) { background: var(--ocean); }
    .bt-btn-coral { background: var(--coral); color: var(--white); }
    .bt-btn-coral:hover:not(:disabled) { opacity: 0.9; }
    .bt-btn-outline { background: transparent; color: var(--ocean-deep); border: 2px solid var(--ocean-deep); }
    .bt-btn-outline:hover:not(:disabled) { background: var(--ocean-deep); color: var(--white); }
    .bt-btn-sm { padding: 6px 12px; font-size: 12px; border-radius: 9px; }

    .bt-chip { display:inline-flex; align-items:center; gap:4px; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; }
    .bt-chip-turquoise { background: rgba(232,149,46,0.18); color: var(--ocean-deep); }
    .bt-chip-coral { background: rgba(209,69,26,0.15); color: var(--coral); }
    .bt-chip-gold { background: rgba(230,180,60,0.22); color: #8a6200; }
    .bt-chip-neutral { background: rgba(26,37,48,0.08); color: var(--ink); }

    .bt-scroll::-webkit-scrollbar { height: 6px; width: 6px; }
    .bt-scroll::-webkit-scrollbar-thumb { background: var(--sand-deep); border-radius: 4px; }

    .bt-dotline { border-top: 2px dotted var(--sand-deep); }

    .bt-qualified { position: relative; }
    .bt-qualified::before {
      content: ""; position: absolute; left: -10px; top: 0; bottom: 0; width: 4px;
      background: var(--turquoise); border-radius: 4px;
    }

    .bt-option-card {
      text-align: left; border-radius: 12px; border: 2px solid transparent; padding: 12px; transition: all .15s ease;
    }
    .bt-option-card-active { border-color: var(--ocean); background: rgba(28,87,165,0.08); }
    .bt-option-card-inactive { background: var(--sand); }
  `}</style>
);

/* ---------------------------------------------------------------
   SMALL UI PARTS
----------------------------------------------------------------*/
function Section({ icon: Icon, title, subtitle, children, right }) {
  return (
    <div className="bt-card p-5 md:p-6 mb-5">
      <div className="flex items-start justify-between gap-3 mb-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="bt-bg-ocean-deep bt-text-white rounded-xl p-2.5 flex items-center justify-center">
            <Icon size={20} color="white" />
          </div>
          <div>
            <h2 className="font-display text-lg md:text-xl font-bold bt-text-ocean-deep">{title}</h2>
            {subtitle && <p className="text-sm text-stone-500 mt-0.5">{subtitle}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function EmptyState({ icon: Icon, text }) {
  return (
    <div className="flex flex-col items-center justify-center py-10 text-center text-stone-400">
      <Icon size={34} className="mb-2 opacity-60" />
      <p className="text-sm max-w-xs">{text}</p>
    </div>
  );
}

/* ---------------------------------------------------------------
   TAB: ATLETAS
----------------------------------------------------------------*/
function AthletesTab({ athletes, setAthletes, groupsExist, gender = "masculino", rankingIds = new Set(), setRankingIds = () => {}, rankingMissing = false }) {
  const [rkErr, setRkErr] = useState("");
  const [rankingPeople, setRankingPeople] = useState([]);
  const [pickRank, setPickRank] = useState("");
  useEffect(() => {
    if (!rankingIds.size) { setRankingPeople([]); return; }
    fetchAllAthletes()
      .then((all) => setRankingPeople(all.filter((a) => rankingIds.has(a.id)).sort((x, y) => x.name.localeCompare(y.name))))
      .catch(() => setRankingPeople([]));
  }, [rankingIds]);
  const rankingAvailable = rankingPeople.filter((p) => !athletes.some((a) => a.id === p.id));
  const addFromRanking = (ids) => {
    const chosen = rankingPeople.filter((p) => ids.includes(p.id) && !athletes.some((a) => a.id === p.id));
    if (!chosen.length) return;
    setAthletes((prev) => [...prev, ...chosen.map((p) => ({ id: p.id, name: p.name, category: p.category || null, phone: p.phone, instagram: p.instagram }))]);
    setPickRank("");
  };
  const toggleRanking = async (id) => {
    const on = rankingIds.has(id);
    setRkErr("");
    try {
      if (on) await unenrollAthletes(gender, [id]); else await enrollAthletes(gender, [id]);
      setRankingIds((prev) => { const n = new Set(prev); if (on) n.delete(id); else n.add(id); return n; });
    } catch (e) { setRkErr("Não foi possível alterar a inscrição no ranking (precisa estar logado e ter rodado supabase_schema_ranking.sql)."); }
  };
  const enrollAll = async () => {
    setRkErr("");
    try {
      const ids = athletes.map((a) => a.id).filter((id) => !rankingIds.has(id));
      await enrollAthletes(gender, ids);
      setRankingIds((prev) => new Set([...prev, ...ids]));
    } catch (e) { setRkErr("Não foi possível inscrever agora."); }
  };
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [phone, setPhone] = useState("");
  const [instagram, setInstagram] = useState("");
  const [bulk, setBulk] = useState("");
  const [adding, setAdding] = useState(false);
  const [addingBulk, setAddingBulk] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedGlobalId, setSelectedGlobalId] = useState(null);
  const [showSuggestions, setShowSuggestions] = useState(false);

  useEffect(() => {
    if (selectedGlobalId) return;
    const q = name.trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const results = await searchAthletes(q);
        setSuggestions(results.filter((r) => !athletes.some((a) => a.id === r.id)));
      } catch (e) {
        setSuggestions([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [name, selectedGlobalId, athletes]);

  const pickSuggestion = (g) => {
    setName(g.name);
    setPhone(g.phone || "");
    setInstagram(g.instagram || "");
    setSelectedGlobalId(g.id);
    setSuggestions([]);
    setShowSuggestions(false);
  };

  const handleNameChange = (v) => {
    setName(v);
    setSelectedGlobalId(null);
    setShowSuggestions(true);
  };

  const addAthlete = async () => {
    const trimmed = name.trim();
    if (!trimmed || adding) return;
    setAdding(true);
    setErrMsg("");
    try {
      const global = selectedGlobalId
        ? { id: selectedGlobalId, name: trimmed, phone: phone || null, instagram: instagram || null }
        : await findOrCreateAthlete({ name: trimmed, phone, instagram });
      if (athletes.some((a) => a.id === global.id)) {
        setErrMsg(`${global.name} já está na lista deste campeonato.`);
        return;
      }
      setAthletes((prev) => [
        ...prev,
        { id: global.id, name: global.name, category: category || null, phone: global.phone, instagram: global.instagram },
      ]);
      setName(""); setPhone(""); setInstagram(""); setSelectedGlobalId(null); setSuggestions([]);
    } catch (e) {
      setErrMsg("Não foi possível cadastrar o atleta agora. Tente de novo.");
    } finally {
      setAdding(false);
    }
  };

  const addBulk = async () => {
    const names = bulk.split("\n").map((n) => n.trim()).filter(Boolean);
    if (names.length === 0 || addingBulk) return;
    setAddingBulk(true);
    setErrMsg("");
    try {
      const created = await createAthletesBulk(names);
      setAthletes((prev) => [
        ...prev,
        ...created.map((g) => ({ id: g.id, name: g.name, category: null, phone: g.phone, instagram: g.instagram })),
      ]);
      setBulk("");
    } catch (e) {
      setErrMsg("Não foi possível cadastrar a lista agora. Tente de novo.");
    } finally {
      setAddingBulk(false);
    }
  };

  const removeAthlete = (id) => {
    if (groupsExist) return;
    setAthletes((prev) => prev.filter((a) => a.id !== id));
  };

  const updateCategory = (id, cat) => {
    setAthletes((prev) => prev.map((a) => (a.id === id ? { ...a, category: cat || null } : a)));
  };

  return (
    <div>
      <Section icon={Users} title="Cadastro de atletas" subtitle="Adicione os jogadores que vão participar do torneio.">
        {groupsExist && (
          <div className="bt-chip bt-chip-coral mb-4">
            Chaves já sorteadas — para editar a lista, reinicie o sorteio na aba "Sorteio".
          </div>
        )}
        <div className="bt-bg-sand rounded-xl p-3 mb-4">
          <p className="text-sm font-bold bt-text-ocean-deep mb-2">
            Atletas do ranking {GENDERS[gender].toLowerCase()} ({rankingAvailable.length} disponíveis)
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <select className="bt-input flex-1" value={pickRank} onChange={(e) => setPickRank(e.target.value)} disabled={groupsExist}>
              <option value="">{rankingPeople.length === 0 ? "Nenhum atleta inscrito no ranking" : rankingAvailable.length === 0 ? "Todos já estão neste campeonato" : "Escolha um atleta do ranking…"}</option>
              {rankingAvailable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button className="bt-btn bt-btn-outline shrink-0" disabled={!pickRank || groupsExist} onClick={() => addFromRanking([pickRank])}>
              <Plus size={16} /> Inscrever no campeonato
            </button>
            <button className="bt-btn bt-btn-outline shrink-0" disabled={!rankingAvailable.length || groupsExist} onClick={() => addFromRanking(rankingAvailable.map((p) => p.id))}>
              Todos do ranking
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 mb-2">
          <div className="relative flex-1">
            <input
              className="bt-input w-full"
              placeholder="Nome do atleta"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
              onKeyDown={(e) => e.key === "Enter" && addAthlete()}
            />
            {selectedGlobalId && (
              <Check size={15} className="bt-text-turquoise absolute right-3 top-1/2 -translate-y-1/2" title="Atleta já cadastrado no ranking geral" />
            )}
            {showSuggestions && !selectedGlobalId && (searching || suggestions.length > 0) && (
              <div className="absolute z-10 top-full left-0 right-0 mt-1 bt-card shadow-lg max-h-56 overflow-y-auto">
                {searching ? (
                  <div className="px-3 py-2 text-xs text-stone-400 flex items-center gap-2">
                    <Loader2 size={13} className="animate-spin" /> Buscando…
                  </div>
                ) : (
                  suggestions.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => pickSuggestion(g)}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--sand)] flex items-center gap-2"
                    >
                      <Search size={13} className="text-stone-400 shrink-0" />
                      <span className="truncate">{g.name}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <select className="bt-input sm:w-40" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Sem categoria</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>Categoria {c}</option>
            ))}
          </select>
        </div>
        {selectedGlobalId && (
          <p className="text-xs bt-text-turquoise -mt-1 mb-2 flex items-center gap-1">
            <Check size={12} /> Atleta do ranking geral selecionado — os resultados dele neste campeonato vão somar ao cadastro existente.
          </p>
        )}
        <div className="flex flex-col sm:flex-row gap-3 mb-4">
          <input
            className="bt-input flex-1"
            placeholder="Celular (opcional)"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addAthlete()}
          />
          <input
            className="bt-input flex-1"
            placeholder="@instagram (opcional)"
            value={instagram}
            onChange={(e) => setInstagram(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addAthlete()}
          />
          <button className="bt-btn bt-btn-coral shrink-0" onClick={addAthlete} disabled={!name.trim() || adding}>
            {adding ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Adicionar
          </button>
        </div>
        <p className="text-xs text-stone-400 -mt-2 mb-3">
          Comece digitando o nome — se o atleta já jogou outro campeonato, ele aparece na lista pra você selecionar (evita cadastro duplicado). Celular ou Instagram também ajudam o app a reconhecer a mesma pessoa em outros campeonatos, pro ranking geral.
        </p>

        {errMsg && (
          <p className="text-xs bt-text-coral mb-3 flex items-center gap-1">
            <AlertCircle size={13} /> {errMsg}
          </p>
        )}

        <details className="mb-2">
          <summary className="cursor-pointer text-sm font-semibold bt-text-ocean select-none">
            Adicionar vários nomes de uma vez
          </summary>
          <div className="mt-3 flex flex-col gap-2">
            <textarea
              className="bt-input w-full h-24 resize-none"
              placeholder={"Um nome por linha\nEx:\nJoão Silva\nMaria Souza"}
              value={bulk}
              onChange={(e) => setBulk(e.target.value)}
            />
            <p className="text-xs text-stone-400">
              A categoria pode ser definida depois, individualmente, na lista abaixo. Como não dá pra informar celular/Instagram aqui, cada nome vira um cadastro novo — prefira o campo acima se quiser vincular ao ranking geral de outro campeonato.
            </p>
            <button className="bt-btn bt-btn-outline self-start" onClick={addBulk} disabled={!bulk.trim() || addingBulk}>
              {addingBulk ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Adicionar lista
            </button>
          </div>
        </details>
      </Section>

      <Section
        icon={ListOrdered}
        title={`Atletas cadastrados (${athletes.length})`}
        subtitle={`Ranking ${GENDERS[gender].toLowerCase()}: só atletas inscritos pontuam (${athletes.filter((a) => rankingIds.has(a.id)).length}/${athletes.length} inscritos).`}
        right={athletes.length > 0 ? (
          <button className="text-xs font-semibold bt-text-ocean-deep" onClick={enrollAll}>Inscrever todos no ranking</button>
        ) : null}
      >
        {rankingMissing && <p className="text-xs bt-text-coral mb-2">Ranking ainda não configurado no banco (rode supabase_schema_ranking.sql).</p>}
        {rkErr && <p className="text-xs bt-text-coral mb-2">{rkErr}</p>}
        {athletes.length === 0 ? (
          <EmptyState icon={Users} text="Nenhum atleta cadastrado ainda. Adicione os nomes acima para começar." />
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {athletes.map((a, i) => (
              <div key={a.id} className="flex items-center justify-between gap-2 bt-bg-sand rounded-xl px-3 py-2">
                <span className="text-sm font-medium bt-text-ink truncate flex items-center gap-1.5 min-w-0">
                  <span className="bt-text-ocean font-bold shrink-0">{i + 1}.</span>
                  <span className="truncate">{a.name}</span>
                  <CategoryBadge category={a.category} />
                  {(a.phone || a.instagram) && (
                    <Check size={13} className="bt-text-turquoise shrink-0" title="Identificado para o ranking geral" />
                  )}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button" onClick={() => toggleRanking(a.id)}
                    className={`bt-chip ${rankingIds.has(a.id) ? "bt-chip-turquoise" : ""}`}
                    title={rankingIds.has(a.id) ? "Inscrito no ranking — clique para remover" : "Clique para inscrever no ranking"}
                  >
                    {rankingIds.has(a.id) ? <Check size={11} /> : <Plus size={11} />} Ranking
                  </button>
                  <select
                    className="bt-input text-xs py-1 px-1.5"
                    value={a.category || ""}
                    onChange={(e) => updateCategory(a.id, e.target.value)}
                    title="Categoria"
                  >
                    <option value="">—</option>
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => removeAthlete(a.id)}
                    disabled={groupsExist}
                    className="bt-text-coral disabled:opacity-30 disabled:cursor-not-allowed hover:opacity-70 p-1"
                    title="Remover atleta"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------
   Construtor de duplas manuais (modalidade duplas fixas)
----------------------------------------------------------------*/
function ManualPairBuilder({ athletes, manualPairs, setManualPairs, needed }) {
  const pairedIds = useMemo(() => new Set(manualPairs.flatMap((p) => p.playerIds)), [manualPairs]);
  const available = athletes.filter((a) => !pairedIds.has(a.id));
  const [a1, setA1] = useState("");
  const [a2, setA2] = useState("");

  const addPair = () => {
    if (!a1 || !a2 || a1 === a2) return;
    setManualPairs((prev) => [...prev, { id: uid(), playerIds: [a1, a2] }]);
    setA1(""); setA2("");
  };
  const removePair = (id) => setManualPairs((prev) => prev.filter((p) => p.id !== id));
  const clearAll = () => setManualPairs([]);

  return (
    <div className="bt-bg-sand rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <p className="font-bold text-sm bt-text-ocean-deep">
          Duplas definidas: {manualPairs.length}/{needed}
        </p>
        {manualPairs.length > 0 && (
          <button className="text-xs bt-text-coral font-semibold" onClick={clearAll}>Limpar duplas</button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-2 mb-3">
        <select className="bt-input flex-1" value={a1} onChange={(e) => setA1(e.target.value)}>
          <option value="">Jogador 1</option>
          {available.filter((a) => a.id !== a2).map((a) => (
            <option key={a.id} value={a.id}>{a.category ? `${a.name} (${a.category})` : a.name}</option>
          ))}
        </select>
        <select className="bt-input flex-1" value={a2} onChange={(e) => setA2(e.target.value)}>
          <option value="">Jogador 2</option>
          {available.filter((a) => a.id !== a1).map((a) => (
            <option key={a.id} value={a.id}>{a.category ? `${a.name} (${a.category})` : a.name}</option>
          ))}
        </select>
        <button className="bt-btn bt-btn-outline shrink-0" onClick={addPair} disabled={!a1 || !a2}>
          <Plus size={16} /> Formar dupla
        </button>
      </div>

      {manualPairs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {manualPairs.map((p, i) => (
            <div key={p.id} className="flex items-center justify-between bt-bg-white rounded-lg px-3 py-1.5">
              <span className="text-sm">
                <span className="bt-text-coral font-bold mr-1.5">{i + 1}.</span>
                {p.playerIds.map((id) => nameWithCategory(athletes, id)).join(" / ")}
              </span>
              <button onClick={() => removePair(p.id)} className="bt-text-coral hover:opacity-70 p-0.5">
                <XIcon size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {available.length < 2 && manualPairs.length < needed && (
        <p className="text-xs text-stone-400 mt-2">Cadastre mais atletas na aba "Atletas" para formar todas as duplas necessárias.</p>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------
   TAB: SORTEIO
----------------------------------------------------------------*/
/* Montagem manual das chaves: lista de "unidades" (atletas ou duplas) e chaves (slots). */
function ManualGroupBoard({ units, slots, assign, setAssign, minPerSlot, unitWord, seedCats, allowed }) {
  const ok = (u, slot) => !allowed || allowed(u, slot);
  const slotOf = (u) => {
    const k = assign[u.id];
    return slots.some((sl) => sl.key === k) ? k : null;
  };
  const pool = units.filter((u) => !slotOf(u));
  const move = (id, key) =>
    setAssign((prev) => {
      const n = { ...prev };
      if (key) n[id] = key; else delete n[id];
      return n;
    });
  const clear = () =>
    setAssign((prev) => {
      const ids = new Set(units.map((u) => u.id));
      return Object.fromEntries(Object.entries(prev).filter(([k]) => !ids.has(k)));
    });
  // distribui o que sobrou, sempre na chave menos cheia (e evitando repetir categoria cabeça de chave)
  const fillRest = () =>
    setAssign((prev) => {
      const n = { ...prev };
      const cnt = Object.fromEntries(slots.map((sl) => [sl.key, 0]));
      const seedCnt = Object.fromEntries(slots.map((sl) => [sl.key, {}]));
      const sc = (u) => (seedCats && u.seeds ? u.seeds.filter((c) => seedCats.includes(c)) : []);
      units.forEach((u) => {
        const k = n[u.id];
        if (k && cnt[k] !== undefined) { cnt[k]++; sc(u).forEach((c) => { seedCnt[k][c] = (seedCnt[k][c] || 0) + 1; }); }
      });
      const free = shuffle(units.filter((u) => !(n[u.id] && cnt[n[u.id]] !== undefined)));
      free.sort((a, b) => sc(b).length - sc(a).length); // cabeças primeiro
      free.forEach((u) => {
        const cands = slots.filter((sl) => ok(u, sl));
        if (!cands.length) return;
        const conflicts = (sl) => sc(u).filter((c) => seedCnt[sl.key][c]).length;
        cands.sort((a, b) => conflicts(a) - conflicts(b) || cnt[a.key] - cnt[b.key]);
        const best = cands[0];
        n[u.id] = best.key; cnt[best.key]++;
        sc(u).forEach((c) => { seedCnt[best.key][c] = (seedCnt[best.key][c] || 0) + 1; });
      });
      return n;
    });

  return (
    <div className="bt-bg-sand rounded-xl p-4 mt-4">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
        <p className="font-bold text-sm bt-text-ocean-deep">
          Sem chave: {pool.length} · Na chave: {units.length - pool.length}
        </p>
        <div className="flex gap-3">
          <button className="text-xs font-semibold bt-text-ocean-deep" onClick={fillRest} disabled={!pool.length}>
            Sortear os que faltam
          </button>
          <button className="text-xs bt-text-coral font-semibold" onClick={clear}>Limpar chaves</button>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-3">
        {slots.map((sl) => {
          const members = units.filter((u) => slotOf(u) === sl.key);
          const seedConflict = seedCats
            ? seedCats.filter((c) => members.filter((u) => u.seeds && u.seeds.includes(c)).length > 1)
            : [];
          return (
            <div key={sl.key} className="bt-bg-white rounded-lg p-3">
              <p className="font-display font-bold bt-text-ocean-deep text-sm mb-2">
                {sl.label}{" "}
                <span className={`text-xs font-normal ${members.length < minPerSlot ? "bt-text-coral" : "text-stone-500"}`}>
                  ({members.length} {unitWord}{members.length < minPerSlot ? ` — mín. ${minPerSlot}` : ""})
                </span>
              </p>
              {members.length === 0 && <p className="text-xs text-stone-400">Vazia</p>}
              <div className="flex flex-col gap-1">
                {members.map((u) => (
                  <div key={u.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate">{u.label}</span>
                    <span className="flex items-center gap-1 shrink-0">
                      <select className="bt-input text-xs py-0.5" value={sl.key} onChange={(e) => move(u.id, e.target.value)}>
                        {slots.filter((x) => ok(u, x)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                      </select>
                      <button onClick={() => move(u.id, null)} className="bt-text-coral hover:opacity-70 p-0.5" title="Tirar da chave">
                        <XIcon size={14} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
              {seedConflict.length > 0 && (
                <p className="text-xs bt-text-coral mt-2">
                  Atenção: mais de um atleta da categoria {seedConflict.join(", ")} nesta chave.
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-3">
        <p className="text-sm font-bold bt-text-ocean-deep mb-1">Disponíveis ({pool.length})</p>
        {pool.length === 0 ? (
          <p className="text-xs text-stone-400">Todos já estão em uma chave.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {pool.map((u) => (
              <div key={u.id} className="flex items-center justify-between gap-2 text-sm bt-bg-white rounded-lg px-3 py-1">
                <span className="truncate">{u.label}</span>
                <select className="bt-input text-xs py-0.5 shrink-0" value="" onChange={(e) => move(u.id, e.target.value)}>
                  <option value="">Mover para…</option>
                  {slots.filter((x) => ok(u, x)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function GroupAssignToggle({ config, setConfig, locked }) {
  const manual = config.groupAssign === "manual";
  return (
    <Section icon={Users} title="Como montar as chaves" subtitle="Sortear automaticamente ou colocar cada atleta na chave que você quiser.">
      <div className="grid sm:grid-cols-2 gap-2">
        <button type="button"
          onClick={() => setConfig((c) => ({ ...c, groupAssign: "draw" }))}
          className={`bt-option-card ${!manual ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
          <p className="font-bold text-sm bt-text-ocean-deep">Sorteio</p>
          <p className="text-xs text-stone-500 mt-0.5">O app distribui os atletas nas chaves aleatoriamente.</p>
        </button>
        <button type="button"
          onClick={() => setConfig((c) => ({ ...c, groupAssign: "manual" }))}
          className={`bt-option-card ${manual ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
          <p className="font-bold text-sm bt-text-ocean-deep">Montagem manual</p>
          <p className="text-xs text-stone-500 mt-0.5">Você escolhe em qual chave cada atleta fica (e pode sortear só quem faltar).</p>
        </button>
      </div>
      {manual && (
        <p className="text-xs bt-text-coral font-semibold mt-3">
          Role a página: o quadro para montar as chaves aparece logo abaixo{locked ? ". Ao clicar em \"Criar chaves\", as chaves atuais serão substituídas" : ""}.
        </p>
      )}
    </Section>
  );
}

function SplitDrawConfig({ athletes, config, setConfig, onDraw, groups, onReset, manualAssign = {}, setManualAssign }) {
  const sp = getSplitCfg(config);
  const manual = config.groupAssign === "manual";
  const setCat = (cat, patch) =>
    setConfig((c) => {
      const cur = getSplitCfg(c);
      return { ...c, split: { ...cur, [cat]: { ...cur[cat], ...patch } } };
    });

  const info = SPLIT_CATS.map((cat) => {
    const count = athletes.filter((a) => a.category === cat).length;
    const { numGroups, qualPerGroup } = sp[cat];
    const sizes = numGroups < 1 ? []
      : manual
      ? Array.from({ length: numGroups }, (_, g) => athletes.filter((a) => a.category === cat && manualAssign[a.id] === `${cat}${g}`).length)
      : computeGroupSizes(count, numGroups);
    const minSize = sizes.length ? Math.min(...sizes) : 0;
    return {
      cat, count, numGroups, qualPerGroup, sizes, minSize,
      sizeOk: numGroups >= 1 && minSize >= 4,
      qualTooBig: qualPerGroup > minSize,
      incomplete: sizes.some((n) => n >= 4 && n % 4 >= 2),
      totalQual: sizes.reduce((sum, n) => sum + Math.min(Math.max(1, qualPerGroup), n), 0),
    };
  });
  const ready = info.every((i) => i.sizeOk && i.qualPerGroup >= 1);
  const [iA, iB] = info;
  const pairs = ready ? Math.min(iA.totalQual, iB.totalQual) : 0;
  const others = athletes.filter((a) => a.category !== "A" && a.category !== "B").length;

  return (
    <Section
      icon={Shuffle}
      title="Categorias A e B separadas"
      subtitle="A joga só com A, B joga só com B. Defina abaixo quantas chaves e quantos classificados por chave em cada categoria."
    >
      <div className="grid sm:grid-cols-2 gap-4">
        {info.map((i) => (
          <div key={i.cat} className="bt-bg-sand rounded-xl p-4">
            <p className="font-display font-bold bt-text-ocean-deep mb-3">
              Categoria {i.cat} <span className="text-xs font-normal text-stone-500">({i.count} atletas)</span>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Chaves</label>
                <input type="number" min={1} className="bt-input w-full" value={i.numGroups}
                  onChange={(e) => setCat(i.cat, { numGroups: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
              <div>
                <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Classificam por chave</label>
                <input type="number" min={1} className="bt-input w-full" value={i.qualPerGroup}
                  onChange={(e) => setCat(i.cat, { qualPerGroup: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
            </div>
            <div className="text-xs mt-3 space-y-1">
              {i.count === 0 ? (
                <p className="bt-text-coral font-semibold">Nenhum atleta da categoria {i.cat} cadastrado.</p>
              ) : !i.sizeOk ? (
                <p className="bt-text-coral font-semibold">
                  {i.count} atletas em {i.numGroups} chave(s) deixa alguma chave com menos de 4. {manual ? "Distribua os atletas nas chaves ou reduza" : "Reduza"} as chaves (máx. {Math.floor(i.count / 4)}) ou cadastre mais atletas.
                </p>
              ) : (
                <>
                  <p className="text-stone-600">
                    Chaves com {i.sizes.join(" + ")} atletas · {i.totalQual} classificado(s).
                  </p>
                  {i.qualTooBig && (
                    <p className="bt-text-coral">A menor chave tem {i.minSize} atletas, então ela classifica no máximo {i.minSize}.</p>
                  )}
                  {i.incomplete && (
                    <p className="text-stone-500">
                      Chave com 6, 7, 10, 11… atletas não fecha todas as combinações de dupla sem repetir (o total de duplas possíveis é ímpar); o app usa quase todas.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-5">
        <label className="text-sm font-semibold bt-text-ocean-deep block mb-2">Como será o mata-mata?{groups.length > 0 ? " (para trocar, reinicie o sorteio)" : ""}</label>
        <div className="grid sm:grid-cols-2 gap-2">
          <button type="button" disabled={groups.length > 0}
            onClick={() => setConfig((c) => ({ ...c, splitPlayoff: "mixed" }))}
            className={`bt-option-card text-left ${config.splitPlayoff !== "separate" ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
            <p className="font-bold text-sm bt-text-ocean-deep">Duplas mistas A + B</p>
            <p className="text-xs text-stone-500 mt-0.5">1º A + 1º B, 2º A + 2º B… e um único mata-mata.</p>
          </button>
          <button type="button" disabled={groups.length > 0}
            onClick={() => setConfig((c) => ({ ...c, splitPlayoff: "separate" }))}
            className={`bt-option-card text-left ${config.splitPlayoff === "separate" ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
            <p className="font-bold text-sm bt-text-ocean-deep">Dois torneios separados</p>
            <p className="text-xs text-stone-500 mt-0.5">Os A fazem o mata-mata entre eles e os B também, cada um com seu campeão.</p>
          </button>
        </div>
      </div>

      {manual && setManualAssign && SPLIT_CATS.map((cat) => (
        <div key={cat}>
          <p className="font-display font-bold bt-text-ocean-deep mt-4">Montar chaves — Categoria {cat}</p>
          <ManualGroupBoard
            units={athletes.filter((a) => a.category === cat).map((a) => ({ id: a.id, label: a.name }))}
            slots={Array.from({ length: sp[cat].numGroups }, (_, g) => ({ key: `${cat}${g}`, label: `Chave ${cat}${g + 1}` }))}
            assign={manualAssign} setAssign={setManualAssign} minPerSlot={4} unitWord="atletas"
          />
        </div>
      ))}

      <div className="bt-dotline my-5" />

      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="text-sm">
          {ready ? (
            <>
              <p className="bt-text-ink">
                Mata-mata: <span className="font-bold">{pairs}</span> dupla(s) mista(s) — 1º A + 1º B, 2º A + 2º B, e assim por diante.
              </p>
              {iA.totalQual !== iB.totalQual && (
                <p className="bt-text-coral mt-1">
                  A classifica {iA.totalQual} e B classifica {iB.totalQual}: {Math.abs(iA.totalQual - iB.totalQual)} classificado(s) de {iA.totalQual > iB.totalQual ? "A" : "B"} ficará(ão) sem dupla. Ajuste os classificados por chave para igualar.
                </p>
              )}
            </>
          ) : (
            <p className="bt-text-coral font-semibold">Ajuste as chaves de cada categoria para poder sortear.</p>
          )}
          {others > 0 && (
            <p className="text-stone-500 mt-1">{others} atleta(s) de outras categorias (ou sem categoria) não entram nesta modalidade.</p>
          )}
        </div>
        <div className="flex gap-2">
          {groups.length > 0 && (
            <button className="bt-btn bt-btn-outline" onClick={onReset}>
              <RotateCcw size={16} /> Reiniciar sorteio
            </button>
          )}
          <button className="bt-btn bt-btn-coral" onClick={onDraw} disabled={!ready}>
            <Shuffle size={16} /> {manual ? "Criar chaves" : "Sortear chaves"}
          </button>
        </div>
      </div>
    </Section>
  );
}

function DrawTab({ athletes, config, setConfig, onDraw, groups, onReset, manualPairs, setManualPairs, manualAssign, setManualAssign }) {
  const splitMode = config.categoryMode === "split";
  const manualG = config.groupAssign === "manual";
  const locked = groups.length > 0;
  const presentCats = CATEGORIES.filter((c) => athletes.some((a) => a.category === c));
  const seedCats = getSeedCats(config);
  const toggleSeedCat = (cat) =>
    setConfig((c) => {
      const cur = getSeedCats(c);
      return { ...c, seedCategories: cur.includes(cat) ? cur.filter((x) => x !== cat) : [...cur, cat] };
    });
  const catCount = (cat) => athletes.filter((a) => a.category === cat).length;
  const totalDuplasNeeded = config.duplasPerGroup * config.numGroups;
  const perGroupPlayers = config.mode === "fixed" ? config.duplasPerGroup * 2 : config.playersPerGroup;
  const totalNeededPlayers = perGroupPlayers * config.numGroups;

  const fixedM = config.mode === "fixed";
  const gUnits = fixedM
    ? manualPairs.map((p) => ({
        id: p.id, label: p.playerIds.map((id) => nameWithCategory(athletes, id)).join(" / "),
        seeds: p.playerIds.map((id) => athletes.find((a) => a.id === id)?.category).filter(Boolean),
      }))
    : athletes.map((a) => ({ id: a.id, label: a.category ? `${a.name} (${a.category})` : a.name, seeds: a.category ? [a.category] : [] }));
  const gSlots = Array.from({ length: config.numGroups }, (_, i) => ({ key: String(i), label: `Chave ${String.fromCharCode(65 + i)}` }));
  const gCounts = gSlots.map((sl) => gUnits.filter((u) => manualAssign[u.id] === sl.key).length);
  const gMin = fixedM ? 2 : 4;
  const manualReady = gCounts.every((n) => n >= gMin);
  const enough = manualG
    ? manualReady
    : config.mode === "fixed" && config.pairMode === "manual"
    ? manualPairs.length >= totalDuplasNeeded
    : athletes.length >= totalNeededPlayers;

  // Quantas "unidades" (duplas ou atletas) realmente vão para o sorteio, e como
  // elas ficam distribuídas entre as chaves (uma ou mais chaves ficam com 1 a mais
  // quando não dá pra dividir exatamente igual).
  const unitCount =
    config.mode === "fixed" && config.pairMode === "manual"
      ? manualPairs.length
      : config.mode === "fixed"
      ? Math.floor(athletes.length / 2)
      : athletes.length;
  const oddLeftover = config.mode === "fixed" && config.pairMode !== "manual" ? athletes.length % 2 : 0;
  const groupSizesPreview = enough ? computeGroupSizes(unitCount, config.numGroups) : [];

  const estRounds = config.mode === "rotation" ? estimateRotationRounds(config.playersPerGroup) : null;
  const byesPerRoundPreview =
    config.mode === "rotation" ? config.playersPerGroup - 4 * Math.floor(config.playersPerGroup / 4) : 0;

  return (
    <div>
      <Section icon={Star} title="Modalidade do torneio" subtitle={locked ? "Para trocar a modalidade, reinicie o sorteio." : "Escolha como os atletas serão separados nas chaves."}>
        <div className="grid sm:grid-cols-2 gap-2">
          <button
            type="button" disabled={locked}
            onClick={() => setConfig((c) => ({ ...c, categoryMode: "geral" }))}
            className={`bt-option-card ${!splitMode ? "bt-option-card-active" : "bt-option-card-inactive"} ${locked ? "opacity-60" : ""}`}
          >
            <p className="font-bold text-sm bt-text-ocean-deep">Geral</p>
            <p className="text-xs text-stone-500 mt-0.5">Todos os atletas são sorteados juntos nas chaves (com cabeças de chave por categoria, se quiser).</p>
          </button>
          <button
            type="button" disabled={locked}
            onClick={() => setConfig((c) => ({ ...c, categoryMode: "split", mode: "rotation" }))}
            className={`bt-option-card ${splitMode ? "bt-option-card-active" : "bt-option-card-inactive"} ${locked ? "opacity-60" : ""}`}
          >
            <p className="font-bold text-sm bt-text-ocean-deep">Categorias A e B separadas</p>
            <p className="text-xs text-stone-500 mt-0.5">A joga só com A e B só com B. No mata-mata, 1º A forma dupla com 1º B, 2º A com 2º B…</p>
          </button>
        </div>
      </Section>

      <GroupAssignToggle config={config} setConfig={setConfig} locked={locked} />

      {splitMode ? (
        <SplitDrawConfig athletes={athletes} config={config} setConfig={setConfig} onDraw={onDraw} groups={groups} onReset={onReset}
          manualAssign={manualAssign} setManualAssign={setManualAssign} />
      ) : (
      <Section icon={Shuffle} title="Configurar sorteio de chaves" subtitle="Defina o formato do torneio antes de sortear os atletas.">
        <div className="grid sm:grid-cols-2 gap-5">
          <div>
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-2">Formato das chaves</label>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => setConfig((c) => ({ ...c, mode: "fixed" }))}
                className={`bt-option-card ${config.mode === "fixed" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
              >
                <p className="font-bold text-sm bt-text-ocean-deep">Duplas fixas</p>
                <p className="text-xs text-stone-500 mt-0.5">
                  As duplas permanecem as mesmas durante todo o torneio. Pontuação por sets.
                </p>
              </button>
              <button
                onClick={() => setConfig((c) => ({ ...c, mode: "rotation" }))}
                className={`bt-option-card ${config.mode === "rotation" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
              >
                <p className="font-bold text-sm bt-text-ocean-deep">Todos contra todos (rotativo)</p>
                <p className="text-xs text-stone-500 mt-0.5">
                  Os parceiros mudam a cada rodada — todo mundo joga com e contra todo mundo, sem repetir duplas.
                </p>
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-4">
            <div>
              <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Quantas chaves?</label>
              <input
                type="number" min={1}
                className="bt-input w-full"
                value={config.numGroups}
                onChange={(e) => setConfig((c) => ({ ...c, numGroups: Math.max(1, Number(e.target.value)) }))}
              />
            </div>

            {manualG ? null : config.mode === "fixed" ? (
              <div>
                <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Duplas por chave (mínimo)</label>
                <input
                  type="number" min={2}
                  className="bt-input w-full"
                  value={config.duplasPerGroup}
                  onChange={(e) => setConfig((c) => ({ ...c, duplasPerGroup: Math.max(2, Number(e.target.value)) }))}
                />
              </div>
            ) : (
              <div>
                <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Jogadores por chave (mínimo)</label>
                <input
                  type="number" min={4}
                  className="bt-input w-full"
                  value={config.playersPerGroup}
                  onChange={(e) => setConfig((c) => ({ ...c, playersPerGroup: Math.max(4, Number(e.target.value)) }))}
                />
                <p className="text-xs text-stone-400 mt-1">
                  {estRounds > 0
                    ? `Serão geradas ${estRounds} rodada(s) automaticamente para que todos joguem com todos, sem repetir duplas.`
                    : "Mínimo de 4 jogadores por chave."}
                  {byesPerRoundPreview > 0 && ` A cada rodada, ${byesPerRoundPreview} jogador(es) revezam a folga.`}
                </p>
              </div>
            )}

            {config.numGroups === 1 && (
              <label className="flex items-start gap-2 bt-bg-sand rounded-xl p-3 cursor-pointer">
                <input
                  type="checkbox" className="mt-1"
                  checked={!!config.pointsCorridosSingleGroup}
                  onChange={(e) => setConfig((c) => ({ ...c, pointsCorridosSingleGroup: e.target.checked }))}
                />
                <span className="text-sm">
                  <span className="font-bold bt-text-ocean-deep block">Campeonato de pontos corridos</span>
                  <span className="text-xs text-stone-500">
                    Com apenas uma chave, o campeão é definido direto pela tabela de classificação — sem fase eliminatória.
                  </span>
                </span>
              </label>
            )}

            {presentCats.length > 0 && (
              <div className="bt-bg-sand rounded-xl p-3">
                <span className="font-bold text-sm bt-text-ocean-deep flex items-center gap-1">
                  <Star size={13} className="bt-text-coral" /> Cabeças de chave por categoria
                </span>
                <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2">
                  {presentCats.map((cat) => (
                    <label key={cat} className="flex items-center gap-1.5 text-sm cursor-pointer">
                      <input type="checkbox" checked={seedCats.includes(cat)} onChange={() => toggleSeedCat(cat)} />
                      Categoria {cat} <span className="text-xs text-stone-400">({catCount(cat)})</span>
                    </label>
                  ))}
                </div>
                <span className="text-xs text-stone-500 block mt-2">
                  Cada categoria marcada é espalhada entre as chaves (uma por chave, quando possível) e dois atletas da mesma categoria nunca formam dupla entre si — nem no sorteio, nem no rotativo.
                </span>
                {seedCats.filter((cat) => catCount(cat) > config.numGroups).map((cat) => (
                  <span key={cat} className="text-xs bt-text-coral block mt-1">
                    Há {catCount(cat)} atletas {cat} para {config.numGroups} chave(s): alguns {cat} ficarão na mesma chave.
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {config.mode === "fixed" && manualG && (
          <div className="mt-5">
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-2">1) Forme as duplas</label>
            <ManualPairBuilder athletes={athletes} manualPairs={manualPairs} setManualPairs={setManualPairs} needed={Math.max(config.numGroups * 2, manualPairs.length)} />
            <button
              className="text-xs font-semibold bt-text-ocean-deep mt-2"
              onClick={() => {
                const used = new Set(manualPairs.flatMap((p) => p.playerIds));
                const rest = shuffle(athletes.filter((a) => !used.has(a.id)).map((a) => a.id));
                const even = rest.slice(0, rest.length - (rest.length % 2));
                if (!even.length) return;
                const amap = Object.fromEntries(athletes.map((a) => [a.id, a]));
                const raw = seedCats.length ? formDuplasAvoidingSeedPairs(even, amap, seedCats) : chunkPairs(even);
                setManualPairs((prev) => [...prev, ...raw.map(([a, b]) => ({ id: uid(), playerIds: [a, b] }))]);
              }}
            >
              Sortear duplas com os atletas que sobraram
            </button>
          </div>
        )}
        {manualG && (
          <div className="mt-5">
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-1">
              {config.mode === "fixed" ? "2) Distribua as duplas nas chaves" : "Distribua os atletas nas chaves"}
            </label>
            <ManualGroupBoard
              units={gUnits} slots={gSlots} assign={manualAssign} setAssign={setManualAssign}
              minPerSlot={gMin} unitWord={fixedM ? "duplas" : "atletas"} seedCats={seedCats}
            />
          </div>
        )}
        {config.mode === "fixed" && !manualG && (
          <div className="mt-5">
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-2">Como formar as duplas?</label>
            <div className="grid sm:grid-cols-2 gap-2 mb-3">
              <button
                onClick={() => setConfig((c) => ({ ...c, pairMode: "auto" }))}
                className={`bt-option-card ${config.pairMode !== "manual" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
              >
                <p className="font-bold text-sm bt-text-ocean-deep">Sortear duplas</p>
                <p className="text-xs text-stone-500 mt-0.5">As duplas são formadas aleatoriamente no sorteio.</p>
              </button>
              <button
                onClick={() => setConfig((c) => ({ ...c, pairMode: "manual" }))}
                className={`bt-option-card ${config.pairMode === "manual" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
              >
                <p className="font-bold text-sm bt-text-ocean-deep">Definir duplas manualmente</p>
                <p className="text-xs text-stone-500 mt-0.5">Você escolhe quem joga com quem; as chaves ainda são sorteadas.</p>
              </button>
            </div>
            {config.pairMode === "manual" && (
              <ManualPairBuilder athletes={athletes} manualPairs={manualPairs} setManualPairs={setManualPairs} needed={totalDuplasNeeded} />
            )}
          </div>
        )}

        <div className="bt-dotline my-5" />

        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="text-sm">
            {manualG ? (
              <p className="bt-text-ink">
                Chaves: {gCounts.join(" + ")} {fixedM ? "duplas" : "atletas"} (mínimo {gMin} por chave)
              </p>
            ) : config.mode === "fixed" && config.pairMode === "manual" ? (
              <p className="bt-text-ink">
                Mínimo: <span className="font-bold">{totalDuplasNeeded}</span> duplas &nbsp;•&nbsp; Definidas:{" "}
                <span className="font-bold">{manualPairs.length}</span>
              </p>
            ) : (
              <p className="bt-text-ink">
                Mínimo: <span className="font-bold">{totalNeededPlayers}</span> atletas &nbsp;•&nbsp; Cadastrados:{" "}
                <span className="font-bold">{athletes.length}</span>
              </p>
            )}
            {!enough && manualG && (
              <p className="bt-text-coral font-semibold mt-1">Cada chave precisa de pelo menos {gMin} {fixedM ? "duplas" : "atletas"}.</p>
            )}
            {!enough && !manualG && (
              <p className="bt-text-coral font-semibold mt-1">
                {config.mode === "fixed" && config.pairMode === "manual"
                  ? `Faltam ${totalDuplasNeeded - manualPairs.length} dupla(s) para sortear esse formato.`
                  : `Faltam ${totalNeededPlayers - athletes.length} atletas para sortear esse formato.`}
              </p>
            )}
            {enough && !manualG && groupSizesPreview.length > 0 && (
              <p className="text-stone-500 mt-1">
                As chaves ficarão com {groupSizesPreview.join(" + ")} {config.mode === "fixed" ? "duplas" : "atletas"}
                {new Set(groupSizesPreview).size > 1 && " (uma ou mais chaves com 1 a mais, pra incluir todo mundo)"}.
              </p>
            )}
            {enough && !manualG && oddLeftover > 0 && (
              <p className="text-stone-500 mt-1">
                Número ímpar de atletas: 1 ficará de fora por não ser possível formar uma dupla completa.
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {groups.length > 0 && (
              <button className="bt-btn bt-btn-outline" onClick={onReset}>
                <RotateCcw size={16} /> Reiniciar sorteio
              </button>
            )}
            <button className="bt-btn bt-btn-coral" onClick={onDraw} disabled={!enough}>
              <Shuffle size={16} /> {manualG ? "Criar chaves" : "Sortear chaves"}
            </button>
          </div>
        </div>
      </Section>
      )}

      {groups.length > 0 && (
        <Section icon={Waves} title="Chaves sorteadas" subtitle="Confira a distribuição dos atletas.">
          <div className="grid md:grid-cols-2 gap-4">
            {groups.map((g) => (
              <div key={g.id} className="bt-bg-sand rounded-xl p-4">
                <p className="font-display font-bold bt-text-ocean-deep mb-2">
                  {g.name} {g.pointsCorridos && <span className="bt-chip bt-chip-gold ml-1">Pontos corridos</span>}
                </p>
                {g.mode === "fixed" ? (
                  <ul className="space-y-1">
                    {g.pairs.map((p, i) => (
                      <li key={p.id} className="text-sm">
                        <span className="bt-text-coral font-bold mr-1">Dupla {i + 1}:</span>
                        {p.playerIds.map((id) => nameWithCategory(athletes, id)).join(" / ")}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-stone-600">
                    {g.memberAthleteIds.map((id) => nameWithCategory(athletes, id)).join(", ")}
                  </p>
                )}
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------
   TAB: CHAVES / RESULTADOS
----------------------------------------------------------------*/
// Placar simples (usado no modo rotativo)
function SimpleMatchRow({ match, athletes, onChange }) {
  const s1 = match.side1Ids.map((id) => nameOf(athletes, id)).join(" / ");
  const s2 = match.side2Ids.map((id) => nameOf(athletes, id)).join(" / ");

  const update = (field, val) => {
    const next = { ...match, [field]: val };
    next.played = next.games1 !== "" && next.games2 !== "" && !isNaN(next.games1) && !isNaN(next.games2);
    onChange(next);
  };

  const g1 = Number(match.games1), g2 = Number(match.games2);
  const w1 = match.played && g1 > g2;
  const w2 = match.played && g2 > g1;

  return (
    <div className="flex items-center gap-3 py-2.5 px-1 bt-dotline first:border-t-0">
      <div className="flex-1 min-w-0">
        <p className={`text-sm truncate ${w1 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{s1}</p>
      </div>
      <input type="number" min={0} className="bt-input w-14 text-center font-score text-sm" value={match.games1} onChange={(e) => update("games1", e.target.value)} />
      <span className="text-stone-400 font-bold">×</span>
      <input type="number" min={0} className="bt-input w-14 text-center font-score text-sm" value={match.games2} onChange={(e) => update("games2", e.target.value)} />
      <div className="flex-1 min-w-0 text-right">
        <p className={`text-sm truncate ${w2 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{s2}</p>
      </div>
      {match.played && <Check size={16} className="bt-text-turquoise shrink-0" />}
    </div>
  );
}

// Placar por sets (usado no modo duplas fixas) — soma os games de todos os
// sets para o total (games ganhos), usado depois no saldo de games.
function SetsMatchRow({ match, athletes, onChange }) {
  const s1 = match.side1Ids.map((id) => nameOf(athletes, id)).join(" / ");
  const s2 = match.side2Ids.map((id) => nameOf(athletes, id)).join(" / ");
  const sets = match.sets && match.sets.length ? match.sets : [{ games1: "", games2: "" }];

  const recompute = (newSets) => {
    let sumG1 = 0, sumG2 = 0, allFilled = true;
    newSets.forEach((s) => {
      if (s.games1 === "" || s.games2 === "" || isNaN(s.games1) || isNaN(s.games2)) { allFilled = false; return; }
      sumG1 += Number(s.games1);
      sumG2 += Number(s.games2);
    });
    onChange({
      ...match,
      sets: newSets,
      games1: allFilled ? sumG1 : "",
      games2: allFilled ? sumG2 : "",
      played: allFilled && newSets.length > 0,
    });
  };

  const updateSet = (idx, field, val) => recompute(sets.map((s, i) => (i === idx ? { ...s, [field]: val } : s)));
  const addSet = () => sets.length < 3 && recompute([...sets, { games1: "", games2: "" }]);
  const removeSet = () => sets.length > 1 && recompute(sets.slice(0, -1));

  const setsWon1 = sets.filter((s) => s.games1 !== "" && s.games2 !== "" && Number(s.games1) > Number(s.games2)).length;
  const setsWon2 = sets.filter((s) => s.games1 !== "" && s.games2 !== "" && Number(s.games2) > Number(s.games1)).length;
  const w1 = match.played && setsWon1 > setsWon2;
  const w2 = match.played && setsWon2 > setsWon1;

  return (
    <div className="py-2.5 px-1 bt-dotline first:border-t-0">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <p className={`text-sm truncate ${w1 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{s1}</p>
        </div>
        <div className="flex items-center gap-1.5">
          {sets.map((s, i) => (
            <div key={i} className="flex items-center gap-1">
              <input type="number" min={0} className="bt-input w-12 text-center font-score text-sm px-1" value={s.games1} onChange={(e) => updateSet(i, "games1", e.target.value)} />
              <span className="text-stone-300 text-xs">/</span>
              <input type="number" min={0} className="bt-input w-12 text-center font-score text-sm px-1" value={s.games2} onChange={(e) => updateSet(i, "games2", e.target.value)} />
            </div>
          ))}
        </div>
        <div className="flex-1 min-w-0 text-right">
          <p className={`text-sm truncate ${w2 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{s2}</p>
        </div>
      </div>
      <div className="flex items-center justify-end gap-3 mt-1">
        {sets.length > 1 && <button className="text-[11px] bt-text-coral font-semibold" onClick={removeSet}>− set</button>}
        {sets.length < 3 && <button className="text-[11px] bt-text-ocean font-semibold" onClick={addSet}>+ set</button>}
        {match.played && <Check size={14} className="bt-text-turquoise" />}
      </div>
    </div>
  );
}

function GroupCard({ group, athletes, onUpdateMatch }) {
  const [open, setOpen] = useState(true);
  const rounds = useMemo(() => {
    const map = {};
    group.matches.forEach((m) => {
      if (!map[m.round]) map[m.round] = [];
      map[m.round].push(m);
    });
    return Object.entries(map).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [group.matches]);

  const playedCount = group.matches.filter((m) => m.played).length;
  const RowComp = group.mode === "fixed" ? SetsMatchRow : SimpleMatchRow;

  return (
    <div className="bt-bg-white rounded-xl border bt-border-sand-deep overflow-hidden">
      <button className="w-full flex items-center justify-between px-4 py-3 bt-bg-sand-deep" onClick={() => setOpen((o) => !o)}>
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-display font-bold bt-text-ocean-deep">{group.name}</span>
          <span className="bt-chip bt-chip-turquoise">{group.mode === "fixed" ? "Duplas fixas · sets" : "Rotativo · sem repetir duplas"}</span>
          {group.category && <span className="bt-chip bt-chip-gold">Categoria {group.category}</span>}
          {group.pointsCorridos && <span className="bt-chip bt-chip-gold">Pontos corridos</span>}
          <span className="text-xs text-stone-500">{playedCount}/{group.matches.length} jogos lançados</span>
        </div>
        {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
      </button>
      {open && (
        <div className="p-4">
          {rounds.map(([roundNum, matches]) => {
            const byes = group.roundsMeta?.find((r) => String(r.round) === roundNum)?.byes || [];
            return (
              <div key={roundNum} className="mb-4 last:mb-0">
                <div className="flex items-center justify-between mb-1 flex-wrap gap-1">
                  <p className="text-xs font-bold uppercase tracking-wide bt-text-coral">Rodada {roundNum}</p>
                  {byes.length > 0 && (
                    <p className="text-xs text-stone-400 flex items-center gap-1">
                      <Coffee size={12} /> Folga: {byes.map((id) => nameOf(athletes, id)).join(", ")}
                    </p>
                  )}
                </div>
                <div>
                  {matches.map((m) => (
                    <RowComp key={m.id} match={m} athletes={athletes} onChange={(next) => onUpdateMatch(group.id, next)} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function GroupsTab({ groups, athletes, setGroups }) {
  const onUpdateMatch = useCallback(
    (groupId, updatedMatch) => {
      setGroups((prev) =>
        prev.map((g) =>
          g.id !== groupId ? g : { ...g, matches: g.matches.map((m) => (m.id === updatedMatch.id ? updatedMatch : m)) }
        )
      );
    },
    [setGroups]
  );

  if (groups.length === 0) {
    return (
      <Section icon={ClipboardList} title="Chaves e resultados">
        <EmptyState icon={Waves} text="Nenhuma chave sorteada ainda. Vá até a aba Sorteio para gerar as chaves." />
      </Section>
    );
  }

  return (
    <Section icon={ClipboardList} title="Chaves e resultados" subtitle="Lance o placar de cada jogo (duplas fixas usam sets; rotativo usa placar único).">
      <div className="flex flex-col gap-4">
        {groups.map((g) => (
          <GroupCard key={g.id} group={g} athletes={athletes} onUpdateMatch={onUpdateMatch} />
        ))}
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------
   TAB: CLASSIFICAÇÃO
----------------------------------------------------------------*/
function DropExtraToggle({ classConfig, setClassConfig, groups }) {
  const sizes = groups.map((g) => (g.mode === "fixed" ? (g.pairs || []).length : (g.memberAthleteIds || []).length));
  const unequal = new Set(sizes).size > 1;
  return (
    <label className="flex items-start gap-2 bt-bg-sand rounded-xl p-3 cursor-pointer mb-4">
      <input type="checkbox" className="mt-1" checked={classConfig.dropExtra !== false}
        onChange={(e) => setClassConfig((c) => ({ ...c, dropExtra: e.target.checked }))} />
      <span className="text-sm">
        <span className="font-bold bt-text-ocean-deep block">Descartar o pior jogo de quem jogou a mais</span>
        <span className="text-xs text-stone-500">
          Com chaves de tamanhos diferentes ({unequal ? sizes.join(" + ") : "ex: 5 + 5 + 4 + 4"}), quem está na chave maior joga mais partidas.
          Para comparar com justiça, o pior resultado desses atletas (menor saldo de games) é eliminado da conta, igualando o número de jogos com a menor chave.
        </span>
      </span>
    </label>
  );
}

function SplitStandingsView({ athletes, groups, classConfig, setClassConfig, separate = false }) {
  const sortBy = classConfig.sortBy || "gamesWon";
  const { byCat, pairCount, groupRankings, leftover } = useMemo(
    () => computeQualifiersSplit(athletes, groups, sortBy, classConfig.dropExtra !== false, splitQualSettings(classConfig)),
    [athletes, groups, sortBy, classConfig.dropExtra, classConfig.splitQualMode, classConfig.splitGeralCount]
  );
  const qualMode = splitQualSettings(classConfig).mode;
  const defaultCounts = Object.fromEntries(
    SPLIT_CATS.map((cat) => [cat, groups.filter((g) => g.category === cat).reduce((sum, g) => sum + (g.qualifiers || 0), 0)])
  );
  const qualIds = new Set([...byCat.A, ...byCat.B].map((p) => p.id));

  return (
    <div>
      <Section icon={Trophy} title="Classificação por categoria" subtitle="Cada categoria tem a sua própria classificação. Ordem: soma de games, depois os demais critérios abaixo como desempate.">
        <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Ordenar por</label>
        <select className="bt-input" value={sortBy} onChange={(e) => setClassConfig((c) => ({ ...c, sortBy: e.target.value }))}>
          <option value="gamesWon">Soma de games</option>
          <option value="saldo">Saldo de games</option>
          <option value="wins">Vitórias</option>
        </select>
        <div className="mt-4">
          <DropExtraToggle classConfig={classConfig} setClassConfig={setClassConfig} groups={groups} />
        </div>

        <label className="text-sm font-semibold bt-text-ocean-deep block mt-4 mb-2">Quem classifica para o mata-mata?</label>
        <div className="grid sm:grid-cols-2 gap-2 max-w-2xl">
          <button type="button" onClick={() => setClassConfig((c) => ({ ...c, splitQualMode: "chave" }))}
            className={`bt-option-card text-left ${qualMode === "chave" ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
            <p className="font-bold text-sm bt-text-ocean-deep">Melhores de cada chave</p>
            <p className="text-xs text-stone-500 mt-0.5">Cada chave classifica o número definido no sorteio.</p>
          </button>
          <button type="button" onClick={() => setClassConfig((c) => ({ ...c, splitQualMode: "geral" }))}
            className={`bt-option-card text-left ${qualMode === "geral" ? "bt-option-card-active" : "bt-option-card-inactive"}`}>
            <p className="font-bold text-sm bt-text-ocean-deep">Melhores colocados gerais</p>
            <p className="text-xs text-stone-500 mt-0.5">Os melhores da categoria inteira, mesmo estando em chaves diferentes.</p>
          </button>
        </div>
        {qualMode === "geral" && (
          <div className="grid sm:grid-cols-2 gap-3 max-w-2xl mt-3">
            {SPLIT_CATS.map((cat) => (
              <div key={cat}>
                <label className="text-xs font-semibold bt-text-ocean-deep block mb-1">Classificados da categoria {cat}</label>
                <input type="number" min={0} className="bt-input w-full"
                  value={(classConfig.splitGeralCount || {})[cat] ?? defaultCounts[cat]}
                  onChange={(e) => setClassConfig((c) => ({
                    ...c, splitGeralCount: { ...(c.splitGeralCount || {}), [cat]: Math.max(0, Number(e.target.value) || 0) },
                  }))} />
              </div>
            ))}
            <p className="text-xs text-stone-500 sm:col-span-2">Use o mesmo número em A e B para formar todas as duplas (1º A + 1º B, 2º A + 2º B…).</p>
          </div>
        )}
      </Section>

      {SPLIT_CATS.map((cat) => (
        <Section key={cat} icon={ListOrdered} title={`Categoria ${cat}`} subtitle={`${byCat[cat].length} classificado(s)`}>
          <div className="grid md:grid-cols-2 gap-4">
            {groupRankings.filter(({ group }) => group.category === cat).map(({ group, ranked }) => (
              <div key={group.id} className="bt-bg-sand rounded-xl p-4">
                <p className="font-display font-bold bt-text-ocean-deep mb-2">
                  {group.name} <span className="text-xs font-normal text-stone-500">· classificam {qualMode === "geral" ? ranked.filter((p) => qualIds.has(p.id)).length : group.qualifiers}</span>
                </p>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-stone-500 text-left">
                      <th className="pb-1 font-semibold">#</th>
                      <th className="pb-1 font-semibold">Jogador</th>
                      <th className="pb-1 font-semibold text-right">GV</th>
                      <th className="pb-1 font-semibold text-right">GP</th>
                      <th className="pb-1 font-semibold text-right">Saldo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ranked.map((p, i) => (
                      <tr key={p.id} className={(qualMode === "geral" ? qualIds.has(p.id) : i < group.qualifiers) ? "font-bold" : ""}>
                        <td className="py-1 bt-text-ocean-deep">{i + 1}</td>
                        <td className="py-1 truncate max-w-[140px]">{p.name}</td>
                        <td className="py-1 text-right font-score">{p.gamesWon}</td>
                        <td className="py-1 text-right font-score text-stone-500">{p.gamesLost}</td>
                        <td className="py-1 text-right font-score bt-text-coral">
                          {p.gamesWon - p.gamesLost > 0 ? "+" : ""}{p.gamesWon - p.gamesLost}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </Section>
      ))}

      {separate ? (
        <Section icon={Medal} title="Classificados de cada torneio" subtitle="Dois torneios separados: os A fazem o mata-mata entre eles e os B também.">
          <div className="grid md:grid-cols-2 gap-4">
            {SPLIT_CATS.map((cat) => (
              <div key={cat} className="bt-bg-sand rounded-xl p-4">
                <p className="font-display font-bold bt-text-ocean-deep mb-2">Torneio {cat} ({byCat[cat].length})</p>
                {byCat[cat].length === 0 ? (
                  <p className="text-xs text-stone-400">Lance os resultados para definir os classificados.</p>
                ) : (
                  <div className="flex flex-col gap-1">
                    {byCat[cat].map((p, i) => (
                      <div key={p.id} className="flex items-center justify-between text-sm">
                        <span><span className="bt-text-coral font-bold mr-1.5">{i + 1}.</span>{p.name}</span>
                        <span className="text-xs text-stone-500">{p.groupName} · {p.position}º</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </Section>
      ) : (
      <Section icon={Medal} title="Duplas do mata-mata" subtitle="O 1º colocado A forma dupla com o 1º colocado B, o 2º A com o 2º B, e assim por diante.">
        {pairCount === 0 ? (
          <EmptyState icon={Medal} text="Lance os resultados dos jogos para definir os classificados de cada categoria." />
        ) : (
          <div className="flex flex-col gap-2">
            {Array.from({ length: pairCount }, (_, i) => (
              <div key={i} className="bt-qualified flex items-center justify-between bt-bg-sand rounded-lg pl-4 pr-3 py-2">
                <span className="text-sm">
                  <span className="bt-text-coral font-bold mr-1.5">{i + 1}.</span>
                  <span className="font-semibold">{byCat.A[i].name}</span>
                  <span className="text-stone-400"> / </span>
                  <span className="font-semibold">{byCat.B[i].name}</span>
                </span>
                <span className="text-xs text-stone-500">{byCat.A[i].groupName} · {byCat.A[i].position}º + {byCat.B[i].groupName} · {byCat.B[i].position}º</span>
              </div>
            ))}
          </div>
        )}
        {(leftover.A.length > 0 || leftover.B.length > 0) && (
          <p className="text-xs bt-text-coral mt-3">
            Sem dupla por falta de par na outra categoria: {[...leftover.A, ...leftover.B].map((p) => `${p.name} (${p.category})`).join(", ")}.
          </p>
        )}
      </Section>
      )}
    </div>
  );
}

function StandingsTab({ athletes, groups, classConfig, setClassConfig, config }) {
  const { direct, extras, combinedSeeded, groupRankings, overallRanking } = useMemo(
    () => computeQualifiers(athletes, groups, classConfig),
    [athletes, groups, classConfig]
  );

  const singleGroupPoints = groups.length === 1 && groups[0].pointsCorridos;
  const sortBy = classConfig.sortBy || "gamesWon";

  if (groups.length === 0) {
    return (
      <Section icon={Trophy} title="Classificação">
        <EmptyState icon={Trophy} text="Ainda não há chaves sorteadas. Cadastre atletas e sorteie as chaves para ver a classificação." />
      </Section>
    );
  }

  if (config?.categoryMode === "split" && groups.every((g) => g.category)) {
    return <SplitStandingsView athletes={athletes} groups={groups} classConfig={classConfig} setClassConfig={setClassConfig} separate={config?.splitPlayoff === "separate"} />;
  }

  if (singleGroupPoints) {
    const ranked = groupRankings[0].ranked;
    const podiumLabel = ["Campeão", "Vice-campeão", "3º lugar"];
    return (
      <div>
        <Section icon={Trophy} title="Campeonato de pontos corridos" subtitle="Chave única — a tabela abaixo define o resultado final do torneio.">
          <div className="mb-4">
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Ordenar por</label>
            <select className="bt-input" value={sortBy} onChange={(e) => setClassConfig((c) => ({ ...c, sortBy: e.target.value }))}>
              <option value="gamesWon">Soma de games</option>
              <option value="saldo">Saldo de games</option>
              <option value="wins">Vitórias</option>
            </select>
          </div>
          <div className="flex flex-col gap-2 mb-5">
            {ranked.slice(0, 3).map((p, i) => (
              <div key={p.id} className={`flex items-center justify-between rounded-lg pl-4 pr-3 py-2.5 ${i === 0 ? "bt-qualified" : ""}`} style={{ background: i === 0 ? "rgba(209,69,26,0.1)" : "var(--sand)" }}>
                <div className="flex items-center gap-2">
                  {i === 0 ? <Crown size={16} className="bt-text-coral" /> : <Medal size={16} className="bt-text-ocean" />}
                  <span className="font-semibold text-sm">{p.name}</span>
                  <span className="text-xs text-stone-500">{podiumLabel[i]}</span>
                </div>
                <span className="text-sm font-score bt-text-ocean-deep">{p.gamesWon}G</span>
              </div>
            ))}
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-stone-500 text-left">
                <th className="pb-1 font-semibold">#</th>
                <th className="pb-1 font-semibold">{groups[0].mode === "fixed" ? "Dupla" : "Jogador"}</th>
                <th className="pb-1 font-semibold text-right">GV</th>
                <th className="pb-1 font-semibold text-right">GP</th>
                <th className="pb-1 font-semibold text-right">Saldo</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((p, i) => (
                <tr key={p.id} className={i < 3 ? "font-bold" : ""}>
                  <td className="py-1 bt-text-ocean-deep">{i + 1}</td>
                  <td className="py-1">{p.name}</td>
                  <td className="py-1 text-right font-score">{p.gamesWon}</td>
                  <td className="py-1 text-right font-score text-stone-500">{p.gamesLost}</td>
                  <td className="py-1 text-right font-score bt-text-coral">
                    {p.gamesWon - p.gamesLost > 0 ? "+" : ""}{p.gamesWon - p.gamesLost}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
    );
  }

  const M = combinedSeeded.length;
  const size = M >= 2 ? nextPow2(M) : 0;
  const stageName = size ? roundNameFor(size) : null;
  const byesCount = size - M;
  const hasFixed = groups.some((g) => g.mode === "fixed");

  return (
    <div>
      <Section
        icon={Trophy}
        title="Critério de classificação"
        subtitle={`Ranking por ${SORT_LABELS[sortBy].toLowerCase()}; empates seguem para os outros dois critérios e, se ainda persistirem (só no modo duplas fixas), para o confronto direto entre as duplas empatadas.`}
      >
        <div className="mb-4">
          <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Ordenar por</label>
          <select className="bt-input" value={sortBy} onChange={(e) => setClassConfig((c) => ({ ...c, sortBy: e.target.value }))}>
            <option value="gamesWon">Soma de games</option>
            <option value="saldo">Saldo de games</option>
            <option value="wins">Vitórias</option>
          </select>
        </div>

        <DropExtraToggle classConfig={classConfig} setClassConfig={setClassConfig} groups={groups} />

        <div className="mb-4">
          <label className="text-sm font-semibold bt-text-ocean-deep block mb-2">De onde tirar os classificados para o mata-mata?</label>
          <div className="grid sm:grid-cols-3 gap-2 max-w-2xl">
            <button
              type="button"
              onClick={() => setClassConfig((c) => ({ ...c, source: "chave" }))}
              className={`bt-option-card text-left ${(classConfig.source || "chave") === "chave" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Por chave</p>
              <p className="text-xs text-stone-500 mt-0.5">Os melhores de cada chave, como configurado abaixo.</p>
            </button>
            <button
              type="button"
              onClick={() => setClassConfig((c) => ({ ...c, source: "geral" }))}
              className={`bt-option-card text-left ${classConfig.source === "geral" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Ranking geral</p>
              <p className="text-xs text-stone-500 mt-0.5">Os N melhores entre todos os inscritos, sem separar por chave.</p>
            </button>
            <button
              type="button"
              onClick={() => setClassConfig((c) => ({ ...c, source: "top2_terceiro" }))}
              className={`bt-option-card text-left ${classConfig.source === "top2_terceiro" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Melhores do geral + chave de origem</p>
              <p className="text-xs text-stone-500 mt-0.5">Os melhores do ranking geral classificam direto, e a(s) chave(s) de onde eles saíram também classifica(m) mais alguns, pelas posições extras configuradas abaixo.</p>
            </button>
          </div>
        </div>

        {classConfig.source === "geral" ? (
          <div className="max-w-xs">
            <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Quantos classificam no total</label>
            <input
              type="number" min={0}
              className="bt-input w-full"
              value={classConfig.geralCount ?? 0}
              onChange={(e) => setClassConfig((c) => ({ ...c, geralCount: Math.max(0, Number(e.target.value)) }))}
            />
            <p className="text-xs text-stone-400 mt-1">Ex: 8 = os 8 melhores do ranking geral avançam, não importa a chave.</p>
          </div>
        ) : (
          <>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">
                  {classConfig.source === "top2_terceiro" ? "Quantos melhores do geral classificam direto" : "Classificados direto por chave"}
                </label>
                <input
                  type="number" min={0}
                  className="bt-input w-full"
                  value={classConfig.topPerGroup}
                  onChange={(e) => setClassConfig((c) => ({ ...c, topPerGroup: Math.max(0, Number(e.target.value)) }))}
                />
                <p className="text-xs text-stone-400 mt-1">
                  {classConfig.source === "top2_terceiro"
                    ? `Ex: 2 = os 2 melhores do ranking geral (não importa a chave) classificam direto.`
                    : `Ex: 2 = os 2 melhores ${hasFixed ? "(duplas)" : ""} de cada chave avançam.`}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Posição extra</label>
                  <input
                    type="number" min={1}
                    className="bt-input w-full"
                    value={classConfig.extraPosition}
                    onChange={(e) => setClassConfig((c) => ({ ...c, extraPosition: Math.max(1, Number(e.target.value)) }))}
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold bt-text-ocean-deep block mb-1.5">Quantos melhores</label>
                  <input
                    type="number" min={0}
                    className="bt-input w-full"
                    value={classConfig.extraCount}
                    onChange={(e) => setClassConfig((c) => ({ ...c, extraCount: Math.max(0, Number(e.target.value)) }))}
                  />
                </div>
              </div>
            </div>
            <p className="text-xs text-stone-400 mt-2">
              {classConfig.source === "top2_terceiro"
                ? `Ex: posição extra = 3 e quantos melhores = 2 → a(s) chave(s) de onde saíram os classificados diretos também classificam o(s) 3º(s) colocado(s) dela(s). Se 2 diretos vierem da mesma chave, ela sozinha fornece o 3º e o 4º (posições sucessivas), pra sempre completar o total de "quantos melhores".`
                : `Ex: posição extra = 3 e quantos melhores = 2 → avançam também os 2 melhores "terceiros colocados" entre todas as chaves.`}
            </p>
          </>
        )}

        {M >= 2 && (
          <div className="mt-4 bt-bg-sand rounded-xl p-3 text-sm flex items-center gap-2">
            <Swords size={16} className="bt-text-ocean-deep shrink-0" />
            <span>
              <span className="font-bold">{M}</span> classificado(s) → o mata-mata começa {byesCount > 0 ? "com byes " : ""}
              nas <span className="font-bold bt-text-coral">{stageName}</span>
              {byesCount > 0 && ` (${byesCount} avançam direto na 1ª rodada)`}.
            </span>
          </div>
        )}
      </Section>

      <Section icon={Medal} title="Classificados para a próxima fase">
        {direct.length === 0 && extras.length === 0 ? (
          <EmptyState icon={Medal} text="Lance os resultados dos jogos para calcular os classificados." />
        ) : (
          <div className="flex flex-col gap-2">
            {direct.map((p) => (
              <div key={p.id + p.groupName} className="bt-qualified flex items-center justify-between bt-bg-sand rounded-lg pl-4 pr-3 py-2">
                <div>
                  <span className="font-semibold text-sm bt-text-ink">{p.name}</span>
                  <span className="text-xs text-stone-500 ml-2">{p.groupName} · {p.position}º lugar</span>
                </div>
                <span className="text-sm font-score bt-text-ocean-deep">{p.gamesWon}G</span>
              </div>
            ))}
            {extras.map((p) => (
              <div key={p.id + "extra"} className="bt-qualified flex items-center justify-between rounded-lg pl-4 pr-3 py-2" style={{ background: "rgba(209,69,26,0.1)" }}>
                <div>
                  <span className="font-semibold text-sm bt-text-ink">{p.name}</span>
                  <span className="text-xs text-stone-500 ml-2">{p.groupName} · melhor {p.position}º</span>
                </div>
                <span className="text-sm font-score bt-text-coral">{p.gamesWon}G</span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section icon={ListOrdered} title="Classificação geral" subtitle="Todos os inscritos, numa lista só, independente da chave.">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-stone-500 text-left">
                <th className="pb-1 font-semibold">#</th>
                <th className="pb-1 font-semibold">{hasFixed ? "Dupla" : "Jogador"}</th>
                <th className="pb-1 font-semibold">Chave</th>
                <th className="pb-1 font-semibold text-right">GV</th>
                <th className="pb-1 font-semibold text-right">GP</th>
                <th className="pb-1 font-semibold text-right">Saldo</th>
                <th className="pb-1 font-semibold text-right">Vitórias</th>
              </tr>
            </thead>
            <tbody>
              {overallRanking.map((p, i) => (
                <tr key={p.id} className={i < (classConfig.source === "geral" ? (classConfig.geralCount || 0) : direct.length + extras.length) ? "font-bold" : ""}>
                  <td className="py-1 bt-text-ocean-deep">{i + 1}</td>
                  <td className="py-1 truncate max-w-[160px]">{p.name}</td>
                  <td className="py-1 text-stone-500 text-xs">{p.groupName}</td>
                  <td className="py-1 text-right font-score">{p.gamesWon}</td>
                  <td className="py-1 text-right font-score text-stone-500">{p.gamesLost}</td>
                  <td className="py-1 text-right font-score bt-text-coral">
                    {p.gamesWon - p.gamesLost > 0 ? "+" : ""}{p.gamesWon - p.gamesLost}
                  </td>
                  <td className="py-1 text-right font-score">{p.wins}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section icon={ListOrdered} title="Classificação por chave">
        <div className="grid md:grid-cols-2 gap-4">
          {groupRankings.map(({ group, ranked }) => (
            <div key={group.id} className="bt-bg-sand rounded-xl p-4">
              <p className="font-display font-bold bt-text-ocean-deep mb-2">{group.name}</p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-stone-500 text-left">
                    <th className="pb-1 font-semibold">#</th>
                    <th className="pb-1 font-semibold">{group.mode === "fixed" ? "Dupla" : "Jogador"}</th>
                    <th className="pb-1 font-semibold text-right">GV</th>
                    <th className="pb-1 font-semibold text-right">GP</th>
                    <th className="pb-1 font-semibold text-right">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map((p, i) => (
                    <tr key={p.id} className={i < classConfig.topPerGroup ? "font-bold" : ""}>
                      <td className="py-1 bt-text-ocean-deep">{i + 1}</td>
                      <td className="py-1 truncate max-w-[140px]">{p.name}</td>
                      <td className="py-1 text-right font-score">{p.gamesWon}</td>
                      <td className="py-1 text-right font-score text-stone-500">{p.gamesLost}</td>
                      <td className="py-1 text-right font-score bt-text-coral">
                        {p.gamesWon - p.gamesLost > 0 ? "+" : ""}{p.gamesWon - p.gamesLost}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------
   TAB: MATA-MATA
----------------------------------------------------------------*/
function PlayoffMatchRow({ match, editable, onChange }) {
  const nameFor = (side) => (side ? side.name : "BYE");
  const w1 = match.played && match.winnerId === match.side1?.id;
  const w2 = match.played && match.winnerId === match.side2?.id;

  const update = (field, val) => onChange({ ...match, [field]: val });

  return (
    <div className="flex items-center gap-3 py-2.5 px-1 bt-dotline first:border-t-0">
      <div className="flex-1 min-w-0">
        <p className={`text-sm truncate ${w1 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{nameFor(match.side1)}</p>
      </div>
      {editable && !match.isBye ? (
        <>
          <input type="number" min={0} className="bt-input w-14 text-center font-score text-sm" value={match.games1} onChange={(e) => update("games1", e.target.value)} />
          <span className="text-stone-400 font-bold">×</span>
          <input type="number" min={0} className="bt-input w-14 text-center font-score text-sm" value={match.games2} onChange={(e) => update("games2", e.target.value)} />
        </>
      ) : (
        <span className="font-score text-sm bt-text-ocean-deep px-2">
          {match.isBye ? "BYE" : match.played ? `${match.games1} × ${match.games2}` : "vs"}
        </span>
      )}
      <div className="flex-1 min-w-0 text-right">
        <p className={`text-sm truncate ${w2 ? "font-bold bt-text-ocean-deep" : "text-stone-600"}`}>{nameFor(match.side2)}</p>
      </div>
      {match.played && !match.isBye && <Check size={16} className="bt-text-turquoise shrink-0" />}
    </div>
  );
}

function PlayoffTab({
  athletes, groups, classConfig, config, playoff, setPlayoff,
  playoffPairMode: pairModeRaw, setPlayoffPairMode, playoffManualPairs, setPlayoffManualPairs, playoffDrawOrder, setPlayoffDrawOrder,
  playoffBracketMode, setPlayoffBracketMode, playoffManualMatchups, setPlayoffManualMatchups,
  scope = null, // "A" | "B": mata-mata próprio de uma categoria (modo "dois torneios separados")
}) {
  const splitCfg = config.categoryMode === "split" && groups.length > 0 && groups.every((g) => g.category);
  const split = splitCfg && !scope; // duplas mistas A+B
  const pairMode = split ? "seed" : pairModeRaw;
  const generalQ = useMemo(() => computeQualifiers(athletes, groups, classConfig), [athletes, groups, classConfig]);
  const splitQ = useMemo(
    () => (splitCfg ? computeQualifiersSplit(athletes, groups, classConfig.sortBy || "gamesWon", classConfig.dropExtra !== false, splitQualSettings(classConfig)) : null),
    [splitCfg, athletes, groups, classConfig.sortBy, classConfig.dropExtra, classConfig.splitQualMode, classConfig.splitGeralCount]
  );
  // no modo A e B, os classificados entram intercalados (1ºA, 1ºB, 2ºA, 2ºB…) e o
  // pareamento "por classificação" já forma as duplas 1ºA+1ºB, 2ºA+2ºB…
  const combinedSeeded = scope ? (splitQ?.byCat[scope] || []) : split ? splitQ.interleaved : generalQ.combinedSeeded;
  const singleGroupPoints = groups.length === 1 && groups[0]?.pointsCorridos;
  const isRotation = split || !!scope || config.mode !== "fixed";
  const athletesMap = useMemo(() => Object.fromEntries(athletes.map((a) => [a.id, a])), [athletes]);
  const rotationPairing = useMemo(
    () => ({
      pairMode: pairMode === "top2" || pairMode === "potes" || pairMode === "geral" ? "draw" : pairMode,
      manualPairs: playoffManualPairs,
      drawOrder: playoffDrawOrder,
    }),
    [pairMode, playoffManualPairs, playoffDrawOrder]
  );
  const { entries, odd, unpaired } = useMemo(
    () => formPlayoffEntries(combinedSeeded, split || scope ? "rotation" : config.mode, rotationPairing),
    [combinedSeeded, split, scope, config.mode, rotationPairing]
  );

  const needed = Math.floor(combinedSeeded.length / 2);
  const manualIncomplete = isRotation && pairMode === "manual" && unpaired.length > combinedSeeded.length % 2;

  const matchupsNeeded = Math.floor(entries.length / 2);
  const matchupPool = useMemo(() => entries.map((e) => ({ id: e.id, name: e.name })), [entries]);
  const pairedMatchupIds = useMemo(() => new Set(playoffManualMatchups.flatMap((m) => m.playerIds)), [playoffManualMatchups]);
  const unmatchedEntries = matchupPool.filter((e) => !pairedMatchupIds.has(e.id));
  const matchupsIncomplete = playoffBracketMode === "manual" && unmatchedEntries.length > entries.length % 2;

  const drawPairs = () => {
    if (pairMode === "top2") {
      setPlayoffDrawOrder(drawOrderTop2ThenAA(combinedSeeded, athletesMap, getSeedCats(config)));
    } else if (pairMode === "potes") {
      setPlayoffDrawOrder(drawOrderPotes(combinedSeeded));
    } else if (pairMode === "geral") {
      setPlayoffDrawOrder(drawOrderGeral(combinedSeeded));
    } else {
      setPlayoffDrawOrder(drawOrderWithinGroups(combinedSeeded));
    }
  };

  const generate = () => {
    const bracket = pairMode === "potes"
      ? buildPlayoffBracketPotes(entries)
      : playoffBracketMode === "manual"
      ? buildPlayoffBracketManual(entries, playoffManualMatchups)
      : playoffBracketMode === "random"
      ? buildPlayoffBracket(shuffle(entries))
      : buildPlayoffBracket(entries);
    setPlayoff(bracket ? { ...bracket, odd } : null);
  };

  const updateMatch = (roundIdx, updatedMatch) => {
    setPlayoff((prev) => {
      if (!prev) return prev;
      let rounds = prev.rounds.map((r, ri) => {
        if (ri !== roundIdx) return r;
        return {
          ...r,
          matches: r.matches.map((m) => {
            if (m.id !== updatedMatch.id) return m;
            const g1 = Number(updatedMatch.games1), g2 = Number(updatedMatch.games2);
            const valid = updatedMatch.games1 !== "" && updatedMatch.games2 !== "" && !isNaN(g1) && !isNaN(g2) && g1 !== g2;
            return {
              ...updatedMatch,
              played: valid,
              winnerId: valid ? (g1 > g2 ? updatedMatch.side1.id : updatedMatch.side2.id) : null,
            };
          }),
        };
      });

      const lastIdx = rounds.length - 1;
      if (roundIdx === lastIdx) {
        const last = rounds[lastIdx];
        const allDone = last.matches.every((m) => m.played && m.winnerId);
        if (allDone && last.matches.length > 1) {
          const winners = last.matches.map((m) => (m.winnerId === m.side1?.id ? m.side1 : m.side2));
          const nextMatches = [];
          for (let i = 0; i < winners.length; i += 2) {
            nextMatches.push({
              id: uid(), side1: winners[i], side2: winners[i + 1],
              games1: "", games2: "", played: false, winnerId: null, isBye: false,
            });
          }
          rounds = [...rounds, { name: roundNameFor(winners.length), matches: nextMatches }];
        }
      }
      return { ...prev, rounds };
    });
  };

  if (singleGroupPoints) {
    return (
      <Section icon={Swords} title="Mata-mata">
        <EmptyState icon={Trophy} text='Este campeonato foi configurado como "pontos corridos" com chave única — o campeão já é definido diretamente na aba Classificação.' />
      </Section>
    );
  }

  if (groups.length === 0) {
    return (
      <Section icon={Swords} title="Mata-mata">
        <EmptyState icon={Waves} text="Sorteie as chaves e finalize a fase de grupos antes de gerar o mata-mata." />
      </Section>
    );
  }

  const champion =
    playoff && playoff.rounds[playoff.rounds.length - 1].matches.length === 1 && playoff.rounds[playoff.rounds.length - 1].matches[0].played
      ? playoff.rounds[playoff.rounds.length - 1].matches[0]
      : null;
  const championSide = champion ? (champion.winnerId === champion.side1?.id ? champion.side1 : champion.side2) : null;

  return (
    <div>
      {split && (
        <Section icon={Medal} title="Duplas mistas do mata-mata" subtitle="Formadas automaticamente: 1º A + 1º B, 2º A + 2º B, e assim por diante.">
          {entries.length === 0 ? (
            <EmptyState icon={Medal} text="Lance os resultados da fase de chaves para definir os classificados." />
          ) : (
            <div className="flex flex-col gap-1.5">
              {entries.map((e, i) => (
                <div key={e.id} className="flex items-center bt-bg-sand rounded-lg px-3 py-1.5 text-sm">
                  <span className="bt-text-coral font-bold mr-1.5">{i + 1}.</span>{e.name}
                </div>
              ))}
            </div>
          )}
          {splitQ && (splitQ.leftover.A.length > 0 || splitQ.leftover.B.length > 0) && (
            <p className="text-xs bt-text-coral mt-3">
              Sem dupla por falta de par na outra categoria: {[...splitQ.leftover.A, ...splitQ.leftover.B].map((p) => `${p.name} (${p.category})`).join(", ")}.
            </p>
          )}
        </Section>
      )}

      {!split && isRotation && combinedSeeded.length >= 2 && (
        <Section icon={Shuffle} title="Como formar as duplas do mata-mata?" subtitle="Os classificados jogaram individualmente na fase de grupos — agora escolha como parear em duplas para a fase eliminatória.">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 mb-3">
            <button
              type="button"
              onClick={() => setPlayoffPairMode("seed")}
              className={`bt-option-card text-left ${pairMode === "seed" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Por classificação</p>
              <p className="text-xs text-stone-500 mt-0.5">Pareia os melhores colocados entre si, seguindo o ranking geral.</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffPairMode("draw")}
              className={`bt-option-card text-left ${pairMode === "draw" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Sorteio</p>
              <p className="text-xs text-stone-500 mt-0.5">Duplas sorteadas dentro da própria chave de cada classificado (não mistura chaves diferentes).</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffPairMode("top2")}
              className={`bt-option-card text-left ${pairMode === "top2" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep flex items-center gap-1">
                <Star size={13} className="bt-text-coral" /> Top 2 + sorteio
              </p>
              <p className="text-xs text-stone-500 mt-0.5">Os 2 melhores primeiros colocados formam dupla fixa. O resto é sorteado, sem 2 cabeças de chave da mesma categoria juntos.</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffPairMode("geral")}
              className={`bt-option-card text-left ${pairMode === "geral" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep flex items-center gap-1">
                <Shuffle size={13} className="bt-text-coral" /> Sorteio geral
              </p>
              <p className="text-xs text-stone-500 mt-0.5">Todos os classificados entram num único sorteio livre, de qualquer chave ou posição.</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffPairMode("potes")}
              className={`bt-option-card text-left ${pairMode === "potes" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Potes 1º/2º × 3º/4º</p>
              <p className="text-xs text-stone-500 mt-0.5">1ºs e 2ºs formam duplas entre si (pote 1); 3ºs e 4ºs formam duplas entre si (pote 2). No mata-mata, pote 1 sempre enfrenta pote 2.</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffPairMode("manual")}
              className={`bt-option-card text-left ${pairMode === "manual" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Definir manualmente</p>
              <p className="text-xs text-stone-500 mt-0.5">Você escolhe cada dupla entre os classificados.</p>
            </button>
          </div>

          {(pairMode === "draw" || pairMode === "top2" || pairMode === "potes" || pairMode === "geral") && (
            <div className="bt-bg-sand rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <p className="text-sm text-stone-500">
                  {playoffDrawOrder ? "Duplas sorteadas — confira abaixo." : "Ainda não sorteado. Clique para sortear as duplas."}
                </p>
                <button className="bt-btn bt-btn-outline shrink-0" onClick={drawPairs}>
                  <Shuffle size={16} /> {playoffDrawOrder ? "Sortear novamente" : "Sortear duplas"}
                </button>
              </div>
              {entries.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  {entries.map((e, i) => (
                    <div key={e.id} className="flex items-center justify-between bt-bg-white rounded-lg px-3 py-1.5">
                      <span className="text-sm flex items-center gap-1.5">
                        <span className="bt-text-coral font-bold">{i + 1}.</span>
                        {e.name}
                        {pairMode === "top2" && i === 0 && (
                          <span className="bt-chip bt-chip-gold flex items-center gap-1"><Star size={11} /> Top 2</span>
                        )}
                      </span>
                      <span className="flex items-center gap-1">
                        {pairMode === "potes" && e.pote && (
                          <span className="bt-chip bt-chip-gold">Pote {e.pote}</span>
                        )}
                        {e.groupName && <span className="bt-chip bt-chip-turquoise">{e.groupName}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {pairMode === "potes" && playoffDrawOrder && (
                <p className="text-xs text-stone-500 mt-3">
                  Os confrontos da 1ª rodada serão automáticos: cada dupla do Pote 1 enfrenta uma dupla do Pote 2, sorteado.
                </p>
              )}
            </div>
          )}

          {pairMode === "manual" && (
            <ManualPairBuilder athletes={combinedSeeded} manualPairs={playoffManualPairs} setManualPairs={setPlayoffManualPairs} needed={needed} />
          )}

          {odd && pairMode !== "manual" && (
            <p className="text-xs bt-text-coral mt-3">
              Número ímpar de classificados: <b>{odd.name}</b> ficou de fora por não ser possível formar uma dupla completa.
            </p>
          )}
        </Section>
      )}

      {entries.length >= 2 && pairMode !== "potes" && (
        <Section icon={Swords} title="Confrontos do mata-mata" subtitle="Escolha se o chaveamento monta os confrontos automaticamente pela classificação, ou se você define manualmente quem enfrenta quem na 1ª rodada.">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-3 max-w-2xl">
            <button
              type="button"
              onClick={() => setPlayoffBracketMode("seed")}
              className={`bt-option-card text-left ${playoffBracketMode === "seed" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Automático</p>
              <p className="text-xs text-stone-500 mt-0.5">Chaveamento por classificação (1º x último, etc.).</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffBracketMode("random")}
              className={`bt-option-card text-left ${playoffBracketMode === "random" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep flex items-center gap-1">
                <Shuffle size={13} className="bt-text-coral" /> Sorteio geral
              </p>
              <p className="text-xs text-stone-500 mt-0.5">Os confrontos da 1ª rodada são sorteados livremente entre todas as duplas.</p>
            </button>
            <button
              type="button"
              onClick={() => setPlayoffBracketMode("manual")}
              className={`bt-option-card text-left ${playoffBracketMode === "manual" ? "bt-option-card-active" : "bt-option-card-inactive"}`}
            >
              <p className="font-bold text-sm bt-text-ocean-deep">Manual</p>
              <p className="text-xs text-stone-500 mt-0.5">Você escolhe cada confronto da 1ª rodada.</p>
            </button>
          </div>

          {playoffBracketMode === "manual" && (
            <ManualPairBuilder athletes={matchupPool} manualPairs={playoffManualMatchups} setManualPairs={setPlayoffManualMatchups} needed={matchupsNeeded} />
          )}
        </Section>
      )}

      <Section
        icon={Swords}
        title={scope ? `Fase eliminatória — Torneio ${scope}` : "Fase eliminatória"}
        subtitle={scope ? `Só os classificados da categoria ${scope} entram neste chaveamento.` : "Gerada a partir dos classificados definidos na aba Classificação."}
        right={
          <button className="bt-btn bt-btn-coral" onClick={generate} disabled={entries.length < 2 || manualIncomplete || matchupsIncomplete}>
            <Shuffle size={16} /> {playoff ? "Gerar novamente" : "Gerar chaveamento"}
          </button>
        }
      >
        <p className="text-sm text-stone-500">
          {entries.length >= 2
            ? `${entries.length} entrada(s) prontas para o chaveamento (${roundNameFor(nextPow2(entries.length))} na 1ª rodada).`
            : "É preciso pelo menos 2 classificados para montar o mata-mata."}
        </p>
        {manualIncomplete && (
          <p className="text-xs bt-text-coral mt-2">
            Ainda faltam {unpaired.length} classificado(s) sem dupla: {unpaired.map((p) => p.name).join(", ")}.
          </p>
        )}
        {matchupsIncomplete && (
          <p className="text-xs bt-text-coral mt-2">
            Ainda faltam {unmatchedEntries.length} entrada(s) sem confronto definido: {unmatchedEntries.map((p) => p.name).join(", ")}.
          </p>
        )}
        {odd && !manualIncomplete && (
          <p className="text-xs bt-text-coral mt-2">
            Número ímpar de classificados: <b>{odd.name}</b> ficou de fora por não ser possível formar uma dupla completa.
          </p>
        )}
      </Section>

      {championSide && (
        <div className="bt-card p-6 mb-5 flex items-center gap-3" style={{ background: "linear-gradient(135deg, rgba(209,69,26,0.12), rgba(232,149,46,0.12))" }}>
          <Crown size={30} className="bt-text-coral shrink-0" />
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-stone-500">Campeão do torneio</p>
            <p className="font-display text-xl font-bold bt-text-ocean-deep">{championSide.name}</p>
          </div>
        </div>
      )}

      {playoff ? (
        <div className="flex flex-col gap-4">
          {playoff.rounds.map((round, ri) => (
            <div key={ri} className="bt-card p-4">
              <p className="font-display font-bold bt-text-ocean-deep mb-1">{round.name}</p>
              <div>
                {round.matches.map((m) => (
                  <PlayoffMatchRow key={m.id} match={m} editable={ri === playoff.rounds.length - 1} onChange={(next) => updateMatch(ri, next)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={Swords} text='Clique em "Gerar chaveamento" para iniciar a fase eliminatória.' />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------
   APP
----------------------------------------------------------------*/
function TournamentWorkspace({ tournamentId, tournamentName, onExit, isOrganizer }) {
  const [athletes, setAthletes] = useState([]);
  const [groups, setGroups] = useState([]);
  const [manualPairs, setManualPairs] = useState([]);
  const [config, setConfig] = useState({
    mode: "fixed",
    numGroups: 2,
    duplasPerGroup: 3,
    playersPerGroup: 8,
    pointsCorridosSingleGroup: false,
    pairMode: "auto",
    seedCategoryA: true,
    seedCategories: ["A", "D"],
    categoryMode: "geral", // "geral" | "split" (A e B separados)
    split: { A: { numGroups: 2, qualPerGroup: 2 }, B: { numGroups: 2, qualPerGroup: 2 } },
  });
  const [classConfig, setClassConfig] = useState({
    topPerGroup: 2, extraPosition: 3, extraCount: 2,
    sortBy: "gamesWon", source: "chave", geralCount: 8,
  });
  const [playoff, setPlayoff] = useState(null);
  const [playoffPairMode, setPlayoffPairMode] = useState("seed"); // "seed" | "draw" | "manual"
  const [playoffManualPairs, setPlayoffManualPairs] = useState([]);
  const [playoffDrawOrder, setPlayoffDrawOrder] = useState(null);
  const [playoffBracketMode, setPlayoffBracketMode] = useState("seed"); // "seed" | "manual"
  const [playoffManualMatchups, setPlayoffManualMatchups] = useState([]);
  // modo "dois torneios separados" (A e B): um mata-mata completo para cada categoria
  const [catPlayoff, setCatPlayoff] = useState({});
  const catFields = (cat) => {
    const cur = catPlayoff[cat] || {};
    const set = (key) => (v) =>
      setCatPlayoff((prev) => {
        const c = prev[cat] || {};
        return { ...prev, [cat]: { ...c, [key]: typeof v === "function" ? v(c[key]) : v } };
      });
    return {
      playoff: cur.playoff ?? null, setPlayoff: set("playoff"),
      playoffPairMode: cur.pairMode || "seed", setPlayoffPairMode: set("pairMode"),
      playoffManualPairs: cur.manualPairs || [], setPlayoffManualPairs: set("manualPairs"),
      playoffDrawOrder: cur.drawOrder ?? null, setPlayoffDrawOrder: set("drawOrder"),
      playoffBracketMode: cur.bracketMode || "seed", setPlayoffBracketMode: set("bracketMode"),
      playoffManualMatchups: cur.manualMatchups || [], setPlayoffManualMatchups: set("manualMatchups"),
    };
  };
  const [activeTab, setActiveTab] = useState("atletas");
  const [manualAssign, setManualAssign] = useState({});
  const [gender, setGender] = useState("masculino");
  const [rankingIds, setRankingIds] = useState(new Set());
  const [rankingMissing, setRankingMissing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saveErr, setSaveErr] = useState(false);
  const [status, setStatus] = useState("em_andamento");
  const [statusSaving, setStatusSaving] = useState(false);
  const saveTimer = useRef(null);

  useEffect(() => {
    (async () => {
      try {
        const row = await loadTournament(tournamentId);
        const parsed = row?.data || {};
        if (row?.status) setStatus(row.status);
        const g = parsed.gender || "masculino";
        setGender(g);
        fetchRankingSetup(g).then((st) => { setRankingIds(st.enrolledIds); setRankingMissing(st.missing); }).catch(() => setRankingMissing(true));
        if (parsed.athletes) setAthletes(parsed.athletes);
        if (parsed.groups) setGroups(parsed.groups);
        if (parsed.manualPairs) setManualPairs(parsed.manualPairs);
        if (parsed.manualAssign) setManualAssign(parsed.manualAssign);
        if (parsed.config) {
          const saved = { ...parsed.config };
          // torneio salvo antes da regra por categoria: mantém o que ele já usava (só A, ou nenhuma)
          if (!Array.isArray(saved.seedCategories)) saved.seedCategories = getSeedCats(saved);
          setConfig((prev) => ({ ...prev, ...saved }));
        }
        if (parsed.classConfig) setClassConfig((prev) => ({ ...prev, ...parsed.classConfig }));
        if (parsed.playoff) setPlayoff(parsed.playoff);
        if (parsed.catPlayoff) setCatPlayoff(parsed.catPlayoff);
        if (parsed.playoffPairMode) setPlayoffPairMode(parsed.playoffPairMode);
        if (parsed.playoffManualPairs) setPlayoffManualPairs(parsed.playoffManualPairs);
        if (parsed.playoffDrawOrder) setPlayoffDrawOrder(parsed.playoffDrawOrder);
        if (parsed.playoffBracketMode) setPlayoffBracketMode(parsed.playoffBracketMode);
        if (parsed.playoffManualMatchups) setPlayoffManualMatchups(parsed.playoffManualMatchups);
      } catch (e) {
        setSaveErr(true);
      } finally {
        setLoaded(true);
      }
    })();
  }, [tournamentId]);

  const toggleStatus = async () => {
    const next = status === "finalizado" ? "em_andamento" : "finalizado";
    setStatusSaving(true);
    try {
      await setTournamentStatus(tournamentId, next);
      setStatus(next);
    } catch (e) {
      setSaveErr(true);
    } finally {
      setStatusSaving(false);
    }
  };


  useEffect(() => {
    if (!loaded) return;
    // debounce: espera 700ms sem novas mudanças antes de salvar no Supabase
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      (async () => {
        try {
          await saveTournamentData(tournamentId, {
            gender, athletes, groups, manualPairs, manualAssign, config, classConfig, playoff,
            playoffPairMode, playoffManualPairs, playoffDrawOrder,
            playoffBracketMode, playoffManualMatchups, catPlayoff,
          });
          setSaveErr(false);
        } catch (e) {
          setSaveErr(true);
        }
      })();
    }, 700);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [tournamentId, gender, athletes, groups, manualPairs, manualAssign, config, classConfig, playoff, playoffPairMode, playoffManualPairs, playoffDrawOrder, playoffBracketMode, playoffManualMatchups, catPlayoff, loaded]);

  const handleDrawSplit = () => {
    const sp = getSplitCfg(config);
    const built = [];
    const manual = config.groupAssign === "manual";
    for (const cat of SPLIT_CATS) {
      const pool = shuffle(athletes.filter((a) => a.category === cat).map((a) => a.id));
      const ng = sp[cat].numGroups;
      if (ng < 1) return;
      let lists;
      if (manual) {
        lists = Array.from({ length: ng }, (_, i) => pool.filter((id) => manualAssign[id] === `${cat}${i}`));
        if (lists.some((l) => l.length < 4)) return;
      } else {
        const sizes = computeGroupSizes(pool.length, ng);
        if (sizes.some((n) => n < 4)) return;
        let idx = 0;
        lists = sizes.map((size) => { const l = pool.slice(idx, idx + size); idx += size; return l; });
      }
      lists.forEach((memberIds, i) => {
        const size = memberIds.length;
        const schedule = generateRotationSchedule(memberIds);
        const matches = [], roundsMeta = [];
        schedule.forEach((roundObj, rIdx) => {
          roundsMeta.push({ round: rIdx + 1, byes: roundObj.byes });
          roundObj.matches.forEach((m) => {
            matches.push({
              id: uid(), round: rIdx + 1, side1Ids: m.side1, side2Ids: m.side2,
              games1: "", games2: "", played: false,
            });
          });
        });
        built.push({
          id: uid(), name: `Chave ${cat}${i + 1}`, mode: "rotation", category: cat,
          qualifiers: Math.min(Math.max(1, sp[cat].qualPerGroup), size),
          pointsCorridos: false, memberAthleteIds: memberIds, pairs: [], matches, roundsMeta,
        });
      });
    }
    setGroups(built);
    setPlayoff(null);
    setCatPlayoff({});
    setActiveTab("chaves");
  };

  const handleDraw = () => {
    if (config.categoryMode === "split") { handleDrawSplit(); return; }
    const { mode, numGroups, duplasPerGroup, playersPerGroup, pointsCorridosSingleGroup, pairMode } = config;
    const seedCats = getSeedCats(config);
    const seedCatOf = (id) => (seedCats.includes(athletesMap[id]?.category) ? athletesMap[id].category : null);
    const athletesMap = Object.fromEntries(athletes.map((a) => [a.id, a]));

    let duplasPool = null;
    let playerPool = null;
    const manualGroups = config.groupAssign === "manual";

    if (manualGroups) {
      if (mode === "fixed") duplasPool = manualPairs;
      else playerPool = athletes.map((a) => a.id);
    } else if (mode === "fixed") {
      if (pairMode === "manual") {
        const minDuplas = duplasPerGroup * numGroups;
        if (manualPairs.length < minDuplas) return;
        duplasPool = shuffle(manualPairs);
      } else {
        const minPlayers = duplasPerGroup * 2 * numGroups;
        if (athletes.length < minPlayers) return;
        // duplas precisam de número par de atletas — se for ímpar, 1 fica de fora (inevitável)
        const evenCount = athletes.length - (athletes.length % 2);
        const pool = shuffle(athletes.map((a) => a.id)).slice(0, evenCount);
        const rawPairs = seedCats.length ? formDuplasAvoidingSeedPairs(pool, athletesMap, seedCats) : chunkPairs(pool);
        duplasPool = rawPairs.map(([a, b]) => ({ id: uid(), playerIds: [a, b] }));
      }
    } else {
      const minPlayers = playersPerGroup * numGroups;
      if (athletes.length < minPlayers) return;
      playerPool = shuffle(athletes.map((a) => a.id));
    }

    let groupedEntities;
    if (manualGroups) {
      groupedEntities = Array.from({ length: numGroups }, (_, i) =>
        (mode === "fixed" ? duplasPool : playerPool).filter(
          (u) => manualAssign[mode === "fixed" ? u.id : u] === String(i)
        )
      );
      if (groupedEntities.some((l) => l.length < (mode === "fixed" ? 2 : 4))) return;
    } else groupedEntities =
      mode === "fixed"
        ? distributeWithSeeding(
            duplasPool, numGroups,
            (d) => [...new Set(d.playerIds.map(seedCatOf).filter(Boolean))]
          )
        : distributeWithSeeding(
            playerPool, numGroups,
            (id) => [seedCatOf(id)].filter(Boolean)
          );

    const newGroups = groupedEntities.map((entityList, i) => {
      let pairs = [], matches = [], roundsMeta = [], memberIds;
      if (mode === "fixed") {
        pairs = entityList;
        memberIds = pairs.flatMap((p) => p.playerIds);
        const rounds = circleRoundRobin(pairs.map((p) => p.id));
        rounds.forEach((roundPairs, rIdx) => {
          roundPairs.forEach(([pairIdA, pairIdB]) => {
            const teamA = pairs.find((p) => p.id === pairIdA);
            const teamB = pairs.find((p) => p.id === pairIdB);
            matches.push({
              id: uid(), round: rIdx + 1,
              side1Ids: teamA.playerIds, side2Ids: teamB.playerIds,
              sets: [{ games1: "", games2: "" }],
              games1: "", games2: "", played: false,
            });
          });
        });
      } else {
        memberIds = entityList;
        const forbidden = computeForbiddenSeedPairs(memberIds, athletesMap, seedCats);
        const schedule = generateRotationSchedule(memberIds, forbidden);
        schedule.forEach((roundObj, rIdx) => {
          roundsMeta.push({ round: rIdx + 1, byes: roundObj.byes });
          roundObj.matches.forEach((m) => {
            matches.push({
              id: uid(), round: rIdx + 1,
              side1Ids: m.side1, side2Ids: m.side2,
              games1: "", games2: "", played: false,
            });
          });
        });
      }
      return {
        id: uid(),
        name: `Chave ${String.fromCharCode(65 + i)}`,
        mode,
        pointsCorridos: numGroups === 1 && !!pointsCorridosSingleGroup,
        memberAthleteIds: memberIds,
        pairs, matches, roundsMeta,
      };
    });

    setGroups(newGroups);
    setPlayoff(null);
    setCatPlayoff({});
    setActiveTab("chaves");
  };

  const handleReset = () => {
    setGroups([]);
    setPlayoff(null);
    setCatPlayoff({});
  };

  if (!loaded) {
    return (
      <div className="bt-root min-h-screen flex items-center justify-center">
        <Theme />
        <div className="flex flex-col items-center gap-3 text-stone-400">
          <Loader2 size={28} className="animate-spin" />
          <p className="text-sm">Carregando campeonato…</p>
        </div>
      </div>
    );
  }

  const tabs = [
    { id: "atletas", label: "Atletas", icon: Users },
    { id: "sorteio", label: "Sorteio", icon: Shuffle },
    { id: "chaves", label: "Chaves", icon: ClipboardList },
    { id: "classificacao", label: "Classificação", icon: Trophy },
    { id: "matamata", label: "Mata-mata", icon: Swords },
  ];

  return (
    <div className="bt-root">
      <Theme />
      <div className="bt-bg-ocean-deep px-5 md:px-8 pt-6 pb-8">
        <div className="max-w-5xl mx-auto">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
            <button
              onClick={onExit}
              className="flex items-center gap-1 text-xs font-semibold hover:opacity-80"
              style={{ color: "rgba(255,255,255,0.75)" }}
            >
              <ArrowLeft size={14} /> Meus campeonatos
            </button>
            {isOrganizer && (
              <button
                className="bt-btn bt-btn-outline text-xs py-1.5"
                style={{ background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.4)", color: "white" }}
                onClick={toggleStatus}
                disabled={statusSaving}
              >
                {statusSaving ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : status === "finalizado" ? (
                  <RotateCcw size={14} />
                ) : (
                  <Check size={14} />
                )}
                {status === "finalizado" ? "Reabrir campeonato" : "Finalizar campeonato"}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3">
            <div className="bg-white rounded-2xl p-1.5 flex items-center justify-center shrink-0">
              <img src="/logo.jpg" alt="Play dos Amigos" className="w-10 h-10 md:w-11 md:h-11 object-contain rounded-xl" />
            </div>
            <div>
              <h1 className="font-display text-2xl md:text-3xl font-bold bt-text-white flex items-center gap-2">
                {tournamentName || "Play dos Amigos"}
                <span className="bt-chip bt-chip-gold">{GENDERS[gender]}</span>
                {status === "finalizado" && <span className="bt-chip bt-chip-turquoise">Finalizado</span>}
              </h1>
              <p className="text-sm mt-0.5" style={{ color: "rgba(255,255,255,0.7)" }}>
                Cadastro, sorteio de chaves, classificação e mata-mata do seu torneio
              </p>
            </div>
          </div>
        </div>
      </div>
      <div className="bt-wave-divider" />

      <div className="max-w-5xl mx-auto px-4 md:px-8 -mt-1 pb-16">
        <div className="flex gap-2 overflow-x-auto bt-scroll py-4 mb-1">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => setActiveTab(t.id)} className={`bt-tab ${activeTab === t.id ? "bt-tab-active" : "bt-tab-inactive"}`}>
              <t.icon size={16} /> {t.label}
              {t.id === "chaves" && groups.length > 0 && (
                <span className="text-[10px] font-bold rounded-full px-1.5 py-0.5" style={{ background: activeTab === t.id ? "rgba(255,255,255,0.25)" : "var(--sand-deep)" }}>
                  {groups.length}
                </span>
              )}
            </button>
          ))}
        </div>

        {!isOrganizer && (
          <div className="bt-chip bt-chip-turquoise mb-3">
            Modo visitante — você pode ver tudo, mas só o organizador logado pode editar.
          </div>
        )}

        <fieldset disabled={!isOrganizer} className="contents">
          {activeTab === "atletas" && <AthletesTab
              athletes={athletes} setAthletes={setAthletes} groupsExist={groups.length > 0}
              gender={gender} rankingIds={rankingIds} setRankingIds={setRankingIds} rankingMissing={rankingMissing}
            />}
          {activeTab === "sorteio" && (
            <DrawTab
              athletes={athletes} config={config} setConfig={setConfig} onDraw={handleDraw}
              groups={groups} onReset={handleReset} manualPairs={manualPairs} setManualPairs={setManualPairs}
              manualAssign={manualAssign} setManualAssign={setManualAssign}
            />
          )}
          {activeTab === "chaves" && <GroupsTab groups={groups} athletes={athletes} setGroups={setGroups} />}
          {activeTab === "classificacao" && (
            <StandingsTab athletes={athletes} groups={groups} classConfig={classConfig} setClassConfig={setClassConfig} config={config} />
          )}
          {activeTab === "matamata" && config.categoryMode === "split" && config.splitPlayoff === "separate" && groups.length > 0 && groups.every((g) => g.category) ? (
            <div>
              {SPLIT_CATS.map((cat) => (
                <div key={cat} className="mb-10">
                  <h2 className="font-display text-xl font-bold bt-text-ocean-deep mb-1 px-1">Torneio {cat} — Categoria {cat}</h2>
                  <PlayoffTab athletes={athletes} groups={groups} classConfig={classConfig} config={config} scope={cat} {...catFields(cat)} />
                </div>
              ))}
            </div>
          ) : activeTab === "matamata" && (
            <PlayoffTab
              athletes={athletes}
              groups={groups}
              classConfig={classConfig}
              config={config}
              playoff={playoff}
              setPlayoff={setPlayoff}
              playoffPairMode={playoffPairMode}
              setPlayoffPairMode={setPlayoffPairMode}
              playoffManualPairs={playoffManualPairs}
              setPlayoffManualPairs={setPlayoffManualPairs}
              playoffDrawOrder={playoffDrawOrder}
              setPlayoffDrawOrder={setPlayoffDrawOrder}
              playoffBracketMode={playoffBracketMode}
              setPlayoffBracketMode={setPlayoffBracketMode}
              playoffManualMatchups={playoffManualMatchups}
              setPlayoffManualMatchups={setPlayoffManualMatchups}
            />
          )}
        </fieldset>

        {saveErr && (
          <p className="text-xs text-center text-stone-400 mt-4">
            Não foi possível salvar no banco agora — verifique sua conexão. As alterações continuam aqui na tela, mas tente novamente em instantes.
          </p>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   TELA: LOGIN DO ORGANIZADOR
----------------------------------------------------------------*/
function LoginScreen({ onBack, onSuccess }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  const submit = async () => {
    if (!email.trim() || !password || loading) return;
    setLoading(true);
    setErr("");
    try {
      await signIn(email.trim(), password);
      onSuccess();
    } catch (e) {
      setErr("Email ou senha incorretos.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bt-root min-h-screen flex items-center justify-center px-4">
      <Theme />
      <div className="bt-card p-6 md:p-8 w-full max-w-sm">
        <button onClick={onBack} className="flex items-center gap-1 text-xs font-semibold mb-4 text-stone-400 hover:opacity-70">
          <ArrowLeft size={14} /> Voltar
        </button>
        <div className="flex items-center gap-3 mb-6">
          <div className="bg-white border rounded-2xl p-1.5 flex items-center justify-center shrink-0" style={{ borderColor: "var(--sand-deep)" }}>
            <img src="/logo.jpg" alt="Play dos Amigos" className="w-9 h-9 object-contain rounded-xl" />
          </div>
          <div>
            <h1 className="font-display text-xl font-bold bt-text-ocean-deep">Entrar como organizador</h1>
            <p className="text-xs text-stone-500 mt-0.5">Só o organizador pode criar e editar campeonatos.</p>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <input
            className="bt-input"
            placeholder="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          <input
            className="bt-input"
            placeholder="Senha"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
          {err && (
            <p className="text-xs bt-text-coral flex items-center gap-1">
              <AlertCircle size={13} /> {err}
            </p>
          )}
          <button className="bt-btn bt-btn-coral justify-center" onClick={submit} disabled={!email.trim() || !password || loading}>
            {loading ? <Loader2 size={16} className="animate-spin" /> : null} Entrar
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   TELA: MEUS CAMPEONATOS
----------------------------------------------------------------*/
function TournamentsHome({ tournaments, loading, error, onCreate, onOpen, onDelete, creating, onShowRanking, onShowRules, isOrganizer, organizerEmail, onLoginClick, onLogout }) {
  const [newName, setNewName] = useState("");
  const [newGender, setNewGender] = useState("masculino");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const submitCreate = () => {
    const name = newName.trim();
    if (!name) return;
    onCreate(name, newGender);
    setNewName("");
  };

  const formatDate = (iso) => {
    try {
      return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
    } catch (e) {
      return "";
    }
  };

  return (
    <div className="bt-root min-h-screen">
      <Theme />
      <div className="bt-bg-ocean-deep px-5 md:px-8 pt-6 pb-8">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="bg-white rounded-2xl p-1.5 flex items-center justify-center shrink-0">
              <img src="/logo.jpg" alt="Play dos Amigos" className="w-10 h-10 md:w-11 md:h-11 object-contain rounded-xl" />
            </div>
            <div>
              <h1 className="font-display text-2xl md:text-3xl font-bold bt-text-white">Play dos Amigos</h1>
              <p className="text-sm mt-0.5" style={{ color: "rgba(255,255,255,0.7)" }}>Seus campeonatos</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button className="bt-btn bt-btn-outline" style={{ background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.4)", color: "white" }} onClick={onShowRanking}>
              <Trophy size={16} /> Ranking geral
            </button>
            <button className="bt-btn bt-btn-outline" style={{ background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.4)", color: "white" }} onClick={onShowRules}>
              <ClipboardList size={16} /> Regras
            </button>
            {isOrganizer ? (
              <button
                className="bt-btn bt-btn-outline"
                style={{ background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.4)", color: "white" }}
                onClick={onLogout}
                title={organizerEmail}
              >
                Sair
              </button>
            ) : (
              <button
                className="bt-btn bt-btn-outline"
                style={{ background: "rgba(255,255,255,0.08)", borderColor: "rgba(255,255,255,0.4)", color: "white" }}
                onClick={onLoginClick}
              >
                Entrar
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="bt-wave-divider" />

      <div className="max-w-3xl mx-auto px-4 md:px-8 -mt-1 pb-16">
        {isOrganizer ? (
          <Section icon={Plus} title="Novo campeonato" subtitle="Dê um nome ao torneio para começar (ex: data + local).">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                className="bt-input flex-1"
                placeholder="Ex: Play dos Amigos — 10/08"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && submitCreate()}
              />
              <select className="bt-input sm:w-40" value={newGender} onChange={(e) => setNewGender(e.target.value)}>
                <option value="masculino">Masculino</option>
                <option value="feminino">Feminino</option>
              </select>
              <button className="bt-btn bt-btn-coral shrink-0" onClick={submitCreate} disabled={!newName.trim() || creating}>
                {creating ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Criar campeonato
              </button>
            </div>
          </Section>
        ) : (
          <div className="bt-chip bt-chip-turquoise mb-5">
            Modo visitante — você pode ver ranking, chaves e resultados. Para criar ou editar campeonatos, entre como organizador.
          </div>
        )}

        <Section icon={Trophy} title="Campeonatos salvos" subtitle="Todos os torneios ficam salvos aqui — abra qualquer um para continuar de onde parou.">
          {loading ? (
            <div className="flex items-center justify-center py-8 text-stone-400 gap-2">
              <Loader2 size={20} className="animate-spin" /> Carregando campeonatos…
            </div>
          ) : error ? (
            <div className="flex items-center gap-2 py-6 text-sm bt-text-coral">
              <AlertCircle size={18} /> Não foi possível carregar os campeonatos. Confira sua conexão e tente recarregar a página.
            </div>
          ) : tournaments.length === 0 ? (
            <EmptyState icon={Trophy} text="Nenhum campeonato criado ainda. Crie o primeiro acima." />
          ) : (
            <div className="flex flex-col gap-2">
              {tournaments.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-3 bt-bg-sand rounded-xl px-4 py-3">
                  <button className="flex-1 min-w-0 text-left" onClick={() => onOpen(t.id)}>
                    <p className="font-bold text-sm bt-text-ocean-deep truncate">
                      {t.name} <span className="bt-chip bt-chip-gold ml-1">{GENDERS[t.gender || "masculino"]}</span>
                    </p>
                    <p className="text-xs text-stone-500 flex items-center gap-1 mt-0.5">
                      <Calendar size={12} /> Atualizado em {formatDate(t.updated_at)}
                      {t.status === "finalizado" && (
                        <span className="bt-chip bt-chip-turquoise ml-2">Finalizado</span>
                      )}
                    </p>
                  </button>
                  {isOrganizer && (confirmDeleteId === t.id ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button className="text-xs font-semibold bt-text-coral" onClick={() => onDelete(t.id)}>Confirmar exclusão</button>
                      <button className="text-xs text-stone-400" onClick={() => setConfirmDeleteId(null)}>Cancelar</button>
                    </div>
                  ) : (
                    <button className="bt-text-coral hover:opacity-70 p-1 shrink-0" title="Excluir campeonato" onClick={() => setConfirmDeleteId(t.id)}>
                      <Trash2 size={16} />
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   TELA: RANKING GERAL
----------------------------------------------------------------*/
function RankingScreen({ onBack, isOrganizer }) {
  const [gender, setGender] = useState("masculino");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [rows, setRows] = useState([]);
  const [sortBy, setSortBy] = useState("saldo"); // "saldo" | "gamesWon" | "wins"
  const [setup, setSetup] = useState({ missing: false, resetAt: null, enrolledIds: new Set() });
  const [allAthletes, setAllAthletes] = useState([]);
  const [tournamentsFull, setTournamentsFull] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [confirmReset, setConfirmReset] = useState(false);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [actionErr, setActionErr] = useState("");
  const [removeId, setRemoveId] = useState(null);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newInsta, setNewInsta] = useState("");

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [full, st, ath] = await Promise.all([
          fetchAllTournamentsFull(), fetchRankingSetup(gender), fetchAllAthletes(),
        ]);
        setTournamentsFull(full);
        setSetup(st);
        setAllAthletes(ath);
        setError(false);
      } catch (e) {
        setError(true);
      } finally {
        setLoading(false);
      }
    })();
  }, [gender, reloadKey]);

  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setSuggestions([]); return; }
    const h = setTimeout(async () => {
      try { setSuggestions(await searchAthletes(t)); } catch (e) { setSuggestions([]); }
    }, 250);
    return () => clearTimeout(h);
  }, [q]);

  useEffect(() => {
    const computed = computeGlobalRanking(tournamentsFull, { gender, resetAt: setup.resetAt, enrolledIds: setup.enrolledIds });
    const byId = Object.fromEntries(computed.map((r) => [r.id, r]));
    // inscritos que ainda não jogaram aparecem zerados
    setup.enrolledIds.forEach((id) => {
      if (byId[id]) return;
      const a = allAthletes.find((x) => x.id === id);
      byId[id] = { id, name: a?.name || "—", gamesWon: 0, gamesLost: 0, matches: 0, wins: 0, saldo: 0, tournamentsPlayed: 0 };
    });
    setRows(Object.values(byId));
  }, [tournamentsFull, setup, allAthletes, gender]);

  const act = async (fn) => {
    setBusy(true); setActionErr("");
    try { await fn(); setReloadKey((k) => k + 1); }
    catch (e) { setActionErr("Não foi possível salvar. Confira se o script supabase_schema_ranking.sql foi executado e se você está logado."); }
    finally { setBusy(false); }
  };

  const sorted = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) => {
      if (sortBy === "gamesWon") return b.gamesWon - a.gamesWon || b.saldo - a.saldo;
      if (sortBy === "wins") return b.wins - a.wins || b.saldo - a.saldo;
      return b.saldo - a.saldo || b.gamesWon - a.gamesWon;
    });
    return copy;
  }, [rows, sortBy]);

  return (
    <div className="bt-root min-h-screen">
      <Theme />
      <div className="bt-bg-ocean-deep px-5 md:px-8 pt-6 pb-8">
        <div className="max-w-4xl mx-auto">
          <button
            onClick={onBack}
            className="flex items-center gap-1 text-xs font-semibold mb-3 hover:opacity-80"
            style={{ color: "rgba(255,255,255,0.75)" }}
          >
            <ArrowLeft size={14} /> Meus campeonatos
          </button>
          <div className="flex items-center gap-3">
            <div className="bg-white rounded-2xl p-1.5 flex items-center justify-center shrink-0">
              <img src="/logo.jpg" alt="Play dos Amigos" className="w-10 h-10 md:w-11 md:h-11 object-contain rounded-xl" />
            </div>
            <div>
              <h1 className="font-display text-2xl md:text-3xl font-bold bt-text-white">Ranking geral</h1>
              <p className="text-sm mt-0.5" style={{ color: "rgba(255,255,255,0.7)" }}>Resultados dos campeonatos {GENDERS[gender].toLowerCase()}s — só atletas inscritos pontuam.</p>
            </div>
          </div>
        </div>
      </div>
      <div className="bt-wave-divider" />

      <div className="max-w-4xl mx-auto px-4 md:px-8 -mt-1 pb-16">
        <div className="flex gap-2 py-4">
          {Object.entries(GENDERS).map(([k, label]) => (
            <button key={k} onClick={() => setGender(k)} className={`bt-tab ${gender === k ? "bt-tab-active" : "bt-tab-inactive"}`}>
              {label}
            </button>
          ))}
        </div>

        {setup.missing && (
          <div className="bt-chip bt-chip-coral mb-4">
            O ranking ainda não foi configurado no banco: rode o script supabase_schema_ranking.sql no Supabase.
          </div>
        )}

        <Section
          icon={Trophy}
          title={`Classificação ${GENDERS[gender].toLowerCase()}`}
          subtitle={setup.resetAt ? `Contando campeonatos criados desde ${new Date(setup.resetAt).toLocaleDateString("pt-BR")}. Só atletas inscritos pontuam.` : "Soma os games e jogos dos atletas inscritos. Só atletas inscritos pontuam."}
        >
          <div className="flex items-center gap-2 mb-4 flex-wrap">
            <label className="text-sm font-semibold bt-text-ocean-deep">Ordenar por:</label>
            <select className="bt-input" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="saldo">Saldo de games</option>
              <option value="gamesWon">Games ganhos</option>
              <option value="wins">Jogos ganhos</option>
            </select>
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-8 text-stone-400 gap-2">
              <Loader2 size={20} className="animate-spin" /> Calculando ranking…
            </div>
          ) : error ? (
            <div className="flex items-center gap-2 py-6 text-sm bt-text-coral">
              <AlertCircle size={18} /> Não foi possível carregar o ranking agora. Tente recarregar a página.
            </div>
          ) : sorted.length === 0 ? (
            <EmptyState icon={Trophy} text="Ranking zerado. Inscreva atletas abaixo e jogue campeonatos deste gênero para pontuar." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-stone-400 text-xs uppercase tracking-wide">
                    <th className="pb-2 font-semibold">#</th>
                    <th className="pb-2 font-semibold">Atleta</th>
                    <th className="pb-2 font-semibold text-center">Campeonatos</th>
                    <th className="pb-2 font-semibold text-center">Jogos</th>
                    <th className="pb-2 font-semibold text-center">Vitórias</th>
                    <th className="pb-2 font-semibold text-center">Games ganhos</th>
                    <th className="pb-2 font-semibold text-center">Games perdidos</th>
                    <th className="pb-2 font-semibold text-center">Saldo</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r, i) => (
                    <tr key={r.id} className="bt-dotline">
                      <td className="py-2 font-bold bt-text-ocean-deep">{i + 1}</td>
                      <td className="py-2 font-medium">{r.name}</td>
                      <td className="py-2 text-center">{r.tournamentsPlayed}</td>
                      <td className="py-2 text-center">{r.matches}</td>
                      <td className="py-2 text-center font-bold bt-text-turquoise">{r.wins}</td>
                      <td className="py-2 text-center">{r.gamesWon}</td>
                      <td className="py-2 text-center">{r.gamesLost}</td>
                      <td className="py-2 text-center font-bold">{r.saldo > 0 ? `+${r.saldo}` : r.saldo}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section icon={Users} title="Inscrição no ranking" subtitle="Somente atletas inscritos pontuam. A inscrição vale para o ranking deste gênero.">
          {actionErr && <p className="text-xs bt-text-coral mb-3">{actionErr}</p>}
          {isOrganizer ? (
            <>
              <div className="relative mb-3">
                <input className="bt-input w-full" placeholder="Buscar atleta cadastrado para inscrever…" value={q} onChange={(e) => setQ(e.target.value)} />
                {suggestions.length > 0 && (
                  <div className="absolute z-10 top-full left-0 right-0 mt-1 bt-card shadow-lg max-h-56 overflow-y-auto">
                    {suggestions.map((g) => (
                      <button key={g.id} type="button" disabled={busy || setup.enrolledIds.has(g.id)}
                        onClick={() => { setQ(""); setSuggestions([]); act(() => enrollAthletes(gender, [g.id])); }}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--sand)] flex items-center justify-between">
                        <span className="truncate">{g.name}</span>
                        <span className="text-xs text-stone-400">{setup.enrolledIds.has(g.id) ? "já inscrito" : "inscrever"}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="bt-bg-sand rounded-xl p-3 mb-3">
                <p className="text-sm font-bold bt-text-ocean-deep mb-2">Cadastrar novo atleta e inscrever no ranking</p>
                <div className="grid sm:grid-cols-3 gap-2">
                  <input className="bt-input w-full min-w-0" placeholder="Nome" value={newName} onChange={(e) => setNewName(e.target.value)} />
                  <input className="bt-input w-full min-w-0" placeholder="Celular (opcional)" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
                  <input className="bt-input w-full min-w-0" placeholder="@instagram (opcional)" value={newInsta} onChange={(e) => setNewInsta(e.target.value)} />
                  <button className="bt-btn bt-btn-coral sm:col-span-3 justify-center" disabled={!newName.trim() || busy}
                    onClick={() => act(async () => {
                      const a = await findOrCreateAthlete({ name: newName, phone: newPhone, instagram: newInsta });
                      await enrollAthletes(gender, [a.id]);
                      setNewName(""); setNewPhone(""); setNewInsta("");
                    })}>
                    <Plus size={16} /> Inscrever
                  </button>
                </div>
              </div>
              <p className="text-xs text-stone-400 mb-3">Dentro de um campeonato, a aba Atletas tem uma lista suspensa com os atletas inscritos no ranking.</p>
            </>
          ) : (
            <p className="text-xs text-stone-400 mb-3">Apenas o organizador pode inscrever atletas.</p>
          )}
          <p className="text-sm text-stone-500">
            {setup.enrolledIds.size === 0 ? "Nenhum atleta inscrito." : `${setup.enrolledIds.size} atleta(s) inscrito(s) neste ranking.`}
          </p>
          {isOrganizer && setup.enrolledIds.size > 0 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-sm font-semibold bt-text-ocean select-none">Gerenciar / excluir atletas do ranking</summary>
              <div className="mt-2 flex flex-col gap-1.5">
                {[...setup.enrolledIds]
                  .map((id) => ({ id, name: allAthletes.find((a) => a.id === id)?.name || "—" }))
                  .sort((x, y) => x.name.localeCompare(y.name))
                  .map((p) => (
                    <div key={p.id} className="flex items-center justify-between gap-2 bt-bg-sand rounded-lg px-3 py-1.5">
                      <span className="text-sm truncate">{p.name}</span>
                      {removeId === p.id ? (
                        <span className="flex items-center gap-2 shrink-0">
                          <button className="text-xs font-semibold bt-text-coral" disabled={busy}
                            onClick={() => { setRemoveId(null); act(() => unenrollAthletes(gender, [p.id])); }}>
                            Confirmar exclusão
                          </button>
                          <button className="text-xs text-stone-400" onClick={() => setRemoveId(null)}>Cancelar</button>
                        </span>
                      ) : (
                        <button className="bt-text-coral hover:opacity-70 p-1 shrink-0" title="Excluir do ranking" onClick={() => setRemoveId(p.id)}>
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  ))}
              </div>
              <p className="text-xs text-stone-400 mt-2">Excluir remove a inscrição: o atleta deixa de pontuar e sai do ranking. O cadastro e os campeonatos dele continuam salvos.</p>
            </details>
          )}
        </Section>

        {isOrganizer && (
          <Section icon={RotateCcw} title="Zerar ranking" subtitle={`Recomeça o ranking ${GENDERS[gender].toLowerCase()} do zero.`}>
            <p className="text-xs text-stone-500 mb-3">
              Apaga as inscrições e passa a contar só campeonatos criados a partir de agora. Os campeonatos e atletas continuam salvos.
            </p>
            {confirmReset ? (
              <div className="flex items-center gap-3">
                <button className="bt-btn bt-btn-coral" disabled={busy} onClick={() => { setConfirmReset(false); act(() => resetRanking(gender)); }}>
                  Confirmar: zerar ranking {GENDERS[gender].toLowerCase()}
                </button>
                <button className="text-xs text-stone-400" onClick={() => setConfirmReset(false)}>Cancelar</button>
              </div>
            ) : (
              <button className="bt-btn bt-btn-outline" onClick={() => setConfirmReset(true)}>Zerar ranking {GENDERS[gender].toLowerCase()}</button>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   TELA: REGRAS E MÉTODOS (guia de tudo que o app faz)
----------------------------------------------------------------*/
const RULES_GUIDE = [
  { title: "1. Campeonato e ranking", items: [
    "Ao criar um campeonato você escolhe Masculino ou Feminino. Cada gênero tem seu próprio ranking.",
    "Só atletas INSCRITOS no ranking pontuam (botão \"Ranking\" na aba Atletas, ou na tela Ranking geral). Inscrição vale por gênero.",
    "O ranking soma games ganhos, games perdidos, saldo e vitórias de todos os campeonatos do gênero criados depois do último reset.",
    "\"Zerar ranking\" (organizador) apaga as inscrições e recomeça a contagem a partir daquele momento; campeonatos e atletas continuam salvos.",
  ]},
  { title: "2. Atletas e categorias", items: [
    "Cadastro global: celular ou Instagram identificam o mesmo atleta em campeonatos diferentes.",
    "Categorias opcionais A, B, C e D. Categorias marcadas como cabeça de chave são espalhadas entre as chaves e nunca formam dupla entre si.",
  ]},
  { title: "3. Modalidade do torneio", items: [
    "Geral: todos os atletas são distribuídos juntos nas chaves.",
    "Categorias A e B separadas: A só joga com A, B só com B; número de chaves e classificados por chave é definido no sorteio. No mata-mata, 1º A + 1º B, 2º A + 2º B…",
    "Mata-mata em A e B: duplas mistas (1º A + 1º B…) num único chaveamento, ou dois torneios separados — os A fazem o mata-mata entre eles e os B também, cada um com seu campeão e com as mesmas opções de formação de duplas e confrontos.",
    "Nessa modalidade, na aba Classificação você escolhe: melhores de cada chave, ou melhores colocados gerais da categoria (somando todas as chaves dela, com a quantidade definida para A e para B).",
  ]},
  { title: "4. Formato das chaves", items: [
    "Duplas fixas: as duplas (sorteadas ou montadas à mão) jogam entre si; pontuação por sets, desempate por saldo de games e confronto direto.",
    "Todos contra todos (rotativo): cada jogador joga com todos os outros sem repetir dupla, com rodadas de folga quando necessário. Chaves de 6, 7, 10 e 11 atletas não fecham todas as combinações.",
    "Pontos corridos: com uma única chave o campeão sai direto da tabela, sem mata-mata.",
  ]},
  { title: "5. Como montar as chaves", items: [
    "Sorteio: o app distribui automaticamente, respeitando os cabeças de chave.",
    "Montagem manual: você coloca cada atleta (ou dupla) na chave que quiser; pode sortear só quem faltar. Mínimo de 4 atletas (ou 2 duplas) por chave.",
  ]},
  { title: "6. Classificação", items: [
    "Ranking por games ganhos; desempate por saldo de games (e vitórias, conforme configurado).",
    "Chaves de tamanhos diferentes (ex: 5+5+4+4): quem jogou a mais tem o pior resultado descartado, igualando o número de jogos com a menor chave (opção ligada por padrão).",
    "Critério configurável: os N melhores por chave, melhores terceiros, ou os N melhores do ranking geral do torneio.",
  ]},
  { title: "7. Mata-mata", items: [
    "Formação das duplas: pelo ranking, sorteio, Top 2 + sorteio, Potes (1º/2º × 3º/4º), sorteio geral, dentro da própria chave ou manual.",
    "Confrontos: por ranking, aleatório ou definidos manualmente. Segue em oitavas, quartas, semifinal e final conforme o número de classificados.",
  ]},
];

function RulesScreen({ onBack }) {
  return (
    <div className="bt-root min-h-screen">
      <Theme />
      <div className="bt-bg-ocean-deep px-5 md:px-8 pt-6 pb-8">
        <div className="max-w-3xl mx-auto">
          <button onClick={onBack} className="flex items-center gap-1 text-xs font-semibold mb-3 hover:opacity-80" style={{ color: "rgba(255,255,255,0.75)" }}>
            <ArrowLeft size={14} /> Meus campeonatos
          </button>
          <h1 className="font-display text-2xl md:text-3xl font-bold bt-text-white">Regras e métodos</h1>
          <p className="text-sm mt-0.5" style={{ color: "rgba(255,255,255,0.7)" }}>Tudo que o Play dos Amigos faz, organizado.</p>
        </div>
      </div>
      <div className="bt-wave-divider" />
      <div className="max-w-3xl mx-auto px-4 md:px-8 -mt-1 pb-16">
        {RULES_GUIDE.map((sec) => (
          <Section key={sec.title} icon={ClipboardList} title={sec.title}>
            <ul className="space-y-2 text-sm bt-text-ink list-disc pl-5">
              {sec.items.map((it, i) => <li key={i}>{it}</li>)}
            </ul>
          </Section>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   APP RAIZ
----------------------------------------------------------------*/
export default function App() {
  const [tournaments, setTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [activeTournamentId, setActiveTournamentId] = useState(null);
  const [showRanking, setShowRanking] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    getSession().then((s) => {
      setSession(s);
      setAuthReady(true);
    });
    const unsubscribe = onAuthChange((s) => setSession(s));
    return unsubscribe;
  }, []);

  const isOrganizer = !!session;

  const handleLogout = async () => {
    try {
      await signOut();
    } catch (e) {
      // sessão local já limpa pelo listener mesmo se a chamada falhar
    }
  };

  const refreshList = useCallback(async () => {
    setLoading(true);
    try {
      const data = await listTournaments();
      setTournaments(data);
      setError(false);
    } catch (e) {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshList();
  }, [refreshList]);

  const handleCreate = async (name, gender) => {
    setCreating(true);
    try {
      const t = await createTournament(name, gender);
      setTournaments((prev) => [t, ...prev]);
      setActiveTournamentId(t.id);
    } catch (e) {
      setError(true);
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteTournament(id);
      setTournaments((prev) => prev.filter((t) => t.id !== id));
    } catch (e) {
      // mantém a lista como está; usuário pode tentar de novo
    }
  };

  const handleExit = () => {
    setActiveTournamentId(null);
    refreshList();
  };

  if (!authReady) {
    return (
      <div className="bt-root min-h-screen flex items-center justify-center">
        <Theme />
        <Loader2 size={28} className="animate-spin text-stone-400" />
      </div>
    );
  }

  if (showLogin) {
    return <LoginScreen onBack={() => setShowLogin(false)} onSuccess={() => setShowLogin(false)} />;
  }

  if (activeTournamentId) {
    const active = tournaments.find((t) => t.id === activeTournamentId);
    return (
      <TournamentWorkspace
        tournamentId={activeTournamentId}
        tournamentName={active?.name}
        onExit={handleExit}
        isOrganizer={isOrganizer}
      />
    );
  }

  if (showRules) return <RulesScreen onBack={() => setShowRules(false)} />;

  if (showRanking) {
    return <RankingScreen onBack={() => setShowRanking(false)} isOrganizer={isOrganizer} />;
  }

  return (
    <TournamentsHome
      tournaments={tournaments}
      loading={loading}
      error={error}
      creating={creating}
      onCreate={handleCreate}
      onOpen={setActiveTournamentId}
      onDelete={handleDelete}
      onShowRanking={() => setShowRanking(true)}
      onShowRules={() => setShowRules(true)}
      isOrganizer={isOrganizer}
      organizerEmail={session?.user?.email}
      onLoginClick={() => setShowLogin(true)}
      onLogout={handleLogout}
    />
  );
}
