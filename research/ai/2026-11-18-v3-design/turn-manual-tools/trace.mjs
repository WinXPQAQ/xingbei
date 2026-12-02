// Random six-seat hierarchical-v3 games per identity; records the questions each
// identity answers. Usage: node trace.mjs <source-dir> [games] [hero,...] > trace.json
//
// Per identity:
//   nodes[key]     key = type|stage|skillId|option (option only for the action
//                  questions of a chosen root option): count, candidate counts, shapes,
//                  request titles and the trigger (parent skill) active when asked
//   roots[phase]   root options seen per menu phase (act/direct/after/extra)
//   options[label] per chosen root option: times chosen per phase, the ordered
//                  action questions of that action (paths), and other own
//                  questions until the next root option (follow, with the sum
//                  of their first positions in followPos)
//                  executed/params: how often each parameter is part of the
//                  command finally executed (play and skill commands)
//   turnStart      own questions before the first root option of a turn
//   inserted       overflow/healing/response asked during own turn
//   out            questions answered during other seats' turns
import { pathToFileURL } from 'node:url';
const src = pathToFileURL(process.argv[2].replace(/\/?$/, '/'));
const imp = p => import(new URL(p, src));
const [{ driveGame }, { HERO_DEFINITIONS }, { buildDecisionSpace, DECISION_MODE_V3 }] = await Promise.all([
  imp('training/driver.mjs'), imp('src/hero.js'), imp('training/decision-space.mjs')]);
const ELEMENTS = new Set(['water', 'fire', 'wind', 'thunder', 'earth', 'light', 'dark']);
function parameters(action) {
  const out = new Set();
  const mode = typeof action.mode === 'string' ? action.mode.split(':') : action.mode == null ? [] : [String(action.mode)];
  if (mode.some(x => ELEMENTS.has(x)) || action.element) out.add('element');
  if (action.skillId === 'adventurerParadise' && action.mode) out.add('fees');
  else if (mode.some(x => /^\d+$/.test(x)) || action.count != null) out.add('amount');
  if (action.stones) out.add('fees');
  if (action.type === 'activate') {
    if (action.cardIds?.length) out.add('costCards');
    if (action.targetId != null) out.add('targets');
  } else if (action.type === 'play') {
    out.add('card');
    const fee = action.cardIds?.slice(1) ?? [];
    if (fee.length) out.add(action.declaration?.fee?.cardId && !action.declaration.fee.fromHand ? 'coveredCards' : 'costCards');
    if (action.targetId != null) out.add('targets');
  } else {
    if (action.cardIds?.length) out.add('costCards');
    if (action.targetIds?.length) out.add('targets');
  }
  return [...out];
}
const games = Number(process.argv[3] ?? 40);
const only = process.argv[4] ? process.argv[4].split(',') : null;
const fill = ['sage', 'berserker', 'marksman', 'sealer', 'priest', 'adjudicator', 'guardianAngel'];
const INSERTED = new Set(['overflow', 'healing', 'response']);

function shape(c) {
  if (c == null) return 'decline';
  if (Array.isArray(c)) return 'cards×' + c.length;
  if (typeof c !== 'object') return typeof c + ':' + String(c).slice(0, 24);
  const o = {};
  for (const k of Object.keys(c).sort()) {
    const v = c[k];
    if (['cardIds', 'selectedCardIds', 'targetIds', 'selectedTargetIds'].includes(k)) o[k] = v.length;
    else if (k === 'declaration') o[k] = v?.skillId ?? 'none';
    else if (k === 'stones') o[k] = v.gem + 'g' + v.crystal + 'c';
    else if (['type', 'direction', 'skillId', 'mode', 'count', 'gemCount', 'element', 'complete', 'gain'].includes(k)) o[k] = v;
    else if (['targetId', 'index'].includes(k)) o[k] = '#';
    else o[k] = '…';
  }
  return JSON.stringify(o);
}
const bump = (obj, k, n = 1) => { obj[k] = (obj[k] ?? 0) + n; };
const label = c => [c.direction, c.skillId, c.mode].filter(x => x != null).join('/');

const out = {};
const record = id => out[id] ??= { games: 0, errors: [], turns: 0, nodes: {}, roots: {}, options: {}, turnStart: {}, inserted: {}, out: {} };
// Lawgiver is recorded from Cardinal seats after the transformation.
const ids = only ?? Object.keys(HERO_DEFINITIONS).filter(h => h !== 'lawgiver').sort();
for (const hero of ids) {
  const main = record(hero);
  for (let g = 0; g < games; g++) {
    const seat = g % 6;
    const heroIds = fill.filter(h => h !== hero).slice(0, 5); heroIds.splice(seat, 0, hero);
    let rnd = (g * 7919 + hero.length * 104729) >>> 0;
    const random = () => ((rnd = (rnd * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    let cur = null, turnState = null, started = false;
    const flush = () => {
      if (!cur) return;
      const o = cur.rec.options[cur.label] ??= { chosen: 0, phases: {}, paths: {}, follow: {}, followPos: {}, executed: 0, params: {} };
      o.chosen++;
      if (cur.params) { o.executed++; for (const k of cur.params) bump(o.params, k); } bump(o.phases, cur.phase); bump(o.paths, cur.stages.join('>'));
      const seen = new Set();
      cur.follow.forEach((k, index) => { if (seen.has(k)) return; seen.add(k); bump(o.follow, k); bump(o.followPos, k, index); });
      cur = null;
    };
    try {
      await driveGame({ seed: 930000000 + g * 97 + ids.indexOf(hero), heroIds, start: g % 6, turnLimit: 70, decisionLimit: 6000,
        decisionMode: 'hierarchical-v3', seatDecisionModes: Array(6).fill('hierarchical-v3') }, input => {
        const { game, playerId, request, candidates } = input;
        const i = Math.floor(random() * candidates.length);
        if (playerId !== seat) return i;
        const form = game.player(playerId).hero.id;
        const rec = form === hero ? main : hero === 'cardinal' && form === 'lawgiver' ? record('lawgiver') : null;
        if (!rec) return i;
        const stage = request.stage ?? 'complete';
        const st = game.turn?.state, own = st?.playerId === playerId;
        if (own && st !== turnState) { flush(); turnState = st; started = false; rec.turns++; }
        // Action questions after a root option are keyed by that option.
        const within = own && cur && request.type === 'action' && stage !== 'direction' && input.rootRequest === cur.req;
        const key = [request.type, stage, request.skillId ?? '', within ? cur.label : ''].join('|');
        const n = rec.nodes[key] ??= { count: 0, sizes: {}, shapes: {}, titles: {}, parents: {} };
        n.count++; bump(n.sizes, candidates.length);
        for (const c of candidates) bump(n.shapes, shape(c));
        if (request.title) bump(n.titles, request.title);
        const parent = game.activeTrigger?.skillId ?? cur?.label.split('/')[1];
        if (parent) bump(n.parents, parent);
        if (!own) { bump(rec.out, key); return i; }
        const isRoot = request.type === 'action' && stage === 'direction';
        if (isRoot) {
          flush(); started = true;
          const phase = st.completed ? 'extra' : st.activationDone ? 'after'
            : candidates.some(c => c?.direction === 'activate') ? 'act' : 'direct';
          const roots = rec.roots[phase] ??= {};
          for (const c of candidates) bump(roots, label(c));
          // Parameters of the chosen option: read off its package (read-only), so
          // a parameter with a single legal value still counts as decided.
          let params = null;
          try {
            const space = buildDecisionSpace(game, playerId, { type: 'action' }, { mode: DECISION_MODE_V3 });
            let node = space.next(candidates[i]);
            const found = new Set();
            for (let depth = 0; !node.done && depth < 12; depth++) {
              for (const k of parameters(node.candidates.find(c => c != null) ?? {})) found.add(k);
              node = node.next(node.candidates[0]);
            }
            if (node.done && node.value && ['play', 'skill', 'activate'].includes(node.value.type))
              for (const k of parameters(node.value)) found.add(k);
            params = node.done && ['play', 'skill', 'activate'].includes(node.value?.type) ? [...found] : null;
          } catch { params = null; }
          cur = { rec, label: label(candidates[i]), phase, req: input.rootRequest, stages: [], follow: [], params };
          return i;
        }
        // Action questions of the chosen option are kept even with one candidate
        // (executed without the network) so that sequences align by position.
        if (within) {
          cur.stages.push(stage + (candidates.length < 2 ? '?' : '')); return i;
        }
        if (candidates.length < 2) return i;
        if (INSERTED.has(request.type)) { bump(rec.inserted, key); return i; }
        if (!started) { bump(rec.turnStart, key); return i; }
        if (cur) cur.follow.push(key);
        return i;
      });
      flush(); main.games++;
    } catch (e) { main.errors.push(String(e?.message ?? e).slice(0, 160)); }
  }
}
console.log(JSON.stringify(out));
